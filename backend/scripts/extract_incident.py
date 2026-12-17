"""Extract one real incident (StatsBomb 360 freeze frame + the events leading to it) as scene JSON
for the Blender renderer. Rotated so the attacking team attacks towards x=120."""
import json, sys
from pathlib import Path

raw, match_id, minute, kind, out = Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3]), sys.argv[4], Path(sys.argv[5])
events = json.loads((raw / f"events_{match_id}.json").read_text())
frames = {f["event_uuid"]: f["freeze_frame"] for f in json.loads((raw / f"three-sixty_{match_id}.json").read_text())}
match = next(m for m in json.loads((raw / "matches.json").read_text()) if m["match_id"] == match_id)

def wanted(e):
    fc = e.get("foul_committed") or {}
    if e["type"]["name"] != "Foul Committed" or e["minute"] != minute:
        return False
    return (kind == "handball") == ((fc.get("type") or {}).get("name") == "Handball")

ev = next(e for e in events if wanted(e) and e["id"] in frames)
flip = True  # fouling team defends; rotate so the fouled team attacks to x=120
rot = lambda p: (120 - p[0], 80 - p[1]) if flip else (p[0], p[1])
players = []
for p in frames[ev["id"]]:
    x, y = rot(p["location"])
    attacking = not p["teammate"]
    players.append({"x": round(x, 2), "y": round(y, 2), "team": "attack" if attacking else "defence",
                    "keeper": p["keeper"], "actor": p["actor"]})
# Ball path: the previous few on-ball events by the attacking team, ending at the foul.
idx = events.index(ev)
path = []
for e in events[max(0, idx - 8):idx]:
    if "location" in e and e["possession_team"]["id"] != ev["team"]["id"]:
        path.append(rot(e["location"]))
bx, by = rot(ev["location"])
scene = {
    "title": f"{match['home_team']['home_team_name']} v {match['away_team']['away_team_name']}, Euro 2024, {ev['minute']}'",
    "attacking_team": next(t for t in (match["home_team"]["home_team_name"], match["away_team"]["away_team_name"]) if t != ev["team"]["name"]),
    "defending_team": ev["team"]["name"],
    "fouler": ev["player"]["name"],
    "kind": kind,
    "penalty_awarded": bool((ev.get("foul_committed") or {}).get("penalty")),
    "focus": [round(bx, 2), round(by, 2)],
    "ball_path": [[round(a, 2), round(b, 2)] for a, b in path[-4:]] + [[round(bx, 2), round(by, 2)]],
    "players": players,
}
out.write_text(json.dumps(scene, indent=1))
print(scene["title"], "|", scene["attacking_team"], "attack |", scene["fouler"], "|", len(players), "players | focus", scene["focus"])
