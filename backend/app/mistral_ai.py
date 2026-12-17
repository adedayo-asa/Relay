"""All Mistral calls live here: Voxtral transcription, commentary interpretation,
scene/accessibility enrichment and translation.

Every function has a keyword-based fallback so the demo still runs if the API
is slow, rate-limited or the key is missing.
"""

from __future__ import annotations

import json
import logging
import os
import re

from mistralai.client import Mistral

from .templates import CHECKLISTS, INCIDENT_TYPES

log = logging.getLogger("relay.mistral")

CHAT_MODEL = os.getenv("MISTRAL_CHAT_MODEL", "mistral-small-latest")
STT_MODEL = os.getenv("MISTRAL_STT_MODEL", "voxtral-mini-latest")

_client: Mistral | None = None


def client() -> Mistral | None:
    global _client
    key = os.getenv("MISTRAL_API_KEY")
    if not key:
        return None
    if _client is None:
        _client = Mistral(api_key=key)
    return _client


async def _json_chat(system: str, user: str, temperature: float = 0.2) -> dict | None:
    c = client()
    if c is None:
        return None
    try:
        resp = await c.chat.complete_async(
            model=CHAT_MODEL,
            messages=[
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            response_format={"type": "json_object"},
            temperature=temperature,
            timeout_ms=15000,
        )
        content = resp.choices[0].message.content
        if isinstance(content, list):  # content chunks
            content = "".join(getattr(ch, "text", "") for ch in content)
        return json.loads(content)
    except Exception as exc:  # noqa: BLE001
        log.warning("Mistral chat failed: %s", exc)
        return None


# ---------------------------------------------------------------- Voxtral
async def transcribe(audio: bytes, filename: str, content_type: str | None) -> str:
    c = client()
    if c is None:
        raise RuntimeError("MISTRAL_API_KEY is not set")
    resp = await c.audio.transcriptions.complete_async(
        model=STT_MODEL,
        file={"file_name": filename, "content": audio, "content_type": content_type},
        context_bias=["VAR", "penalty", "offside", "handball", "referee", "monitor", "Fulham"],
        timeout_ms=30000,
    )
    return (resp.text or "").strip()


# ------------------------------------------------------- interpretation
INTERPRET_SYSTEM = f"""You turn live football commentary or stadium announcements into structured VAR updates
for an accessibility app used by deaf, blind, neurodivergent and international fans.

Return ONLY a JSON object with these keys:
- "action": one of "new_incident", "update", "decision", "ignore"
    new_incident = a VAR check is starting on a new incident
    update       = new information about the CURRENT check (stage change or a detail confirmed)
    decision     = the final decision on the CURRENT check is announced
    ignore       = ordinary commentary with nothing for VAR
- "incident_type": one of {INCIDENT_TYPES} (best guess; required for new_incident)
- "team": team that benefits / is attacking, or null
- "player": attacking player mentioned (name or shirt number), or null
- "defender": defending player mentioned, or null
- "minute": integer match minute if mentioned, else null
- "zone": short phrase for WHERE on the pitch, e.g. "edge of the box, left side", or null
- "stage": one of "check", "on_field_review", "at_monitor", "decision", or null
- "confirmed": list of checklist questions (copied exactly) that this text clearly answers, else []
- "ruled_out": list of checklist questions this text clearly answers NEGATIVELY, else []
- "decision": short plain decision text for decision actions, e.g. "Penalty given", else null
- "decision_option": for decisions, the index (0 or 1) into the poll options: 0 = the call in the first option stands
- "caption": one short sentence for live captions, plain English, max 14 words
- "audio": one short sentence for a screen-reader / audio update, max 18 words, never says "look at"
Never invent facts that are not in the text. If unsure, prefer "ignore" or null fields."""


async def interpret(text: str, active: dict | None) -> dict:
    context = "No VAR check is currently active."
    if active:
        context = (
            f"A VAR check is active: type={active['incident_type']}, stage={active['stage']}.\n"
            f"Checklist questions: {json.dumps(active['checklist'])}\n"
            f"Poll options: {json.dumps(active['poll_options'])}"
        )
    result = await _json_chat(INTERPRET_SYSTEM, f"{context}\n\nNew text:\n\"\"\"{text}\"\"\"")
    if result is None:
        result = heuristic_interpret(text, active)
        result["_source"] = "fallback"
    else:
        result["_source"] = "mistral"
    return result


def heuristic_interpret(text: str, active: dict | None) -> dict:
    t = text.lower()
    out: dict = {"action": "ignore", "confirmed": [], "ruled_out": [], "stage": None,
                 "decision": None, "decision_option": None, "zone": None,
                 "team": None, "player": None, "defender": None, "minute": None}
    m = re.search(r"(\d{1,3})(?:st|nd|rd|th)?\s*min", t)
    if m:
        out["minute"] = int(m.group(1))
    for kw in ("edge of the box", "left side", "right side", "six-yard", "penalty spot"):
        if kw in t:
            out["zone"] = kw
    itype = None
    if "offside" in t:
        itype = "offside"
    elif "handball" in t or "hand ball" in t or "arm" in t:
        itype = "handball"
    elif "red card" in t or "sending off" in t or "violent" in t:
        itype = "red_card"
    elif "penalty" in t or "pen " in t or "foul in the box" in t:
        itype = "penalty"
    elif "goal" in t:
        itype = "goal"
    out["incident_type"] = itype or "penalty"

    decided = any(k in t for k in ("given", "decision", "stands", "overturned", "awarded",
                                   "no penalty", "disallowed", "chalked off", "play on"))
    if active and decided:
        out["action"] = "decision"
        out["stage"] = "decision"
        negative = any(k in t for k in ("no penalty", "disallowed", "chalked off", "overturned",
                                        "not given", "play on", "onside"))
        out["decision_option"] = 1 if negative else 0
        out["decision"] = active["poll_options"][out["decision_option"]]
    elif active and ("monitor" in t or "screen" in t):
        out["action"] = "update"
        out["stage"] = "at_monitor"
    elif active and ("on-field review" in t or "on field review" in t or "go and have a look" in t):
        out["action"] = "update"
        out["stage"] = "on_field_review"
    elif active:
        out["action"] = "update"
        if "inside" in t and ("box" in t or "area" in t):
            out["confirmed"] = [q for q in active["checklist"] if "inside the box" in q]
        if "contact" in t and "no contact" not in t:
            out["confirmed"] += [q for q in active["checklist"] if "contact" in q]
    elif "var" in t or "check" in t or "review" in t:
        out["action"] = "new_incident"
        out["stage"] = "check"

    out["caption"] = text.strip()[:110]
    out["audio"] = text.strip()[:140]
    return out


# ------------------------------------------------------------ enrichment
ENRICH_SYSTEM = """You write accessible descriptions of a football incident that is under VAR review.
The audience: deaf fans (captions), blind fans (audio description), neurodivergent fans
(easy-read, calm, literal language) and fans in the stadium who cannot see TV replays.

You are given the incident facts and the illustrative replay timeline. Return ONLY JSON:
- "headline": max 8 words, e.g. "VAR checking possible penalty for Fulham"
- "what_happened": 1-2 plain sentences of what the replay shows. Only use the given facts.
- "audio_description": 2-4 short sentences describing the replay spatially for a blind fan
   (who, from which side, where on the pitch, what contact), in present tense.
- "easy_read": max 3 very short literal sentences. No idioms, no jargon. Explain what VAR is checking.
- "captions": list of {"t": seconds, "text": max 8 words} timed to the replay (3-5 items),
   one of them at the key moment.
- "focus_x", "focus_y": where the key moment happens on a 120x80 pitch (x=120 is the goal
   being attacked; penalty box is x>=102 and 18<=y<=62). Use the zone if given.
- "checklist": the checklist questions you were given, reworded only if needed for this incident.
Do not claim a decision. Say clearly this is a reconstruction where relevant."""


async def enrich(incident: dict) -> dict | None:
    facts = {k: incident.get(k) for k in ("incident_type", "team", "player", "defender", "minute", "zone")}
    facts["source_text"] = incident.get("source_text")
    scene = incident["scene"]
    user = (
        f"Facts: {json.dumps(facts)}\n"
        f"Checklist: {json.dumps(CHECKLISTS.get(incident['incident_type'], []))}\n"
        f"Replay length {scene['duration']}s, key moment at {scene['key_moment']}s, "
        f"overlay {scene['overlay']['type']}."
    )
    return await _json_chat(ENRICH_SYSTEM, user, temperature=0.4)


def fallback_enrich(incident: dict) -> dict:
    kind = incident["incident_type"].replace("_", " ")
    team = incident.get("team") or "the attacking team"
    who = incident.get("player") or "the attacker"
    km = incident["scene"]["key_moment"]
    return {
        "headline": f"VAR checking possible {kind}",
        "what_happened": f"VAR is reviewing a possible {kind} for {team}. This replay is a reconstruction.",
        "audio_description": (
            f"{who.capitalize()} carries the ball towards goal. A defender closes in. "
            f"The key moment happens near the penalty area."
        ),
        "easy_read": f"The referee's team is checking a video. They are checking a possible {kind}. You do not need to do anything.",
        "captions": [
            {"t": 0.2, "text": f"{incident.get('team')} attack" if incident.get("team") else "Attack builds"},
            {"t": km, "text": "Key moment"},
            {"t": km + 1.0, "text": "VAR is checking this"},
        ],
    }


# ------------------------------------------------------------ translation
_translation_cache: dict[tuple[str, str], str] = {}


async def translate(texts: list[str], lang: str) -> list[str]:
    missing = [t for t in texts if (lang, t) not in _translation_cache]
    if missing:
        result = await _json_chat(
            "Translate each string for football fans. Keep it short, plain and literal. "
            'Return ONLY JSON: {"translations": [..same order..]}',
            f"Target language: {lang}\nStrings: {json.dumps(missing, ensure_ascii=False)}",
            temperature=0.1,
        )
        out = (result or {}).get("translations") or []
        if len(out) == len(missing):
            for src, dst in zip(missing, out):
                _translation_cache[(lang, src)] = dst
    return [_translation_cache.get((lang, t), t) for t in texts]
