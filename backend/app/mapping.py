from datetime import datetime, timezone

FORMAT_API = {"league_double_leg": "league", "uefa_knockout": "groups_knockout"}
FORMAT_DB = {v: k for k, v in FORMAT_API.items()}
ASSIST_API = {"smart_assist_only": "yes", "non_smart_assist": "no", "both": "any"}
ASSIST_DB = {v: k for k, v in ASSIST_API.items()}
T_STATUS_API = {
    "registration_open": "registration",
    "registration_closed": "ongoing",
    "in_progress": "ongoing",
    "completed": "completed",
    "cancelled": "cancelled",
}
M_STATUS_API = {
    "completed": "played",
    "admin_overridden": "played",
    "auto_draw_midnight": "auto_draw",
    "postponed": "postponed",
}
STAGE_API = {"LEAGUE": "league", "GROUP": "group", "THIRD_PLACE": "third", "FINAL": "final"}
STAT_FIELDS = ("shots", "shots_on_target", "possession", "red_cards", "strength_snapshot")

STRENGTH_BRACKETS = {
    "any": {"label": "Any strength (1,000 - 3,500)", "min": 1000, "max": 3500},
    "3000_3100": {"label": "3,000 - 3,100", "min": 3000, "max": 3100},
    "3100_3150": {"label": "3,100 - 3,150", "min": 3100, "max": 3150},
    "3150_3199": {"label": "3,150 - 3,199", "min": 3150, "max": 3199},
    "3180_plus": {"label": "3,180 and above", "min": 3180, "max": 3500},
    "3200_plus": {"label": "3,200 and above", "min": 3200, "max": 3500},
    "3220_plus": {"label": "3,220 and above", "min": 3220, "max": 3500},
}


def _dt(v):
    d = datetime.fromisoformat(str(v).replace("Z", "+00:00"))
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def api_tournament(t):
    status = T_STATUS_API.get(t["status"], t["status"])
    if t["status"] == "registration_open" and datetime.now(timezone.utc) < _dt(t["reg_opens_at"]):
        status = "upcoming"
    unis = [u for u in (t.get("allowed_universities") or []) if u.upper() != "ALL"]
    bracket = t.get("strength_bracket") or "any"
    b_info = STRENGTH_BRACKETS.get(bracket, STRENGTH_BRACKETS["any"])
    return {
        **t,
        "name": t["title"],
        "fee_type": t["entry_type"],
        "universities": unis,
        "smart_assist_filter": ASSIST_API.get(t["assist_rule"], "any"),
        "strength_bracket": bracket,
        "strength_bracket_label": b_info["label"],
        "system_fee_pct": float(t.get("system_fee_pct") if t.get("system_fee_pct") is not None else 10.0),
        "prize_first_pct": float(t.get("prize_first_pct") if t.get("prize_first_pct") is not None else 50.0),
        "prize_second_pct": float(t.get("prize_second_pct") if t.get("prize_second_pct") is not None else 30.0),
        "prize_third_pct": float(t.get("prize_third_pct") if t.get("prize_third_pct") is not None else 20.0),
        "registration_opens_at": t["reg_opens_at"],
        "registration_closes_at": t["reg_closes_at"],
        "format": FORMAT_API.get(t["format"], t["format"]),
        "status": status,
    }


def api_reg(r):
    return {
        **r,
        "popularity_score": int(r.get("popularity_score") or 0),
        "created_at": r.get("joined_at"),
    }


def api_profile(p):
    return {**p, "phone": p.get("phone_number")}


def _pass_accuracy_pct(passes_val, succ_val):
    if passes_val is None or succ_val is None:
        return None
    try:
        p = float(passes_val)
        s = float(succ_val)
    except (TypeError, ValueError):
        return None
    if p <= 0:
        return None
    return round((s / p) * 100.0, 1)


def cols_to_stats(m):
    out = {}
    for side in ("home", "away"):
        s = {
            k.replace("_snapshot", ""): float(m[f"{side}_{k}"]) if k == "possession" and m.get(f"{side}_{k}") is not None else m.get(f"{side}_{k}")
            for k in STAT_FIELDS
            if m.get(f"{side}_{k}") is not None
        }
        if m.get(f"{side}_passes") is not None:
            s["passes"] = int(m[f"{side}_passes"])
        if m.get(f"{side}_successful_passes") is not None:
            s["successful_passes"] = int(m[f"{side}_successful_passes"])
        acc = _pass_accuracy_pct(m.get(f"{side}_passes"), m.get(f"{side}_successful_passes"))
        if acc is not None:
            s["pass_accuracy"] = acc
        out[side] = s
    return out if any(out.values()) else {}


def stats_to_cols(stats):
    cols = {}
    for side in ("home", "away"):
        s = (stats or {}).get(side) or {}
        for k in STAT_FIELDS:
            cols[f"{side}_{k}"] = s.get(k.replace("_snapshot", ""))
    return cols


def api_match(m):
    st = m["status"]
    ko = m["stage"] not in ("LEAGUE", "GROUP")
    by = {
        "auto_draw_midnight": "system_strength" if ko else "system",
        "forfeit": "forfeit",
        "bye": "bye",
        "completed": "admin",
        "admin_overridden": "admin",
    }.get(st)
    return {
        **m,
        "home_reg_id": m["home_squad_id"],
        "away_reg_id": m["away_squad_id"],
        "winner_reg_id": m["winner_squad_id"],
        "slot": m["slot_in_day"],
        "round_no": m["match_day"],
        "stage": STAGE_API.get(m["stage"], m["stage"]),
        "status": M_STATUS_API.get(st, st),
        "postponed_until": m.get("postponed_until"),
        "postponement_reason": m.get("postponement_reason"),
        "postponed_count": int(m.get("postponed_count") or 0),
        "decided_by": by,
        "stats": cols_to_stats(m),
    }