"""Build data/statsbomb/library.json: real incidents with every visible player's position
(StatsBomb 360 freeze frames), all rotated so the ATTACKING team goes towards x=120."""
import json, sys
from pathlib import Path

RAW = Path(sys.argv[1])
OUT = Path(sys.argv[2])
matches = {m["match_id"]: m for m in json.loads((RAW / "matches.json").read_text())}
lib = []
for mid, m in matches.items():
    events = json.loads((RAW / f"events_{mid}.json").read_text())
    frames = {f["event_uuid"]: f["freeze_frame"] for f in json.loads((RAW / f"three-sixty_{mid}.json").read_text())}
    title = f"{m['home_team']['home_team_name']} v {m['away_team']['away_team_name']}, Euro 2024"
    for e in events:
        ff = frames.get(e["id"])
        if not ff or "location" not in e:
            continue
        t = e["type"]["name"]
        fc = e.get("foul_committed") or {}
        kind, flip, key = None, False, e["location"]
        if t == "Foul Committed":
            x = e["location"][0]
            card = (fc.get("card") or {}).get("name", "")
            if (fc.get("type") or {}).get("name") == "Handball":
                if x <= 40:
                    kind, flip = "handball", True
            elif fc.get("penalty") or x <= 26:
                kind, flip = "penalty", True
            elif "Red" in card:
                kind, flip = "red_card", True
        elif t == "Pass" and (e["pass"].get("outcome") or {}).get("name") == "Pass Offside":
            kind, key = "offside", e["pass"]["end_location"]
        elif t == "Shot" and e["shot"]["outcome"]["name"] == "Goal":
            kind = "goal"
        if not kind:
            continue
        def rot(p):
            return (120 - p[0], 80 - p[1]) if flip else (p[0], p[1])
        kx, ky = rot(key)
        frame = []
        for p in ff:
            x, y = rot(p["location"])
            # teammate is relative to the event's team; flip means that team is defending
            attacking = (not p["teammate"]) if flip else p["teammate"]
            frame.append({"x": round(x, 1), "y": round(y, 1), "team": "attack" if attacking else "defence",
                          "keeper": p["keeper"]})
        lib.append({"type": kind, "x": round(kx, 1), "y": round(ky, 1),
                    "label": f"{title}, {e['minute']}'", "penalty_awarded": bool(fc.get("penalty")), "frame": frame})
OUT.write_text(json.dumps(lib))
from collections import Counter
print(len(lib), Counter(x["type"] for x in lib))
