"""WebSocket hub. Services call publish() from any thread; clients get events and re-fetch."""
import asyncio
import json

from fastapi import WebSocket

_loop: asyncio.AbstractEventLoop | None = None


class Hub:
    def __init__(self):
        self.conns: dict[WebSocket, str] = {}

    async def connect(self, ws: WebSocket, role: str):
        await ws.accept()
        self.conns[ws] = role

    def disconnect(self, ws: WebSocket):
        self.conns.pop(ws, None)

    async def broadcast(self, event: str, data: dict, admin_only: bool = False):
        msg = json.dumps({"event": event, "data": data}, default=str)
        for ws, role in list(self.conns.items()):
            if admin_only and role != "admin":
                continue
            try:
                await ws.send_text(msg)
            except Exception:
                self.disconnect(ws)


hub = Hub()


def bind_loop(loop):
    global _loop
    _loop = loop


def publish(event: str, data: dict | None = None, admin_only: bool = False):
    if _loop and _loop.is_running():
        asyncio.run_coroutine_threadsafe(hub.broadcast(event, data or {}, admin_only), _loop)
