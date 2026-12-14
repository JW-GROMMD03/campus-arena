from datetime import date as dt_date, datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from .. import cache
from ..db import db, fetch_all
from ..deps import current_user, optional_user
from ..mapping import api_match, api_reg, api_tournament
from ..services import fixtures as fx
from ..services import predictor
from ..services import tournaments as svc
from ..ws import publish

router = APIRouter(prefix="/api", tags=["public"])
REG_COLS = (
    "id,tournament_id,user_id,squad_name,whatsapp_username,collective_strength,"
    "group_name,status,uses_smart_assist,popularity_score"
)
DONE = ["completed", "admin_overridden", "auto_draw_midnight", "forfeit"]

PICK_POPULARITY_BOOST = 5
WIN_BONUS_POPULARITY = 10
PICK_PATTERN = "^(home|draw|away|gg)$"


def _calc_pass_accuracy(side_stats: dict | None) -> float | None:
    if not isinstance(side_stats, dict):
        return None
    passes = side_stats.get("passes")
    succ = side_stats.get("successful_passes")
    if passes is None or succ is None:
        return None
    try:
        p_val = float(passes)
        s_val = float(succ)
    except (TypeError, ValueError):
        return None
    if p_val <= 0:
        return None
    return round((s_val / p_val) * 100.0, 1)


def _with_pass_accuracy(match_obj: dict) -> dict:
    stats = match_obj.get("stats")
    if isinstance(stats, dict):
        for side in ("home", "away"):
            if isinstance(stats.get(side), dict):
                acc = _calc_pass_accuracy(stats[side])
                stats[side]["pass_accuracy"] = acc
                stats[side]["pass_accuracy_pct"] = acc
    return match_obj


def present(ts):
    """Raw tournament rows -> API shape with live squad counts."""
    if not ts:
        return ts
    regs = fetch_all(
        db.table("tournament_squads")
        .select("tournament_id")
        .eq("status", "active")
        .in_("tournament_id", [t["id"] for t in ts])
    )
    counts = {}
    for r in regs:
        counts[r["tournament_id"]] = counts.get(r["tournament_id"], 0) + 1
    out = []
    for t in ts:
        n = counts.get(t["id"], 0)
        out.append({**api_tournament(t), "registered": n, "registration_open": svc.is_open(t, n)})
    return out


def enrich(ms):
    """Raw fixture rows -> API shape with both squads attached."""
    ids = list({r for m in ms for r in (m["home_squad_id"], m["away_squad_id"]) if r})
    regs = {}
    for i in range(0, len(ids), 150):
        for r in db.table("tournament_squads").select(REG_COLS).in_("id", ids[i:i + 150]).execute().data:
            regs[r["id"]] = api_reg(r)
    out = []
    for m in ms:
        o = api_match(m)
        o["home"], o["away"] = regs.get(m["home_squad_id"]), regs.get(m["away_squad_id"])
        o["stage_label"] = fx.STAGE_LABEL.get(m["stage"], m["stage"])
        out.append(_with_pass_accuracy(o))
    return out


def _bump_popularity(squad_id: str | None, delta: int):
    if not squad_id or not delta:
        return
    rows = db.table("tournament_squads").select("id,popularity_score").eq("id", squad_id).limit(1).execute().data
    if not rows:
        return
    cur = int(rows[0].get("popularity_score") or 0)
    db.table("tournament_squads").update({"popularity_score": max(0, cur + int(delta))}).eq("id", squad_id).execute()


def _form_map_for_tournament(tid: str, matches: list[dict]) -> dict[str, list[str]]:
    tbl = svc.standings(tid, matches=matches)
    out: dict[str, list[str]] = {}
    for rows in tbl.values():
        for r in rows:
            out[r["reg_id"]] = (r.get("form") or [])[-5:]
    return out


def _attach_forms(matches: list[dict], forms_by_tid: dict[str, dict[str, list[str]]]):
    for m in matches:
        fmap = forms_by_tid.get(m.get("tournament_id") or "", {})
        if m.get("home"):
            m["home"]["form"] = fmap.get(m.get("home_squad_id"), [])
        if m.get("away"):
            m["away"]["form"] = fmap.get(m.get("away_squad_id"), [])


def _prediction_summary(fixture_id: str, user_id: str | None = None) -> dict:
    preds = (
        db.table("squad_predictions")
        .select("user_id,pick,supported_squad_id,won,settled")
        .eq("fixture_id", fixture_id)
        .execute()
        .data
        or []
    )
    total = len(preds)
    home_c = sum(1 for p in preds if p.get("pick") == "home")
    draw_c = sum(1 for p in preds if p.get("pick") == "draw")
    away_c = sum(1 for p in preds if p.get("pick") == "away")
    gg_c = sum(1 for p in preds if p.get("pick") == "gg")
    my_row = next((p for p in preds if user_id and p.get("user_id") == user_id), None)
    return {
        "fixture_id": fixture_id,
        "free_entry": True,
        "money_staked": 0,
        "total_picks": total,
        "home_picks": home_c,
        "draw_picks": draw_c,
        "away_picks": away_c,
        "gg_picks": gg_c,
        "home_pct": round((home_c / total) * 100, 1) if total else 0.0,
        "draw_pct": round((draw_c / total) * 100, 1) if total else 0.0,
        "away_pct": round((away_c / total) * 100, 1) if total else 0.0,
        "gg_pct": round((gg_c / total) * 100, 1) if total else 0.0,
        "my_pick": my_row.get("pick") if my_row else None,
        "my_settled": bool(my_row.get("settled")) if my_row else False,
        "my_won": my_row.get("won") if my_row else None,
        "popularity_per_pick": PICK_POPULARITY_BOOST,
        "win_bonus_popularity": WIN_BONUS_POPULARITY,
    }


def _pick_is_correct(pick: str | None, home_score: int, away_score: int, outcome: str) -> bool:
    if pick == "gg":
        return (home_score or 0) > 0 and (away_score or 0) > 0
    return pick == outcome


def _evaluate_leg(leg_pick: str | None, fx_row: dict) -> bool | None:
    if fx_row.get("status") not in DONE:
        return None
    hs = int(fx_row.get("home_score") or 0)
    as_ = int(fx_row.get("away_score") or 0)
    wid = fx_row.get("winner_squad_id")
    if wid:
        outcome = (
            "home" if wid == fx_row.get("home_squad_id")
            else ("away" if wid == fx_row.get("away_squad_id") else "draw")
        )
    elif hs > as_:
        outcome = "home"
    elif as_ > hs:
        outcome = "away"
    else:
        outcome = "draw"
    return _pick_is_correct(leg_pick, hs, as_, outcome)


def settle_predictions_for_match(fixture_id: str, home_score: int, away_score: int, winner_squad_id: str | None = None):
    rows = db.table("fixtures").select("*").eq("id", fixture_id).limit(1).execute().data
    if not rows:
        return
    fx_row = rows[0]
    if winner_squad_id:
        outcome = (
            "home" if winner_squad_id == fx_row.get("home_squad_id")
            else ("away" if winner_squad_id == fx_row.get("away_squad_id") else "draw")
        )
    elif home_score > away_score:
        outcome = "home"
    elif away_score > home_score:
        outcome = "away"
    else:
        outcome = "draw"

    preds = db.table("squad_predictions").select("*").eq("fixture_id", fixture_id).execute().data or []
    for p in preds:
        won = _pick_is_correct(p.get("pick"), home_score, away_score, outcome)
        if won and p.get("supported_squad_id") and not p.get("settled"):
            _bump_popularity(p["supported_squad_id"], WIN_BONUS_POPULARITY)
        db.table("squad_predictions").update({
            "settled": True,
            "won": won,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", p["id"]).execute()


def settle_bets_and_predictions_for_match(
    fixture_id: str,
    home_score: int,
    away_score: int,
    winner_squad_id: str | None = None,
):
    settle_predictions_for_match(fixture_id, home_score, away_score, winner_squad_id)
    fx_rows = db.table("fixtures").select("*").eq("id", fixture_id).limit(1).execute().data or []
    if not fx_rows:
        return
    fx_row = fx_rows[0]
    legs = db.table("user_bet_legs").select("*").eq("fixture_id", fixture_id).execute().data or []
    if not legs:
        return
    now_iso = datetime.now(timezone.utc).isoformat()
    affected_bet_ids = set()

    for leg in legs:
        ok = _evaluate_leg(leg.get("pick"), fx_row)
        if ok is None:
            continue
        db.table("user_bet_legs").update({
            "status": "won" if ok else "lost",
            "settled_at": now_iso,
        }).eq("id", leg["id"]).execute()
        affected_bet_ids.add(leg["bet_id"])

    for bid in affected_bet_ids:
        all_legs = db.table("user_bet_legs").select("status").eq("bet_id", bid).execute().data or []
        statuses = [x.get("status") for x in all_legs]
        if not statuses:
            continue
        if any(s == "lost" for s in statuses):
            db.table("user_bets").update({"status": "lost", "settled_at": now_iso}).eq("id", bid).execute()
        elif all(s == "won" for s in statuses):
            db.table("user_bets").update({"status": "won", "settled_at": now_iso}).eq("id", bid).execute()
        else:
            db.table("user_bets").update({"status": "pending", "settled_at": None}).eq("id", bid).execute()


@router.get("/public/stats")
def stats():
    def build():
        def c(table, col=None, vals=None):
            q = db.table(table).select("id", count="exact")
            if col:
                q = q.in_(col, vals)
            return q.limit(1).execute().count or 0
        return {
            "players": c("profiles", "status", ["active"]),
            "matches": c("fixtures", "status", ["completed", "admin_overridden"]),
            "tournaments": c("tournaments"),
            "live": c("tournaments", "status", ["in_progress"]),
        }
    return cache.remember("stats", 30, build, tags=("tournaments", "matches"))


@router.get("/tournaments")
def list_tournaments(status: str | None = None):
    def build():
        ts = present(db.table("tournaments").select("*").order("created_at", desc=True).execute().data)
        return [t for t in ts if not status or t["status"] in status.split(",")]
    return cache.remember(f"tl:{status}", 5, build, tags=("tournaments", "regs"))


@router.get("/tournaments/{tid}")
def tournament(tid: str, u=Depends(optional_user)):
    t = cache.remember(
        f"t:{tid}",
        5,
        lambda: (lambda r: present([r])[0] if r else None)(svc.get_tournament(tid)),
        tags=("tournaments", "regs"),
    )
    if not t:
        raise HTTPException(404, "Tournament not found")
    t["my_registration"], t["eligibility_error"] = None, None
    if u:
        r = db.table("tournament_squads").select("*").eq("tournament_id", tid).eq("user_id", u["id"]).execute().data
        t["my_registration"] = api_reg(r[0]) if r else None
        t["eligibility_error"] = svc.eligible(svc.get_tournament(tid), u)
    return t


@router.get("/tournaments/{tid}/participants")
def participants(tid: str):
    def build():
        rows = (
            db.table("tournament_squads")
            .select(REG_COLS)
            .eq("tournament_id", tid)
            .neq("status", "replaced")
            .order("joined_at")
            .execute()
            .data
            or []
        )
        return [api_reg(r) for r in rows]
    return cache.remember(f"pp:{tid}", 10, build, tags=("regs",))


@router.get("/tournaments/{tid}/popularity")
def tournament_popularity(tid: str):
    def build():
        rows = (
            db.table("tournament_squads")
            .select(REG_COLS)
            .eq("tournament_id", tid)
            .neq("status", "replaced")
            .order("popularity_score", desc=True)
            .execute()
            .data
            or []
        )
        return [api_reg(r) for r in rows]
    return cache.remember(f"pop:{tid}", 5, build, tags=("regs", "matches"))


@router.get("/tournaments/{tid}/popularity-ranking")
def popularity_ranking(tid: str):
    squads = (
        db.table("tournament_squads")
        .select(REG_COLS)
        .eq("tournament_id", tid)
        .neq("status", "replaced")
        .execute()
        .data
        or []
    )
    total_pop = sum(max(0, int(s.get("popularity_score") or 0)) for s in squads)
    ranked = sorted(
        [api_reg(s) for s in squads],
        key=lambda r: (-(r.get("popularity_score") or 0), -(r.get("collective_strength") or 0)),
    )
    for idx, r in enumerate(ranked, 1):
        score = max(0, int(r.get("popularity_score") or 0))
        r["rank"] = idx
        r["popularity_pct"] = round((score / total_pop) * 100, 1) if total_pop > 0 else 0.0
    return {"tournament_id": tid, "total_popularity": total_pop, "rankings": ranked}


@router.get("/tournaments/{tid}/matches")
def tournament_matches(tid: str):
    def build():
        all_ms = svc.all_matches(tid)
        ms = enrich(all_ms)
        _attach_forms(ms, {tid: _form_map_for_tournament(tid, all_ms)})
        return ms
    return cache.remember(f"tm:{tid}", 5, build, tags=("matches", "regs"))


@router.get("/tournaments/{tid}/standings")
def tournament_standings(tid: str):
    return cache.remember(f"st:{tid}", 5, lambda: svc.standings(tid), tags=("matches", "regs"))


@router.get("/tournaments/{tid}/predictions")
def tournament_predictions(tid: str):
    def build():
        ms = [m for m in enrich(svc.all_matches(tid)) if m["status"] in ("scheduled", "postponed") and m["home"] and m["away"]][:200]
        full = {r["id"]: r for r in db.table("tournament_squads").select("*").eq("tournament_id", tid).execute().data}
        preds = predictor.predict_many([(full[m["home_squad_id"]], full[m["away_squad_id"]]) for m in ms])
        return {m["id"]: p for m, p in zip(ms, preds)}
    return cache.remember(f"pr:{tid}", 120, build, tags=("matches",))


class RegisterBody(BaseModel):
    whatsapp_username: str = Field(min_length=2, max_length=60)
    squad_name: str = Field(min_length=2, max_length=60)
    collective_strength: int = Field(ge=1000, le=3500)
    uses_smart_assist: bool = False


@router.post("/tournaments/{tid}/register")
def register(tid: str, b: RegisterBody, u: dict = Depends(current_user)):
    with svc.LOCK:
        t = svc.get_tournament(tid)
        if not t:
            raise HTTPException(404, "Tournament not found")
        if not svc.is_open(t):
            raise HTTPException(409, "Registration is closed for this tournament")
        err = svc.eligible(t, u, b.uses_smart_assist)
        if err:
            raise HTTPException(403, err)
        if db.table("tournament_squads").select("id").eq("tournament_id", tid).eq("user_id", u["id"]).execute().data:
            raise HTTPException(409, "You are already registered in this tournament")
        if (
            db.table("tournament_squads")
            .select("id")
            .eq("tournament_id", tid)
            .eq("status", "active")
            .ilike("squad_name", b.squad_name.strip())
            .execute()
            .data
        ):
            raise HTTPException(409, "That squad name is already taken in this tournament")
        row = (
            db.table("tournament_squads")
            .insert({
                "tournament_id": tid,
                "user_id": u["id"],
                "whatsapp_username": b.whatsapp_username.strip(),
                "squad_name": b.squad_name.strip(),
                "collective_strength": b.collective_strength,
                "uses_smart_assist": b.uses_smart_assist,
                "popularity_score": 0,
                "payment_status": "pending" if t["entry_type"] == "paid" else "free",
            })
            .execute()
            .data[0]
        )
        svc.changed(tid, "registrations_changed")
        publish("users_changed", {}, admin_only=True)
        if svc.reg_count(tid) >= t["max_players"]:
            svc.start_tournament(t)
        return api_reg(row)


@router.delete("/tournaments/{tid}/register")
def withdraw_registration(tid: str, u: dict = Depends(current_user)):
    t = svc.get_tournament(tid)
    if not t or t["status"] != "registration_open":
        raise HTTPException(409, "You can only withdraw before the tournament starts")
    db.table("tournament_squads").delete().eq("tournament_id", tid).eq("user_id", u["id"]).execute()
    svc.changed(tid, "registrations_changed")
    return {"ok": True}


# ---------------------------------------------------------------- the signed-in player
@router.get("/me/fixtures")
def my_fixtures(u: dict = Depends(current_user)):
    def build():
        ids = [r["id"] for r in db.table("tournament_squads").select("id").eq("user_id", u["id"]).execute().data]
        if not ids:
            return []
        ms = {}
        for col in ("home_squad_id", "away_squad_id"):
            for m in db.table("fixtures").select("*").in_(col, ids).order("scheduled_date").execute().data:
                ms[m["id"]] = m
        out = enrich(sorted(ms.values(), key=lambda m: (m["scheduled_date"], m["slot_in_day"] or 1)))
        names = (
            {
                t["id"]: {"id": t["id"], "name": t["title"], "fee_type": t["entry_type"]}
                for t in db.table("tournaments")
                .select("id,title,entry_type")
                .in_("id", list({m["tournament_id"] for m in out}))
                .execute()
                .data
            }
            if out
            else {}
        )
        for m in out:
            m["tournament"] = names.get(m["tournament_id"])
            m["mine"] = "home" if m["home_squad_id"] in ids else "away"
        return out
    return cache.remember(f"mf:{u['id']}", 5, build, tags=("matches", "regs"))


@router.get("/me/history")
def my_history(u: dict = Depends(current_user)):
    def build():
        regs = db.table("tournament_squads").select("*").eq("user_id", u["id"]).order("joined_at", desc=True).execute().data
        out = []
        for r in regs:
            t = svc.get_tournament(r["tournament_id"])
            if not t:
                continue
            tbl = svc.standings(t["id"])
            row = next((x for rows in tbl.values() for x in rows if x["reg_id"] == r["id"]), None)
            ms = [m for m in svc.all_matches(t["id"]) if r["id"] in (m["home_squad_id"], m["away_squad_id"])]
            final = next((m for m in ms if m["stage"] == "FINAL" and m["status"] in svc.RESOLVED), None)
            third = next((m for m in ms if m["stage"] == "THIRD_PLACE" and m["status"] in svc.RESOLVED), None)
            placing = (
                "Champion" if final and final["winner_squad_id"] == r["id"]
                else "Runner-up" if final
                else "Third place" if third and third["winner_squad_id"] == r["id"]
                else None
            )
            ko = [m for m in ms if m["stage"] not in svc.GROUPED]
            out.append({
                "tournament": api_tournament(t),
                "registration": api_reg(r),
                "row": row,
                "placing": placing,
                "played": sum(1 for m in ms if m["status"] in svc.COUNTED),
                "total": len(ms),
                "reached": fx.STAGE_LABEL.get(max(ko, key=lambda m: fx.KO_ORDER[m["stage"]])["stage"]) if ko else None,
            })
        return out
    return cache.remember(f"mh:{u['id']}", 10, build, tags=("matches", "regs", "tournaments"))


@router.get("/me/predictions/daily")
def my_daily_predictions(date: str | None = None, u: dict = Depends(current_user)):
    target_day = str(dt_date.fromisoformat(date)) if date else str(dt_date.today())
    user_preds = (
        db.table("squad_predictions")
        .select("*")
        .eq("user_id", u["id"])
        .order("created_at")
        .execute()
        .data
        or []
    )
    if not user_preds:
        return {"date": target_day, "summary": {"total": 0, "right": 0, "wrong": 0, "pending": 0}, "items": []}

    fids = list({p["fixture_id"] for p in user_preds if p.get("fixture_id")})
    fx_rows = db.table("fixtures").select("*").in_("id", fids).eq("scheduled_date", target_day).execute().data or []
    fx_by_id = {r["id"]: r for r in enrich(fx_rows)}
    day_preds = [p for p in user_preds if p["fixture_id"] in fx_by_id]

    tids = list({fx_by_id[p["fixture_id"]]["tournament_id"] for p in day_preds})
    t_names = {}
    if tids:
        for t in db.table("tournaments").select("id,title").in_("id", tids).execute().data or []:
            t_names[t["id"]] = t["title"]

    items = []
    right_c = 0
    wrong_c = 0
    pending_c = 0
    for p in day_preds:
        m = fx_by_id[p["fixture_id"]]
        is_done = m["status"] in DONE or bool(p.get("settled"))
        won = p.get("won")
        if is_done and won is not None:
            if won:
                right_c += 1
            else:
                wrong_c += 1
            verdict = "right" if won else "wrong"
        else:
            pending_c += 1
            verdict = "pending"

        items.append({
            "id": p["id"],
            "fixture_id": p["fixture_id"],
            "pick": p.get("pick"),
            "settled": is_done,
            "won": won,
            "verdict": verdict,
            "match": m,
            "tournament_name": t_names.get(m["tournament_id"], ""),
        })

    return {
        "date": target_day,
        "summary": {
            "total": len(items),
            "right": right_c,
            "wrong": wrong_c,
            "pending": pending_c,
        },
        "items": items,
    }


# ---------------------------------------------------------------- betting slips & history
class BetLegInput(BaseModel):
    fixture_id: str
    pick: str = Field(pattern=PICK_PATTERN)


class CreateBetBody(BaseModel):
    tournament_id: str
    match_day: int = Field(ge=1)
    legs: list[BetLegInput] = Field(min_length=1, max_length=30)


@router.get("/betting/matchday")
def betting_matchday(
    tournament_id: str,
    match_day: int | None = None,
    u=Depends(optional_user),
):
    all_ms = svc.all_matches(tournament_id)
    ms = [m for m in enrich(all_ms) if m.get("home") and m.get("away")]
    _attach_forms(ms, {tournament_id: _form_map_for_tournament(tournament_id, all_ms)})
    days = sorted({int(m.get("match_day") or 1) for m in ms})
    if not days:
        return {"tournament_id": tournament_id, "match_days": [], "selected_match_day": None, "matches": []}
    active_day = int(match_day) if match_day in days else next(
        (d for d in days if any(int(m.get("match_day") or 1) == d and m.get("status") in ("scheduled", "postponed") for m in ms)),
        days[-1],
    )
    day_matches = [m for m in ms if int(m.get("match_day") or 1) == active_day]
    for m in day_matches:
        m["fan_predictions"] = _prediction_summary(m["id"], u["id"] if u else None)
    return {
        "tournament_id": tournament_id,
        "match_days": days,
        "selected_match_day": active_day,
        "matches": day_matches,
    }


@router.post("/betting/slips")
def create_bet_slip(b: CreateBetBody, u: dict = Depends(current_user)):
    with svc.LOCK:
        t = svc.get_tournament(b.tournament_id)
        if not t:
            raise HTTPException(404, "Tournament not found")

        seen_fids = set()
        for leg in b.legs:
            if leg.fixture_id in seen_fids:
                raise HTTPException(409, "Duplicate match in the same bet slip")
            seen_fids.add(leg.fixture_id)

        rows = db.table("fixtures").select("*").in_("id", list(seen_fids)).execute().data or []
        fx_map = {r["id"]: r for r in rows}
        for leg in b.legs:
            fx_row = fx_map.get(leg.fixture_id)
            if not fx_row or fx_row.get("tournament_id") != b.tournament_id:
                raise HTTPException(404, f"Fixture {leg.fixture_id} not found in tournament")
            if int(fx_row.get("match_day") or 1) != b.match_day:
                raise HTTPException(409, "All matches in a slip must belong to the selected matchday")
            if fx_row.get("status") not in ("scheduled", "postponed"):
                raise HTTPException(409, "One or more selected matches are already settled or closed")

        bet_code = svc.generate_bet_code()
        now_iso = datetime.now(timezone.utc).isoformat()
        bet_row = db.table("user_bets").insert({
            "bet_code": bet_code,
            "user_id": u["id"],
            "tournament_id": b.tournament_id,
            "match_day": b.match_day,
            "bet_date": str(dt_date.today()),
            "status": "pending",
            "created_at": now_iso,
        }).execute().data[0]

        for leg in b.legs:
            fx_row = fx_map[leg.fixture_id]
            pick = leg.pick.lower()
            sup_id = fx_row["home_squad_id"] if pick == "home" else (fx_row["away_squad_id"] if pick == "away" else None)
            if sup_id:
                _bump_popularity(sup_id, PICK_POPULARITY_BOOST)
            db.table("user_bet_legs").insert({
                "bet_id": bet_row["id"],
                "fixture_id": leg.fixture_id,
                "pick": pick,
                "supported_squad_id": sup_id,
                "status": "pending",
            }).execute()

        svc.changed(b.tournament_id, "registrations_changed")
        return {"bet": bet_row, "legs_count": len(b.legs)}


@router.get("/betting/slips")
def list_bet_slips(
    bucket: str = Query("current", pattern="^(current|history)$"),
    outcome: str = Query("all", pattern="^(all|won|lost)$"),
    date: str | None = None,
    u: dict = Depends(current_user),
):
    q = db.table("user_bets").select("*").eq("user_id", u["id"]).order("created_at", desc=True)
    if date:
        q = q.eq("bet_date", str(dt_date.fromisoformat(date)))
    bets = q.execute().data or []
    if not bets:
        return []

    bet_ids = [x["id"] for x in bets]
    legs = db.table("user_bet_legs").select("*").in_("bet_id", bet_ids).execute().data or []
    fids = list({x["fixture_id"] for x in legs if x.get("fixture_id")})
    fx_enriched = {}
    if fids:
        fx_rows = db.table("fixtures").select("*").in_("id", fids).execute().data or []
        fx_enriched = {m["id"]: m for m in enrich(fx_rows)}

    legs_by_bet: dict[str, list[dict]] = {bid: [] for bid in bet_ids}
    for leg in legs:
        m = fx_enriched.get(leg["fixture_id"])
        legs_by_bet[leg["bet_id"]].append({**leg, "match": m})

    out = []
    for bet in bets:
        st = bet.get("status") or "pending"
        if bucket == "current" and st != "pending":
            continue
        if bucket == "history":
            if st == "pending":
                continue
            if outcome == "won" and st != "won":
                continue
            if outcome == "lost" and st != "lost":
                continue
        out.append({**bet, "legs": legs_by_bet.get(bet["id"], [])})
    return out


# ---------------------------------------------------------------- results search (everyone)
@router.get("/results")
def results(q: str = "", tournament_id: str | None = None, page: int = Query(1, ge=1), size: int = Query(20, le=50)):
    key = f"rs:{q.lower()}:{tournament_id}:{page}:{size}"

    def build():
        query = db.table("fixtures").select("*", count="exact").in_("status", DONE)
        if tournament_id:
            query = query.eq("tournament_id", tournament_id)
        if q.strip():
            term = q.strip().replace(",", " ").replace("%", "")
            rq = db.table("tournament_squads").select("id").or_(
                f"squad_name.ilike.%{term}%,whatsapp_username.ilike.%{term}%"
            )
            if tournament_id:
                rq = rq.eq("tournament_id", tournament_id)
            ids = [r["id"] for r in rq.limit(300).execute().data]
            if not ids:
                return {"items": [], "total": 0}
            lst = ",".join(ids)
            query = query.or_(f"home_squad_id.in.({lst}),away_squad_id.in.({lst})")
        res = (
            query.order("scheduled_date", desc=True)
            .order("slot_in_day", desc=True)
            .range((page - 1) * size, page * size - 1)
            .execute()
        )
        items = enrich(res.data)
        tids = list({m["tournament_id"] for m in items if m.get("tournament_id")})
        forms_by_tid = {tid: _form_map_for_tournament(tid, svc.all_matches(tid)) for tid in tids}
        _attach_forms(items, forms_by_tid)
        return {"items": items, "total": res.count or 0}
    return cache.remember(key, 15, build, tags=("matches",))


@router.get("/predictions/panel")
def predictions_panel(
    date: str | None = None,
    tournament_id: str | None = None,
    u=Depends(optional_user),
):
    target_day = str(dt_date.fromisoformat(date)) if date else str(dt_date.today())
    q = db.table("fixtures").select("*").eq("scheduled_date", target_day).order("slot_in_day")
    if tournament_id:
        q = q.eq("tournament_id", tournament_id)
    raw_matches = [m for m in (q.execute().data or []) if m.get("home_squad_id") and m.get("away_squad_id")]
    enriched = enrich(raw_matches)

    tids = list({m["tournament_id"] for m in enriched})
    t_names = {}
    forms_by_tid: dict[str, dict[str, list[str]]] = {}
    full_squads: dict[str, dict] = {}

    if tids:
        for t in db.table("tournaments").select("id,title,entry_type,format").in_("id", tids).execute().data or []:
            t_names[t["id"]] = {"id": t["id"], "name": t["title"], "fee_type": t["entry_type"], "format": t["format"]}
        for r in db.table("tournament_squads").select("*").in_("tournament_id", tids).execute().data or []:
            full_squads[r["id"]] = r
        for tid in tids:
            forms_by_tid[tid] = _form_map_for_tournament(tid, svc.all_matches(tid))

    pred_candidates = [
        m for m in enriched
        if m["status"] in ("scheduled", "postponed")
        and m["home_squad_id"] in full_squads
        and m["away_squad_id"] in full_squads
    ]
    odds_map: dict[str, dict] = {}
    if pred_candidates:
        computed = predictor.predict_many(
            [(full_squads[m["home_squad_id"]], full_squads[m["away_squad_id"]]) for m in pred_candidates]
        )
        for m, pr in zip(pred_candidates, computed):
            odds_map[m["id"]] = pr

    user_id = u["id"] if u else None
    _attach_forms(enriched, forms_by_tid)
    for m in enriched:
        tid = m["tournament_id"]
        m["tournament"] = t_names.get(tid)
        if m["id"] in odds_map:
            m["prediction"] = odds_map[m["id"]]
        elif m.get("ai_home_win_prob") is not None:
            m["prediction"] = {
                "home_win": float(m["ai_home_win_prob"]),
                "draw": float(m["ai_draw_prob"]),
                "away_win": float(m["ai_away_win_prob"]),
            }
        m["fan_predictions"] = _prediction_summary(m["id"], user_id)

    return {"date": target_day, "matches": enriched}


@router.get("/matches/{mid}")
def match_detail(mid: str, u=Depends(optional_user)):
    rows = db.table("fixtures").select("*").eq("id", mid).limit(1).execute().data
    if not rows:
        raise HTTPException(404, "Match not found")
    m = enrich(rows)[0]
    tid = m["tournament_id"]
    _attach_forms([m], {tid: _form_map_for_tournament(tid, svc.all_matches(tid))})
    t = svc.get_tournament(tid)
    m["tournament"] = {"id": t["id"], "name": t["title"], "fee_type": t["entry_type"]}
    if m["home"] and m["away"] and m["status"] in ("scheduled", "postponed"):
        full = {
            r["id"]: r
            for r in db.table("tournament_squads")
            .select("*")
            .in_("id", [m["home_squad_id"], m["away_squad_id"]])
            .execute()
            .data
        }
        m["prediction"] = predictor.predict_many([(full[m["home_squad_id"]], full[m["away_squad_id"]])])[0]
    elif m["ai_home_win_prob"] is not None:
        m["prediction"] = {
            "home_win": float(m["ai_home_win_prob"]),
            "draw": float(m["ai_draw_prob"]),
            "away_win": float(m["ai_away_win_prob"]),
            "exp_home_goals": "-",
            "exp_away_goals": "-",
            "confidence": "recorded",
            "factors": [m.get("ai_verdict_summary") or "Pre-match odds"],
        }
    m["fan_predictions"] = _prediction_summary(mid, u["id"] if u else None)
    return m


class FreePredictionBody(BaseModel):
    pick: str = Field(pattern=PICK_PATTERN)


@router.get("/matches/{mid}/predictions")
def get_match_predictions(mid: str, u=Depends(optional_user)):
    rows = db.table("fixtures").select("id").eq("id", mid).limit(1).execute().data
    if not rows:
        raise HTTPException(404, "Match not found")
    return _prediction_summary(mid, u["id"] if u else None)


@router.post("/matches/{mid}/predictions")
def submit_free_prediction(mid: str, b: FreePredictionBody, u: dict = Depends(current_user)):
    with svc.LOCK:
        rows = db.table("fixtures").select("*").eq("id", mid).limit(1).execute().data
        if not rows:
            raise HTTPException(404, "Match not found")
        fx_row = rows[0]
        if fx_row.get("status") not in ("scheduled", "postponed"):
            raise HTTPException(409, "Predictions are closed for finished or bye matches")
        if not fx_row.get("home_squad_id") or not fx_row.get("away_squad_id"):
            raise HTTPException(409, "Both squads must be assigned before predicting")

        pick = b.pick.lower()
        supported_squad_id = (
            fx_row["home_squad_id"] if pick == "home"
            else fx_row["away_squad_id"] if pick == "away"
            else None
        )
        now_iso = datetime.now(timezone.utc).isoformat()
        existing = (
            db.table("squad_predictions")
            .select("*")
            .eq("fixture_id", mid)
            .eq("user_id", u["id"])
            .limit(1)
            .execute()
            .data
        )
        if existing:
            prev = existing[0]
            if prev.get("settled"):
                raise HTTPException(409, "Prediction for this match has already been settled")
            if prev.get("pick") != pick:
                if prev.get("supported_squad_id"):
                    _bump_popularity(prev["supported_squad_id"], -int(prev.get("popularity_awarded") or PICK_POPULARITY_BOOST))
                if supported_squad_id:
                    _bump_popularity(supported_squad_id, PICK_POPULARITY_BOOST)
                db.table("squad_predictions").update({
                    "pick": pick,
                    "supported_squad_id": supported_squad_id,
                    "popularity_awarded": PICK_POPULARITY_BOOST if supported_squad_id else 0,
                    "updated_at": now_iso,
                }).eq("id", prev["id"]).execute()
        else:
            if supported_squad_id:
                _bump_popularity(supported_squad_id, PICK_POPULARITY_BOOST)
            db.table("squad_predictions").insert({
                "fixture_id": mid,
                "tournament_id": fx_row["tournament_id"],
                "user_id": u["id"],
                "pick": pick,
                "supported_squad_id": supported_squad_id,
                "popularity_awarded": PICK_POPULARITY_BOOST if supported_squad_id else 0,
                "settled": False,
                "created_at": now_iso,
                "updated_at": now_iso,
            }).execute()

        svc.changed(fx_row["tournament_id"], "registrations_changed")
        publish("matches_changed", {"tournament_id": fx_row["tournament_id"], "fixture_id": mid})
        return _prediction_summary(mid, u["id"])