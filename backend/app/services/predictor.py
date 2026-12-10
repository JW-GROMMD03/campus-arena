"""Match-outcome model + post-match analysis.
Blends (1) collective strength, (2) each side's historical form from real recorded results
(goals, shot accuracy, possession, discipline) shrunk by sample size, then converts expected goals
into win/draw/loss probabilities with a Poisson score grid. Fully explainable, no external API."""
import math

from ..db import db

BASE = 1.35
MAXG = 9
REAL = ["completed", "admin_overridden"]  # only admin-entered results feed the model (not auto-draws/forfeits)
COLS = ("id,home_squad_id,away_squad_id,home_score,away_score,home_shots,away_shots,home_shots_on_target,"
        "away_shots_on_target,home_possession,away_possession,home_red_cards,away_red_cards")


def _pois(lam, k):
    return math.exp(-lam) * lam ** k / math.factorial(k)


def _clip(x, lo, hi):
    return max(lo, min(hi, x))


def _profile(matches, my_ids):
    n = gf = ga = pts = shots = sot = reds = w = d = l = 0
    poss = []
    for m in matches:
        side = "home" if m["home_squad_id"] in my_ids else "away"
        other = "away" if side == "home" else "home"
        gs, gc = m.get(f"{side}_score"), m.get(f"{other}_score")
        if gs is None or gc is None:
            continue
        n += 1
        gf += gs
        ga += gc
        w, d, l = w + (gs > gc), d + (gs == gc), l + (gs < gc)
        pts += 3 if gs > gc else 1 if gs == gc else 0
        shots += m.get(f"{side}_shots") or 0
        sot += m.get(f"{side}_shots_on_target") or 0
        reds += m.get(f"{side}_red_cards") or 0
        if m.get(f"{side}_possession") is not None:
            poss.append(float(m[f"{side}_possession"]))
    return {"n": n, "gf": gf / n if n else BASE, "ga": ga / n if n else BASE, "ppg": pts / n if n else 1.0,
            "acc": sot / shots if shots else 0.4, "poss": sum(poss) / len(poss) if poss else 50.0,
            "reds": reds / n if n else 0.0, "w": w, "d": d, "l": l, "gf_total": gf, "ga_total": ga}


def load_profiles(regs):
    """regs: dicts with id,user_id. Returns {squad_id: profile} using ALL of the user's past real matches."""
    uids = list({r["user_id"] for r in regs if r.get("user_id")})
    user_regs = {}
    if uids:
        for row in db.table("tournament_squads").select("id,user_id").in_("user_id", uids).execute().data:
            user_regs.setdefault(row["user_id"], set()).add(row["id"])
    id_sets = {r["id"]: (user_regs.get(r["user_id"]) or {r["id"]}) | {r["id"]} for r in regs}
    all_ids = list(set().union(*id_sets.values())) if id_sets else []
    matches = {}
    if all_ids:
        for col in ("home_squad_id", "away_squad_id"):
            for m in db.table("fixtures").select(COLS).in_(col, all_ids).in_("status", REAL).execute().data:
                matches[m["id"]] = m
    return {rid: _profile([m for m in matches.values() if m["home_squad_id"] in ids or m["away_squad_id"] in ids], ids)
            for rid, ids in id_sets.items()}


def predict(home, away, hp, ap):
    sh, sa = max(home.get("collective_strength") or 1, 1), max(away.get("collective_strength") or 1, 1)
    ratio = _clip(sh / sa, 0.5, 2.0)
    lh, la = BASE * ratio ** 0.6 * 1.05, BASE * ratio ** -0.6
    factors = [f"Collective strength {sh} vs {sa}"]
    for side in ("h", "a"):
        me, op = (hp, ap) if side == "h" else (ap, hp)
        w, wo = me["n"] / (me["n"] + 4), op["n"] / (op["n"] + 4)
        lam = 1 + w * 0.4 * (_clip(me["gf"] / BASE, 0.5, 1.8) - 1)          # my attack
        lam *= 1 + wo * 0.4 * (_clip(op["ga"] / BASE, 0.5, 1.8) - 1)        # their defence
        lam *= 1 + w * 0.3 * (me["acc"] - 0.4)                               # finishing quality
        lam *= 1 + w * 0.1 * ((me["poss"] - 50) / 50)                        # control
        lam *= 1 - min(0.1, 0.03 * me["reds"])                               # discipline
        if side == "h":
            lh *= lam
        else:
            la *= lam
    lh, la = _clip(lh, 0.3, 4.0), _clip(la, 0.3, 4.0)
    ph = pd = pa = 0.0
    for i in range(MAXG + 1):
        for j in range(MAXG + 1):
            p = _pois(lh, i) * _pois(la, j)
            if i > j:
                ph += p
            elif i == j:
                pd += p
            else:
                pa += p
    tot = ph + pd + pa
    ph, pd, pa = ph / tot * 100, pd / tot * 100, pa / tot * 100
    factors.append(f"Form from {hp['n']} and {ap['n']} previous recorded matches" if hp["n"] or ap["n"]
                   else "No match history yet - strength-based estimate")
    n = min(hp["n"], ap["n"])
    return {"home_win": round(ph, 1), "draw": round(pd, 1), "away_win": round(pa, 1),
            "exp_home_goals": round(lh, 2), "exp_away_goals": round(la, 2),
            "confidence": "high" if n >= 8 else "medium" if n >= 3 else "low", "factors": factors}


def predict_many(pairs):
    """pairs: list of (home_squad, away_squad) rows. Returns predictions (None where a side is missing)."""
    regs = {r["id"]: r for p in pairs for r in p if r}
    profiles = load_profiles(list(regs.values()))
    return [predict(h, a, profiles[h["id"]], profiles[a["id"]]) if h and a else None for h, a in pairs]


def analyse(home, away, hs, as_, stats, pre):
    """Post-match AI analysis: dominance split (0-100 each) and a one-paragraph verdict."""
    def share(k):
        a, b = (stats.get("home") or {}).get(k), (stats.get("away") or {}).get(k)
        return None if a is None or b is None or a + b == 0 else a / (a + b)
    parts = [(0.4, share("shots")), (0.3, share("shots_on_target")), (0.3, share("possession"))]
    use = [(w, s) for w, s in parts if s is not None]
    if use:
        dom_h = sum(w * s for w, s in use) / sum(w for w, _ in use) * 100
    else:
        dom_h = 50 + _clip((hs - as_) * 12, -40, 40)
    dom_h = round(dom_h, 2)
    winner = home["squad_name"] if hs > as_ else away["squad_name"] if as_ > hs else None
    top = home["squad_name"] if dom_h >= 50 else away["squad_name"]
    text = f"{winner} won {max(hs, as_)}-{min(hs, as_)}." if winner else f"Level at {hs}-{as_}."
    text += f" {top} had the greater control ({max(dom_h, 100 - dom_h):.0f}% dominance)."
    if pre:
        fav = "home" if pre["home_win"] >= max(pre["draw"], pre["away_win"]) else "away" if pre["away_win"] > pre["draw"] else "draw"
        actual = "home" if hs > as_ else "away" if as_ > hs else "draw"
        text += " The result matched the pre-match odds." if fav == actual else " An upset against the pre-match odds."
    return {"home": dom_h, "away": round(100 - dom_h, 2), "text": text}


def refresh_user_stats(user_ids):
    """Recompute the aggregate stats stored on profiles (record, goals, averages, AI rating)."""
    uids = list({u for u in user_ids if u})
    if not uids:
        return
    squads = db.table("tournament_squads").select("id,user_id").in_("user_id", uids).execute().data
    prof = load_profiles([{"id": s["id"], "user_id": s["user_id"]} for s in squads])
    done = set()
    for s in squads:
        if s["user_id"] in done:
            continue
        done.add(s["user_id"])
        p = prof[s["id"]]
        rating = _clip(50 + (p["ppg"] - 1.0) * 20 + (p["gf"] - p["ga"]) * 5, 1, 99) if p["n"] else 50
        db.table("profiles").update({
            "total_matches": p["n"], "wins": p["w"], "draws": p["d"], "losses": p["l"], "goals_for": p["gf_total"],
            "goals_against": p["ga_total"], "avg_possession": round(p["poss"], 2),
            "avg_shot_accuracy": round(p["acc"] * 100, 2), "ai_rating": round(rating, 2)}).eq("id", s["user_id"]).execute()