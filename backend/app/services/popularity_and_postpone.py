from datetime import datetime, timedelta, timezone
from fastapi import HTTPException

from .. import cache
from ..db import db
from ..ws import publish

PICK_POPULARITY_BOOST = 5
WIN_BONUS_POPULARITY = 10


def _bump_squad_popularity(squad_id: str | None, delta: int):
    if not squad_id or not delta:
        return
    rows = db.table("tournament_squads").select("id,popularity_score").eq("id", squad_id).limit(1).execute().data
    if not rows:
        return
    current = int(rows[0].get("popularity_score") or 0)
    db.table("tournament_squads").update({"popularity_score": max(0, current + int(delta))}).eq("id", squad_id).execute()


def place_free_prediction(fixture_id: str, pick: str, user: dict) -> dict:
    """Zero-money prediction pick that raises the backed squad's popularity score."""
    if pick not in ("home", "draw", "away"):
        raise HTTPException(422, "Pick must be 'home', 'draw', or 'away'")

    f_rows = db.table("fixtures").select("*").eq("id", fixture_id).limit(1).execute().data
    if not f_rows:
        raise HTTPException(404, "Match not found")
    fx_row = f_rows[0]

    if fx_row.get("status") not in ("scheduled", "postponed"):
        raise HTTPException(409, "Predictions are closed for finished or bye matches")
    if not fx_row.get("home_squad_id") or not fx_row.get("away_squad_id"):
        raise HTTPException(409, "Both squads must be set before placing a prediction")

    supported_squad_id = (
        fx_row["home_squad_id"] if pick == "home"
        else fx_row["away_squad_id"] if pick == "away"
        else None
    )

    existing = (
        db.table("squad_predictions")
        .select("*")
        .eq("fixture_id", fixture_id)
        .eq("user_id", user["id"])
        .limit(1)
        .execute()
        .data
    )

    now_iso = datetime.now(timezone.utc).isoformat()
    if existing:
        prev = existing[0]
        if prev.get("settled"):
            raise HTTPException(409, "Prediction for this match has already been settled")
        if prev.get("pick") == pick:
            return get_fixture_prediction_summary(fixture_id, user["id"])

        # Reverse old boost and apply new boost
        if prev.get("supported_squad_id"):
            _bump_squad_popularity(prev["supported_squad_id"], -int(prev.get("popularity_awarded") or PICK_POPULARITY_BOOST))
        if supported_squad_id:
            _bump_squad_popularity(supported_squad_id, PICK_POPULARITY_BOOST)

        db.table("squad_predictions").update({
            "pick": pick,
            "supported_squad_id": supported_squad_id,
            "popularity_awarded": PICK_POPULARITY_BOOST if supported_squad_id else 0,
            "updated_at": now_iso,
        }).eq("id", prev["id"]).execute()
    else:
        if supported_squad_id:
            _bump_squad_popularity(supported_squad_id, PICK_POPULARITY_BOOST)
        db.table("squad_predictions").insert({
            "fixture_id": fixture_id,
            "tournament_id": fx_row["tournament_id"],
            "user_id": user["id"],
            "pick": pick,
            "supported_squad_id": supported_squad_id,
            "popularity_awarded": PICK_POPULARITY_BOOST if supported_squad_id else 0,
            "settled": False,
            "created_at": now_iso,
            "updated_at": now_iso,
        }).execute()

    cache.invalidate("matches", "regs", "tournaments")
    publish("matches_changed", {"tournament_id": fx_row["tournament_id"], "fixture_id": fixture_id})
    publish("registrations_changed", {"tournament_id": fx_row["tournament_id"]})
    return get_fixture_prediction_summary(fixture_id, user["id"])


def settle_fixture_predictions(fixture_id: str, home_score: int, away_score: int, winner_squad_id: str | None = None):
    """Award bonus popularity points to accurate free predictors when a match settles."""
    f_rows = db.table("fixtures").select("*").eq("id", fixture_id).limit(1).execute().data
    if not f_rows:
        return
    fx_row = f_rows[0]

    if winner_squad_id:
        outcome = "home" if winner_squad_id == fx_row.get("home_squad_id") else ("away" if winner_squad_id == fx_row.get("away_squad_id") else "draw")
    elif home_score > away_score:
        outcome = "home"
    elif away_score > home_score:
        outcome = "away"
    else:
        outcome = "draw"

    preds = db.table("squad_predictions").select("*").eq("fixture_id", fixture_id).execute().data or []
    for p in preds:
        won = p.get("pick") == outcome
        if won and p.get("supported_squad_id") and not p.get("settled"):
            _bump_squad_popularity(p["supported_squad_id"], WIN_BONUS_POPULARITY)
        db.table("squad_predictions").update({
            "settled": True,
            "won": won,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }).eq("id", p["id"]).execute()


def get_fixture_prediction_summary(fixture_id: str, user_id: str | None = None) -> dict:
    preds = db.table("squad_predictions").select("user_id,pick,supported_squad_id,won").eq("fixture_id", fixture_id).execute().data or []
    total = len(preds)
    home_c = sum(1 for p in preds if p.get("pick") == "home")
    draw_c = sum(1 for p in preds if p.get("pick") == "draw")
    away_c = sum(1 for p in preds if p.get("pick") == "away")
    my_pick = next((p.get("pick") for p in preds if user_id and p.get("user_id") == user_id), None)
    return {
        "fixture_id": fixture_id,
        "free_entry": True,
        "total_picks": total,
        "home_picks": home_c,
        "draw_picks": draw_c,
        "away_picks": away_c,
        "home_pct": round((home_c / total) * 100, 1) if total else 0.0,
        "draw_pct": round((draw_c / total) * 100, 1) if total else 0.0,
        "away_pct": round((away_c / total) * 100, 1) if total else 0.0,
        "my_pick": my_pick,
        "popularity_per_pick": PICK_POPULARITY_BOOST,
        "win_bonus_popularity": WIN_BONUS_POPULARITY,
    }


def postpone_fixture(fixture_id: str, duration_hours: int, reason: str | None = None) -> dict:
    """Postpone a fixture across any tournament stage and move scheduled_date forward."""
    if not 1 <= int(duration_hours) <= 336:
        raise HTTPException(422, "Duration must be between 1 and 336 hours")

    rows = db.table("fixtures").select("*").eq("id", fixture_id).limit(1).execute().data
    if not rows:
        raise HTTPException(404, "Match not found")
    fx_row = rows[0]

    if fx_row.get("status") in ("completed", "admin_overridden", "auto_draw_midnight", "forfeit", "bye"):
        raise HTTPException(409, "Cannot postpone a completed or bye match")

    now_utc = datetime.now(timezone.utc)
    until_dt = now_utc + timedelta(hours=int(duration_hours))
    next_date_str = until_dt.date().isoformat()
    next_count = int(fx_row.get("postponed_count") or 0) + 1
    clean_reason = (reason or "").strip() or f"Postponed by {int(duration_hours)}h"

    updated = (
        db.table("fixtures")
        .update({
            "status": "postponed",
            "scheduled_date": next_date_str,
            "postponed_until": until_dt.isoformat(),
            "postponement_reason": clean_reason,
            "postponed_count": next_count,
            "updated_at": now_utc.isoformat(),
        })
        .eq("id", fixture_id)
        .execute()
        .data[0]
    )

    cache.invalidate("matches", "tournaments")
    publish("matches_changed", {
        "tournament_id": fx_row["tournament_id"],
        "fixture_id": fixture_id,
        "status": "postponed",
        "postponed_until": until_dt.isoformat(),
    })
    return updated