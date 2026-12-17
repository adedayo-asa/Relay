"""Illustrative scene templates for each incident type.

Pitch coordinates follow the StatsBomb convention: x 0-120 (attacking left to
right), y 0-80. The penalty box runs x 102-120, y 18-62.

Each template takes a focus point (where the key moment happens) and returns a
scene the frontend can animate. Paths are lists of [t_seconds, x, y].
"""

from __future__ import annotations

INCIDENT_TYPES = ["penalty", "offside", "handball", "goal", "red_card"]

CHECKLISTS: dict[str, list[str]] = {
    "penalty": [
        "Was there contact on the attacker?",
        "Did the contact happen inside the box?",
        "Was anyone offside earlier in the move?",
        "Did the attacking team foul anyone in the build-up?",
    ],
    "offside": [
        "Who was the second-last defender?",
        "Was any scoring part of the attacker beyond that line?",
        "Was the attacker involved in the play?",
    ],
    "handball": [
        "Did the ball touch the hand or arm?",
        "Was the arm away from the body (unnatural position)?",
        "Did it happen inside the box?",
    ],
    "goal": [
        "Was anyone offside in the build-up?",
        "Was there a foul in the build-up?",
        "Did the whole ball cross the line?",
    ],
    "red_card": [
        "Was the challenge reckless or with excessive force?",
        "Did it deny an obvious goal-scoring chance?",
        "Was the right player identified?",
    ],
}

POLL_OPTIONS: dict[str, list[str]] = {
    "penalty": ["Penalty", "No penalty"],
    "offside": ["Offside", "Onside"],
    "handball": ["Handball", "Play on"],
    "goal": ["Goal stands", "Disallowed"],
    "red_card": ["Red card", "No red card"],
}

# Rough typical length of a check in seconds, shown to fans as an expectation.
TYPICAL_SECONDS: dict[str, int] = {
    "penalty": 90,
    "offside": 75,
    "handball": 90,
    "goal": 80,
    "red_card": 100,
}

DEFAULT_FOCUS: dict[str, tuple[float, float]] = {
    "penalty": (104.0, 34.0),
    "offside": (96.0, 30.0),
    "handball": (108.0, 44.0),
    "goal": (112.0, 40.0),
    "red_card": (70.0, 40.0),
}


def _clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


def _static(pid: str, team: str, label: str, x: float, y: float, drift: float = 2.0) -> dict:
    """A player who moves a little, so the scene doesn't look frozen."""
    return {
        "id": pid,
        "team": team,
        "label": label,
        "key": False,
        "path": [[0.0, x, y], [4.0, x + drift, y]],
    }


def _back_line(fx: float) -> list[dict]:
    """Defending team shape (defends the goal at x=120)."""
    line = _clamp(fx - 4, 80, 112)
    return [
        _static("d1", "defence", "1", 118.5, 40.0, 0),
        _static("d2", "defence", "2", line, 14.0),
        _static("d5", "defence", "5", line, 32.0),
        _static("d6", "defence", "6", line, 48.0),
        _static("d3", "defence", "3", line, 66.0),
        _static("d8", "defence", "8", line - 12, 30.0),
        _static("d4", "defence", "4", line - 12, 50.0),
    ]


def _attack_shape(fx: float) -> list[dict]:
    base = _clamp(fx - 18, 60, 100)
    return [
        _static("a7", "attack", "7", base + 10, 12.0),
        _static("a11", "attack", "11", base + 10, 68.0),
        _static("a10", "attack", "10", base, 40.0),
        _static("a6", "attack", "6", base - 14, 34.0),
    ]


def build_scene(incident_type: str, focus: tuple[float, float] | None = None,
                attacker_label: str = "9", defender_label: str = "4") -> dict:
    t = incident_type if incident_type in INCIDENT_TYPES else "penalty"
    fx, fy = focus or DEFAULT_FOCUS[t]
    fx, fy = _clamp(fx, 50, 118), _clamp(fy, 6, 74)

    players = _back_line(fx) + _attack_shape(fx)
    overlay: dict = {"type": "contact", "x": fx, "y": fy}
    key_moment = 2.6
    duration = 4.5

    attacker = {"id": "a9", "team": "attack", "label": attacker_label, "key": True}
    defender = {"id": "dk", "team": "defence", "label": defender_label, "key": True}

    if t in ("penalty", "red_card"):
        attacker["path"] = [[0.0, fx - 16, fy - 6], [2.6, fx, fy], [3.2, fx + 1.5, fy + 1], [4.5, fx + 2, fy + 1]]
        defender["path"] = [[0.0, fx - 6, fy + 8], [2.6, fx, fy + 0.8], [4.5, fx + 0.5, fy + 1.5]]
        ball = [[0.0, fx - 15, fy - 5.5], [2.5, fx + 0.5, fy - 0.3], [4.5, fx + 6, fy - 2]]
    elif t == "offside":
        line_x = fx - 1.2
        overlay = {"type": "offside_line", "x": line_x, "y": fy}
        attacker["path"] = [[0.0, fx - 4, fy], [1.4, fx, fy], [4.5, fx + 14, fy + 2]]
        defender["path"] = [[0.0, line_x, fy + 10], [4.5, line_x - 2, fy + 6]]
        ball = [[0.0, fx - 26, 40.0], [1.4, fx - 26, 40.0], [2.8, fx + 6, fy + 1], [4.5, fx + 14, fy + 2]]
        key_moment = 1.4
    elif t == "handball":
        overlay = {"type": "contact", "x": fx, "y": fy, "label": "ball hits arm"}
        attacker["path"] = [[0.0, 112.0, 74.0], [1.0, 113.0, 72.0], [4.5, 112.0, 70.0]]
        defender["path"] = [[0.0, fx - 1, fy - 2], [2.4, fx, fy], [4.5, fx - 1, fy]]
        ball = [[0.0, 112.0, 72.0], [1.0, 113.0, 71.0], [2.4, fx, fy], [4.5, fx - 8, fy - 10]]
        key_moment = 2.4
    else:  # goal
        overlay = {"type": "goal_line", "x": 120.0, "y": 40.0}
        attacker["path"] = [[0.0, fx - 10, fy - 4], [2.0, fx, fy], [4.5, fx + 1, fy]]
        defender["path"] = [[0.0, fx - 4, fy + 6], [2.0, fx - 1, fy + 3], [4.5, fx, fy + 3]]
        ball = [[0.0, fx - 9, fy - 3.5], [2.0, fx + 0.5, fy], [3.0, 120.5, 37.5], [4.5, 121.0, 37.0]]
        key_moment = 3.0

    players = [p for p in players if p["id"] != "d4"] + [attacker, defender]
    return {
        "players": players,
        "ball": ball,
        "duration": duration,
        "key_moment": key_moment,
        "focus": {"x": fx, "y": fy},
        "overlay": overlay,
        "accuracy": "illustrative",
    }
