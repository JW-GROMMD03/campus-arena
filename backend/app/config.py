import re

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")
    supabase_url: str
    supabase_anon_key: str
    supabase_service_key: str
    site_url: str = "https://campus-arena-p2xr.onrender.com"
    app_tz: str = "Africa/Nairobi"
    admin_slug: str = "admin"
    cors_origins: str = "https://campus-arena-web.onrender.com,https://campus-arena-p2xr.onrender.com"

    brevo_api_key: str | None = None
    brevo_sender_email: str | None = None
    brevo_sender_name: str = "Campus Arena"
    otp_ttl_seconds: int = 600

    @field_validator(
        "supabase_url",
        "supabase_anon_key",
        "supabase_service_key",
        "site_url",
        "cors_origins",
        "brevo_api_key",
        "brevo_sender_email",
        "brevo_sender_name",
        mode="before",
    )
    @classmethod
    def _clean(cls, v):
        if v is None:
            return None
        s = str(v).strip().strip("\"'").strip()
        return s or None

    @field_validator("site_url")
    @classmethod
    def _clean_site_url(cls, v):
        if not v:
            return "https://campus-arena-p2xr.onrender.com"
        return v.rstrip("/")

    @field_validator("cors_origins")
    @classmethod
    def _clean_cors_origins(cls, v):
        if not v:
            return "https://campus-arena-web.onrender.com,https://campus-arena-p2xr.onrender.com"
        return v

    @field_validator("supabase_url")
    @classmethod
    def _url(cls, v):
        for suffix in ("/rest/v1", "/auth/v1", "/"):
            v = v.removesuffix(suffix)
        if "YOUR-PROJECT" in v.upper() or not re.match(r"^https?://[^\s/]+$", v):
            raise ValueError(
                f"SUPABASE_URL is not set correctly (got {v!r}). Use your real Project URL from Supabase -> "
                "Project Settings -> API, e.g. https://abcdxyz.supabase.co  (no quotes, no path)."
            )
        return v

    @field_validator("supabase_anon_key", "supabase_service_key")
    @classmethod
    def _key(cls, v):
        if v.upper().startswith("YOUR-") or len(v) < 20:
            raise ValueError("A Supabase key in .env is still the placeholder - paste the real anon / service_role keys.")
        return v

    @field_validator("brevo_sender_email")
    @classmethod
    def _brevo_email(cls, v):
        if v is not None and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", v):
            raise ValueError("BREVO_SENDER_EMAIL must be a valid sender email address.")
        return v.lower() if v else None

    @field_validator("otp_ttl_seconds")
    @classmethod
    def _otp_ttl(cls, v):
        n = int(v)
        if n < 60 or n > 3600:
            raise ValueError("OTP_TTL_SECONDS must be between 60 and 3600.")
        return n


settings = Settings()