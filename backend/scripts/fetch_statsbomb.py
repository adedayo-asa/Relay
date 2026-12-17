"""Download a handful of StatsBomb open-data Euro 2024 matches (events + 360 frames).

StatsBomb open data is free for research and non-commercial use under their user
agreement: https://github.com/statsbomb/open-data
"""
import json, sys, urllib.request
from pathlib import Path

BASE = "https://raw.githubusercontent.com/statsbomb/open-data/master/data"
OUT = Path(sys.argv[1])
N = int(sys.argv[2]) if len(sys.argv) > 2 else 8
OUT.mkdir(parents=True, exist_ok=True)

def get(path: str) -> bytes:
    with urllib.request.urlopen(f"{BASE}/{path}", timeout=60) as r:
        return r.read()

matches = json.loads(get("matches/55/282.json"))
matches = [m for m in matches if m.get("match_status_360") == "available"][:N]
(OUT / "matches.json").write_text(json.dumps(matches))
for m in matches:
    mid = m["match_id"]
    for kind in ("events", "three-sixty"):
        dest = OUT / f"{kind}_{mid}.json"
        if not dest.exists():
            dest.write_bytes(get(f"{kind}/{mid}.json"))
    print(mid, m["home_team"]["home_team_name"], "v", m["away_team"]["away_team_name"], flush=True)
