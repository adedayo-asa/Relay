"""Commentary text in -> incident state changes out, broadcast to every phone."""

from __future__ import annotations

import asyncio
import logging
import re
import time

from . import mistral_ai
from .state import STAGE_LABELS, hub
from .templates import CHECKLISTS, POLL_OPTIONS, TYPICAL_SECONDS, build_scene

log = logging.getLogger("relay.pipeline")


def _zone_to_focus(zone: str | None, itype: str) -> tuple[float, float] | None:
    if not zone:
        return None
    z = zone.lower()
    x = 103.0 if "edge" in z else 110.0 if ("six" in z or "spot" in z) else None
    y = 22.0 if "left" in z else 58.0 if "right" in z else 40.0 if ("centre" in z or "center" in z) else None
    if x is None and y is None:
        return None
    from .templates import DEFAULT_FOCUS
    dx, dy = DEFAULT_FOCUS[itype]
    return (x or dx, y or dy)


def _shirt(value: str | None, default: str) -> str:
    if not value:
        return default
    m = re.search(r"\d{1,2}", value)
    return m.group(0) if m else value.split()[-1][:3].upper()


async def handle_text(text: str, source: str = "commentary") -> dict:
    text = text.strip()
    if not text:
        return {"action": "ignore"}

    async with hub.lock:
        line = {"text": text, "source": source, "at": time.time()}
        hub.feed.append(line)
        await hub.broadcast({"type": "feed", "line": line})

        active = hub.active()
        result = await mistral_ai.interpret(text, active)
        action = result.get("action", "ignore")
        log.info("interpret(%s) -> %s", result.get("_source"), action)

        # A decision/update with no active check is really a new incident.
        if action in ("update", "decision") and active is None:
            action = "new_incident" if action == "update" else "ignore"

        if action == "new_incident":
            incident = _create_incident(text, result)
            await hub.broadcast({"type": "incident", "incident": incident,
                                 "alert": {"caption": result.get("caption") or incident["headline"],
                                           "audio": result.get("audio") or incident["headline"]}})
            asyncio.create_task(_enrich_later(incident["id"]))
        elif action in ("update", "decision") and active is not None:
            await _apply_update(active, result, action)

        return {"action": action, "source": result.get("_source")}


def _create_incident(text: str, r: dict) -> dict:
    itype = r.get("incident_type") if r.get("incident_type") in CHECKLISTS else "penalty"
    focus = _zone_to_focus(r.get("zone"), itype)
    scene = build_scene(itype, focus,
                        attacker_label=_shirt(r.get("player"), "9"),
                        defender_label=_shirt(r.get("defender"), "4"))
    kind = itype.replace("_", " ")
    team = r.get("team")
    data = {
        "incident_type": itype,
        "team": team,
        "player": r.get("player"),
        "defender": r.get("defender"),
        "minute": r.get("minute"),
        "zone": r.get("zone"),
        "source_text": text,
        "headline": f"VAR checking possible {kind}" + (f" for {team}" if team else ""),
        "what_happened": "Building the replay…",
        "audio_description": None,
        "easy_read": f"The referee's team is watching a video. They are checking a possible {kind}.",
        "captions": [],
        "checklist": CHECKLISTS[itype],
        "checklist_status": {q: "pending" for q in CHECKLISTS[itype]},
        "poll_options": POLL_OPTIONS[itype],
        "typical_seconds": TYPICAL_SECONDS[itype],
        "scene": scene,
        "enriched": False,
        "last_caption": r.get("caption"),
    }
    return hub.new_incident(data)


async def _enrich_later(iid: str) -> None:
    incident = hub.incidents.get(iid)
    if not incident:
        return
    e = await mistral_ai.enrich(incident)
    source = "mistral"
    if not e:
        e = mistral_ai.fallback_enrich(incident)
        source = "fallback"
    async with hub.lock:
        for k in ("headline", "what_happened", "audio_description", "easy_read", "captions"):
            if e.get(k):
                incident[k] = e[k]
        fx, fy = e.get("focus_x"), e.get("focus_y")
        if isinstance(fx, (int, float)) and isinstance(fy, (int, float)):
            incident["scene"] = build_scene(
                incident["incident_type"], (float(fx), float(fy)),
                attacker_label=_shirt(incident.get("player"), "9"),
                defender_label=_shirt(incident.get("defender"), "4"),
            )
        incident["enriched"] = True
        incident["enriched_by"] = source
        await hub.broadcast({"type": "incident", "incident": incident})


async def _apply_update(incident: dict, r: dict, action: str) -> None:
    changed_stage = False
    stage = r.get("stage")
    if action == "decision":
        stage = "decision"
    if stage:
        changed_stage = hub.set_stage(incident, stage)

    for q in r.get("confirmed") or []:
        if q in incident["checklist_status"]:
            incident["checklist_status"][q] = "yes"
    for q in r.get("ruled_out") or []:
        if q in incident["checklist_status"]:
            incident["checklist_status"][q] = "no"

    if action == "decision":
        opt = r.get("decision_option")
        opt = opt if opt in (0, 1) else 0
        incident["decision"] = {
            "text": r.get("decision") or incident["poll_options"][opt],
            "option": opt,
            "at": time.time(),
        }

    incident["last_caption"] = r.get("caption") or incident.get("last_caption")
    await hub.broadcast({
        "type": "incident",
        "incident": incident,
        "alert": {
            "caption": r.get("caption") or (STAGE_LABELS[incident["stage"]] if changed_stage else None),
            "audio": r.get("audio"),
            "stage_changed": changed_stage,
        },
    })
