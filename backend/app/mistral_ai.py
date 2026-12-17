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

from .scene import ACTIONS, ZONE_GUIDE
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
    new_incident = a VAR check is starting on a new incident (ONLY when the text explicitly mentions VAR, a check, a review or
                   the referee being asked to look; a player going down or a referee waving play on is NOT
                   enough on its own: use "ignore")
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
- "adds_detail": true if the text adds new detail about HOW or WHERE the incident happened
Use the recent commentary to fill in team, player, defender and zone when the new text refers back
to them ("he", "the challenge", "that one"). Never invent facts that are not in the text. If unsure, prefer "ignore" or null fields."""


async def interpret(text: str, active: dict | None, recent: list[str] | None = None) -> dict:
    context = "No VAR check is currently active."
    if active:
        context = (
            f"A VAR check is active: type={active['incident_type']}, stage={active['stage']}.\n"
            f"Checklist questions: {json.dumps(active['checklist'])}\n"
            f"Poll options: {json.dumps(active['poll_options'])}"
        )
    history = "\n".join(f"- {line}" for line in (recent or [])) or "(nothing yet)"
    result = await _json_chat(
        INTERPRET_SYSTEM,
        f"{context}\n\nCommentary from the last ~45 seconds (oldest first), for context only:\n{history}"
        f"\n\nNew text to classify:\n\"\"\"{text}\"\"\"",
    )
    if result is None:
        result = heuristic_interpret(text, active, recent or [])
        result["_source"] = "fallback"
    else:
        result["_source"] = "mistral"
    return result


def heuristic_interpret(text: str, active: dict | None, recent: list[str] | None = None) -> dict:
    t = text.lower()
    ctx = " ".join(recent or []).lower() + " " + t
    out: dict = {"action": "ignore", "confirmed": [], "ruled_out": [], "stage": None,
                 "decision": None, "decision_option": None, "zone": None,
                 "team": None, "player": None, "defender": None, "minute": None}
    m = re.search(r"(\d{1,3})(?:st|nd|rd|th)?\s*min", t)
    if m:
        out["minute"] = int(m.group(1))
    zone_bits = [kw for kw in ("edge of the box", "six-yard", "penalty spot", "wing", "in the box")
                 if kw in ctx]
    side = "left" if "left" in ctx else "right" if "right" in ctx else ""
    if zone_bits or side:
        out["zone"] = " ".join(filter(None, [zone_bits[-1] if zone_bits else "", side]))
    nums = list(dict.fromkeys(re.findall(r"number (\d{1,2})", ctx)))
    if nums:
        out["player"] = nums[0]
        out["defender"] = nums[1] if len(nums) > 1 else None
    if "fulham" in ctx:
        out["team"] = "Fulham"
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
ENRICH_SYSTEM = f"""You reconstruct a football incident under VAR review for an accessibility app, from live
commentary. Audience: deaf fans (captions), blind fans (audio description), neurodivergent fans (easy-read,
calm, literal language) and fans in the stadium who cannot see TV replays.

SCENE GUIDELINES (follow strictly):
- Describe positions ONLY with these named zones (attacking team attacks towards the goal; "left" is the
  attacking team's left): {ZONE_GUIDE}
- Actions must be one of: {", ".join(ACTIONS)}
- Use the WHOLE commentary history: earlier lines usually say where the move started and who was involved.
- Respect football rules: a penalty foul happens inside the box (box_*, six_yard_*, penalty_spot, box_edge_*);
  a wing is outside the box. If commentary is vague or contradictory, choose the most plausible zone AND
  add a plain-English note to "assumptions" saying what you assumed and why.
- 2 to 4 actors: the players directly involved (attacker, defender, goalkeeper if relevant).
- Never invent names, numbers or details not in the commentary. Use null when unknown.

Return ONLY JSON:
{{
 "key_zone": zone where the key moment happens,
 "actors": [{{"role": "attacker"|"defender"|"goalkeeper", "team": str|null, "shirt": str|null,
              "name": str|null, "start_zone": zone|null, "key_zone": zone|null, "action": action}}],
 "ball": {{"start_zone": zone|null, "key_zone": zone|null, "end_zone": zone|null}},
 "assumptions": [short plain sentences],
 "confidence": "low"|"medium"|"high",
 "headline": max 8 words, e.g. "VAR checking possible penalty for Fulham",
 "what_happened": 1-2 plain sentences of what happened, from the commentary only,
 "audio_description": 2-4 short present-tense sentences describing the incident spatially for a blind fan (who, from which side, where on the pitch, what contact),
 "easy_read": max 3 very short literal sentences, no idioms, explaining what VAR is checking,
 "captions": 3-5 items {{"t": seconds, "text": max 8 words}} timed to a 5 second replay with the key
             moment at 2.8 seconds
}}
Do not claim a decision unless the commentary states it."""


async def enrich(incident: dict, recent: list[str]) -> dict | None:
    facts = {k: incident.get(k) for k in ("incident_type", "team", "player", "defender", "minute", "zone")}
    history = "\n".join(f"- {line}" for line in recent) or "(none)"
    user = (
        f"Incident type: {incident['incident_type']}\nKnown facts: {json.dumps(facts)}\n"
        f"Checklist being reviewed: {json.dumps(CHECKLISTS.get(incident['incident_type'], []))}\n\n"
        f"Commentary and notifications, oldest first:\n{history}"
    )
    return await _json_chat(ENRICH_SYSTEM, user, temperature=0.3)


def fallback_enrich(incident: dict) -> dict:
    kind = incident["incident_type"].replace("_", " ")
    team = incident.get("team") or "the attacking team"
    who = incident.get("player") or "the attacker"
    return {
        "headline": f"VAR checking possible {kind}",
        "what_happened": f"VAR is reviewing a possible {kind} for {team}.",
        "audio_description": (
            f"{who.capitalize()} carries the ball towards goal. A defender closes in. "
            f"The key moment happens near the penalty area."
        ),
        "easy_read": f"The referee's team is checking a video. They are checking a possible {kind}. You do not need to do anything.",
        "captions": [
            {"t": 0.2, "text": f"{incident.get('team')} attack" if incident.get("team") else "Attack builds"},
            {"t": 2.8, "text": "Key moment"},
            {"t": 3.8, "text": "VAR is checking this"},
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


# ------------------------------------------------------------ vision (video frame -> scene)
VISION_MODEL = os.getenv("MISTRAL_VISION_MODEL", "mistral-medium-latest")

VISION_SYSTEM = f"""You look at ONE frame of football video at the key moment of an incident and describe it
so a 3D reconstruction can be built for fans who cannot see the replay.

Read the pitch markings (penalty box, six-yard box, D, penalty spot, halfway line, touchlines) to work out WHERE
the incident is. Work out which goal is being attacked, then describe positions from the ATTACKING team's
point of view ("left" = the attacking team's left as they face the goal they attack).
Orientation help for a broadcast or overhead view: if the attacked goal is on the RIGHT of the image, the
attacking team's left is the TOP (far side) of the image; if the goal is on the LEFT, their left is the
BOTTOM (near side). Use the box lines precisely: on or just inside the box line is box_edge_*.
Give each actor their own zone; if two players are together, they can share one.

Use ONLY these named zones: {ZONE_GUIDE}
Actions: {", ".join(ACTIONS)}

Return ONLY JSON:
{{
 "incident_type": one of {INCIDENT_TYPES} (best guess from what is visible),
 "attacking_kit": short colour description or null, "defending_kit": short colour description or null,
 "key_zone": zone where the key moment is happening,
 "actors": [{{"role": "attacker"|"defender"|"goalkeeper", "team": null, "shirt": visible number or null,
              "name": null, "start_zone": null, "key_zone": zone, "action": action}}]  (2-4 players directly involved),
 "ball": {{"start_zone": null, "key_zone": zone|null, "end_zone": null}},
 "players_visible": integer,
 "what_happened": 1-2 plain sentences describing only what is visible in the frame,
 "audio_description": 2-3 short present-tense sentences describing the frame spatially for a blind fan,
 "assumptions": [plain sentences about anything you could not see clearly, e.g. "Box line hidden by players"],
 "confidence": "low"|"medium"|"high"
}}
Never invent shirt numbers you cannot read. Use plain words in assumptions, not zone ids."""


async def vision_spec(image_data_url: str, context: list[str]) -> dict | None:
    c = client()
    if c is None:
        return None
    history = "\n".join(f"- {line}" for line in context) or "(none)"
    try:
        resp = await c.chat.complete_async(
            model=VISION_MODEL,
            messages=[
                {"role": "system", "content": VISION_SYSTEM},
                {"role": "user", "content": [
                    {"type": "text", "text": f"Recent commentary, for context:\n{history}\n\nThe frame:"},
                    {"type": "image_url", "image_url": {"url": image_data_url}},
                ]},
            ],
            response_format={"type": "json_object"},
            temperature=0.2,
            timeout_ms=30000,
        )
        content = resp.choices[0].message.content
        if isinstance(content, list):
            content = "".join(getattr(ch, "text", "") for ch in content)
        return json.loads(content)
    except Exception as exc:  # noqa: BLE001
        log.warning("Mistral vision failed: %s", exc)
        return None
