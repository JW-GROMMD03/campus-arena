import hmac
import logging
import re
import secrets
import time
from typing import Literal

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field

from .. import cache
from ..config import settings
from ..db import auth_client, db
from ..deps import current_user
from ..mapping import api_profile
from ..services import tournaments as svc
from ..ws import publish

logger = logging.getLogger("campus_arena.auth")

router = APIRouter(prefix="/api/auth", tags=["auth"])
PHONE = re.compile(r"^\+?[0-9]{9,15}$")
OTP_RE = re.compile(r"^[0-9]{4,8}$")
MAIL_ENDPOINT = "https://api.brevo.com/v3/smtp/email"


def _otp_ttl() -> int:
    return int(getattr(settings, "otp_ttl_seconds", 600) or 600)


def _admin_auth_api():
    ac = auth_client()
    if hasattr(ac, "auth") and hasattr(ac.auth, "admin"):
        return ac.auth.admin
    if hasattr(db, "auth") and hasattr(db.auth, "admin"):
        return db.auth.admin
    return None


def throttle(request: Request, limit=10, window=60, scope: str = ""):
    ip = request.client.host if request.client else "unknown"
    key = f"rl:{ip}:{request.url.path}:{scope}:{int(time.time() // window)}"
    n = (cache.get(key) if cache.get(key) is not cache._MISS else 0) + 1
    cache.put(key, n, window)
    if n > limit:
        raise HTTPException(429, "Too many attempts. Wait a minute.")


def _generate_otp() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def _otp_cache_key(purpose: str, email: str) -> str:
    return f"otp:{purpose}:{email.strip().lower()}"


def _store_otp(purpose: str, email: str, code: str, user_id: str | None = None):
    cache.put(
        _otp_cache_key(purpose, email),
        {"code": code, "user_id": user_id, "attempts": 0, "created_at": int(time.time())},
        _otp_ttl(),
    )


def _verify_and_consume_otp(purpose: str, email: str, code: str) -> dict:
    em = email.strip().lower()
    key = _otp_cache_key(purpose, em)
    raw = cache.get(key)
    if raw is cache._MISS or not isinstance(raw, dict):
        raise HTTPException(400, "Invalid or expired OTP.")

    attempts = int(raw.get("attempts", 0)) + 1
    if attempts > 5:
        cache.invalidate(key)
        raise HTTPException(429, "Too many wrong codes. Request a new OTP.")

    expected = str(raw.get("code", ""))
    if not hmac.compare_digest(expected, code.strip()):
        raw["attempts"] = attempts
        cache.put(key, raw, _otp_ttl())
        raise HTTPException(400, "Incorrect OTP.")

    cache.invalidate(key)
    return raw


def _send_otp_mail(to_email: str, full_name: str, otp: str, purpose: Literal["verify", "reset"]):
    api_key = (getattr(settings, "brevo_api_key", None) or "").strip()
    sender_email = (getattr(settings, "brevo_sender_email", None) or "").strip()
    sender_name = (getattr(settings, "brevo_sender_name", "Campus Arena") or "Campus Arena").strip()
    ttl_mins = max(1, round(_otp_ttl() / 60))

    if not api_key or not sender_email:
        if settings.site_url.startswith("https://"):
            logger.error("Mail sender or API key missing in production")
            raise HTTPException(503, "OTP unavailable. Check spam folder or contact support.")
        logger.warning("Mail key/sender unset in dev mode; OTP generated for %s", to_email)
        return

    if purpose == "verify":
        subject = "Campus Arena — 6-Digit Verification OTP"
        heading = "Verify your email"
    else:
        subject = "Campus Arena — 6-Digit Reset OTP"
        heading = "Reset password"

    safe_name = (full_name or "Player").replace("<", "").replace(">", "")
    html_body = f"""
    <div style="font-family:Inter,Arial,sans-serif;max-width:460px;margin:0 auto;padding:20px;background:#0d1424;color:#f8fafc;border-radius:12px;">
      <h2 style="margin:0 0 8px;color:#34d399;">{heading}</h2>
      <p style="margin:0 0 12px;color:#cbd5e1;">Hi {safe_name}, use this 6-digit OTP:</p>
      <div style="font-size:26px;font-weight:800;letter-spacing:6px;padding:12px 16px;background:#060a13;border:1px solid rgba(52,211,153,0.45);border-radius:10px;text-align:center;color:#f8fafc;">
        {otp}
      </div>
      <p style="margin:12px 0 0;font-size:12px;color:#ef4444;font-weight:600;">
        If you do not see it, check your spam folder. Expires in {ttl_mins} min.
      </p>
    </div>
    """

    payload = {
        "sender": {"name": sender_name, "email": sender_email},
        "to": [{"email": to_email, "name": safe_name}],
        "subject": subject,
        "htmlContent": html_body,
    }

    try:
        with httpx.Client(timeout=12.0) as client:
            resp = client.post(
                MAIL_ENDPOINT,
                headers={
                    "api-key": api_key,
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                },
                json=payload,
            )
    except httpx.TimeoutException:
        logger.error("Mail send timed out for %s", to_email)
        raise HTTPException(504, "OTP timed out. Check spam folder or try again.")
    except httpx.HTTPError as exc:
        logger.error("Mail send failed for %s: %s", to_email, exc)
        raise HTTPException(502, "Could not send OTP. Check spam folder or try again.")

    if resp.status_code >= 400:
        logger.error("Mail send rejected for %s (%s): %s", to_email, resp.status_code, resp.text[:300])
        raise HTTPException(502, "Could not send OTP. Check spam folder or try again.")


class SignUp(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    full_name: str = Field(min_length=3, max_length=120)
    phone: str
    university: str = Field(min_length=2, max_length=140)
    verification_channel: str | None = None


class Login(BaseModel):
    email: EmailStr
    password: str


class ResendOtpRequest(BaseModel):
    email: EmailStr
    channel: str | None = None


class VerifyOtpRequest(BaseModel):
    email: EmailStr
    otp: str = Field(min_length=4, max_length=8)


class ForgotPassword(BaseModel):
    email: EmailStr
    channel: str | None = None


class ConfirmResetPassword(BaseModel):
    email: EmailStr
    otp: str = Field(min_length=4, max_length=8)
    new_password: str = Field(min_length=8, max_length=128)


@router.post("/register")
def register(b: SignUp, request: Request):
    throttle(request, 5)
    email = b.email.strip().lower()
    phone = re.sub(r"[\s-]", "", b.phone)
    clean_uni = svc.normalize_university(b.university)
    if not clean_uni:
        raise HTTPException(422, "Enter your university name.")
    if not PHONE.match(phone):
        raise HTTPException(422, "Enter a valid phone number, e.g. +254712345678")
    if db.table("profiles").select("id").eq("phone_number", phone).limit(1).execute().data:
        raise HTTPException(409, "Phone already registered.")
    if db.table("profiles").select("id").eq("email", email).limit(1).execute().data:
        raise HTTPException(409, "Email already registered.")

    try:
        res = auth_client().auth.sign_up({
            "email": email,
            "password": b.password,
            "options": {"email_redirect_to": f"{settings.site_url}/login/"},
        })
    except Exception as exc:
        msg = str(exc).lower()
        logger.warning("Auth sign_up failed for %s: %s", email, exc)
        if "rate limit" in msg:
            raise HTTPException(429, "Signup email rate limit reached. Wait a moment or check your spam folder.")
        raise HTTPException(400, "Could not create account.")

    if not res.user or not res.user.identities:
        raise HTTPException(409, "Email already registered.")

    full_name = b.full_name.strip()
    db.table("profiles").insert({
        "id": res.user.id,
        "email": email,
        "full_name": full_name,
        "phone_number": phone,
        "university": clean_uni,
        "role": "player",
        "email_verified": False,
    }).execute()

    otp = _generate_otp()
    _store_otp("verify", email, otp, user_id=res.user.id)
    _send_otp_mail(email, full_name, otp, "verify")

    publish("users_changed", {}, admin_only=True)
    publish("dashboard_changed", {}, admin_only=True)
    return {
        "ok": True,
        "message": f"OTP sent to {email}. Check your inbox and spam folder.",
    }


@router.post("/register/resend-otp")
def register_resend_otp(b: ResendOtpRequest, request: Request):
    throttle(request, 3)
    email = b.email.strip().lower()
    throttle(request, 3, 300, scope=f"reg_otp:{email}")

    rows = db.table("profiles").select("id,full_name,email_verified,status").eq("email", email).limit(1).execute().data
    if rows:
        prof = rows[0]
        if prof.get("status") not in (None, "active"):
            raise HTTPException(403, f"Account is {prof['status']}.")
        if not prof.get("email_verified"):
            otp = _generate_otp()
            _store_otp("verify", email, otp, user_id=prof["id"])
            _send_otp_mail(email, prof.get("full_name") or "Player", otp, "verify")

    return {"ok": True, "message": "OTP sent. Check your inbox and spam folder."}


@router.post("/register/verify-otp")
def register_verify_otp(b: VerifyOtpRequest, request: Request):
    throttle(request, 8)
    email = b.email.strip().lower()
    otp = b.otp.strip()
    if not OTP_RE.match(otp):
        raise HTTPException(422, "Enter a valid OTP code.")

    _verify_and_consume_otp("verify", email, otp)
    rows = db.table("profiles").select("*").eq("email", email).limit(1).execute().data
    if not rows:
        raise HTTPException(404, "Account not found.")

    prof = rows[0]
    if prof.get("status") not in (None, "active"):
        raise HTTPException(403, f"Account is {prof['status']}.")

    admin_api = _admin_auth_api()
    if admin_api is None:
        raise HTTPException(503, "Account verification service unavailable.")

    try:
        admin_api.update_user_by_id(prof["id"], {"email_confirm": True})
    except Exception as exc:
        logger.error("Failed confirming user %s: %s", prof["id"], exc)
        raise HTTPException(500, "Could not verify account. Try again.")

    db.table("profiles").update({"email_verified": True}).eq("id", prof["id"]).execute()
    cache.invalidate(f"u:{prof['id']}")
    prof["email_verified"] = True

    return {
        "ok": True,
        "verified": True,
        "profile": api_profile(prof),
        "message": "Email verified.",
    }


@router.post("/login")
def login(b: Login, request: Request):
    throttle(request, 10)
    email = b.email.strip().lower()

    prof_rows = db.table("profiles").select("*").eq("email", email).limit(1).execute().data
    admin_api = _admin_auth_api()
    if prof_rows and prof_rows[0].get("email_verified") and admin_api is not None:
        try:
            admin_api.update_user_by_id(prof_rows[0]["id"], {"email_confirm": True})
        except Exception:
            pass

    try:
        res = auth_client().auth.sign_in_with_password({"email": email, "password": b.password})
    except Exception as e:
        msg = str(e).lower()
        if "email not confirmed" in msg or "confirm" in msg:
            raise HTTPException(403, "Verify your email first.")
        raise HTTPException(401, "Incorrect email or password.")

    if not res or not getattr(res, "user", None) or not getattr(res, "session", None):
        raise HTTPException(401, "Incorrect email or password.")

    rows = db.table("profiles").select("*").eq("id", res.user.id).limit(1).execute().data
    if not rows:
        raise HTTPException(401, "Account not found.")
    if rows[0].get("status") not in (None, "active"):
        raise HTTPException(403, f"Account is {rows[0]['status']}.")
    if not rows[0].get("email_verified"):
        db.table("profiles").update({"email_verified": True}).eq("id", rows[0]["id"]).execute()
        rows[0]["email_verified"] = True

    return {
        "access_token": res.session.access_token,
        "refresh_token": res.session.refresh_token,
        "expires_in": res.session.expires_in,
        "profile": api_profile(rows[0]),
    }


@router.post("/refresh")
def refresh(body: dict, request: Request):
    throttle(request, 30)
    try:
        res = auth_client().auth.refresh_session(body.get("refresh_token", ""))
    except Exception:
        raise HTTPException(401, "Session expired.")
    return {"access_token": res.session.access_token, "refresh_token": res.session.refresh_token}


@router.post("/logout")
def logout(body: dict, request: Request):
    throttle(request, 20)
    refresh_token = str((body or {}).get("refresh_token") or "").strip()
    if refresh_token:
        try:
            auth_client().auth.sign_out()
        except Exception:
            pass
    return {"ok": True}


@router.post("/resend")
def resend(body: dict, request: Request):
    throttle(request, 3)
    em = str((body or {}).get("email", "")).strip().lower()
    if em:
        throttle(request, 3, 300, scope=f"email:{em}")
        rows = db.table("profiles").select("id,full_name,email_verified").eq("email", em).limit(1).execute().data
        if rows and not rows[0].get("email_verified"):
            otp = _generate_otp()
            _store_otp("verify", em, otp, user_id=rows[0]["id"])
            _send_otp_mail(em, rows[0].get("full_name") or "Player", otp, "verify")
        else:
            try:
                auth_client().auth.resend({"type": "signup", "email": em})
            except Exception:
                pass
    return {"ok": True, "message": "OTP sent. Check your inbox and spam folder."}


def _issue_reset_otp(email: str):
    em = email.strip().lower()
    rows = db.table("profiles").select("id,full_name,status").eq("email", em).limit(1).execute().data
    if rows and rows[0].get("status") in (None, "active"):
        otp = _generate_otp()
        _store_otp("reset", em, otp, user_id=rows[0]["id"])
        _send_otp_mail(em, rows[0].get("full_name") or "Player", otp, "reset")


@router.post("/reset-otp")
def reset_otp(b: ForgotPassword, request: Request):
    throttle(request, 3)
    em = b.email.strip().lower()
    throttle(request, 3, 300, scope=f"reset:{em}")
    _issue_reset_otp(em)
    return {"ok": True, "message": "Reset OTP sent. Check your inbox and spam folder."}


@router.post("/forgot")
def forgot(b: ForgotPassword, request: Request):
    throttle(request, 3)
    em = b.email.strip().lower()
    throttle(request, 3, 300, scope=f"reset:{em}")
    _issue_reset_otp(em)
    return {"ok": True, "message": "Reset OTP sent. Check your inbox and spam folder."}


@router.post("/reset-password/confirm")
def reset_password_confirm(b: ConfirmResetPassword, request: Request):
    throttle(request, 5)
    em = b.email.strip().lower()
    otp = b.otp.strip()
    if not OTP_RE.match(otp):
        raise HTTPException(422, "Enter a valid OTP code.")

    data = _verify_and_consume_otp("reset", em, otp)
    user_id = data.get("user_id")
    if not user_id:
        rows = db.table("profiles").select("id").eq("email", em).limit(1).execute().data
        if not rows:
            raise HTTPException(400, "Invalid or expired OTP.")
        user_id = rows[0]["id"]

    admin_api = _admin_auth_api()
    if admin_api is None:
        raise HTTPException(503, "Password reset service unavailable.")

    try:
        admin_api.update_user_by_id(user_id, {"password": b.new_password, "email_confirm": True})
    except Exception as exc:
        logger.error("Failed updating password for %s: %s", user_id, exc)
        raise HTTPException(502, "Could not update password. Try again.")

    cache.invalidate(f"u:{user_id}")
    return {"ok": True, "message": "Password updated."}


me = APIRouter(prefix="/api/me", tags=["me"])


@me.get("")
def get_me(u: dict = Depends(current_user)):
    return api_profile(u)


class ProfileUpdate(BaseModel):
    full_name: str | None = Field(None, min_length=3, max_length=120)
    university: str | None = Field(None, min_length=2, max_length=140)


@me.patch("")
def update_me(b: ProfileUpdate, u: dict = Depends(current_user)):
    data = {k: v for k, v in b.model_dump().items() if v is not None}
    if "university" in data:
        clean_uni = svc.normalize_university(data["university"])
        if clean_uni:
            data["university"] = clean_uni
        else:
            data.pop("university")
    if data:
        db.table("profiles").update(data).eq("id", u["id"]).execute()
        cache.invalidate(f"u:{u['id']}")
        publish("users_changed", {}, admin_only=True)
    return api_profile({**u, **data})