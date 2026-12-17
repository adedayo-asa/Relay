"""Demo fallback: plays scripted commentary through the same Mistral pipeline,
as if it were arriving live. Use when the venue Wi-Fi or live audio fails."""

from __future__ import annotations

import asyncio

from .pipeline import handle_text

# (delay seconds, source, text): commentary plus a push notification, as they would arrive live.
DEMO_SCRIPT: list[tuple[float, str, str]] = [
    (0, "commentary", "Fulham break quickly down the left, number 9 drives at the full-back and cuts inside."),
    (4, "commentary", "He goes down on the edge of the box under a sliding challenge from the number 4! The referee waves play on."),
    (4, "notification", "VAR check: possible penalty, Fulham, 63'"),
    (9, "commentary", "Replays show there was contact on the attacker, the question is whether it was inside the area."),
    (9, "commentary", "The check is still going on. They are also looking for offside earlier in the move, but it looks like he was onside."),
    (8, "commentary", "The referee has been asked to go and have a look, this is an on-field review."),
    (6, "commentary", "The referee is at the monitor now."),
    (8, "commentary", "Penalty given! The contact was just inside the box. Fulham have a penalty."),
]

_task: asyncio.Task | None = None


async def _run(speed: float) -> None:
    for delay, source, line in DEMO_SCRIPT:
        await asyncio.sleep(delay / speed)
        await handle_text(line, source=source)


def start(speed: float = 1.0) -> bool:
    global _task
    if _task and not _task.done():
        return False
    _task = asyncio.create_task(_run(speed))
    return True


def stop() -> None:
    global _task
    if _task and not _task.done():
        _task.cancel()
    _task = None
