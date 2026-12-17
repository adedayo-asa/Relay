# Relay

**Every fan, in the loop.**

Relay is a mobile web app that keeps every fan informed while VAR is making a decision, whether they're deaf, blind, neurodivergent or don't speak the local language. Fans in the stadium don't get the TV replays, and a deaf fan doesn't hear the referee's announcement. Relay turns live commentary into a clear diagram, the rule being applied, a live status and the decision that every fan can follow in their own way.

Built at Cottage Clásico ’26 for **Challenge 6: Every Fan Welcome** (Mistral).

## What a fan sees during a VAR check

1. **Their phone buzzes.** "VAR checking possible penalty for Fulham"
2. **A live check screen** with:
   - a stage tracker: check → review advised → ref at monitor → decision
   - an expected wait time
   - a **2D incident diagram**, like a TV pundit graphic: where on the pitch VAR is looking, the players involved and their movements, and the offside or goal line when relevant
   - **"The rule in 10 seconds"**: what VAR actually has to decide for this kind of incident, with a simple picture of the law
   - a "what VAR is checking" checklist. A question is ticked only when the commentary confirms it.
   - a fan poll: "What would you give?"
3. **The decision.** A verdict card, a strong vibration, spoken and screen-reader announcements, and the poll results.

We deliberately **don't fake a video replay**. Reconstructions built from commentary can't be precise, so Relay draws a clearly labelled diagram and tells fans what it assumed.

## Accessibility modes

| Mode | What it does |
|---|---|
| Captions | Every stage change and commentary update shown as large text; distinct vibration patterns |
| Audio updates | Spoken updates at each stage, a spatial audio description of the incident, a described diagram, full screen-reader live regions |
| Calm mode | Easy-read summary, no animation, flashing or pulsing, a warning before likely loud moments |
| Language | Everything translated by Mistral (10 languages, including right-to-left Arabic) |

## How Mistral is used

| Step | Model |
|---|---|
| Live commentary or PA audio → text | **Voxtral** (`voxtral-mini-latest`) via `audio.transcriptions` |
| Text → structured VAR update (new incident, stage change, confirmed checklist items, decision) | `mistral-small-latest`, JSON mode |
| Incident → accessible scene script (audio description, easy-read, timed captions, where the key moment happens) | `mistral-small-latest`, JSON mode |
| (Prototype) video frame → scene spec | `mistral-medium-latest` (vision), JSON mode |
| Translation of UI and live content | `mistral-small-latest`, JSON mode, cached |

Every call has a keyword-based fallback, so the demo still runs if the network goes down.

## How the diagram is built

1. **Rolling context:** every commentary transcript and notification goes into a 45-second buffer. Mistral always sees the build-up ("number 7 takes on the full-back… brought down by number 2"), not just the line that triggered the check.
2. **Scene spec, not coordinates:** Mistral describes the incident using a fixed list of **named pitch areas** (for example `box_edge_left`, `final_third_left_wing`) and **actions** (`dribble`, `slide_tackle`, `handball`…). Code turns the areas into positions, so the model never guesses raw coordinates.
3. **Rules check:** the spec is checked against the laws of the game. A penalty foul must be inside the box, so "penalty on the left wing" becomes contact at the left edge of the box. Every correction is shown to fans as an **assumption**, together with a confidence level.
4. **Diagram:** a top-down SVG of the attacking half. It's 27 KB of JavaScript, so it loads instantly on stadium signal and respects reduced-motion settings.

`backend/scripts/` also builds a library of 43 real incidents from **StatsBomb 360** freeze frames (Euro 2024), as groundwork for data-accurate diagrams when a tracking feed is available.

### Full-scale vision
With rights-holder footage, Relay would clip the broadcast around each incident and turn it into player positions (broadcast tracking of this kind already exists, e.g. SkillCorner). The diagram would then be data-accurate instead of estimated. The `/api/vision` endpoint is a prototype: it sends a single frame to Mistral vision and returns the same scene spec.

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
- Ops / source device: http://localhost:5173/?ops. Press **Start listening** once, and it sends the commentary audio to Voxtral in 6-second chunks with no further input. Also has the backup demo match, reset and manual test inputs. Fans and broadcasters never use this page.
- Notifications / live event feeds: `POST /api/notify {"text": "VAR check: possible penalty, Fulham, 63'"}`
- On your phone (same Wi-Fi): `http://<your-laptop-ip>:5173`. The microphone needs HTTPS, so record from the laptop.

**Single-server / deploy:** `npm --prefix frontend run build`, then run uvicorn. FastAPI serves `frontend/dist` at `/`.

## Architecture

```
commentary audio ─► Voxtral ─┐
typed / live feed text ──────┼─► interpret (Mistral JSON) ─► incident state ─► WebSocket ─► every phone
demo simulator ──────────────┘                     │
                                                   └─► enrich (Mistral JSON): audio description,
                                                       easy-read, pitch areas → rules check → 2D diagram
```

- `backend/app/pipeline.py`: text → incident updates
- `backend/app/mistral_ai.py`: all Mistral calls and fallbacks
- `backend/app/scene.py`: pitch areas, rules check, scene building
- `backend/app/templates.py`: checklists, poll options, typical check durations
- `frontend/src/diagram.ts`: 2D incident diagram
- `frontend/src/rules.ts`: "The rule in 10 seconds" panels
- `frontend/src/main.ts`: UI, accessibility behaviour, presenter panel

## Honesty about data

No free source offers live player positions. Diagrams are **estimated from commentary**, and the app says so, along with every assumption it made. The scene format matches StatsBomb coordinates, so a tracking feed could make them data-accurate later.
