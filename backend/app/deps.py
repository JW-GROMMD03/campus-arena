from fastapi import Depends, Header, HTTPException

from . import cache
from .db import db


def auth_user(token: str) -> dict:
    """Validate a Supabase access token -> profile. Cached 60s (tag u:<id> for instant invalidation)."""
    hit = cache.get("tok:" + token)
    if hit is not cache._MISS:
        return hit
    try:
        res = db.auth.get_user(token)
    except Exception:
        raise HTTPException(401, "Session expired")
    if not res or not res.user:
        raise HTTPException(401, "Invalid session")
    rows = db.table("profiles").select("*").eq("id", res.user.id).limit(1).execute().data
    if not rows:
        raise HTTPException(401, "Profile not found")
    cache.put("tok:" + token, rows[0], 60, tags=(f"u:{rows[0]['id']}",))
    return rows[0]


def _bearer(authorization: str | None) -> str | None:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    return None


def current_user(authorization: str | None = Header(None)) -> dict:
    token = _bearer(authorization)
    if not token:
        raise HTTPException(401, "Please log in")
    u = auth_user(token)
    if u["status"] != "active":
        raise HTTPException(403, f"Your account is {u['status']}. Contact the organisers.")
    return u


def optional_user(authorization: str | None = Header(None)):
    try:
        return current_user(authorization)
    except HTTPException:
        return None


def require_admin(u: dict = Depends(current_user)) -> dict:
    if u["role"] != "admin":
        raise HTTPException(404, "Not found")  # do not reveal that an admin API exists
    return u
