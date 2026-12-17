"""Extract every real foul in/near the box and every handball (with a StatsBomb 360 frame) as a list of
3D scenes for the web view. Rotated so the fouled team attacks towards x=120."""
import json, sys
from pathlib import Path

raw, out = Path(sys.argv[1]), Path(sys.argv[2])
scenes = []
for m in json.loads((raw / "matches.json").read_text()):
    mid = m["match_id"]
    events = json.loads((raw / f"events_{mid}.json").read_text())
    frames = {f["event_uuid"]: f["freeze_frame"] for f in json.loads((raw / f"three-sixty_{mid}.json").read_text())}
    teams = (m["home_team"]["home_team_name"], m["away_team"]["away_team_name"])
    for idx, ev in enumerate(events):
        if ev["type"]["name"] != "Foul Committed" or ev["id"] not in frames or "location" not in ev:
            continue
        fc = ev.get("foul_committed") or {}
        hand = (fc.get("type") or {}).get("name") == "Handball"
        x = ev["location"][0]
        if not ((hand and x <= 40) or fc.get("penalty") or x <= 24):
            continue
        rot = lambda p: (120 - p[0], 80 - p[1])
        players = [{"x": round(rot(p["location"])[0], 2), "y": round(rot(p["location"])[1], 2),
                    "team": "attack" if not p["teammate"] else "defence", "keeper": p["keeper"], "actor": p["actor"]}
                   for p in frames[ev["id"]]]
        path = [rot(e["location"]) for e in events[max(0, idx - 8):idx]
                if "location" in e and e["possession_team"]["id"] != ev["team"]["id"]]
        bx, by = rot(ev["location"])
        scenes.append({
            "title": f"{teams[0]} v {teams[1]}, Euro 2024, {ev['minute']}'",
            "attacking_team": next(t for t in teams if t != ev["team"]["name"]),
            "defending_team": ev["team"]["name"],
            "fouler": ev["player"]["name"],
            "kind": "handball" if hand else "foul",
            "penalty_awarded": bool(fc.get("penalty")),
            "focus": [round(bx, 2), round(by, 2)],
            "ball_path": [[round(a, 2), round(b, 2)] for a, b in path[-4:]] + [[round(bx, 2), round(by, 2)]],
            "players": players,
        })
# Penalties first, then handballs, then other box fouls.
scenes.sort(key=lambda s: (not s["penalty_awarded"], s["kind"] != "handball"))
out.write_text(json.dumps(scenes))
print(len(scenes), "incidents;", sum(s["penalty_awarded"] for s in scenes), "penalties")
for s in scenes[:5]:
    print(" ", s["title"], s["kind"], s["fouler"], "PEN" if s["penalty_awarded"] else "")
