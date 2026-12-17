"""In-memory match state and WebSocket broadcasting."""

from __future__ import annotations

import asyncio
import time
import uuid

from fastapi import WebSocket

STAGES = ["check", "on_field_review", "at_monitor", "decision"]
STAGE_LABELS = {
    "check": "VAR check in progress",
    "on_field_review": "On-field review recommended",
    "at_monitor": "Referee at the pitchside monitor",
    "decision": "Decision made",
}


class Hub:
    def __init__(self) -> None:
        self.clients: set[WebSocket] = set()
        self.incidents: dict[str, dict] = {}
        self.order: list[str] = []
        self.feed: list[dict] = []  # raw commentary lines, newest last
        self.lock = asyncio.Lock()

    # ---- connections -------------------------------------------------
    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self.clients.add(ws)
        await ws.send_json({"type": "snapshot", "state": self.snapshot()})

    def disconnect(self, ws: WebSocket) -> None:
        self.clients.discard(ws)

    async def broadcast(self, message: dict) -> None:
        dead = []
        for ws in list(self.clients):
            try:
                await ws.send_json(message)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)

    # ---- state -------------------------------------------------------
    def snapshot(self) -> dict:
        return {
            "incidents": [self.incidents[i] for i in self.order],
            "active_id": self.active_id(),
            "feed": self.feed[-20:],
        }

    def active_id(self) -> str | None:
        for iid in reversed(self.order):
            if self.incidents[iid]["stage"] != "decision":
                return iid
        return None

    def active(self) -> dict | None:
        iid = self.active_id()
        return self.incidents[iid] if iid else None

    def new_incident(self, data: dict) -> dict:
        iid = uuid.uuid4().hex[:8]
        now = time.time()
        incident = {
            "id": iid,
            "created": now,
            "stage": "check",
            "history": [{"stage": "check", "at": now, "label": STAGE_LABELS["check"]}],
            "decision": None,
            **data,
        }
        incident["poll"] = {opt: 0 for opt in incident["poll_options"]}
        self.incidents[iid] = incident
        self.order.append(iid)
        return incident

    def set_stage(self, incident: dict, stage: str) -> bool:
        if stage not in STAGES:
            return False
        if STAGES.index(stage) <= STAGES.index(incident["stage"]):
            return False
        incident["stage"] = stage
        incident["history"].append({"stage": stage, "at": time.time(), "label": STAGE_LABELS[stage]})
        return True

    def reset(self) -> None:
        self.incidents.clear()
        self.order.clear()
        self.feed.clear()


hub = Hub()
