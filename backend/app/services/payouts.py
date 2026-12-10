from ..db import db


def compute_pool_breakdown(
    entry_type: str,
    entry_fee: float,
    squad_count: int,
    system_fee_pct: float = 10.0,
    p1_pct: float = 50.0,
    p2_pct: float = 30.0,
    p3_pct: float = 20.0,
):
    if entry_type != "paid" or float(entry_fee or 0) <= 0 or int(squad_count or 0) <= 0:
        return {
            "gross_pool": 0.0,
            "system_retained": 0.0,
            "distributable_pool": 0.0,
            "first_place": 0.0,
            "second_place": 0.0,
            "third_place": 0.0,
        }

    gross = round(float(entry_fee) * int(squad_count), 2)
    sys_rate = max(0.0, min(100.0, float(system_fee_pct if system_fee_pct is not None else 10.0))) / 100.0
    system_retained = round(gross * sys_rate, 2)
    distributable = round(max(0.0, gross - system_retained), 2)

    raw_shares = [max(0.0, float(p1_pct)), max(0.0, float(p2_pct)), max(0.0, float(p3_pct))]
    total_share = sum(raw_shares) or 100.0
    norm = [x / total_share for x in raw_shares]

    first_amt = round(distributable * norm[0], 2)
    second_amt = round(distributable * norm[1], 2)
    third_amt = round(max(0.0, distributable - first_amt - second_amt), 2)

    return {
        "gross_pool": gross,
        "system_retained": system_retained,
        "distributable_pool": distributable,
        "first_place": first_amt,
        "second_place": second_amt,
        "third_place": third_amt,
    }


def record_tournament_payouts(tournament: dict, ranked_squads: list[dict], paid_squad_count: int):
    """Persist 1st/2nd/3rd winner receipts when a paid tournament completes."""
    if tournament.get("entry_type") != "paid" or float(tournament.get("entry_fee") or 0) <= 0:
        return []

    existing = (
        db.table("tournament_payouts")
        .select("*")
        .eq("tournament_id", tournament["id"])
        .order("placement")
        .execute()
        .data
    )
    if existing:
        return existing

    breakdown = compute_pool_breakdown(
        entry_type=tournament.get("entry_type", "paid"),
        entry_fee=float(tournament.get("entry_fee") or 0),
        squad_count=paid_squad_count,
        system_fee_pct=float(tournament.get("system_fee_pct") if tournament.get("system_fee_pct") is not None else 10.0),
        p1_pct=float(tournament.get("prize_first_pct") if tournament.get("prize_first_pct") is not None else 50.0),
        p2_pct=float(tournament.get("prize_second_pct") if tournament.get("prize_second_pct") is not None else 30.0),
        p3_pct=float(tournament.get("prize_third_pct") if tournament.get("prize_third_pct") is not None else 20.0),
    )
    amounts = [breakdown["first_place"], breakdown["second_place"], breakdown["third_place"]]

    user_ids = [r["user_id"] for r in ranked_squads[:3] if r.get("user_id")]
    profiles_map = {}
    if user_ids:
        for p in db.table("profiles").select("id,full_name,email").in_("id", user_ids).execute().data:
            profiles_map[p["id"]] = p

    rows_to_insert = []
    for idx, sq in enumerate(ranked_squads[:3]):
        prof = profiles_map.get(sq.get("user_id"), {})
        rows_to_insert.append(
            {
                "tournament_id": tournament["id"],
                "tournament_title": tournament.get("title") or tournament.get("name") or "Tournament",
                "tournament_format": tournament.get("format") or "league_double_leg",
                "squad_id": sq.get("id"),
                "user_id": sq.get("user_id"),
                "recipient_name": prof.get("full_name") or sq.get("squad_name") or f"Winner #{idx + 1}",
                "recipient_email": prof.get("email"),
                "squad_name": sq.get("squad_name") or f"Squad #{idx + 1}",
                "placement": idx + 1,
                "gross_pool": breakdown["gross_pool"],
                "system_retained": breakdown["system_retained"],
                "distributable_pool": breakdown["distributable_pool"],
                "awarded_amount": amounts[idx],
                "payout_status": "recorded",
            }
        )

    if rows_to_insert:
        return db.table("tournament_payouts").insert(rows_to_insert).execute().data
    return []