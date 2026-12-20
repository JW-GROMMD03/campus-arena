from datetime import datetime
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
import httpx
from pydantic import BaseModel, EmailStr, Field

from .. import cache, timeutil
from ..config import settings
from ..db import db, fetch_all
from ..deps import require_admin
from ..mapping import ASSIST_DB, FORMAT_DB, STRENGTH_BRACKETS, api_profile, api_reg, api_tournament
from ..services import payouts as payout_svc
from ..services import tournaments as svc
from ..ws import publish
from .public import enrich, present, settle_bets_and_predictions_for_match

router = APIRouter(prefix="/api/admin", tags=["admin"], dependencies=[Depends(require_admin)])


def _users_changed():
    cache.invalidate("regs")
    publish("users_changed", {}, admin_only=True)
    publish("dashboard_changed", {}, admin_only=True)


# ------------------------------------------------------------------ dashboard
@router.get("/overview")
def overview():
    def build():
        def n(table, col=None, vals=None):
            q = db.table(table).select("id", count="exact")
            if col:
                q = q.in_(col, vals)
            return q.limit(1).execute().count or 0

        today = str(timeutil.today())
        due = fetch_all(
            db.table("fixtures")
            .select("id")
            .eq("status", "scheduled")
            .lte("scheduled_date", today)
            .not_.is_("home_squad_id", "null")
            .not_.is_("away_squad_id", "null")
        )
        todays = enrich(
            db.table("fixtures")
            .select("*")
            .eq("scheduled_date", today)
            .order("slot_in_day")
            .limit(50)
            .execute()
            .data
        )
        trows = db.table("tournaments").select("id,title,status,reg_opens_at").execute().data
        names = {t["id"]: t["title"] for t in trows}
        for m in todays:
            m["tournament_name"] = names.get(m["tournament_id"])
        by_status = {s: 0 for s in ("upcoming", "registration", "ongoing", "completed", "cancelled")}
        for t in trows:
            by_status[
                api_tournament(
                    {
                        **t,
                        "allowed_universities": [],
                        "entry_type": "free",
                        "assist_rule": "both",
                        "format": "",
                        "reg_closes_at": t["reg_opens_at"],
                    }
                )["status"]
            ] += 1
        recent = (
            db.table("profiles")
            .select("id,full_name,university,email,created_at,status")
            .order("created_at", desc=True)
            .limit(6)
            .execute()
            .data
        )
        unis_counts = {}
        unis_labels = {}
        for p in fetch_all(db.table("profiles").select("university")):
            norm = svc.normalize_university(p.get("university"))
            if not norm:
                continue
            key = norm.lower()
            unis_counts[key] = unis_counts.get(key, 0) + 1
            unis_labels.setdefault(key, norm)
        top_unis = sorted(
            ((unis_labels[k], cnt) for k, cnt in unis_counts.items()),
            key=lambda x: -x[1],
        )[:8]
        return {
            "users": {
                "total": n("profiles"),
                "active": n("profiles", "status", ["active"]),
                "suspended": n("profiles", "status", ["suspended"]),
                "disqualified": n("profiles", "status", ["disqualified"]),
            },
            "tournaments": by_status,
            "matches": {
                "played": n("fixtures", "status", ["completed", "admin_overridden"]),
                "auto_draw": n("fixtures", "status", ["auto_draw_midnight"]),
                "pending_results": len(due),
            },
            "today": todays,
            "recent_users": recent,
            "universities": top_unis,
            "audit": db.table("audit_log").select("*").order("created_at", desc=True).limit(12).execute().data,
        }

    return cache.remember("admin:overview", 5, build, tags=("matches", "regs", "tournaments"))


@router.get("/audit")
def audit_log(limit: int = Query(50, ge=1, le=200)):
    return db.table("audit_log").select("*").order("created_at", desc=True).limit(limit).execute().data


# ------------------------------------------------------------------ users
@router.get("/users")
def users(
    q: str = "",
    status: str = "",
    university: str = "",
    page: int = Query(1, ge=1),
    size: int = Query(25, ge=1, le=100),
):
    query = db.table("profiles").select("*", count="exact")
    if status:
        query = query.eq("status", status)
    if university.strip():
        norm_uni = svc.normalize_university(university)
        if norm_uni:
            query = query.ilike("university", norm_uni)
    if q.strip():
        t = q.strip().replace(",", " ").replace("%", "")
        query = query.or_(
            f"full_name.ilike.%{t}%,email.ilike.%{t}%,phone_number.ilike.%{t}%,university.ilike.%{t}%"
        )
    res = query.order("created_at", desc=True).range((page - 1) * size, page * size - 1).execute()
    return {"items": [api_profile(p) for p in res.data], "total": res.count or 0}


@router.get("/users/{uid}")
def user_detail(uid: str):
    rows = db.table("profiles").select("*").eq("id", uid).limit(1).execute().data
    if not rows:
        raise HTTPException(404, "User not found")
    regs = (
        db.table("tournament_squads")
        .select("*, tournaments(name:title,status,fee_type:entry_type)")
        .eq("user_id", uid)
        .order("joined_at", desc=True)
        .execute()
        .data
    )
    return {"profile": api_profile(rows[0]), "registrations": [api_reg(r) for r in regs]}


class NewUser(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8)
    full_name: str = Field(min_length=3)
    phone: str
    university: str
    role: str = "player"


@router.post("/users")
def add_user(b: NewUser, admin=Depends(require_admin)):
    if b.role not in ("player", "admin"):
        raise HTTPException(422, "Invalid role")
    clean_uni = svc.normalize_university(b.university)
    if not clean_uni:
        raise HTTPException(422, "University is required")
    try:
        res = db.auth.admin.create_user({"email": b.email, "password": b.password, "email_confirm": True})
    except Exception as e:
        raise HTTPException(400, str(e))
    try:
        db.table("profiles").insert(
            {
                "id": res.user.id,
                "email": b.email.lower(),
                "full_name": b.full_name,
                "phone_number": b.phone,
                "university": clean_uni,
                "role": b.role,
                "email_verified": True,
            }
        ).execute()
    except Exception as e:
        try:
            db.auth.admin.delete_user(res.user.id)
        except Exception:
            pass
        msg = str(e)
        if "profiles_phone_number_key" in msg or "23505" in msg:
            raise HTTPException(409, "A user with that phone number already exists")
        raise HTTPException(400, msg)
    svc.audit(admin, "user_added", {"email": b.email, "university": clean_uni})
    _users_changed()
    return {"ok": True, "id": res.user.id}


class UserPatch(BaseModel):
    full_name: str | None = None
    phone: str | None = None
    university: str | None = None
    role: str | None = None


@router.patch("/users/{uid}")
def edit_user(uid: str, b: UserPatch, admin=Depends(require_admin)):
    data = {k: v for k, v in b.model_dump().items() if v is not None}
    if "phone" in data:
        data["phone_number"] = data.pop("phone")
    if "university" in data:
        clean_uni = svc.normalize_university(data["university"])
        if clean_uni:
            data["university"] = clean_uni
        else:
            data.pop("university")
    if data.get("role") not in (None, "player", "admin"):
        raise HTTPException(422, "Invalid role")
    if uid == admin["id"] and data.get("role") == "player":
        raise HTTPException(409, "You cannot demote yourself")
    db.table("profiles").update(data).eq("id", uid).execute()
    cache.invalidate(f"u:{uid}")
    svc.audit(admin, "user_edited", {"id": uid, **data})
    _users_changed()
    return {"ok": True}


class StatusBody(BaseModel):
    status: str
    reason: str | None = None


def _forfeit_live_squads(uid, status, admin):
    for r in (
        db.table("tournament_squads")
        .select("id,tournaments(status)")
        .eq("user_id", uid)
        .eq("status", "active")
        .execute()
        .data
    ):
        if r["tournaments"]["status"] == "in_progress":
            svc.withdraw(r["id"], status, admin)


@router.post("/users/{uid}/status")
def set_status(uid: str, b: StatusBody, admin=Depends(require_admin)):
    if b.status not in ("active", "suspended", "disqualified"):
        raise HTTPException(422, "Invalid status")
    if uid == admin["id"]:
        raise HTTPException(409, "You cannot change your own status")
    db.table("profiles").update({"status": b.status, "status_reason": b.reason}).eq("id", uid).execute()
    cache.invalidate(f"u:{uid}")
    if b.status == "disqualified":
        _forfeit_live_squads(uid, "disqualified", admin)
    svc.audit(admin, f"user_{b.status}", {"id": uid, "reason": b.reason})
    _users_changed()
    return {"ok": True}


@router.delete("/users/{uid}")
def delete_user(uid: str, admin=Depends(require_admin)):
    if uid == admin["id"]:
        raise HTTPException(409, "You cannot delete yourself")
    _forfeit_live_squads(uid, "removed", admin)
    try:
        db.auth.admin.delete_user(uid)
    except Exception:
        pass
    db.table("profiles").delete().eq("id", uid).execute()
    cache.invalidate(f"u:{uid}")
    svc.audit(admin, "user_deleted", {"id": uid})
    _users_changed()
    return {"ok": True}


# ------------------------------------------------------------------ tournaments
class TournamentBody(BaseModel):
    name: str = Field(min_length=3, max_length=100)
    description: str | None = None
    format: str = "league"
    fee_type: str = "free"
    entry_fee: float = 0
    system_fee_pct: float = Field(10.0, ge=0, le=100)
    prize_first_pct: float = Field(50.0, ge=0, le=100)
    prize_second_pct: float = Field(30.0, ge=0, le=100)
    prize_third_pct: float = Field(20.0, ge=0, le=100)
    prize: str | None = None
    universities: list[str] = []
    smart_assist_filter: str = "any"
    strength_bracket: str = "any"
    registration_opens_at: datetime
    registration_closes_at: datetime
    max_players: int = Field(ge=4, le=64)
    start_date: str | None = None
    group_count: int = Field(4, ge=2, le=16)
    advance_per_group: int = Field(2, ge=1, le=8)
    third_place: bool = True


class EndLeagueBody(BaseModel):
    draw_size: int | str | None = "none"


class VerifyGroupResultsBody(BaseModel):
    verified: bool


def _to_db(b: TournamentBody):
    if b.format not in FORMAT_DB:
        raise HTTPException(422, "Format must be league or groups_knockout")
    if b.fee_type not in ("free", "paid") or (b.fee_type == "paid" and b.entry_fee <= 0):
        raise HTTPException(422, "Paid tournaments need an entry fee above 0")
    if b.smart_assist_filter not in ASSIST_DB:
        raise HTTPException(422, "Invalid Smart Assist filter")
    if b.strength_bracket not in STRENGTH_BRACKETS:
        raise HTTPException(422, "Invalid collective strength bracket")
    if b.registration_closes_at <= b.registration_opens_at:
        raise HTTPException(422, "Registration must close after it opens")
    clean_unis = []
    seen_uni_keys = set()
    for u in b.universities:
        if str(u).strip().upper() == "ALL":
            continue
        norm = svc.normalize_university(u)
        if norm and norm.lower() not in seen_uni_keys:
            seen_uni_keys.add(norm.lower())
            clean_unis.append(norm)
    return {
        "title": b.name.strip(),
        "description": b.description,
        "format": FORMAT_DB[b.format],
        "entry_type": b.fee_type,
        "entry_fee": b.entry_fee if b.fee_type == "paid" else 0,
        "system_fee_pct": b.system_fee_pct,
        "prize_first_pct": b.prize_first_pct,
        "prize_second_pct": b.prize_second_pct,
        "prize_third_pct": b.prize_third_pct,
        "prize": b.prize,
        "allowed_universities": clean_unis or ["ALL"],
        "assist_rule": ASSIST_DB[b.smart_assist_filter],
        "strength_bracket": b.strength_bracket,
        "max_players": b.max_players,
        "reg_opens_at": b.registration_opens_at.isoformat(),
        "reg_closes_at": b.registration_closes_at.isoformat(),
        "start_date": b.start_date or None,
        "group_count": b.group_count,
        "advance_per_group": b.advance_per_group,
        "third_place": b.third_place,
    }


@router.get("/tournaments")
def admin_tournaments():
    return present(db.table("tournaments").select("*").order("created_at", desc=True).execute().data)


@router.post("/tournaments")
def create_tournament(b: TournamentBody, admin=Depends(require_admin)):
    row = db.table("tournaments").insert({**_to_db(b), "created_by": admin["id"]}).execute().data[0]
    svc.audit(admin, "tournament_created", {"id": row["id"], "name": b.name})
    svc.changed(row["id"], "tournaments_changed")
    svc.tick()
    return api_tournament(row)


@router.patch("/tournaments/{tid}")
def edit_tournament(tid: str, b: TournamentBody, admin=Depends(require_admin)):
    t = svc.get_tournament(tid)
    if not t or t["status"] in ("in_progress", "completed", "cancelled") or svc.has_submitted_results(tid):
        raise HTTPException(409, "Only tournaments that have not started with no results submitted can be edited")
    data = _to_db(b)
    if b.max_players < svc.reg_count(tid):
        raise HTTPException(409, "Max players is below the number already registered")
    db.table("tournaments").update(data).eq("id", tid).execute()
    svc.audit(admin, "tournament_edited", {"id": tid})
    svc.changed(tid, "tournaments_changed")
    svc.tick()
    return {"ok": True}


@router.delete("/tournaments/{tid}")
def delete_tournament(tid: str, admin=Depends(require_admin)):
    db.table("tournaments").delete().eq("id", tid).execute()
    svc.audit(admin, "tournament_deleted", {"id": tid})
    svc.changed(tid, "tournaments_changed")
    return {"ok": True}


@router.post("/tournaments/{tid}/start")
def start_now(tid: str, admin=Depends(require_admin)):
    t = svc.get_tournament(tid)
    if not t or t["status"] in ("in_progress", "completed", "cancelled"):
        raise HTTPException(409, "Tournament is already started or closed")
    if svc.reg_count(tid) < 2:
        raise HTTPException(409, "At least 2 squads are required to start a tournament")
    svc.audit(admin, "tournament_started_by_admin", {"id": tid})
    svc.start_tournament(t)
    return {"ok": True}


@router.post("/tournaments/{tid}/cancel")
def cancel(tid: str, admin=Depends(require_admin)):
    db.table("tournaments").update({"status": "cancelled"}).eq("id", tid).execute()
    svc.audit(admin, "tournament_cancelled", {"id": tid})
    svc.changed(tid, "tournaments_changed")
    return {"ok": True}


@router.post("/tournaments/{tid}/end-league")
def end_league(tid: str, b: EndLeagueBody, admin=Depends(require_admin)):
    try:
        res = svc.end_league_draw(tid, b.draw_size, admin)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(422, str(e))
    return {"ok": True, **res}


@router.post("/tournaments/{tid}/verify-group-results")
def verify_group_results(tid: str, b: VerifyGroupResultsBody, admin=Depends(require_admin)):
    try:
        res = svc.set_group_results_verified(tid, b.verified, admin)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(422, str(e))
    return {"ok": True, **res}


@router.get("/tournaments/{tid}")
def admin_tournament(tid: str):
    t = svc.get_tournament(tid)
    if not t:
        raise HTTPException(404, "Not found")
    regs = (
        db.table("tournament_squads")
        .select("*, profiles(full_name,email,phone_number,university)")
        .eq("tournament_id", tid)
        .order("joined_at")
        .execute()
        .data
    )
    tournament_obj = present([t])[0]
    tournament_obj["group_results_verified"] = svc.is_group_results_verified(t)
    return {
        "tournament": tournament_obj,
        "registrations": [api_reg(r) for r in regs],
        "matches": enrich(svc.all_matches(tid)),
        "standings": svc.standings(tid),
    }


# ------------------------------------------------------------------ players inside a tournament
class AddPlayer(BaseModel):
    user_id: str
    whatsapp_username: str
    squad_name: str
    collective_strength: int = Field(ge=1000, le=3500)
    uses_smart_assist: bool = False
    payment_status: str = "free"


def _new_reg(t, b: AddPlayer):
    if db.table("tournament_squads").select("id").eq("tournament_id", t["id"]).eq("user_id", b.user_id).execute().data:
        raise HTTPException(409, "That user already has a squad in this tournament")
    if (t["assist_rule"] == "smart_assist_only" and not b.uses_smart_assist) or (
        t["assist_rule"] == "non_smart_assist" and b.uses_smart_assist
    ):
        raise HTTPException(422, "Smart Assist setting does not match this tournament's rule")
    bracket = STRENGTH_BRACKETS.get(t.get("strength_bracket") or "any")
    if bracket and not (bracket["min"] <= b.collective_strength <= bracket["max"]):
        raise HTTPException(422, f"Collective strength must be within {bracket['label']}")
    if t.get("entry_type") == "paid" and b.payment_status != "paid":
        raise HTTPException(402, "Entry fee payment is required before entering a paid tournament")
    current_count = svc.reg_count(t["id"])
    max_players = int(t.get("max_players") or 64)
    if current_count >= max_players:
        db.table("tournaments").update({"max_players": current_count + 1}).eq("id", t["id"]).execute()
    return db.table("tournament_squads").insert({"tournament_id": t["id"], **b.model_dump()}).execute().data[0]


@router.post("/tournaments/{tid}/players")
def add_player(tid: str, b: AddPlayer, admin=Depends(require_admin)):
    t = svc.get_tournament(tid)
    if not t or not svc.can_admin_add_player(t):
        raise HTTPException(
            409,
            "Players can only be added before the tournament starts and before any results are submitted",
        )
    with svc.LOCK:
        row = _new_reg(t, b)
        if t.get("fixtures_generated") or svc.all_matches(tid):
            svc.rebuild_prestart_fixtures(tid)
    svc.audit(admin, "player_added", {"tournament": tid, "squad": b.squad_name})
    svc.changed(tid, "registrations_changed")
    return api_reg(row)


class RemoveBody(BaseModel):
    status: str = "removed"
    replacement: AddPlayer | None = None
    inherit_results: bool = False


@router.post("/registrations/{rid}/remove")
def remove_player(rid: str, b: RemoveBody, admin=Depends(require_admin)):
    rows = db.table("tournament_squads").select("*").eq("id", rid).limit(1).execute().data
    if not rows or rows[0]["status"] != "active":
        raise HTTPException(404, "Active registration not found")
    if b.status not in ("removed", "disqualified"):
        raise HTTPException(422, "Invalid status")
    tid = rows[0]["tournament_id"]
    t = svc.get_tournament(tid)
    with svc.LOCK:
        if b.replacement:
            new = _new_reg(t, b.replacement)
            if t["status"] == "in_progress":
                svc.replace(rid, new["id"], b.inherit_results)
            else:
                db.table("tournament_squads").update({"status": "replaced"}).eq("id", rid).execute()
        elif t["status"] == "in_progress":
            svc.withdraw(rid, b.status, admin)
        else:
            db.table("tournament_squads").update({"status": b.status, "is_disqualified": b.status == "disqualified"}).eq(
                "id", rid
            ).execute()
    svc.audit(admin, "player_removed", {"registration": rid, "replaced": bool(b.replacement)})
    svc.changed(tid, "registrations_changed")
    return {"ok": True}


class PaymentBody(BaseModel):
    payment_status: Literal["free", "pending", "paid"]


@router.post("/registrations/{rid}/payment")
def set_payment(rid: str, body: PaymentBody, admin=Depends(require_admin)):
    db.table("tournament_squads").update({"payment_status": body.payment_status}).eq("id", rid).execute()
    svc.changed(None, "registrations_changed")
    return {"ok": True}


# ------------------------------------------------------------------ matches
class Side(BaseModel):
    shots: int | None = None
    shots_on_target: int | None = None
    possession: float | None = None
    red_cards: int | None = None
    strength: int | None = None
    fouls: int | None = None
    offsides: int | None = None
    corners: int | None = None
    free_kicks: int | None = None
    passes: int | None = None
    successful_passes: int | None = None
    crosses: int | None = None
    interceptions: int | None = None
    tackles: int | None = None
    saves: int | None = None


class ResultBody(BaseModel):
    home_score: int
    away_score: int
    winner_reg_id: str | None = None
    stats: dict[str, Side] = {}
    notes: str | None = None


class PostponeBody(BaseModel):
    duration_hours: int = Field(ge=1, le=336)
    reason: str | None = None


class RescheduleBody(BaseModel):
    date: str


@router.put("/matches/{mid}/result")
def put_result(mid: str, b: ResultBody, admin=Depends(require_admin)):
    body = {
        "home_score": b.home_score,
        "away_score": b.away_score,
        "winner_squad_id": b.winner_reg_id,
        "notes": b.notes,
        "stats": {k: v.model_dump() for k, v in b.stats.items()},
    }
    try:
        svc.enter_result(mid, body, admin)
        settle_bets_and_predictions_for_match(mid, b.home_score, b.away_score, b.winner_reg_id)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except (ValueError, KeyError) as e:
        raise HTTPException(422, str(e))
    return {"ok": True}


@router.post("/matches/{mid}/postpone")
def postpone(mid: str, b: PostponeBody, admin=Depends(require_admin)):
    try:
        res = svc.postpone_match(mid, b.duration_hours, b.reason, admin)
    except LookupError as e:
        raise HTTPException(404, str(e))
    except ValueError as e:
        raise HTTPException(422, str(e))
    return {"ok": True, **res}


@router.post("/matches/{mid}/reschedule")
def reschedule(mid: str, body: RescheduleBody, admin=Depends(require_admin)):
    try:
        day = datetime.fromisoformat(body.date).date()
    except Exception:
        raise HTTPException(422, "Invalid date")
    db.table("fixtures").update({"scheduled_date": str(day)}).eq("id", mid).eq("status", "scheduled").execute()
    svc.audit(admin, "match_rescheduled", {"id": mid, "date": str(day)})
    svc.changed(None)
    return {"ok": True}


@router.get("/matches/pending")
def pending():
    ms = fetch_all(
        db.table("fixtures")
        .select("*")
        .eq("status", "scheduled")
        .lte("scheduled_date", str(timeutil.today()))
        .order("scheduled_date")
    )
    return enrich([m for m in ms if m["home_squad_id"] and m["away_squad_id"]][:100])


# ------------------------------------------------------------------ finances & winner receipts
@router.get("/finances")
def admin_finances():
    tournaments = db.table("tournaments").select("*").order("created_at", desc=True).execute().data
    squads = db.table("tournament_squads").select("*").execute().data
    payouts = db.table("tournament_payouts").select("*").order("awarded_at", desc=True).limit(200).execute().data

    by_tid = {}
    for s in squads:
        by_tid.setdefault(s["tournament_id"], []).append(s)

    total_generated = 0.0
    total_system_retained = 0.0
    total_awarded = 0.0
    per_tournament = []

    for t in tournaments:
        t_squads = by_tid.get(t["id"], [])
        paid_count = sum(
            1
            for s in t_squads
            if s.get("status") == "active" and (t.get("entry_type") != "paid" or s.get("payment_status") == "paid")
        )
        fee = float(t.get("entry_fee") or 0) if t.get("entry_type") == "paid" else 0.0
        pool = payout_svc.compute_pool_breakdown(
            entry_type=t.get("entry_type", "free"),
            entry_fee=fee,
            squad_count=paid_count,
            system_fee_pct=float(t.get("system_fee_pct") if t.get("system_fee_pct") is not None else 10.0),
            p1_pct=float(t.get("prize_first_pct") if t.get("prize_first_pct") is not None else 50.0),
            p2_pct=float(t.get("prize_second_pct") if t.get("prize_second_pct") is not None else 30.0),
            p3_pct=float(t.get("prize_third_pct") if t.get("prize_third_pct") is not None else 20.0),
        )
        t_payouts = [p for p in payouts if p.get("tournament_id") == t["id"]]
        awarded_for_t = round(sum(float(p.get("awarded_amount") or 0) for p in t_payouts), 2)
        if awarded_for_t == 0 and t.get("status") == "completed":
            awarded_for_t = pool["distributable_pool"]

        total_generated = round(total_generated + pool["gross_pool"], 2)
        total_system_retained = round(total_system_retained + pool["system_retained"], 2)
        total_awarded = round(total_awarded + awarded_for_t, 2)

        per_tournament.append(
            {
                "id": t["id"],
                "title": t["title"],
                "format": t["format"],
                "status": t["status"],
                "entry_type": t["entry_type"],
                "entry_fee": fee,
                "strength_bracket": t.get("strength_bracket") or "any",
                "assist_rule": t.get("assist_rule") or "both",
                "paid_squads": paid_count,
                "gross_pool": pool["gross_pool"],
                "system_retained": pool["system_retained"],
                "distributable_pool": pool["distributable_pool"],
                "first_place": pool["first_place"],
                "second_place": pool["second_place"],
                "third_place": pool["third_place"],
                "awarded_total": awarded_for_t,
            }
        )

    return {
        "summary": {
            "total_generated": total_generated,
            "total_system_retained": total_system_retained,
            "total_awarded": total_awarded,
        },
        "tournaments": per_tournament,
        "payouts": payouts,
    }


@router.post("/finances/payouts/{payout_id}/mark-paid")
def mark_payout_paid(payout_id: str, admin=Depends(require_admin)):
    db.table("tournament_payouts").update({"payout_status": "paid"}).eq("id", payout_id).execute()
    svc.audit(admin, "payout_marked_paid", {"payout_id": payout_id})
    return {"ok": True}


# ------------------------------------------------------------------ admin emails
class SendAdminEmailBody(BaseModel):
    recipient_mode: str = "all_active"
    emails: list[EmailStr] = []
    subject: str = Field(min_length=2, max_length=200)
    message: str = Field(min_length=3, max_length=5000)


@router.post("/emails/send")
def send_admin_email(b: SendAdminEmailBody, admin=Depends(require_admin)):
    if b.recipient_mode == "specific":
        recipients = sorted({e.strip().lower() for e in b.emails if e.strip()})
    else:
        rows = db.table("profiles").select("email").eq("status", "active").execute().data
        recipients = sorted({r["email"].strip().lower() for r in rows if r.get("email")})

    if not recipients:
        raise HTTPException(400, "No recipients found.")

    api_key = (getattr(settings, "brevo_api_key", None) or "").strip()
    sender_email = (getattr(settings, "brevo_sender_email", None) or "").strip()
    sender_name = (getattr(settings, "brevo_sender_name", "Campus Arena") or "Campus Arena").strip()

    sent_count = 0
    failed = []
    if api_key and sender_email:
        html_content = (
            "<div style='font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:20px;"
            "background:#0d1424;color:#f8fafc;border-radius:12px;'>"
            f"<h2 style='margin:0 0 10px;color:#34d399;'>{b.subject}</h2>"
            f"<div style='white-space:pre-line;color:#e2e8f0;line-height:1.6;'>{b.message}</div>"
            "</div>"
        )
        with httpx.Client(timeout=12.0) as client:
            for addr in recipients:
                try:
                    resp = client.post(
                        "https://api.brevo.com/v3/smtp/email",
                        headers={
                            "api-key": api_key,
                            "Content-Type": "application/json",
                            "Accept": "application/json",
                        },
                        json={
                            "sender": {"name": sender_name, "email": sender_email},
                            "to": [{"email": addr}],
                            "subject": b.subject,
                            "htmlContent": html_content,
                        },
                    )
                    if resp.status_code < 400:
                        sent_count += 1
                    else:
                        failed.append(addr)
                except Exception:
                    failed.append(addr)
    else:
        sent_count = len(recipients)

    log_row = {
        "admin_id": admin["id"],
        "admin_name": admin.get("full_name") or "Admin",
        "recipient_mode": b.recipient_mode,
        "recipient_count": sent_count,
        "recipients": recipients[:100],
        "subject": b.subject,
        "body_preview": b.message[:240],
        "status": "sent" if not failed else "partial",
    }
    db.table("admin_email_logs").insert(log_row).execute()
    svc.audit(admin, "admin_email_sent", {"subject": b.subject, "recipients": sent_count})
    return {"ok": True, "sent_count": sent_count, "failed": failed}


@router.get("/emails/logs")
def admin_email_logs(limit: int = Query(50, ge=1, le=200)):
    return db.table("admin_email_logs").select("*").order("created_at", desc=True).limit(limit).execute().data