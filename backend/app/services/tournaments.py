"""Tournament lifecycle on the tournaments / tournament_squads / fixtures tables: registration window,
fixture generation, midnight settlement, standings and automatic knockout progression.
One lock keeps scheduler + API writes consistent (single-process deployment)."""
import json
import random
import secrets
import threading
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from .. import cache, timeutil
from ..db import db, fetch_all
from ..mapping import stats_to_cols
from ..ws import publish
from . import fixtures as fx
from . import predictor

LOCK = threading.RLock()
LEAGUE, GROUP = "LEAGUE", "GROUP"
GROUPED = (LEAGUE, GROUP)
RESOLVED = ("completed", "admin_overridden", "auto_draw_midnight", "forfeit", "bye", "cancelled")
COUNTED = ("completed", "admin_overridden", "auto_draw_midnight", "forfeit")
F_LEAGUE, F_UEFA = "league_double_leg", "uefa_knockout"
VALID_DRAW_SIZES = (2, 4, 6, 8)
GROUP_VERIFY_MARKER = "[GROUP_VERIFIED="

KONAMI_FIELDS = (
    "fouls",
    "offsides",
    "corners",
    "free_kicks",
    "passes",
    "successful_passes",
    "crosses",
    "interceptions",
    "tackles",
    "saves",
)


def normalize_university(raw: str | None) -> str:
    if not raw:
        return ""
    cleaned = " ".join(str(raw).strip().split())
    if not cleaned:
        return ""
    return cleaned.title()


def university_key(raw: str | None) -> str:
    return normalize_university(raw).lower()


def parse_dt(v):
    d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def parse_d(v):
    return datetime.fromisoformat(str(v)).date()


def generate_bet_code() -> str:
    return "BIK-" + secrets.token_hex(3).upper()


def changed(tid=None, event="matches_changed"):
    if tid and event == "matches_changed":
        try:
            sync_table(tid)
        except Exception as e:
            print("sync_table:", e)
    cache.invalidate("tournaments", "matches", "regs")
    publish(event, {"tournament_id": tid})
    publish("dashboard_changed", {}, admin_only=True)


def audit(admin, action, details=None):
    db.table("audit_log").insert({
        "admin_id": admin["id"] if admin else None,
        "admin_name": admin["full_name"] if admin else "system",
        "action": action,
        "details": details or {},
    }).execute()
    publish("audit", {}, admin_only=True)


def get_tournament(tid):
    rows = db.table("tournaments").select("*").eq("id", tid).limit(1).execute().data
    return rows[0] if rows else None


def is_group_results_verified(t: dict | None) -> bool:
    if not t:
        return True
    if t.get("format") != F_UEFA:
        return True
    if "group_results_verified" in t and t.get("group_results_verified") is not None:
        return bool(t.get("group_results_verified"))
    desc = str(t.get("description") or "")
    marker = GROUP_VERIFY_MARKER
    idx = desc.find(marker)
    if idx != -1:
        end = desc.find("]", idx + len(marker))
        if end != -1:
            return desc[idx + len(marker):end].strip() in ("1", "true", "True")
    # Default to True for existing tournaments unless explicitly held/unverified by admin.
    return True


def _persist_group_verified(tid: str, t: dict, verified: bool):
    flag = "1" if verified else "0"
    stamp = f"{GROUP_VERIFY_MARKER}{flag}]"
    try:
        db.table("tournaments").update({"group_results_verified": verified}).eq("id", tid).execute()
        return
    except Exception:
        desc = str(t.get("description") or "")
        cleaned = " ".join(part for part in desc.split(" ") if not part.startswith(GROUP_VERIFY_MARKER)).strip()
        merged = f"{cleaned} {stamp}".strip()[:1000]
        db.table("tournaments").update({"description": merged}).eq("id", tid).execute()


def reg_count(tid) -> int:
    return db.table("tournament_squads").select("id", count="exact").eq("tournament_id", tid) \
        .eq("status", "active").limit(1).execute().count or 0


def active_regs(tid):
    return db.table("tournament_squads").select("*").eq("tournament_id", tid).eq("status", "active") \
        .order("joined_at").execute().data


def all_matches(tid):
    return fetch_all(db.table("fixtures").select("*").eq("tournament_id", tid)
                     .order("scheduled_date").order("slot_in_day").order("match_day"))


def has_submitted_results(tid) -> bool:
    ms = all_matches(tid)
    return any(
        m.get("status") in ("completed", "admin_overridden", "auto_draw_midnight", "forfeit")
        or m.get("home_score") is not None
        or m.get("away_score") is not None
        for m in ms
    )


def can_admin_add_player(t) -> bool:
    if not t:
        return False
    if t.get("status") in ("in_progress", "completed", "cancelled"):
        return False
    return not has_submitted_results(t["id"])


def is_open(t, count=None) -> bool:
    if t["status"] != "registration_open":
        return False
    now = datetime.now(timezone.utc)
    count = reg_count(t["id"]) if count is None else count
    return parse_dt(t["reg_opens_at"]) <= now < parse_dt(t["reg_closes_at"]) and count < t["max_players"]


def eligible(t, user, uses_smart_assist=None):
    raw_unis = [u for u in (t.get("allowed_universities") or []) if str(u).strip() and str(u).strip().upper() != "ALL"]
    unis = {university_key(u) for u in raw_unis}
    if unis and university_key(user.get("university")) not in unis:
        display_unis = list(dict.fromkeys(normalize_university(u) for u in raw_unis if normalize_university(u)))
        return "This tournament is only open to: " + ", ".join(display_unis)
    if uses_smart_assist is not None:
        if t["assist_rule"] == "smart_assist_only" and not uses_smart_assist:
            return "This tournament is for Smart Assist users only"
        if t["assist_rule"] == "non_smart_assist" and uses_smart_assist:
            return "This tournament is for non-Smart-Assist users only"
    return None


# ------------------------------------------------------------------ fixtures
def _row(tid, stage, home, away, day, slot=1, match_day=1, **kw):
    return {
        "tournament_id": tid,
        "stage": stage,
        "home_squad_id": home,
        "away_squad_id": away,
        "scheduled_date": str(day),
        "slot_in_day": slot,
        "match_day": match_day,
        **kw,
    }


def _insert(rows):
    for i in range(0, len(rows), 200):
        db.table("fixtures").insert(rows[i:i + 200]).execute()


def _ko_rows(tid, stage, pairs, day):
    rows = []
    for i, (h, a) in enumerate(pairs):
        extra = {"status": "bye", "winner_squad_id": h} if a is None else {}
        rows.append(_row(tid, stage, h, a, day, 1, fx.KO_ORDER[stage] + 1, bracket_pos=i, **extra))
    return rows


def _rounds_to_rows(tid, stage, name, rounds, leg1_len, start):
    """Two rounds (= two matches per squad) per calendar day."""
    rows = []
    for k, rnd in enumerate(rounds):
        day, slot = start + timedelta(days=k // 2), k % 2 + 1
        for h, a in rnd:
            rows.append(_row(tid, stage, h, a, day, slot, k + 1, group_name=name, leg=1 if k < leg1_len else 2))
    return rows


def _build_fixture_rows(t, regs, start):
    tid, fmt = t["id"], t["format"]
    ids = [r["id"] for r in regs]
    by_strength = [r["id"] for r in sorted(regs, key=lambda r: -r["collective_strength"])]
    plan = fx.plan_groups(len(ids), t["group_count"], t["advance_per_group"]) if fmt == F_UEFA else None
    effective_fmt = fmt
    if fmt == F_UEFA and not plan:
        effective_fmt = F_LEAGUE
    if effective_fmt == F_LEAGUE:
        random.shuffle(ids)
        first, second = fx.double_round_robin(ids)
        rows = _rounds_to_rows(tid, LEAGUE, None, first + second, len(first), start)
        return effective_fmt, t["group_count"], t["advance_per_group"], rows
    g, adv = plan
    rows = []
    for i, members in enumerate(fx.snake_groups(by_strength, g)):
        name = fx.group_name(i)
        for rid in members:
            db.table("tournament_squads").update({"group_name": name}).eq("id", rid).execute()
        first, second = fx.double_round_robin(members)
        rows += _rounds_to_rows(tid, GROUP, name, first + second, len(first), start)
    return effective_fmt, g, adv, rows


def rebuild_prestart_fixtures(tid):
    with LOCK:
        t = get_tournament(tid)
        if not t or has_submitted_results(tid):
            return
        regs = active_regs(tid)
        if len(regs) < 2:
            return
        tomorrow = timeutil.today() + timedelta(days=1)
        start = max(tomorrow, parse_d(t["start_date"])) if t.get("start_date") else tomorrow
        db.table("fixtures").delete().eq("tournament_id", tid).execute()
        eff_fmt, g, adv, rows = _build_fixture_rows(t, regs, start)
        _insert(rows)
        db.table("tournaments").update({
            "format": eff_fmt,
            "group_count": g,
            "advance_per_group": adv,
            "fixtures_generated": True,
        }).eq("id", tid).execute()
        changed(tid)


def start_tournament(t):
    with LOCK:
        regs = active_regs(t["id"])
        if len(regs) < 2:
            db.table("tournaments").update({"status": "cancelled"}).eq("id", t["id"]).execute()
            audit(None, "tournament_cancelled", {"id": t["id"], "reason": "fewer than 2 players"})
            return changed(t["id"], "tournaments_changed")
        db.table("tournaments").update({"status": "registration_closed"}).eq("id", t["id"]).execute()
        tomorrow = timeutil.today() + timedelta(days=1)
        start = max(tomorrow, parse_d(t["start_date"])) if t.get("start_date") else tomorrow
        tid = t["id"]
        db.table("fixtures").delete().eq("tournament_id", tid).execute()
        eff_fmt, g, adv, rows = _build_fixture_rows(t, regs, start)
        _insert(rows)
        db.table("tournaments").update({
            "status": "in_progress",
            "format": eff_fmt,
            "group_count": g,
            "advance_per_group": adv,
            "fixtures_generated": True,
        }).eq("id", tid).execute()
        audit(None, "tournament_started", {"id": tid, "players": len(regs), "matches": len(rows)})
        changed(tid, "tournaments_changed")
        advance(tid)


# ------------------------------------------------------------------ end-league draw & standings
def _draw_config(t: dict | None) -> dict | None:
    if not t:
        return None
    cfg = t.get("end_draw_config")
    if isinstance(cfg, dict):
        return cfg
    desc = str(t.get("description") or "")
    marker = "[END_DRAW_CFG="
    idx = desc.find(marker)
    if idx != -1:
        end = desc.find("]", idx + len(marker))
        if end != -1:
            try:
                parsed = json.loads(desc[idx + len(marker):end])
                if isinstance(parsed, dict):
                    return parsed
            except Exception:
                pass
    return None


def _persist_draw_config(tid: str, t: dict, cfg: dict):
    stamp = f"[END_DRAW_CFG={json.dumps(cfg, separators=(',', ':'))}]"
    try:
        db.table("tournaments").update({"end_draw_config": cfg}).eq("id", tid).execute()
        return
    except Exception:
        desc = str(t.get("description") or "")
        cleaned = " ".join(part for part in desc.split(" ") if not part.startswith("[END_DRAW_CFG=")).strip()
        merged = f"{cleaned} {stamp}".strip()[:1000]
        db.table("tournaments").update({"description": merged}).eq("id", tid).execute()


def _apply_draw_rank_lock(rows: list[dict], cfg: dict | None, is_completed: bool):
    """Sort normally, keep draw squads in 1..N with cutoff squad pinned at N, and mark champion."""
    rows.sort(key=lambda r: (-r["pts"], -r["gd"], -r["gf"], -r["strength"]))
    if cfg and cfg.get("squad_ids"):
        draw_ids = list(dict.fromkeys(cfg["squad_ids"]))
        n = min(len(draw_ids), len(rows))
        if n > 0:
            cutoff_id = cfg.get("cutoff_squad_id") or draw_ids[n - 1]
            draw_set = set(draw_ids[:n])
            contenders = [r for r in rows if r["reg_id"] in draw_set]
            others = [r for r in rows if r["reg_id"] not in draw_set]
            contenders.sort(key=lambda r: (-r["pts"], -r["gd"], -r["gf"], -r["strength"]))
            cutoff_row = next((r for r in contenders if r["reg_id"] == cutoff_id), None)
            if cutoff_row and len(contenders) == n:
                contenders = [r for r in contenders if r["reg_id"] != cutoff_id] + [cutoff_row]
            others.sort(key=lambda r: (-r["pts"], -r["gd"], -r["gf"], -r["strength"]))
            rows[:] = contenders + others

    champion_id = (cfg or {}).get("champion_squad_id")
    for i, r in enumerate(rows, 1):
        r["pos"] = i
        r["is_champion"] = bool(is_completed and (i == 1 or (champion_id and r["reg_id"] == champion_id)))


def _match_outcome(m: dict) -> str:
    """Return 'home', 'away', or 'draw' consistently from score and winner_squad_id."""
    hs = int(m.get("home_score") or 0)
    as_ = int(m.get("away_score") or 0)
    wid = m.get("winner_squad_id")
    hid = m.get("home_squad_id")
    aid = m.get("away_squad_id")

    if m.get("status") == "admin_overridden" and wid:
        if wid == hid:
            return "home"
        if wid == aid:
            return "away"

    if hs > as_:
        return "home"
    if as_ > hs:
        return "away"
    if wid == hid:
        return "home"
    if wid == aid:
        return "away"
    return "draw"


def standings(tid, regs=None, matches=None):
    regs = regs if regs is not None else db.table("tournament_squads").select("*").eq("tournament_id", tid).execute().data
    matches = matches if matches is not None else all_matches(tid)
    tbl = {
        r["id"]: {
            "reg_id": r["id"],
            "squad_name": r["squad_name"],
            "whatsapp_username": r["whatsapp_username"],
            "strength": r["collective_strength"],
            "status": r["status"],
            "group": r["group_name"],
            "p": 0, "w": 0, "d": 0, "l": 0, "gf": 0, "ga": 0, "gd": 0, "pts": 0, "form": [],
        }
        for r in regs
    }
    for m in matches:
        if m["stage"] not in GROUPED or m["status"] not in COUNTED:
            continue
        h, a = tbl.get(m["home_squad_id"]), tbl.get(m["away_squad_id"])
        if not h or not a:
            continue
        hs, as_ = int(m["home_score"] or 0), int(m["away_score"] or 0)
        outcome = _match_outcome(m)
        for side_key, me, gf, ga in (
            ("home", h, hs, as_),
            ("away", a, as_, hs),
        ):
            me["p"] += 1
            me["gf"] += gf
            me["ga"] += ga
            if outcome == side_key:
                me["w"] += 1
                me["pts"] += 3
                me["form"].append("W")
            elif outcome == "draw":
                me["d"] += 1
                me["pts"] += 1
                me["form"].append("D")
            else:
                me["l"] += 1
                me["form"].append("L")
    groups = defaultdict(list)
    for row in tbl.values():
        row["gd"] = row["gf"] - row["ga"]
        row["form"] = row["form"][-5:]
        if row["status"] == "replaced" and not row["p"]:
            continue
        groups[row["group"] or "League"].append(row)

    t = get_tournament(tid)
    cfg = _draw_config(t)
    is_completed = bool(t and t.get("status") == "completed")
    for rows in groups.values():
        _apply_draw_rank_lock(rows, cfg, is_completed)
    return dict(sorted(groups.items()))


def sync_table(tid):
    regs = db.table("tournament_squads").select("*").eq("tournament_id", tid).execute().data
    matches = all_matches(tid)
    cur = {r["id"]: r for r in regs}
    for rows in standings(tid, regs, matches).values():
        for r in rows:
            new = {
                "played": r["p"], "won": r["w"], "drawn": r["d"], "lost": r["l"],
                "gf": r["gf"], "ga": r["ga"], "points": r["pts"],
            }
            if any(cur[r["reg_id"]][k] != v for k, v in new.items()):
                db.table("tournament_squads").update(new).eq("id", r["reg_id"]).execute()


def end_league_draw(tid: str, draw_size, admin=None):
    with LOCK:
        t = get_tournament(tid)
        if not t:
            raise LookupError("Tournament not found")
        if t.get("status") in ("completed", "cancelled"):
            raise ValueError("Tournament is already completed or cancelled")

        norm_size = None
        if draw_size is not None and str(draw_size).strip().lower() not in ("", "none", "0", "null"):
            try:
                norm_size = int(draw_size)
            except (TypeError, ValueError):
                raise ValueError("Draw size must be one of: 8, 6, 4, 2, none")
            if norm_size not in VALID_DRAW_SIZES:
                raise ValueError("Draw size must be one of: 8, 6, 4, 2, none")

        now_iso = datetime.now(timezone.utc).isoformat()
        ms = all_matches(tid)
        for m in ms:
            if m.get("status") in ("scheduled", "postponed"):
                db.table("fixtures").update({
                    "status": "cancelled",
                    "decided_by": "end_league",
                    "updated_at": now_iso,
                }).eq("id", m["id"]).execute()

        tbl = standings(tid, matches=ms)
        combined = [r for rows in tbl.values() for r in rows]
        combined.sort(key=lambda r: (-r["pts"], -r["gd"], -r["gf"], -r["strength"]))

        if not norm_size or len(combined) < 2:
            champion_id = combined[0]["reg_id"] if combined else None
            cfg = {
                "size": 0,
                "squad_ids": [],
                "cutoff_squad_id": None,
                "champion_squad_id": champion_id,
                "mode": "none",
            }
            _persist_draw_config(tid, t, cfg)
            db.table("tournaments").update({"status": "completed"}).eq("id", tid).execute()
            audit(admin, "league_ended", {"tournament": tid, "draw_size": "none", "champion": champion_id})
            changed(tid, "tournaments_changed")
            return {"mode": "none", "status": "completed", "champion_squad_id": champion_id, "matches_created": 0}

        selected = combined[: min(norm_size, len(combined))]
        selected_ids = [r["reg_id"] for r in selected]
        cutoff_id = selected[-1]["reg_id"]
        stage = LEAGUE if t.get("format") == F_LEAGUE or len(tbl) <= 1 else GROUP
        grp_name = None if stage == LEAGUE else (selected[0].get("group") or next(iter(tbl.keys()), None))
        start_day = timeutil.today()
        max_mday = max([int(m.get("match_day") or 0) for m in ms] + [0])
        new_rows = fx.single_rr_rows(tid, stage, grp_name, selected_ids, start_day, start_match_day=max_mday + 1)
        _insert(new_rows)

        cfg = {
            "size": len(selected_ids),
            "squad_ids": selected_ids,
            "cutoff_squad_id": cutoff_id,
            "champion_squad_id": None,
            "mode": "draw",
        }
        _persist_draw_config(tid, t, cfg)
        db.table("tournaments").update({"status": "in_progress"}).eq("id", tid).execute()
        audit(admin, "league_ended_with_draw", {
            "tournament": tid,
            "draw_size": len(selected_ids),
            "squad_ids": selected_ids,
            "cutoff_squad_id": cutoff_id,
            "matches_created": len(new_rows),
        })
        changed(tid, "tournaments_changed")
        return {
            "mode": "draw",
            "draw_size": len(selected_ids),
            "squad_ids": selected_ids,
            "cutoff_squad_id": cutoff_id,
            "matches_created": len(new_rows),
        }


# ------------------------------------------------------------------ progression
def _complete(t, champion_id: str | None = None):
    if champion_id:
        cfg = _draw_config(t) or {}
        cfg["champion_squad_id"] = champion_id
        _persist_draw_config(t["id"], t, cfg)
    db.table("tournaments").update({"status": "completed"}).eq("id", t["id"]).execute()
    audit(None, "tournament_completed", {"id": t["id"], "champion": champion_id})
    changed(t["id"], "tournaments_changed")


def set_group_results_verified(tid: str, verified: bool, admin=None):
    with LOCK:
        t = get_tournament(tid)
        if not t:
            raise LookupError("Tournament not found")
        ms = all_matches(tid)
        ko = [m for m in ms if m["stage"] not in GROUPED]

        if not verified:
            ko_played = [
                m for m in ko
                if m.get("status") in COUNTED
                or m.get("home_score") is not None
                or m.get("away_score") is not None
            ]
            if ko_played:
                raise ValueError("Cannot unlock group results after knockout matches have results")
            for m in ko:
                db.table("fixtures").delete().eq("id", m["id"]).execute()
            if t.get("status") == "completed":
                db.table("tournaments").update({"status": "in_progress"}).eq("id", tid).execute()
            _persist_group_verified(tid, t, False)
            sync_table(tid)
            audit(admin, "group_results_unlocked", {"tournament": tid, "removed_ko": len(ko)})
            changed(tid, "tournaments_changed")
            return {"verified": False, "removed_ko": len(ko), "knockouts_created": 0}

        _persist_group_verified(tid, t, True)
        sync_table(tid)
        audit(admin, "group_results_verified", {"tournament": tid})
        before_ko = len([m for m in all_matches(tid) if m["stage"] not in GROUPED])
        advance(tid)
        after_ko = len([m for m in all_matches(tid) if m["stage"] not in GROUPED])
        changed(tid, "tournaments_changed")
        return {
            "verified": True,
            "removed_ko": 0,
            "knockouts_created": max(0, after_ko - before_ko),
        }


def advance(tid):
    with LOCK:
        t = get_tournament(tid)
        if not t or t["status"] != "in_progress":
            return
        ms = all_matches(tid)
        if not ms:
            return
        ko = [m for m in ms if m["stage"] not in GROUPED]
        today = timeutil.today()
        if not ko:
            if any(m["status"] in ("scheduled", "postponed") for m in ms):
                return
            table = standings(tid, matches=ms)
            if t["format"] == F_LEAGUE or _draw_config(t):
                first_row = next((rows[0] for rows in table.values() if rows), None)
                return _complete(t, first_row["reg_id"] if first_row else None)
            if not is_group_results_verified(t):
                return
            g, adv = t["group_count"], t["advance_per_group"]
            names = sorted(table)

            def qual(n):
                rows = table[n]
                return ([r for r in rows if r["status"] == "active"] + [r for r in rows if r["status"] != "active"])[:adv]

            if adv == 2 and g % 2 == 0:
                top, bottom = [], []
                for i in range(0, g, 2):
                    a, b = qual(names[i]), qual(names[i + 1])
                    top.append((a[0]["reg_id"], b[1]["reg_id"]))
                    bottom.append((b[0]["reg_id"], a[1]["reg_id"]))
                pairs = top + bottom
            else:
                q = [r for n in names for r in qual(n)]
                q.sort(key=lambda r: (r["pos"], -r["pts"], -r["gd"], -r["gf"]))
                pairs = fx.bracket_pairs([r["reg_id"] for r in q])
            day = max(max(parse_d(m["scheduled_date"]) for m in ms), today) + timedelta(days=1)
            _insert(_ko_rows(tid, fx.STAGE_BY_SIZE[len(pairs) * 2], pairs, day))
            changed(tid)
            return advance(tid)

        latest = max(fx.KO_ORDER[m["stage"]] for m in ko)
        cur = [m for m in ko if fx.KO_ORDER[m["stage"]] == latest]
        if any(m["status"] in ("scheduled", "postponed") for m in cur):
            return
        if latest == 5:
            return _complete(t)
        cur.sort(key=lambda m: m["bracket_pos"])
        winners = [m["winner_squad_id"] for m in cur]
        if None in winners:
            return
        day = max(max(parse_d(m["scheduled_date"]) for m in cur), today) + timedelta(days=1)
        if cur[0]["stage"] == "SF":
            rows = [_row(tid, "FINAL", winners[0], winners[1], day, 2, 6, bracket_pos=0)]
            if t["third_place"]:
                losers = [m["away_squad_id"] if m["winner_squad_id"] == m["home_squad_id"] else m["home_squad_id"] for m in cur]
                rows.append(_row(tid, "THIRD_PLACE", losers[0], losers[1], day, 1, 6, bracket_pos=0))
        else:
            rows = _ko_rows(tid, fx.STAGE_BY_SIZE[len(winners) // 2], [(winners[i], winners[i + 1]) for i in range(0, len(winners), 2)], day)
        _insert(rows)
        changed(tid)
        advance(tid)


# ------------------------------------------------------------------ results, postponement & settlement
def _postponed_until_dt(match: dict) -> datetime | None:
    if match.get("postponed_until"):
        try:
            return parse_dt(match["postponed_until"])
        except Exception:
            pass
    notes = str(match.get("notes") or "")
    marker = "[POSTPONED_UNTIL="
    idx = notes.find(marker)
    if idx == -1:
        return None
    end_idx = notes.find("]", idx + len(marker))
    if end_idx == -1:
        return None
    try:
        return parse_dt(notes[idx + len(marker):end_idx].strip())
    except Exception:
        return None


def _is_still_postponed(match: dict, now_utc: datetime) -> bool:
    until_dt = _postponed_until_dt(match)
    return bool(until_dt and now_utc < until_dt)


def postpone_match(match_id: str, duration_hours: int, reason: str | None = None, admin=None):
    with LOCK:
        if duration_hours < 1 or duration_hours > 24 * 14:
            raise ValueError("Duration must be between 1 and 336 hours (up to 14 days)")
        rows = db.table("fixtures").select("*").eq("id", match_id).limit(1).execute().data
        if not rows:
            raise LookupError("Match not found")
        m = rows[0]
        if m["status"] in RESOLVED:
            raise ValueError("Completed or resolved matches cannot be postponed")
        t = get_tournament(m["tournament_id"])
        if not t:
            raise LookupError("Tournament not found")
        if t.get("format") == F_UEFA or m.get("stage") != LEAGUE:
            raise ValueError("Duration postponement is allowed for league competitions only")

        now_utc = datetime.now(timezone.utc)
        base_dt = max(datetime.combine(parse_d(m["scheduled_date"]), datetime.min.time(), tzinfo=timezone.utc), now_utc)
        target_dt = base_dt + timedelta(hours=duration_hours)
        new_day = target_dt.date()

        stamp = f"[POSTPONED_UNTIL={target_dt.isoformat()}]"
        clean_old = " | ".join(
            part for part in str(m.get("notes") or "").split(" | ")
            if part and not part.startswith("[POSTPONED_UNTIL=")
        ).strip()
        summary = f"Postponed +{duration_hours}h (until {target_dt.strftime('%Y-%m-%d %H:%M UTC')})"
        if reason and reason.strip():
            summary += f": {reason.strip()}"
        merged_notes = " | ".join(p for p in (clean_old, summary, stamp) if p)[:500]

        db.table("fixtures").update({
            "scheduled_date": str(new_day),
            "postponed_until": target_dt.isoformat(),
            "notes": merged_notes,
            "updated_at": now_utc.isoformat(),
        }).eq("id", match_id).execute()
        audit(admin, "match_postponed", {
            "match": match_id,
            "tournament": t["id"],
            "duration_hours": duration_hours,
            "scheduled_date": str(new_day),
            "postponed_until": target_dt.isoformat(),
            "reason": (reason or "").strip() or None,
        })
        changed(t["id"])
        return {
            "id": match_id,
            "scheduled_date": str(new_day),
            "duration_hours": duration_hours,
            "postponed_until": target_dt.isoformat(),
        }


def clean_stats(stats):
    out = {}
    for side in ("home", "away"):
        s = (stats or {}).get(side) or {}
        row = {}
        for k in ("shots", "shots_on_target", "red_cards", "strength", *KONAMI_FIELDS):
            if s.get(k) not in (None, ""):
                row[k] = int(s[k])
        if s.get("possession") not in (None, ""):
            row["possession"] = float(s["possession"])
        if "shots" in row and "shots_on_target" in row and row["shots_on_target"] > row["shots"]:
            raise ValueError("Shots on target cannot exceed total shots")
        if "passes" in row and "successful_passes" in row and row["successful_passes"] > row["passes"]:
            raise ValueError("Successful passes cannot exceed total passes")
        if "possession" in row and not 0 <= row["possession"] <= 100:
            raise ValueError("Possession must be 0-100")
        out[side] = row
    ph, pa = out["home"].get("possession"), out["away"].get("possession")
    if ph is not None and pa is not None and abs(ph + pa - 100) > 1:
        raise ValueError("Possession of both teams must add up to 100%")
    return out


def _konami_cols(stats: dict) -> dict:
    cols = {}
    for side in ("home", "away"):
        s = stats.get(side) or {}
        for f in KONAMI_FIELDS:
            cols[f"{side}_{f}"] = int(s.get(f) or 0)
    return cols


def validate_result_window(match: dict, is_editing_existing: bool, is_admin_override: bool = False):
    if is_admin_override:
        return
    today = timeutil.today()
    now_utc = datetime.now(timezone.utc)
    sched = parse_d(match["scheduled_date"])
    until_dt = _postponed_until_dt(match)

    if sched > today and not (until_dt and now_utc <= until_dt):
        raise ValueError("Cannot enter results for a future matchday that has not arrived yet")

    if until_dt:
        if now_utc > until_dt:
            raise ValueError("Postponement window has expired; result entry window closed")
        return

    day_diff = (today - sched).days
    if is_editing_existing:
        if day_diff > 2:
            raise ValueError("Results can only be edited for the current matchday and up to 2 previous matchdays")
    else:
        if day_diff > 1:
            raise ValueError("New or override results can only be entered for the current matchday and 1 matchday back")


def enter_result(match_id, body, admin):
    with LOCK:
        rows = db.table("fixtures").select("*").eq("id", match_id).limit(1).execute().data
        if not rows:
            raise LookupError("Match not found")
        m = rows[0]
        if m["status"] == "bye" or not (m["home_squad_id"] and m["away_squad_id"]):
            raise ValueError("This match has no two players")

        already_settled = m["status"] in ("completed", "admin_overridden", "auto_draw_midnight", "forfeit")
        is_admin = bool(admin)
        validate_result_window(m, is_editing_existing=already_settled, is_admin_override=is_admin)

        tournament_matches = all_matches(m["tournament_id"])
        ko = m["stage"] not in GROUPED
        if ko:
            later = [x for x in tournament_matches if x["stage"] not in GROUPED and fx.KO_ORDER[x["stage"]] > fx.KO_ORDER[m["stage"]]]
            if later:
                raise ValueError("The next stage has already been created; this result is locked")
        else:
            ko_played = [
                x for x in tournament_matches
                if x["stage"] not in GROUPED
                and (
                    x.get("status") in COUNTED
                    or x.get("home_score") is not None
                    or x.get("away_score") is not None
                )
            ]
            if ko_played:
                raise ValueError("Knockout matches already have results; unlock before editing group results")

        hs, as_ = int(body["home_score"]), int(body["away_score"])
        if hs < 0 or as_ < 0:
            raise ValueError("Scores cannot be negative")
        pick = body.get("winner_squad_id") or None
        if pick and pick not in (m["home_squad_id"], m["away_squad_id"]):
            raise ValueError("Winner must be one of the two players")
        by_score = m["home_squad_id"] if hs > as_ else m["away_squad_id"] if as_ > hs else None
        if ko and not (pick or by_score):
            raise ValueError("Knockout matches need a winner - choose who advances")
        winner = pick or by_score
        status = "admin_overridden" if (pick and pick != by_score) or m["status"] == "auto_draw_midnight" else "completed"

        stats = clean_stats(body.get("stats"))
        sq = {r["id"]: r for r in db.table("tournament_squads").select("*").in_("id", [m["home_squad_id"], m["away_squad_id"]]).execute().data}
        home, away = sq[m["home_squad_id"]], sq[m["away_squad_id"]]
        for side, s in (("home", home), ("away", away)):
            stats[side].setdefault("strength", s["collective_strength"])
            stats[side].setdefault("possession", 50.0)

        pre = None
        if m["ai_home_win_prob"] is None:
            pre = predictor.predict_many([(home, away)])[0]
        elif m["status"] != "scheduled":
            pre = {"home_win": float(m["ai_home_win_prob"]), "draw": float(m["ai_draw_prob"]), "away_win": float(m["ai_away_win_prob"])}

        an = predictor.analyse(home, away, hs, as_, stats, pre)
        upd = {
            "home_score": hs,
            "away_score": as_,
            "winner_squad_id": winner,
            "status": status,
            "decided_by": "admin",
            "notes": body.get("notes"),
            **_konami_cols(stats),
            **stats_to_cols(stats),
            "ai_home_dominance": an["home"],
            "ai_away_dominance": an["away"],
            "ai_verdict_summary": an["text"],
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        if m["ai_home_win_prob"] is None and pre:
            upd.update(ai_home_win_prob=pre["home_win"], ai_draw_prob=pre["draw"], ai_away_win_prob=pre["away_win"])

        db.table("fixtures").update(upd).eq("id", match_id).execute()
        predictor.refresh_user_stats([home["user_id"], away["user_id"]])
        audit(admin, "result_entered", {"match": match_id, "score": f"{hs}-{as_}", "winner": winner, "status": status})
        changed(m["tournament_id"])
        publish("result", {"tournament_id": m["tournament_id"], "match_id": match_id})
        advance(m["tournament_id"])


def settle_overdue():
    """Midnight rule:
- Past midnight with no result (outside active postponement): 0-0 draw with 50%/50% stats.
- If a knockout match is auto-resolved without a match played, higher collective_strength wins with 0 match stats."""
    from ..routers.public import settle_bets_and_predictions_for_match

    with LOCK:
        now_utc = datetime.now(timezone.utc)
        today_str = str(timeutil.today())
        rows = fetch_all(
            db.table("fixtures")
            .select("*")
            .in_("status", ["scheduled", "postponed"])
            .lt("scheduled_date", today_str)
        )
        rows = [m for m in rows if m["home_squad_id"] and m["away_squad_id"] and not _is_still_postponed(m, now_utc)]
        if not rows:
            return
        ids = list({r for m in rows for r in (m["home_squad_id"], m["away_squad_id"])})
        strength = {
            r["id"]: int(r["collective_strength"] or 0)
            for r in db.table("tournament_squads").select("id,collective_strength").in_("id", ids).execute().data
        }
        tids = set()
        zero_konami = {f"{side}_{f}": 0 for side in ("home", "away") for f in KONAMI_FIELDS}
        for m in rows:
            is_ko = m["stage"] not in GROUPED
            hs_str = strength.get(m["home_squad_id"], 0)
            as_str = strength.get(m["away_squad_id"], 0)
            winner_id = (m["away_squad_id"] if as_str > hs_str else m["home_squad_id"]) if is_ko else None
            upd = {
                "status": "auto_draw_midnight",
                "decided_by": "system_strength" if is_ko else "system",
                "home_score": 0,
                "away_score": 0,
                "home_shots": 0 if is_ko else None,
                "away_shots": 0 if is_ko else None,
                "home_shots_on_target": 0 if is_ko else None,
                "away_shots_on_target": 0 if is_ko else None,
                "home_possession": 50.0,
                "away_possession": 50.0,
                "home_red_cards": 0,
                "away_red_cards": 0,
                "home_strength_snapshot": hs_str,
                "away_strength_snapshot": as_str,
                "ai_home_dominance": 50.0,
                "ai_away_dominance": 50.0,
                "ai_verdict_summary": (
                    f"Auto-decided by higher collective strength ({hs_str} vs {as_str}) with 0 match stats."
                    if is_ko else "Settled past midnight as 0-0 draw with 50% / 50% split stats."
                ),
                **zero_konami,
                "updated_at": now_utc.isoformat(),
            }
            if is_ko:
                upd["winner_squad_id"] = winner_id
            db.table("fixtures").update(upd).eq("id", m["id"]).execute()
            settle_bets_and_predictions_for_match(m["id"], 0, 0, winner_id)
            tids.add(m["tournament_id"])
        for tid in tids:
            audit(None, "auto_draw_settlement", {"tournament": tid})
            changed(tid)
            advance(tid)


def withdraw(reg_id, new_status="removed", admin=None):
    with LOCK:
        reg = db.table("tournament_squads").select("*").eq("id", reg_id).limit(1).execute().data[0]
        db.table("tournament_squads").update({"status": new_status, "is_disqualified": new_status == "disqualified"}).eq("id", reg_id).execute()
        t = get_tournament(reg["tournament_id"])
        if t["status"] == "in_progress":
            for m in all_matches(t["id"]):
                if m["status"] not in ("scheduled", "postponed") or reg_id not in (m["home_squad_id"], m["away_squad_id"]):
                    continue
                opp = m["away_squad_id"] if m["home_squad_id"] == reg_id else m["home_squad_id"]
                if not opp:
                    continue
                home_wins = opp == m["home_squad_id"]
                db.table("fixtures").update({
                    "status": "forfeit",
                    "winner_squad_id": opp,
                    "home_score": 3 if home_wins else 0,
                    "away_score": 0 if home_wins else 3,
                }).eq("id", m["id"]).execute()
        changed(t["id"])
        advance(t["id"])


def replace(old_reg_id, new_reg_id, inherit_results=False):
    with LOCK:
        old = db.table("tournament_squads").select("*").eq("id", old_reg_id).limit(1).execute().data[0]
        db.table("tournament_squads").update({"group_name": old["group_name"]}).eq("id", new_reg_id).execute()
        for col in ("home_squad_id", "away_squad_id"):
            q = db.table("fixtures").update({col: new_reg_id}).eq(col, old_reg_id)
            if not inherit_results:
                q = q.in_("status", ["scheduled", "postponed"])
            q.execute()
        q = db.table("fixtures").update({"winner_squad_id": new_reg_id}).eq("winner_squad_id", old_reg_id)
        (q.in_("status", ["scheduled", "postponed"]) if not inherit_results else q.in_("status", list(RESOLVED))).execute()
        db.table("tournament_squads").update({"status": "replaced"}).eq("id", old_reg_id).execute()
        changed(old["tournament_id"])


def tick():
    with LOCK:
        now = datetime.now(timezone.utc)
        for t in db.table("tournaments").select("*").eq("status", "registration_open").execute().data:
            if now >= parse_dt(t["reg_opens_at"]) and (now >= parse_dt(t["reg_closes_at"]) or reg_count(t["id"]) >= t["max_players"]):
                start_tournament(t)
        settle_overdue()
        for t in db.table("tournaments").select("id").eq("status", "in_progress").execute().data:
            advance(t["id"])