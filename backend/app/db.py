from supabase import create_client

from .config import settings

# Service-role client: used ONLY on the server for data access + auth admin calls.
db = create_client(settings.supabase_url, settings.supabase_service_key)


def auth_client():
    """Fresh anon client for sign-up/sign-in so sessions never leak into `db`."""
    return create_client(settings.supabase_url, settings.supabase_anon_key)


def fetch_all(query, page: int = 1000):
    """Page through a PostgREST query (Supabase caps responses at 1000 rows)."""
    out, i = [], 0
    while True:
        chunk = query.range(i, i + page - 1).execute().data
        out += chunk
        if len(chunk) < page:
            return out
        i += page
