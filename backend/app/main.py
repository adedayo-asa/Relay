"""Relay backend: FastAPI + WebSockets + the Mistral pipeline.

Run from the repo root:  .venv/bin/uvicorn backend.app.main:app --reload --port 8000
"""

from __future__ import annotations

import logging
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env")

from fastapi import FastAPI, HTTPException, UploadFile, WebSocket, WebSocketDisconnect  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402
from pydantic import BaseModel  # noqa: E402

from . import mistral_ai, simulator  # noqa: E402
from .pipeline import apply_vision, handle_text  # noqa: E402
from .state import hub  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")

app = FastAPI(title="Relay")


class TextIn(BaseModel):
    text: str


class VoteIn(BaseModel):
    option: str


class TranslateIn(BaseModel):
    lang: str
    texts: list[str]


class FrameIn(BaseModel):
    image: str  # data URL (image/jpeg or image/png)
    video_t: float | None = None


class SimIn(BaseModel):
    speed: float = 1.0


@app.get("/api/health")
async def health() -> dict:
    return {"ok": True, "mistral": mistral_ai.client() is not None,
            "chat_model": mistral_ai.CHAT_MODEL, "stt_model": mistral_ai.STT_MODEL,
            "vision_model": mistral_ai.VISION_MODEL}


@app.get("/api/state")
async def state() -> dict:
    return hub.snapshot()


@app.post("/api/commentary")
async def commentary(body: TextIn) -> dict:
    return await handle_text(body.text, source="typed")


@app.post("/api/notify")
async def notify(body: TextIn) -> dict:
    """Push notifications / live event feeds (e.g. "VAR check: possible penalty, Fulham 63'")."""
    return await handle_text(body.text, source="notification")


@app.post("/api/transcribe")
async def transcribe(file: UploadFile, source: str = "commentary") -> dict:
    audio = await file.read()
    if not audio:
        raise HTTPException(400, "empty audio")
    try:
        text = await mistral_ai.transcribe(audio, file.filename or "clip.webm", file.content_type)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(502, f"transcription failed: {exc}") from exc
    # Voxtral returns little or nothing for silence or crowd noise; skip those chunks.
    if len(text.split()) < 3:
        return {"text": text, "action": "ignore"}
    result = await handle_text(text, source=source)
    return {"text": text, **result}


@app.post("/api/vision")
async def vision(body: FrameIn) -> dict:
    """A frame from the incident clip -> Mistral vision -> rebuilt 3D scene."""
    if not body.image.startswith("data:image/"):
        raise HTTPException(400, "expected an image data URL")
    if len(body.image) > 8_000_000:
        raise HTTPException(413, "frame too large")
    return await apply_vision(body.image, body.video_t)


@app.post("/api/poll/{iid}")
async def vote(iid: str, body: VoteIn) -> dict:
    incident = hub.incidents.get(iid)
    if not incident:
        raise HTTPException(404, "no such incident")
    if incident.get("decision"):
        raise HTTPException(409, "poll closed")
    if body.option not in incident["poll"]:
        raise HTTPException(400, "bad option")
    incident["poll"][body.option] += 1
    await hub.broadcast({"type": "poll", "id": iid, "poll": incident["poll"]})
    return {"poll": incident["poll"]}


@app.post("/api/translate")
async def translate(body: TranslateIn) -> dict:
    if body.lang.lower().startswith("en"):
        return {"texts": body.texts}
    return {"texts": await mistral_ai.translate(body.texts, body.lang)}


@app.post("/api/sim/start")
async def sim_start(body: SimIn | None = None) -> dict:
    return {"started": simulator.start((body or SimIn()).speed)}


@app.post("/api/sim/stop")
async def sim_stop() -> dict:
    simulator.stop()
    return {"stopped": True}


@app.post("/api/reset")
async def reset() -> dict:
    simulator.stop()
    hub.reset()
    await hub.broadcast({"type": "snapshot", "state": hub.snapshot()})
    return {"reset": True}


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    await hub.connect(ws)
    try:
        while True:
            await ws.receive_text()  # keepalive pings from the client
    except WebSocketDisconnect:
        hub.disconnect(ws)


# Serve the built frontend (npm run build) from the same origin in production.
DIST = ROOT / "frontend" / "dist"
if DIST.exists():
    app.mount("/", StaticFiles(directory=DIST, html=True), name="frontend")
