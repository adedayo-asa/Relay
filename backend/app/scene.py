"""Scene spec -> animated 3D scene.

Mistral never invents coordinates. It describes the incident with NAMED ZONES and
ACTIONS (the scene spec). This module:
  1. validates the spec against football rules (e.g. a penalty foul must be in the box),
     recording every correction as a visible "assumption";
  2. picks a base formation: real player positions from the closest StatsBomb 360
     incident if we have one, otherwise a template shape;
  3. animates the key actors from their start zone to the key zone.

Coordinates: StatsBomb style, x 0-120 with the attacking team going towards x=120,
y 0-80 where small y is the attacking team's LEFT.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

# ------------------------------------------------------------------ zones
ZONES: dict[str, tuple[float, float]] = {
    "own_half_left": (40, 14), "own_half_centre": (40, 40), "own_half_right": (40, 66),
    "midfield_left": (60, 12), "midfield_centre": (60, 40), "midfield_right": (60, 68),
    "final_third_left_wing": (88, 7), "final_third_left_channel": (90, 24),
    "final_third_centre": (90, 40), "final_third_right_channel": (90, 56),
    "final_third_right_wing": (88, 73),
    "box_edge_left": (103.5, 24), "box_edge_centre": (103.5, 40), "box_edge_right": (103.5, 56),
    "box_left": (108, 25), "box_centre": (109, 40), "box_right": (108, 55),
    "penalty_spot": (108, 40),
    "six_yard_left": (116, 34), "six_yard_centre": (116, 40), "six_yard_right": (116, 46),
    "byline_left": (117, 12), "byline_right": (117, 68),
    "goal": (120.6, 39),
}
BOX_ZONES = {z for z in ZONES if z.startswith(("box_", "six_yard", "penalty_spot"))}
ATTACKING_ZONES = BOX_ZONES | {z for z in ZONES if z.startswith(("final_third", "byline"))}

ACTIONS = ["run", "dribble", "pass", "cross", "shoot", "header", "tackle", "slide_tackle",
           "fall", "handball", "block", "save", "stand", "push", "pull"]

ZONE_GUIDE = ", ".join(ZONES)


def side_of(zone: str) -> str:
    if "left" in zone:
        return "left"
    if "right" in zone:
        return "right"
    return "centre"


def nice(zone: str) -> str:
    """Zone id -> plain English for fans."""
    side = side_of(zone)
    if zone.startswith("box_edge"):
        return "edge of the box" if side == "centre" else f"{side} edge of the box"
    if zone.startswith("box_"):
        return "inside the box" if side == "centre" else f"inside the box, {side} side"
    if zone.startswith("six_yard"):
        return "six-yard box"
    if zone.startswith("final_third"):
        return zone.replace("final_third_", "").replace("_", " ") if side != "centre" else "just outside the box"
    return zone.replace("_", " ")


def _nearest_zone(candidates: set[str], hint: str) -> str:
    s = side_of(hint or "")
    for z in ("box_edge_" + s, "box_" + s, "box_edge_centre"):
        if z in candidates:
            return z
    return sorted(candidates)[0]


# ------------------------------------------------------------------ rules check
def validate(spec: dict, incident_type: str) -> dict:
    """Make the spec physically and legally consistent. Corrections become assumptions."""
    assumptions: list[str] = [str(a).replace("_", " ") for a in (spec.get("assumptions") or [])]
    key = spec.get("key_zone")
    if key not in ZONES:
        key = None

    if incident_type == "penalty" and key not in BOX_ZONES:
        new = _nearest_zone(BOX_ZONES, key or "")
        if key:
            assumptions.append(
                f"A penalty foul must be inside the box, so contact is shown at the {nice(new)} "
                f"(commentary suggested the {nice(key)})."
            )
        else:
            assumptions.append(f"Exact spot not described; contact shown at the {nice(new)}.")
        key = new
    elif incident_type in ("offside", "goal", "handball") and key not in ATTACKING_ZONES:
        new = {"offside": "final_third_centre", "goal": "box_centre", "handball": "box_" + side_of(key or "centre")}[incident_type]
        new = new if new in ZONES else "box_centre"
        assumptions.append(f"Location not clear; shown at the {nice(new)}.")
        key = new
    elif key is None:
        key = {"red_card": "midfield_centre"}.get(incident_type, "box_edge_centre")
        assumptions.append(f"Location not described; shown at the {nice(key)}.")

    actors = [a for a in (spec.get("actors") or []) if isinstance(a, dict)]
    roles = {a.get("role") for a in actors}
    if "attacker" not in roles:
        actors.insert(0, {"role": "attacker", "shirt": "9", "action": "dribble"})
        assumptions.append("Attacking player not named.")
    if "defender" not in roles and incident_type in ("penalty", "red_card", "handball"):
        actors.append({"role": "defender", "shirt": "4",
                       "action": "handball" if incident_type == "handball" else "tackle"})
        assumptions.append("Defending player not named.")

    for a in actors:
        if a.get("action") == "fall":  # falling is shown after the contact
            a["action"], a["after"] = "dribble", "fall"
        if a.get("action") not in ACTIONS:
            a["action"] = "run"
        if a.get("start_zone") not in ZONES:
            a["start_zone"] = None
        if a.get("key_zone") not in ZONES:
            a["key_zone"] = key
        if a.get("role") not in ("attacker", "defender", "goalkeeper"):
            a["role"] = "attacker"
        if a["role"] == "goalkeeper" and a["key_zone"] in (None, "goal"):
            a["key_zone"] = "six_yard_centre"
    # The fouled attacker in a penalty should go down.
    if incident_type == "penalty":
        for a in actors:
            if a["role"] == "attacker" and a["action"] in ("run", "dribble"):
                a["after"] = "fall"

    spec["key_zone"] = key
    spec["actors"] = actors[:5]
    spec["assumptions"] = assumptions
    return spec


# ------------------------------------------------------------------ real-incident library
LIB_PATH = Path(__file__).resolve().parents[2] / "data" / "statsbomb" / "library.json"
_library: list[dict] | None = None


def library() -> list[dict]:
    global _library
    if _library is None:
        try:
            _library = json.loads(LIB_PATH.read_text())
        except Exception:  # noqa: BLE001
            _library = []
    return _library


def closest_real(incident_type: str, fx: float, fy: float) -> dict | None:
    best, best_d = None, 1e9
    for ex in library():
        if ex["type"] != incident_type and not (incident_type == "red_card" and ex["type"] == "penalty"):
            continue
        d = math.hypot(ex["x"] - fx, ex["y"] - fy)
        if d < best_d:
            best, best_d = ex, d
    return best if best_d < 30 else None


# ------------------------------------------------------------------ scene building
def _template_shape(fx: float, fy: float) -> list[dict]:
    line = max(80, min(112, fx - 3))
    base = max(60, min(100, fx - 18))
    return [
        {"x": 118.8, "y": 40, "team": "defence", "keeper": True},
        {"x": line, "y": 16, "team": "defence"}, {"x": line + 1, "y": 32, "team": "defence"},
        {"x": line + 1, "y": 48, "team": "defence"}, {"x": line, "y": 64, "team": "defence"},
        {"x": line - 11, "y": 30, "team": "defence"}, {"x": line - 11, "y": 50, "team": "defence"},
        {"x": base + 10, "y": 12, "team": "attack"}, {"x": base + 10, "y": 68, "team": "attack"},
        {"x": base, "y": 40, "team": "attack"}, {"x": base - 14, "y": 34, "team": "attack"},
    ]


def _offset(z: tuple[float, float], dx: float, dy: float) -> tuple[float, float]:
    return (max(1, min(119.5, z[0] + dx)), max(1, min(79, z[1] + dy)))


def build(spec: dict, incident_type: str) -> dict:
    key = spec["key_zone"]
    fx, fy = ZONES[key]
    real = closest_real(incident_type, fx, fy)
    if real:
        # Shift the real frame so its event lands on our key zone.
        dx, dy = fx - real["x"], fy - real["y"]
        base = [{"x": p["x"] + dx, "y": p["y"] + dy, "team": p["team"], "keeper": p.get("keeper", False)}
                for p in real["frame"]]
    else:
        base = _template_shape(fx, fy)
    based_on = "Estimated from the commentary using named pitch areas and the laws of the game, not from video."

    duration, key_t = 5.0, 2.8
    players: list[dict] = []
    used: set[int] = set()
    attack_n = defence_n = 0

    for a in spec["actors"]:
        team = "defence" if a["role"] in ("defender", "goalkeeper") else "attack"
        if team == "attack":
            attack_n += 1
        else:
            defence_n += 1
        kz = ZONES.get(a["key_zone"] or key, (fx, fy))
        # Separate the attacker and defender slightly at the contact point.
        if team == "attack":
            kpos = _offset(kz, 0, -0.4 * attack_n + 0.4)
            default_start = _offset(kz, -14, -5 if side_of(key) != "right" else 5)
        else:
            kpos = _offset(kz, -0.6, 0.9 + 1.4 * (defence_n - 1))
            default_start = _offset(kz, -4, 7 if side_of(key) != "right" else -7)
        if a["role"] == "goalkeeper":
            default_start = (118.5, 40)
        start = ZONES[a["start_zone"]] if a.get("start_zone") else default_start
        if a["action"] in ("stand", "block", "save") and not a.get("start_zone"):
            start = _offset(kpos, -1.5, 0)  # already in position, barely moves
        if a.get("start_zone") and math.hypot(start[0] - kpos[0], start[1] - kpos[1]) > 30:
            start = default_start  # keep the replay to a few seconds of play

        # Remove the base player nearest to this actor's start so nobody is doubled.
        cands = [(math.hypot(p["x"] - start[0], p["y"] - start[1]), i) for i, p in enumerate(base)
                 if i not in used and p["team"] == team and not p.get("keeper")]
        if cands:
            used.add(min(cands)[1])

        after = a.get("after")
        end = _offset(kpos, 1.6, 0.6) if after == "fall" else _offset(kpos, 2.5, 0)
        players.append({
            "id": f"k{len(players)}",
            "team": team,
            "label": str(a.get("shirt") or ("1" if a["role"] == "goalkeeper" else "?"))[:3],
            "name": a.get("name"),
            "key": True,
            "keeper": a["role"] == "goalkeeper",
            "action": a["action"],
            "after": after,
            "action_t": key_t,
            "path": [[0.0, *start], [key_t, *kpos], [duration, *end]],
        })

    for i, p in enumerate(base):
        if i in used:
            continue
        # Off-ball players drift a little towards the incident.
        tx = p["x"] + (fx - p["x"]) * 0.06
        ty = p["y"] + (fy - p["y"]) * 0.06
        players.append({
            "id": f"b{i}", "team": p["team"], "label": "1" if p.get("keeper") else "",
            "key": False, "keeper": bool(p.get("keeper")), "action": "run", "action_t": key_t,
            "path": [[0.0, p["x"], p["y"]], [duration, tx, ty]],
        })

    b = spec.get("ball") or {}
    att0 = next((p for p in players if p["key"] and p["team"] == "attack"), None)
    b_start = ZONES.get(b.get("start_zone")) or (att0["path"][0][1:] if att0 else _offset((fx, fy), -14, -5))
    b_key = ZONES.get(b.get("key_zone")) or (fx, fy)
    b_end = ZONES.get(b.get("end_zone")) or _offset(b_key, 5, 2)
    if incident_type == "goal":
        b_end = ZONES["goal"]
    ball = [[0.0, *b_start], [key_t - 0.1, *b_key], [duration, *b_end]]

    overlay: dict = {"type": "contact", "x": fx, "y": fy}
    if incident_type == "offside":
        defenders = sorted([p["path"][1][1] if p["key"] else p["path"][0][1]
                            for p in players if p["team"] == "defence" and not p.get("keeper")], reverse=True)
        line_x = defenders[0] if defenders else fx - 1
        overlay = {"type": "offside_line", "x": line_x, "y": fy}
    elif incident_type == "goal":
        overlay = {"type": "goal_line", "x": 120.0, "y": 40.0}

    return {
        "players": players,
        "ball": ball,
        "duration": duration,
        "key_moment": key_t,
        "focus": {"x": fx, "y": fy},
        "overlay": overlay,
        "accuracy": "illustrative",
        "based_on": based_on,
        "assumptions": spec.get("assumptions", []),
        "confidence": spec.get("confidence", "medium"),
    }


def default_spec(incident_type: str, zone_hint: str | None, player: str | None, defender: str | None) -> dict:
    """Spec used before (or without) Mistral: a sensible guess from the zone phrase."""
    key = None
    if zone_hint:
        z = zone_hint.lower()
        s = "left" if "left" in z else "right" if "right" in z else "centre"
        if "wing" in z:
            key = f"final_third_{s}_wing"
        elif "edge" in z:
            key = f"box_edge_{s}"
        elif "six" in z:
            key = f"six_yard_{s}"
        elif "box" in z or "area" in z:
            key = f"box_{s}" if s != "centre" else "box_centre"
    return {
        "key_zone": key,
        "actors": [
            {"role": "attacker", "shirt": player, "action": "dribble"},
            {"role": "defender", "shirt": defender,
             "action": "handball" if incident_type == "handball" else "slide_tackle"},
        ],
        "assumptions": [],
        "confidence": "low",
    }
