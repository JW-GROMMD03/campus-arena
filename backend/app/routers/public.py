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
REG_COLS = "id,tournament_id,user_id,squad_name,whatsapp_username,collective_strength,group_name,status,uses_smart_assist"
DONE = ["completed", "admin_overridden", "auto_draw_midnight", "forfeit"]


def present(ts):
    """Raw tournament rows -> API shape with live squad counts."""
    if not ts:
        return ts
    regs = fetch_all(db.table("tournament_squads").select("tournament_id").eq("status", "active")
                     .in_("tournament_id", [t["id"] for t in ts]))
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
            regs[r["id"]] = r
    out = []
    for m in ms:
        o = api_match(m)
        o["home"], o["away"] = regs.get(m["home_squad_id"]), regs.get(m["away_squad_id"])
        o["stage_label"] = fx.STAGE_LABEL.get(m["stage"], m["stage"])
        out.append(o)
    return out


@router.get("/public/stats")
def stats():
    def build():
        def c(table, col=None, vals=None):
            q = db.table(table).select("id", count="exact")
            if col:
                q = q.in_(col, vals)
            return q.limit(1).execute().count or 0
        return {"players": c("profiles", "status", ["active"]), "matches": c("fixtures", "status", ["completed", "admin_overridden"]),
                "tournaments": c("tournaments"), "live": c("tournaments", "status", ["in_progress"])}
    return cache.remember("stats", 30, build, tags=("tournaments", "matches"))


@router.get("/tournaments")
def list_tournaments(status: str | None = None):
    def build():
        ts = present(db.table("tournaments").select("*").order("created_at", desc=True).execute().data)
        return [t for t in ts if not status or t["status"] in status.split(",")]
    return cache.remember(f"tl:{status}", 5, build, tags=("tournaments", "regs"))


@router.get("/tournaments/{tid}")
def tournament(tid: str, u=Depends(optional_user)):
    t = cache.remember(f"t:{tid}", 5, lambda: (lambda r: present([r])[0] if r else None)(svc.get_tournament(tid)),
                       tags=("tournaments", "regs"))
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
    return cache.remember(f"pp:{tid}", 10, lambda: db.table("tournament_squads").select(REG_COLS)
                          .eq("tournament_id", tid).neq("status", "replaced").order("joined_at").execute().data, tags=("regs",))


@router.get("/tournaments/{tid}/matches")
def tournament_matches(tid: str):
    return cache.remember(f"tm:{tid}", 5, lambda: enrich(svc.all_matches(tid)), tags=("matches", "regs"))


@router.get("/tournaments/{tid}/standings")
def tournament_standings(tid: str):
    return cache.remember(f"st:{tid}", 5, lambda: svc.standings(tid), tags=("matches", "regs"))


@router.get("/tournaments/{tid}/predictions")
def tournament_predictions(tid: str):
    """Win/draw/loss odds for every unplayed fixture with both players known."""
    def build():
        ms = [m for m in enrich(svc.all_matches(tid)) if m["status"] == "scheduled" and m["home"] and m["away"]][:200]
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
        if db.table("tournament_squads").select("id").eq("tournament_id", tid).eq("status", "active").ilike("squad_name", b.squad_name.strip()).execute().data:
            raise HTTPException(409, "That squad name is already taken in this tournament")
        row = db.table("tournament_squads").insert({
            "tournament_id": tid, "user_id": u["id"], "whatsapp_username": b.whatsapp_username.strip(),
            "squad_name": b.squad_name.strip(), "collective_strength": b.collective_strength,
            "uses_smart_assist": b.uses_smart_assist,
            "payment_status": "pending" if t["entry_type"] == "paid" else "free"}).execute().data[0]
        svc.changed(tid, "registrations_changed")
        publish("users_changed", {}, admin_only=True)
        if svc.reg_count(tid) >= t["max_players"]:
            svc.start_tournament(t)  # full -> registration stops immediately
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
        names = {t["id"]: {"id": t["id"], "name": t["title"], "fee_type": t["entry_type"]} for t in
                 db.table("tournaments").select("id,title,entry_type").in_("id", list({m["tournament_id"] for m in out})).execute().data} if out else {}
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
            placing = ("Champion" if final and final["winner_squad_id"] == r["id"] else "Runner-up" if final else
                       "Third place" if third and third["winner_squad_id"] == r["id"] else None)
            ko = [m for m in ms if m["stage"] not in svc.GROUPED]
            out.append({"tournament": api_tournament(t), "registration": api_reg(r), "row": row, "placing": placing,
                        "played": sum(1 for m in ms if m["status"] in svc.COUNTED), "total": len(ms),
                        "reached": fx.STAGE_LABEL.get(max(ko, key=lambda m: fx.KO_ORDER[m["stage"]])["stage"]) if ko else None})
        return out
    return cache.remember(f"mh:{u['id']}", 10, build, tags=("matches", "regs", "tournaments"))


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
            rq = db.table("tournament_squads").select("id").or_(f"squad_name.ilike.%{term}%,whatsapp_username.ilike.%{term}%")
            if tournament_id:
                rq = rq.eq("tournament_id", tournament_id)
            ids = [r["id"] for r in rq.limit(300).execute().data]
            if not ids:
                return {"items": [], "total": 0}
            lst = ",".join(ids)
            query = query.or_(f"home_squad_id.in.({lst}),away_squad_id.in.({lst})")
        res = query.order("scheduled_date", desc=True).order("slot_in_day", desc=True).range((page - 1) * size, page * size - 1).execute()
        return {"items": enrich(res.data), "total": res.count or 0}
    return cache.remember(key, 15, build, tags=("matches",))


@router.get("/matches/{mid}")
def match_detail(mid: str):
    rows = db.table("fixtures").select("*").eq("id", mid).limit(1).execute().data
    if not rows:
        raise HTTPException(404, "Match not found")
    m = enrich(rows)[0]
    t = svc.get_tournament(m["tournament_id"])
    m["tournament"] = {"id": t["id"], "name": t["title"], "fee_type": t["entry_type"]}
    if m["home"] and m["away"] and m["status"] == "scheduled":
        full = {r["id"]: r for r in db.table("tournament_squads").select("*").in_("id", [m["home_squad_id"], m["away_squad_id"]]).execute().data}
        m["prediction"] = predictor.predict_many([(full[m["home_squad_id"]], full[m["away_squad_id"]])])[0]
    elif m["ai_home_win_prob"] is not None:
        m["prediction"] = {"home_win": float(m["ai_home_win_prob"]), "draw": float(m["ai_draw_prob"]), "away_win": float(m["ai_away_win_prob"]),
                           "exp_home_goals": "-", "exp_away_goals": "-", "confidence": "recorded", "factors": [m.get("ai_verdict_summary") or "Pre-match odds"]}
    return m