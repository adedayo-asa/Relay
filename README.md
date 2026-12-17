# Relay

**Every fan, in the loop.**

Relay keeps every fan informed while VAR is making a decision, whether they're deaf, blind, neurodivergent or don't speak the local language. Fans in the stadium don't get the TV replays, and a deaf fan doesn't hear the referee's announcement. Relay turns live commentary into a clear diagram, the rule being applied, a live status and the decision that every fan can follow in their own way.

Built at Cottage Clásico ’26 for **Challenge 6: Every Fan Welcome** (Mistral).

It has two parts, both driven by the same live feed:
- **Relay for phones:** a mobile web app with the live VAR status, a 2D incident diagram, the rule being applied, and accessibility modes.
- **Relay 3D:** an interactive 3D view of the same incident, **built into the web app** (tap **3D** on the incident card) and also available as a native Godot 4 app. Rotate it, zoom in, or take the referee's view.

## What a fan sees during a VAR check

1. **Their phone buzzes.** "VAR checking possible penalty for Fulham"
2. **A live check screen** with:
   - a stage tracker: check → review advised → ref at monitor → decision
   - an expected wait time
   - a **2D incident diagram**, like a TV pundit graphic: where on the pitch VAR is looking, the players involved and their movements, and the offside or goal line when relevant
   - a **3D view** (tap **3D**): the same incident in 3D, live. The involved players are animated with slow motion at the contact. Drag or pinch to explore, with camera presets including the **referee's eye**. **⭐ Real incident** steps through **11 real Euro 2024 incidents** (including the penalties conceded by Frattesi, Rodri, Kiwior and Upamecano) at exact StatsBomb 360 positions, in each team's kit. The 3D view has a floodlit stadium, about 6,000 fans in tiered stands, running players with jointed limbs, and ball flight for long passes, crosses and shots.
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
demo simulator ──────────────┘                     │                          └─► Relay 3D (Godot)
                                                   └─► enrich (Mistral JSON): audio description,
                                                       easy-read, pitch areas → rules check → 2D diagram / 3D scene
```

- `backend/app/pipeline.py`: text → incident updates
- `backend/app/mistral_ai.py`: all Mistral calls and fallbacks
- `backend/app/scene.py`: pitch areas, rules check, scene building
- `backend/app/templates.py`: checklists, poll options, typical check durations
- `frontend/src/diagram.ts`: 2D incident diagram
- `frontend/src/rules.ts`: "The rule in 10 seconds" panels
- `frontend/src/view3d.ts`: web 3D view (live and real-incident modes)
- `frontend/src/main.ts`: UI, accessibility behaviour, ops page
- `godot/main.gd`: Relay 3D (live WebSocket client, animation, real-incident mode)

## Honesty about data

No free source offers live player positions. Live diagrams and live 3D scenes are **estimated from commentary**, and the app says so, along with every assumption it made. The scene format matches StatsBomb coordinates, so a tracking feed could make them data-accurate later.

## Relay 3D

Relay 3D comes in two forms. They share the same scene logic and the same live feed (the backend WebSocket):
- **In the web app:** `frontend/src/view3d.ts` (Three.js). Tap **3D** on the incident card. It's loaded only when needed, so fans who stay in 2D download just 31 KB.
- **Native:** `godot/` (Godot 4). For a big screen or a future mobile app.

Both have:

- **Live mode:** when a VAR check starts from commentary, it takes over the screen. The players involved are highlighted and animated (run, slide tackle, fall, handball), with slow motion at the moment of contact and players kept from passing through each other. The overlay updates live: check → on-field review → referee at the monitor → **decision**, plus the Mistral summary and every assumption. Positions are **estimated from commentary** and labelled that way. Greyed-out players show a typical team shape, not exact positions.
- **Real-incident mode (`R`):** Croatia v Italy, Euro 2024, 51', a handball by Davide Frattesi, penalty to Croatia. Every player is at the exact position recorded in the **StatsBomb 360 freeze frame**, and the dotted trail is the real ball path from the preceding events. This shows what Relay 3D looks like when it's fed real tracking data.

```bash
/Applications/Godot.app/Contents/MacOS/Godot --path godot        # backend must be running on :8000
RELAY_WS=ws://<laptop-ip>:8000/ws /Applications/Godot.app/Contents/MacOS/Godot --path godot   # another machine
```

| Control | Action |
|---|---|
| Drag / scroll (or touch drag / pinch) | Rotate / zoom |
| `1` `2` `3` `4` | Broadcast, top-down, behind the goal, referee's eye |
| `Space` | Auto-orbit on/off |
| `L` / `R` | Live incident / real StatsBomb incident |

Web real incidents: `python -I backend/scripts/extract_all_incidents.py data/statsbomb/raw frontend/public/real-incidents.json`. Godot incident: `python -I backend/scripts/extract_incident.py data/statsbomb/raw <match_id> <minute> <handball|foul> godot/incident.json`

**At full scale,** Relay 3D would take the league's live player-tracking feed (the kind already used for TV's 3D offside graphics) instead of commentary estimates, so every live incident would be as accurate as the real-incident mode. A Godot web or mobile export would put it on fans' phones.

## Project layout

| Path | What |
|---|---|
| `backend/app/` | FastAPI server, Mistral pipeline, scene spec and rules check, WebSocket feed |
| `backend/scripts/` | StatsBomb download, incident library, real-incident extraction |
| `frontend/` | Mobile web app (Vite + TypeScript), incl. the web 3D view (`src/view3d.ts`, Three.js) |
| `godot/` | Relay 3D (Godot 4.x, GDScript) |
| `data/statsbomb/library.json` | 43 real Euro 2024 incidents with player positions (raw downloads are git-ignored) |

## Roadmap

- **Live tracking feed:** exact positions for live incidents, the same kind of data behind TV's 3D offside graphics
- **Realistic human models:** rigged players with motion-captured running, tackling and falling
- **Audio-described 3D:** the camera follows the spoken description for blind and low-vision fans
- **Native apps:** Godot export to iOS and Android, with push notifications and vibration on every phone

## Credits and data

- **Mistral:** Voxtral (speech-to-text), Mistral Small (understanding, writing, translation), Mistral Medium (vision prototype)
- **StatsBomb open data:** Euro 2024 events and 360 freeze frames, free for non-commercial use under the [StatsBomb user agreement](https://github.com/statsbomb/open-data)
- Team names in the demo match are illustrative. The real-incident mode uses real Euro 2024 data.
