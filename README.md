# Campus Arena

University football-gaming tournament platform.
**FastAPI** (backend) · **Supabase** (Postgres + Auth) · plain **HTML / CSS / JS** (frontend) · **WebSockets** for live updates · tag-invalidated **in-memory cache**.

Three areas: **landing page**, **player panel**, and a **hidden admin panel**.

---

## 1. Complete file structure

```
campus-arena/
├── README.md
├── backend/
│   ├── .env                      <- your secrets + CORS (never commit)
│   ├── .env.example              <- template
│   ├── requirements.txt
│   ├── schema.sql                <- original schema (run first)        [see note below]
│   ├── schema_additions.sql      <- extra columns/tables (run second)
│   └── app/
│       ├── __init__.py
│       ├── main.py               app, CORS, gzip, /ws, 30-second scheduler, static hosting
│       ├── config.py             reads .env
│       ├── db.py                 Supabase client (service role) + paging helper
│       ├── deps.py               auth dependencies (user / admin)
│       ├── cache.py              TTL cache with tag invalidation
│       ├── ws.py                 WebSocket hub (broadcast to users / admin only)
│       ├── timeutil.py           timezone helpers
│       ├── mapping.py            database schema  <->  API JSON translation
│       ├── routers/
│       │   ├── __init__.py
│       │   ├── auth.py           register, login, refresh, forgot, resend, /me
│       │   ├── public.py         tournaments, fixtures, tables, results search, registration, odds
│       │   └── admin.py          users, tournaments, players, results, audit (admin only)
│       └── services/
│           ├── __init__.py
│           ├── fixtures.py       pure fixture logic (round robin, groups, brackets)
│           ├── tournaments.py    lifecycle: windows, generation, midnight rule, progression
│           └── predictor.py      AI odds + post-match analysis + profile stats
└── frontend/
    ├── index.html                landing page
    ├── login/index.html
    ├── register/index.html
    ├── assets/
    │   ├── css/app.css           design system (dark theme, responsive)
    │   └── js/core.js            API client, session, realtime, UI kit (shared)
    ├── users/                    player panel
    │   ├── js/
    │   │   ├── shell.js          navigation
    │   │   ├── landing.js  login.js  register.js
    │   │   ├── dashboard.js  tournaments.js  tournament.js
    │   │   └── fixtures.js  results.js  history.js  profile.js
    │   ├── dashboard/index.html
    │   ├── tournaments/index.html
    │   ├── tournament/index.html        (opens with ?id=<tournament id>)
    │   ├── fixtures/index.html
    │   ├── results/index.html
    │   ├── history/index.html
    │   └── profile/index.html
    └── admin/                    hidden admin panel (served at /<ADMIN_SLUG>/)
        ├── index.html                   admin sign-in
        ├── js/
        │   ├── admin.js          sidebar + auth guard
        │   ├── login.js  dashboard.js  users.js
        │   └── tournaments.js  tournament.js
        ├── dashboard/index.html
        ├── users/index.html
        ├── tournaments/index.html
        └── tournament/index.html        (opens with ?id=<tournament id>)
```

Every page is `folder/index.html`, so URLs never show `.html` (e.g. `/users/fixtures/`).

> **Note on `schema.sql`:** the project's database is defined by *your* SQL (profiles, tournaments,
> tournament_squads, fixtures). Keep your own file as `backend/schema.sql`, then run
> `schema_additions.sql` after it.

---

## 2. Database setup (Supabase)

1. Create a project at supabase.com and wait until it is ready.
2. **SQL Editor → New query**: paste your `schema.sql`, **Run**.
3. **New query**: paste `schema_additions.sql`, **Run**. (Adds `audit_log`, squad `status`/`payment_status`,
   fixture `bracket_pos`/`notes`/`forfeit`/`bye`, tournament settings and the `cancelled` status. Nothing is dropped.)
4. Check **Table Editor**: `profiles`, `tournaments`, `tournament_squads`, `fixtures`, `audit_log`.
5. **Authentication → Providers → Email**: keep **Confirm email** ON.
6. **Authentication → URL Configuration**: set **Site URL** to the same value as `SITE_URL` in `.env`
   and add `http://localhost:8000/login/` (and your production login URL) to **Redirect URLs**.
7. **Project Settings → API**: copy the Project URL, `anon` key and `service_role` key into `.env`.

## 3. Environment file (`backend/.env`)

| Variable | Meaning |
|---|---|
| `SUPABASE_URL` | Your project URL |
| `SUPABASE_ANON_KEY` | Public key, used for sign-up / sign-in |
| `SUPABASE_SERVICE_KEY` | **Secret.** Server-only data access |
| `SITE_URL` | Public address of the site (email links) |
| `APP_TZ` | Timezone for fixtures and the midnight rule (default `Africa/Nairobi`) |
| `ADMIN_SLUG` | URL path of the admin panel (default `admin`; change it in production) |
| `CORS_ORIGINS` | Comma-separated allowed origins, no spaces, no trailing `/`. `*` = everyone (dev only) |

CORS origins in the supplied `.env`: `localhost` and `127.0.0.1` on ports 8000, 3000, 5500, 5173, plus
`https://yourdomain.com` and `https://www.yourdomain.com` (replace with your real domain).
The frontend is served by FastAPI itself (same origin), so CORS only matters when something else calls the API.

## 4. Run it

Requires Python 3.11+.

```bash
cd campus-arena/backend
python3 -m venv .venv
source .venv/bin/activate            # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload --port 8000
```

One server serves the API, the WebSocket (`/ws`) and the whole frontend.

| Page | URL |
|---|---|
| Landing | http://localhost:8000/ |
| Player login / register | http://localhost:8000/login/ · /register/ |
| Player dashboard | http://localhost:8000/users/dashboard/ |
| Admin | http://localhost:8000/admin/  (or `/<ADMIN_SLUG>/`) |

Production: `uvicorn app.main:app --host 0.0.0.0 --port 8000` behind HTTPS (Nginx/Caddy). **Run a single worker**
(the cache and scheduler lock are in-process).

## 5. Create your admin account

1. Register at `/register/` and click the verification link in your email.
2. In the Supabase SQL Editor:
   ```sql
   update profiles set role = 'admin' where email = 'you@example.com';
   ```
3. Sign in at `/admin/` → **+ New tournament**.

No email arriving (free-tier mail limits)? **Authentication → Users → Add user** with *Auto confirm* ticked, then:
```sql
insert into profiles (id, email, full_name, phone_number, university, role, email_verified)
select id, email, 'Admin', '+254700000000', 'HQ', 'admin', true from auth.users where email = 'you@example.com';
```

## 6. How it works

- **Registration window:** admin sets open/close time and max squads (4–64). Registration ends at the deadline or the
  instant the last slot fills; fixtures are generated immediately. Players enter WhatsApp username, squad name,
  collective strength (1000–3500) and whether they use Smart Assist.
- **Tournament types:** free or paid tag; open to all or chosen universities; Smart Assist only / non-Smart-Assist / both.
- **Formats:** *League* (home and away) or *UEFA-style* (seeded groups → R16/QF/SF/Final + optional third-place play-off).
- **Fixtures:** leg 2 reverses home/away; two matches per squad per day; odd counts get byes; knockout stages are created
  automatically as each stage finishes.
- **Midnight rule:** a fixture dated before today with no result becomes a 0–0 draw (`auto_draw_midnight`);
  in knockouts the higher collective strength advances. Checked every 30 seconds.
- **Results (admin):** score, shots, shots on target, possession, red cards, strength. Admin may pick the winner
  (`admin_overridden`), remove/disqualify players (remaining fixtures forfeited 3–0) or replace them mid-tournament.
- **AI:** Poisson model using collective strength and each squad's recorded history across tournaments → win/draw/loss
  odds before the match; dominance score and a written verdict after it. Profile stats and `ai_rating` update automatically.
- **Player side:** own fixtures, tables, bracket, search every result, "My journey" progress across tournaments.
- **Admin side:** live dashboard, all users (add, edit, suspend, disqualify, delete), tournament manager, activity log.
- **Real-time:** WebSocket pushes refresh every open page, including the admin dashboard.
- **Security:** service key stays on the server; admin API returns 404 to non-admins; the admin login shows the same
  error as a wrong password; auth endpoints are rate-limited; RLS is enabled on all tables.

## 7. Known limits

- Paid tournaments: the fee and a manual paid/pending flag are tracked; there is no payment gateway.
- Knockout matches are single-leg; level knockout results need an admin-picked winner.
- Deleting a user cascades to their squads (per the schema); past fixtures stay but show an empty squad.
- Single-process deployment; for multiple workers move the cache to Redis and the scheduler lock to the database.