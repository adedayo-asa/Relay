"""Commentary / notifications in -> incident state changes out, broadcast to every phone.

Every line (commentary transcript, notification, live event) goes into a rolling buffer.
Mistral always sees the last ~45 seconds, so "he went down on the edge of the box" said
before the VAR check is used when the replay is built.
"""

from __future__ import annotations

import asyncio
import logging
import time

from . import mistral_ai
from .scene import build, default_spec, validate
from .state import STAGE_LABELS, hub
from .templates import CHECKLISTS, POLL_OPTIONS, TYPICAL_SECONDS

log = logging.getLogger("relay.pipeline")

CONTEXT_SECONDS = 45


def recent_lines(since: float | None = None, until: float | None = None) -> list[str]:
    now = time.time()
    since = since if since is not None else now - CONTEXT_SECONDS
    until = until if until is not None else now + 1
    return [f"[{line['source']}] {line['text']}" for line in hub.feed if since <= line["at"] <= until]


async def handle_text(text: str, source: str = "commentary") -> dict:
    text = text.strip()
    if not text:
        return {"action": "ignore"}

    async with hub.lock:
        context = recent_lines()
        line = {"text": text, "source": source, "at": time.time()}
        hub.feed.append(line)
        del hub.feed[:-200]
        await hub.broadcast({"type": "feed", "line": line})

        active = hub.active()
        result = await mistral_ai.interpret(text, active, context)
        action = result.get("action", "ignore")
        log.info("interpret(%s) -> %s", result.get("_source"), action)

        if action in ("update", "decision") and active is None:
            action = "new_incident" if action == "update" else "ignore"
        # Only one VAR check runs at a time: a second "new" check while one is open (e.g. the commentary
        # and a push notification both announcing it) is the same check, so treat it as an update.
        if action == "new_incident" and active is not None and time.time() - active["created"] < 240:
            action = "update"
            result["adds_detail"] = True

        if action == "new_incident":
            incident = _create_incident(text, result)
            await hub.broadcast({"type": "incident", "incident": incident,
                                 "alert": {"caption": result.get("caption") or incident["headline"],
                                           "audio": result.get("audio") or incident["headline"]}})
            schedule_enrich(incident["id"])
        elif action in ("update", "decision") and active is not None:
            for k in ("player", "defender", "team", "zone"):
                if result.get(k) and not active.get(k):
                    active[k] = result[k]
            await _apply_update(active, result, action)
            if action == "update" and result.get("adds_detail"):
                schedule_enrich(active["id"])

        return {"action": action, "source": result.get("_source")}


def _create_incident(text: str, r: dict) -> dict:
    itype = r.get("incident_type") if r.get("incident_type") in CHECKLISTS else "penalty"
    spec = validate(default_spec(itype, r.get("zone"), r.get("player"), r.get("defender")), itype)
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
        "what_happened": "Working out what happened from the commentary…",
        "audio_description": None,
        "easy_read": f"The referee's team is watching a video. They are checking a possible {kind}.",
        "captions": [],
        "checklist": CHECKLISTS[itype],
        "checklist_status": {q: "pending" for q in CHECKLISTS[itype]},
        "poll_options": POLL_OPTIONS[itype],
        "typical_seconds": TYPICAL_SECONDS[itype],
        "spec": spec,
        "scene": build(spec, itype),
        "enriched": False,
        "last_caption": r.get("caption"),
    }
    return hub.new_incident(data)


# ---------------------------------------------------------------- enrichment
_enriching: set[str] = set()
_pending: set[str] = set()


def schedule_enrich(iid: str) -> None:
    if iid in _enriching:
        _pending.add(iid)  # re-run once the current pass finishes, with the new detail
        return
    asyncio.create_task(_enrich(iid))


async def _enrich(iid: str) -> None:
    _enriching.add(iid)
    try:
        while True:
            _pending.discard(iid)
            incident = hub.incidents.get(iid)
            if not incident:
                return
            context = recent_lines(since=incident["created"] - CONTEXT_SECONDS)
            e = await mistral_ai.enrich(incident, context)
            source = "mistral"
            if not e:
                e = mistral_ai.fallback_enrich(incident)
                source = "fallback"
            async with hub.lock:
                for k in ("headline", "what_happened", "audio_description", "easy_read", "captions"):
                    if e.get(k):
                        incident[k] = e[k]
                if e.get("actors") or e.get("key_zone"):
                    spec = validate({k: e.get(k) for k in ("key_zone", "actors", "ball", "assumptions", "confidence")},
                                    incident["incident_type"])
                    incident["spec"] = spec
                    incident["scene"] = build(spec, incident["incident_type"])
                incident["enriched"] = True
                incident["enriched_by"] = source
                await hub.broadcast({"type": "incident", "incident": incident})
            if iid not in _pending:
                return
    finally:
        _enriching.discard(iid)


# ---------------------------------------------------------------- updates
async def _apply_update(incident: dict, r: dict, action: str) -> None:
    changed_stage = False
    stage = "decision" if action == "decision" else r.get("stage")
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


# ---------------------------------------------------------------- video frame -> scene
async def apply_vision(image_data_url: str, video_t: float | None) -> dict:
    """Rebuild the current incident's scene from a video frame (or start one from it)."""
    context = recent_lines()
    v = await mistral_ai.vision_spec(image_data_url, context)
    if not v:
        return {"ok": False, "error": "vision call failed"}
    async with hub.lock:
        incident = hub.active() or (hub.incidents[hub.order[-1]] if hub.order else None)
        if incident is None:
            incident = _create_incident("Video clip", {"incident_type": v.get("incident_type"), "caption": None})
        itype = incident["incident_type"]
        spec = validate({k: v.get(k) for k in ("key_zone", "actors", "ball", "assumptions", "confidence")}, itype)
        scene = build(spec, itype)
        stamp = f" at {int(video_t // 60)}:{int(video_t % 60):02d}" if video_t is not None else ""
        scene["based_on"] = (f"Key players placed by Mistral vision from the video frame{stamp}. "
                             + scene["based_on"])
        incident["spec"] = spec
        incident["scene"] = scene
        incident["video_key_t"] = video_t
        for k in ("what_happened", "audio_description"):
            if v.get(k):
                incident[k] = v[k]
        incident["vision"] = {k: v.get(k) for k in ("attacking_kit", "defending_kit", "players_visible", "incident_type")}
        await hub.broadcast({"type": "incident", "incident": incident,
                             "alert": {"caption": "Replay rebuilt from the video", "audio": None}})
    return {"ok": True, "spec": spec, "vision": incident["vision"]}
