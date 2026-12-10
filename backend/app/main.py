import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .config import settings
from .deps import auth_user
from .routers import admin, auth, public
from .services import tournaments as svc
from .ws import bind_loop, hub

FRONT = Path(__file__).resolve().parents[2] / "frontend"


async def scheduler():
    while True:
        try:
            await asyncio.to_thread(svc.tick)
        except Exception as e:
            print("scheduler error:", e)
        await asyncio.sleep(30)


@asynccontextmanager
async def lifespan(app):
    bind_loop(asyncio.get_running_loop())
    task = asyncio.create_task(scheduler())
    yield
    task.cancel()


app = FastAPI(title="Campus Arena", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
app.add_middleware(GZipMiddleware, minimum_size=800)

raw_origins = [o.strip().rstrip("/") for o in (settings.cors_origins or "").split(",") if o.strip()]
allow_all = raw_origins == ["*"]
if allow_all:
    origins = ["*"]
else:
    required_origins = [
        "https://campus-arena-web.onrender.com",
        "https://campus-arena-p2xr.onrender.com",
    ]
    origins = list(dict.fromkeys(raw_origins + required_origins))

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=not allow_all,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    resp = await call_next(request)
    resp.headers.setdefault("X-Content-Type-Options", "nosniff")
    resp.headers.setdefault("X-Frame-Options", "DENY")
    resp.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return resp


app.include_router(auth.router)
app.include_router(auth.me)
app.include_router(public.router)
app.include_router(admin.router)


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket, token: str | None = None):
    role = "public"
    if token:
        try:
            u = await asyncio.to_thread(auth_user, token)
            role = "admin" if u["role"] == "admin" else "user"
        except Exception:
            pass
    await hub.connect(ws, role)
    try:
        while True:
            if (await ws.receive_text()) == "ping":
                await ws.send_text('{"event":"pong"}')
    except WebSocketDisconnect:
        hub.disconnect(ws)
    except Exception:
        hub.disconnect(ws)


@app.get("/")
def landing():
    return FileResponse(FRONT / "index.html")


for folder in ("assets", "users", "login", "register"):
    app.mount(f"/{folder}", StaticFiles(directory=FRONT / folder, html=True), name=folder)

app.mount(f"/{settings.admin_slug}", StaticFiles(directory=FRONT / "admin", html=True), name="admin")