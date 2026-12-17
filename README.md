# Relay

**Every fan, in the loop.**

Relay is a mobile web app that keeps every fan informed while VAR is making a decision, whether they're deaf, blind, neurodivergent or don't speak the local language. Fans in the stadium don't get the TV replays, and a deaf fan doesn't hear the referee's announcement. Relay turns live commentary into a replay, a live status and a decision that every fan can follow in their own way.

Built at Cottage Clásico ’26 for **Challenge 6: Every Fan Welcome** (Mistral).

## What a fan sees during a VAR check

1. **Their phone buzzes.** "VAR checking possible penalty for Fulham"
2. **A live check screen** with:
   - a stage tracker: check → review advised → ref at monitor → decision
   - an expected wait time
   - a looping **3D replay** of the incident, labelled *illustrative reconstruction*
   - a "what VAR is checking" checklist. A question is ticked only when the commentary confirms it.
   - a fan poll: "What would you give?"
3. **The decision.** A verdict card, a strong vibration, spoken and screen-reader announcements, and the poll results.

## Accessibility modes

| Mode | What it does |
|---|---|
| Captions | Timed captions on the replay; every stage change shown as text; distinct vibration patterns |
| Audio updates | Spoken updates at each stage, a spatial audio description of the replay, full screen-reader live regions |
| Calm mode | Easy-read summary, slower replay, no flashing or motion, a warning before likely loud moments |
| Language | Everything translated by Mistral (10 languages, including right-to-left Arabic) |

## How Mistral is used

| Step | Model |
|---|---|
| Live commentary or PA audio → text | **Voxtral** (`voxtral-mini-latest`) via `audio.transcriptions` |
| Text → structured VAR update (new incident, stage change, confirmed checklist items, decision) | `mistral-small-latest`, JSON mode |
| Incident → accessible scene script (audio description, easy-read, timed captions, where the key moment happens) | `mistral-small-latest`, JSON mode |
| Translation of UI and live content | `mistral-small-latest`, JSON mode, cached |

Every call has a keyword-based fallback, so the demo still runs if the network goes down.

## Run it

```bash
cp .env.example .env            # then paste your MISTRAL_API_KEY into .env
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
cd frontend && npm install && cd ..

# terminal 1
.venv/bin/uvicorn backend.app.main:app --reload --port 8000
# terminal 2
npm --prefix frontend run dev
```

- Fan view: http://localhost:5173
- Presenter controls: http://localhost:5173/?presenter (type commentary, record with Voxtral, run the demo match, reset)
- On your phone (same Wi-Fi): `http://<your-laptop-ip>:5173`. The microphone needs HTTPS, so record from the laptop.

**Single-server / deploy:** `npm --prefix frontend run build`, then run uvicorn. FastAPI serves `frontend/dist` at `/`.

## Architecture

```
commentary audio ─► Voxtral ─┐
typed / live feed text ──────┼─► interpret (Mistral JSON) ─► incident state ─► WebSocket ─► every phone
demo simulator ──────────────┘                     │
                                                   └─► enrich (Mistral JSON): audio description,
                                                       easy-read, captions, focus point → 3D scene
```

- `backend/app/pipeline.py`: text → incident updates
- `backend/app/mistral_ai.py`: all Mistral calls and fallbacks
- `backend/app/templates.py`: illustrative scene templates, checklists, poll options
- `frontend/src/replay.ts`: Three.js pitch and replay
- `frontend/src/main.ts`: UI, accessibility behaviour, presenter panel

## Honesty about data

No free source offers live player positions. Live replays are **illustrative reconstructions** built from the commentary, and the app labels them that way. The scene format matches StatsBomb coordinates, so data-accurate replays (from StatsBomb 360 freeze frames or a tracking feed) can replace them later.
