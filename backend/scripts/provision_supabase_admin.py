import os
import sys
from getpass import getpass
from supabase import create_client


def _find_user_by_email(client, email: str):
    page = 1
    per_page = 200
    target = email.strip().lower()
    while True:
        listing = client.auth.admin.list_users(page=page, per_page=per_page)
        users = listing if isinstance(listing, list) else getattr(listing, "users", None) or []
        for u in users:
            u_email = (
                getattr(u, "email", None)
                or (u.get("email") if isinstance(u, dict) else "")
                or ""
            ).strip().lower()
            if u_email == target:
                return u
        if len(users) < per_page:
            break
        page += 1
    return None


def main() -> None:
    supabase_url = (os.environ.get("SUPABASE_URL") or "").strip()
    service_role_key = (
        os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        or os.environ.get("SUPABASE_SERVICE_KEY")
        or ""
    ).strip()
    email = (os.environ.get("ADMIN_EMAIL") or "destinymichael941@gmail.com").strip().lower()
    password = os.environ.get("ADMIN_PASSWORD") or getpass(f"Password for {email}: ")
    full_name = (os.environ.get("ADMIN_FULL_NAME") or "Michael Destiny Ochieng").strip()
    phone_number = (os.environ.get("ADMIN_PHONE") or "0703250550").strip()
    university = (os.environ.get("ADMIN_UNIVERSITY") or "Kirinyaga University").strip()

    if not supabase_url or not service_role_key:
        raise RuntimeError("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in your server environment.")
    if len(password) < 8:
        raise ValueError("Password must be at least 8 characters.")

    client = create_client(supabase_url, service_role_key)

    existing = _find_user_by_email(client, email)
    if existing:
        user_id = getattr(existing, "id", None) or (existing.get("id") if isinstance(existing, dict) else None)
        if not user_id:
            raise RuntimeError("Found existing auth user but could not determine user ID.")
        updated = client.auth.admin.update_user_by_id(
            user_id,
            {
                "password": password,
                "email_confirm": True,
                "user_metadata": {"role": "admin", "full_name": full_name},
            },
        )
        user = getattr(updated, "user", None) or updated
        user_id = getattr(user, "id", None) or user_id
        action = "updated"
    else:
        created = client.auth.admin.create_user(
            {
                "email": email,
                "password": password,
                "email_confirm": True,
                "user_metadata": {"role": "admin", "full_name": full_name},
            }
        )
        user = getattr(created, "user", None) or created
        user_id = getattr(user, "id", None) or (user.get("id") if isinstance(user, dict) else None)
        if not user_id:
            raise RuntimeError("Auth user created but user ID was not returned.")
        action = "created"

    client.table("profiles").upsert(
        {
            "id": str(user_id),
            "full_name": full_name,
            "email": email,
            "email_verified": True,
            "phone_number": phone_number,
            "university": university,
            "role": "admin",
            "status": "active",
            "status_reason": None,
        },
        on_conflict="id",
    ).execute()

    print(f"Supabase admin {action}: id={user_id} email={email} role=admin status=active")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        sys.exit(1)