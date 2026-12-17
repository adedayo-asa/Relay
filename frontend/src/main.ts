import "./style.css";
import { HAPTICS, LANGUAGES, announce, buzz, loadPrefs, savePrefs, speak, tr, translateMany } from "./a11y";
import { renderDiagram, zoneName } from "./diagram";
import { RULES, ruleStrings } from "./rules";
import type { RealIncident, View3D } from "./view3d";
import type { FeedLine, Incident, Prefs, Stage } from "./types";

// ------------------------------------------------------------------ state
let prefs: Prefs = loadPrefs();
let incidents: Incident[] = [];
let feed: FeedLine[] = [];
let viewingId: string | null = null; // incident the fan picked from history
let settingsOpen = !prefs.onboarded;
let connected = false;
let banner: { text: string; until: number } | null = null;
const seenStage = new Map<string, Stage>();
const voted: Record<string, string> = JSON.parse(localStorage.getItem("relay.voted") || "{}");
const ops = new URLSearchParams(location.search).has("ops");
const STAGES: { id: Stage; label: string }[] = [
  { id: "check", label: "VAR check" },
  { id: "on_field_review", label: "Review advised" },
  { id: "at_monitor", label: "Ref at monitor" },
  { id: "decision", label: "Decision" },
];

// Fixed interface strings, translated once per language via Mistral.
const UI = [
  "Live", "Offline", "Settings", "How do you want updates?", "Captions", "Big text captions on the replay",
  "Audio updates", "Spoken updates and audio description", "Calm mode", "Plain language, slower replay, warnings before loud moments",
  "Vibrate", "Buzz on new checks and decisions", "Language", "Start", "Save",
  "No VAR checks right now", "We'll buzz you the moment a check starts.", "Illustrative reconstruction",
  "Replay", "Slow", "Top view", "Broadcast view", "Describe the replay", "What VAR is checking",
  "What would you give?", "Thanks, your vote is in", "Fans in the ground voted", "Decision", "Earlier today",
  "Checks like this usually take about", "seconds", "elapsed", "Decision coming soon. The crowd may get loud.",
  "In simple words", "What the commentary said", "Confirmed", "Ruled out", "Still checking", "Back to live",
  "VAR check", "Review advised", "Ref at monitor", "Building the replay from the commentary…",
  "How this replay was built", "Assumed", "Confidence: low", "Confidence: medium", "Confidence: high",
  "Built by Mistral from the last 45 seconds of commentary and notifications.",
  "Explore a real incident in 3D", "Live · estimated from commentary, not tracking data · highlighted: players involved",
  "How this diagram was made", "Describe the incident", "The rule in 10 seconds", "Where", "Play again",
  "Attacking team", "Defending team", "Where VAR is looking", "Diagram of the incident", "goes down",
  "Offside line (second-last defender)", "Goal line", "dribbles", "runs", "passes", "crosses", "shoots",
  "heads", "tackles", "slide tackle", "ball hits arm", "blocks", "saves", "pushes", "pulls",
  ...ruleStrings(),
];

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const T = (s: string) => esc(tr(s, prefs.lang));

// ------------------------------------------------------------------ layout
const app = document.getElementById("app")!;
app.innerHTML = `
  <header class="bar">
    <div class="brand"><span class="logo" aria-hidden="true">◉</span> Relay</div>
    <div class="bar-right">
      <span id="conn" class="conn"></span>
      <button id="settingsBtn" class="ghost" aria-label="Settings">⚙︎</button>
    </div>
  </header>
  <main id="main" tabindex="-1">
    <div id="top"></div>
    <section id="diagramWrap" class="card diagram-wrap" hidden>
      <div class="dhead"><h2 id="dZone"></h2>
        <div class="seg" role="group" aria-label="View">
          <button id="v2d" aria-pressed="true">2D</button><button id="v3d" aria-pressed="false">3D</button>
        </div>
      </div>
      <div id="diagramHost"></div>
      <div id="view3dWrap" hidden>
        <div id="view3dHost" class="view3d" aria-hidden="true"></div>
        <div id="v3dBadge" class="v3d-badge"></div>
        <div class="v3d-controls" role="group" aria-label="3D camera">
          <button data-cam="1">Broadcast</button><button data-cam="2">Top</button>
          <button data-cam="3">Behind goal</button><button data-cam="4">Referee</button>
          <button id="v3dReal">⭐ Real incident</button><button id="v3dLive">● Live</button>
        </div>
        <p class="muted small">Drag to rotate · scroll or pinch to zoom</p>
      </div>
      <button id="dReplay" class="ghost">↻ <span id="dReplayLbl"></span></button>
      <div class="legend" aria-hidden="true"><span class="lg att"></span><span id="lgAtt"></span><span class="lg def"></span><span id="lgDef"></span><span class="lg zone"></span><span id="lgZone"></span></div>
    </section>
    <div id="bottom"></div>
  </main>
  ${ops ? `<aside id="presenter" class="presenter"></aside>` : ""}
`;
const top = document.getElementById("top")!;
const bottom = document.getElementById("bottom")!;
const diagramWrap = document.getElementById("diagramWrap")!;
const diagramHost = document.getElementById("diagramHost")!;
let diagramKey = "";
let view3d: View3D | null = null;
let use3d = false;
let showingReal = false;
let realIncidents: RealIncident[] = [];
let realIdx = -1;
const view3dWrap = document.getElementById("view3dWrap")!;
const v3dBadge = document.getElementById("v3dBadge")!;

async function set3d(on: boolean) {
  use3d = on;
  document.getElementById("v2d")!.setAttribute("aria-pressed", String(!on));
  document.getElementById("v3d")!.setAttribute("aria-pressed", String(on));
  diagramHost.hidden = on;
  document.getElementById("dReplay")!.hidden = on;
  view3dWrap.hidden = !on;
  if (on) {
    if (!view3d) {
      // Loaded on demand: fans who stay in 2D never download the 3D engine.
      const { View3D } = await import("./view3d");
      view3d = new View3D(document.getElementById("view3dHost")!);
    }
    view3d.start();
    diagramKey = "";
  } else {
    view3d?.stop();
  }
  render();
}

async function showReal() {
  if (!realIncidents.length) realIncidents = await fetch("/real-incidents.json").then((r) => r.json());
  // Each press shows the next real incident (penalties first).
  realIdx = (realIdx + 1) % realIncidents.length;
  showingReal = true;
  if (!use3d) await set3d(true);
  diagramWrap.hidden = false;
  const d = realIncidents[realIdx];
  view3d!.showReal(d);
  document.getElementById("v3dReal")!.textContent = `⭐ Real incident ${realIdx + 1}/${realIncidents.length} ›`;
  v3dBadge.textContent = tr(`Real incident · exact positions (StatsBomb 360) · ${d.title}`, prefs.lang);
  document.getElementById("dZone")!.textContent =
    `${d.kind === "handball" ? "Handball" : "Foul"}: ${d.fouler} (${d.defending_team}). ${d.penalty_awarded ? "Penalty awarded" : "No penalty"} to ${d.attacking_team}.`;
}

document.getElementById("v2d")!.addEventListener("click", () => set3d(false));
document.getElementById("v3d")!.addEventListener("click", () => set3d(true));
document.getElementById("v3dReal")!.addEventListener("click", () => showReal());
document.getElementById("v3dLive")!.addEventListener("click", () => {
  showingReal = false;
  diagramKey = "";
  const inc = current();
  if (inc) updateDiagram(inc, true);
  render();
});
document.querySelectorAll<HTMLButtonElement>("[data-cam]").forEach((b) =>
  b.addEventListener("click", () => {
    const presets: Record<string, [number, number, number]> = {
      "1": [-0.9, 0.42, 24], "2": [0, 1.5, 40], "3": [Math.PI / 2, 0.25, 22], "4": [-Math.PI / 2 + 0.3, 0.12, 14],
    };
    view3d?.preset(...presets[b.dataset.cam!]);
  }),
);

function updateDiagram(inc: Incident, force = false) {
  if (use3d && view3d) {
    view3d.calm = prefs.calm;
    if (!showingReal) {
      view3d.showLive(inc.id, inc.scene);
      v3dBadge.textContent = tr("Live · estimated from commentary, not tracking data · highlighted: players involved", prefs.lang);
    }
  }
  const animate = !prefs.calm && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const k = JSON.stringify([inc.id, inc.scene, prefs.lang, animate, tr("goes down", prefs.lang)]);
  if (!force && k === diagramKey) return;
  diagramKey = k;
  diagramHost.innerHTML = renderDiagram(inc, { animate, tr: (x) => tr(x, prefs.lang) });
  const zone = zoneName((inc as any).spec?.key_zone);
  if (showingReal) return;
  document.getElementById("dZone")!.textContent = zone ? `${tr("Where", prefs.lang)}: ${tr(zone, prefs.lang)}` : tr("Where", prefs.lang);
  document.getElementById("dReplayLbl")!.textContent = tr("Play again", prefs.lang);
  document.getElementById("lgAtt")!.textContent = tr(inc.team ? `${inc.team} (attacking)` : "Attacking team", prefs.lang);
  document.getElementById("lgDef")!.textContent = tr("Defending team", prefs.lang);
  document.getElementById("lgZone")!.textContent = tr("Where VAR is looking", prefs.lang);
}

document.getElementById("dReplay")!.addEventListener("click", () => {
  const inc = current();
  if (inc) updateDiagram(inc, true);
});

function current(): Incident | null {
  if (viewingId) return incidents.find((i) => i.id === viewingId) ?? null;
  const active = [...incidents].reverse().find((i) => i.stage !== "decision");
  return active ?? incidents[incidents.length - 1] ?? null;
}

function stageIndex(s: Stage) {
  return STAGES.findIndex((x) => x.id === s);
}

function incidentStrings(inc: Incident): string[] {
  return [
    inc.headline, inc.what_happened, inc.easy_read, inc.audio_description ?? "", inc.last_caption ?? "",
    inc.decision?.text ?? "", inc.scene.based_on ?? "", zoneName((inc as any).spec?.key_zone),
    inc.team ? `${inc.team} (attacking)` : "", ...(inc.scene.assumptions ?? []), ...inc.checklist, ...inc.poll_options, ...inc.captions.map((c) => c.text),
  ].filter(Boolean);
}

async function ensureTranslated() {
  if (prefs.lang === "en") return;
  const inc = current();
  await translateMany([...UI, ...(inc ? incidentStrings(inc) : [])], prefs.lang);
  render();
}

async function say(text: string | null | undefined, interrupt = false) {
  if (!text) return;
  const [t] = await translateMany([text], prefs.lang);
  speak(prefs, t, interrupt);
}

async function shout(text: string, urgent = false) {
  const [t] = await translateMany([text], prefs.lang);
  announce(t, urgent);
}

// ------------------------------------------------------------------ render
function render() {
  renderInner();
}

function renderInner() {
  document.documentElement.lang = prefs.lang;
  document.documentElement.dir = prefs.lang === "ar" ? "rtl" : "ltr";
  document.body.classList.toggle("calm", prefs.calm);
  const conn = document.getElementById("conn")!;
  conn.textContent = tr(connected ? "Live" : "Offline", prefs.lang);
  conn.className = `conn ${connected ? "on" : "off"}`;

  if (settingsOpen) {
    diagramWrap.hidden = true;
    bottom.innerHTML = "";
    top.innerHTML = renderSettings();
    bindSettings();
    return;
  }

  const inc = current();
  if (!inc) {
    diagramWrap.hidden = true;
    top.innerHTML = `
      ${renderBanner()}
      <section class="card idle">
        <div class="pulse" aria-hidden="true"></div>
        <h1>${T("No VAR checks right now")}</h1>
        <p>${T("We'll buzz you the moment a check starts.")}</p>
        <button id="idleReal" class="wide">⭐ ${T("Explore a real incident in 3D")}</button>
      </section>`;
    document.getElementById("idleReal")!.addEventListener("click", () => showReal());
    diagramWrap.hidden = !showingReal;
    bottom.innerHTML = renderFeed();
    bindCommon();
    return;
  }

  diagramWrap.hidden = false;
  updateDiagram(inc);

  const si = stageIndex(inc.stage);
  const decided = !!inc.decision;
  const elapsed = Math.round(((decided ? inc.decision!.at : Date.now() / 1000) - inc.created));
  const pct = Math.min(100, (elapsed / inc.typical_seconds) * 100);

  top.innerHTML = `
    ${renderBanner()}
    ${viewingId ? `<button class="ghost back" id="backLive">← ${T("Back to live")}</button>` : ""}
    <section class="card head ${decided ? "decided" : "live"}">
      <ol class="stepper" aria-label="VAR stages">
        ${STAGES.map((s, i) => `<li class="${i < si ? "done" : i === si ? "now" : ""}" ${i === si ? 'aria-current="step"' : ""}>
          <span class="dot" aria-hidden="true"></span><span>${T(s.label)}</span></li>`).join("")}
      </ol>
      <h1 id="headline">${esc(tr(inc.headline, prefs.lang))}${inc.minute ? ` <small>${inc.minute}'</small>` : ""}</h1>
      ${decided ? renderVerdict(inc) : `
        <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="${inc.typical_seconds}" aria-valuenow="${elapsed}">
          <div class="fill" style="width:${pct}%"></div>
        </div>
        <p class="muted"><span id="elapsed">${elapsed}</span>s ${T("elapsed")} · ${T("Checks like this usually take about")} ${inc.typical_seconds} ${T("seconds")}</p>`}
      ${prefs.calm && inc.stage === "at_monitor" && !decided ? `<div class="warn" role="alert">🔊 ${T("Decision coming soon. The crowd may get loud.")}</div>` : ""}
    </section>`;

  bottom.innerHTML = `
    <section class="card">
      <p class="what">${esc(tr(inc.what_happened, prefs.lang))}</p>
      ${inc.audio_description ? `<button class="wide" id="describe">🔈 ${T("Describe the incident")}</button>
        <p class="sr-only">${esc(tr(inc.audio_description, prefs.lang))}</p>` : ""}
    </section>
    ${prefs.calm || prefs.audio ? `<section class="card easy"><h2>${T("In simple words")}</h2><p>${esc(tr(inc.easy_read, prefs.lang))}</p></section>` : ""}
    <section class="card">
      <h2>${T("What VAR is checking")}</h2>
      <ul class="checklist">
        ${inc.checklist.map((q) => {
          const st = inc.checklist_status[q] ?? "pending";
          const icon = st === "yes" ? "✓" : st === "no" ? "✕" : "…";
          const lbl = st === "yes" ? "Confirmed" : st === "no" ? "Ruled out" : "Still checking";
          return `<li class="${st}"><span class="ic" aria-hidden="true">${icon}</span><span>${esc(tr(q, prefs.lang))}</span><span class="sr-only">${T(lbl)}</span></li>`;
        }).join("")}
      </ul>
    </section>
    ${renderRule(inc)}
    ${renderPoll(inc)}
    ${renderBuilt(inc)}
    ${renderFeed()}
    ${renderHistory()}`;
  bindCommon();
  bindIncident(inc);
}

function renderRule(inc: Incident) {
  const r = RULES[inc.incident_type];
  if (!r) return "";
  return `<section class="card rule">
    <h2>⚖️ ${T("The rule in 10 seconds")}</h2>
    <h3>${T(r.title)}</h3>
    <div class="rule-svg">${r.svg}</div>
    <ol>${r.points.map((pt) => `<li>${T(pt)}</li>`).join("")}</ol>
  </section>`;
}

function renderBuilt(inc: Incident) {
  const sc = inc.scene;
  const notes = sc.assumptions ?? [];
  return `<details class="card built" ${notes.length ? "open" : ""}>
    <summary>${T("How this diagram was made")} · <span class="conf ${esc(sc.confidence)}">${T(`Confidence: ${sc.confidence ?? "medium"}`)}</span></summary>
    <ul>
      ${sc.based_on ? `<li>${esc(tr(sc.based_on, prefs.lang))}</li>` : ""}
      ${notes.map((n) => `<li>${T("Assumed")}: ${esc(tr(n, prefs.lang))}</li>`).join("")}
      <li>${T("Built by Mistral from the last 45 seconds of commentary and notifications.")}</li>
    </ul></details>`;
}

function renderBanner() {
  if (!banner || Date.now() > banner.until) return "";
  return `<div class="banner" role="status">📣 ${esc(banner.text)}</div>`;
}

function renderVerdict(inc: Incident) {
  return `<div class="verdict" role="status"><span class="muted">${T("Decision")}</span><strong>${esc(tr(inc.decision!.text, prefs.lang))}</strong></div>`;
}

function renderPoll(inc: Incident) {
  const total = Object.values(inc.poll).reduce((a, b) => a + b, 0);
  const closed = !!inc.decision;
  const mine = voted[inc.id];
  if (closed || mine) {
    return `<section class="card"><h2>${T(closed ? "Fans in the ground voted" : "Thanks, your vote is in")}</h2>
      ${inc.poll_options.map((o) => {
        const n = inc.poll[o] ?? 0;
        const p = total ? Math.round((n / total) * 100) : 0;
        return `<div class="bar-row ${mine === o ? "mine" : ""}"><span>${esc(tr(o, prefs.lang))}</span><div class="bar-track"><div style="width:${p}%"></div></div><b>${p}%</b></div>`;
      }).join("")}</section>`;
  }
  return `<section class="card"><h2>${T("What would you give?")}</h2>
    <div class="poll">${inc.poll_options.map((o) => `<button data-vote="${esc(o)}">${esc(tr(o, prefs.lang))}</button>`).join("")}</div></section>`;
}

function renderFeed() {
  if (!feed.length) return "";
  return `<section class="card"><h2>${T("What the commentary said")}</h2>
    <ul class="feed">${feed.slice(-4).reverse().map((l) => `<li><span class="src">${esc(l.source)}</span>${esc(l.text)}</li>`).join("")}</ul></section>`;
}

function renderHistory() {
  const done = incidents.filter((i) => i.decision && i.id !== current()?.id);
  if (!done.length) return "";
  return `<section class="card"><h2>${T("Earlier today")}</h2><ul class="history">
    ${done.map((i) => `<li><button data-view="${i.id}">${i.minute ? `${i.minute}' · ` : ""}${esc(tr(i.headline, prefs.lang))} → <b>${esc(tr(i.decision!.text, prefs.lang))}</b></button></li>`).join("")}
  </ul></section>`;
}

function renderSettings() {
  const toggle = (k: keyof Prefs, title: string, sub: string) => `
    <label class="toggle"><input type="checkbox" data-pref="${k}" ${prefs[k] ? "checked" : ""}/>
      <span><b>${T(title)}</b><small>${T(sub)}</small></span></label>`;
  return `<section class="card settings">
    <h1>${T("How do you want updates?")}</h1>
    ${toggle("captions", "Captions", "Big text captions on the replay")}
    ${toggle("audio", "Audio updates", "Spoken updates and audio description")}
    ${toggle("calm", "Calm mode", "Plain language, slower replay, warnings before loud moments")}
    ${toggle("vibrate", "Vibrate", "Buzz on new checks and decisions")}
    <label class="select"><b>${T("Language")}</b>
      <select id="lang">${LANGUAGES.map((l) => `<option value="${l.code}" ${l.code === prefs.lang ? "selected" : ""}>${l.name}</option>`).join("")}</select>
    </label>
    <button class="primary wide" id="saveSettings">${T(prefs.onboarded ? "Save" : "Start")}</button>
  </section>`;
}

// ------------------------------------------------------------------ events
function bindSettings() {
  top.querySelectorAll<HTMLInputElement>("[data-pref]").forEach((el) =>
    el.addEventListener("change", () => {
      (prefs as any)[el.dataset.pref!] = el.checked;
      savePrefs(prefs);
      render();
    }),
  );
  top.querySelector<HTMLSelectElement>("#lang")!.addEventListener("change", async (e) => {
    prefs.lang = (e.target as HTMLSelectElement).value;
    savePrefs(prefs);
    await ensureTranslated();
    render();
  });
  top.querySelector("#saveSettings")!.addEventListener("click", () => {
    prefs.onboarded = true;
    savePrefs(prefs);
    settingsOpen = false;
    // A user gesture unlocks speech on mobile browsers.
    if (prefs.audio) say("Relay is on. We'll tell you when VAR checks something.");
    render();
  });
}

function bindCommon() {
  document.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((b) =>
    b.addEventListener("click", () => {
      viewingId = b.dataset.view!;
      diagramKey = "";
      ensureTranslated();
      render();
    }),
  );
  document.getElementById("backLive")?.addEventListener("click", () => {
    viewingId = null;
    render();
  });
}

function bindIncident(inc: Incident) {
  document.getElementById("describe")?.addEventListener("click", () => {
    speak({ ...prefs, audio: true }, tr(inc.audio_description ?? "", prefs.lang), true);
  });
  document.querySelectorAll<HTMLButtonElement>("[data-vote]").forEach((b) =>
    b.addEventListener("click", async () => {
      const option = b.dataset.vote!;
      voted[inc.id] = option;
      localStorage.setItem("relay.voted", JSON.stringify(voted));
      await fetch(`/api/poll/${inc.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ option }) });
      render();
    }),
  );
}

document.getElementById("settingsBtn")!.addEventListener("click", () => {
  settingsOpen = !settingsOpen;
  render();
});

setInterval(() => {
  const el = document.getElementById("elapsed");
  const inc = current();
  if (el && inc && !inc.decision) el.textContent = String(Math.round(Date.now() / 1000 - inc.created));
  if (banner && Date.now() > banner.until) {
    banner = null;
    render();
  }
}, 1000);

// ------------------------------------------------------------------ live updates
function upsert(inc: Incident) {
  const i = incidents.findIndex((x) => x.id === inc.id);
  if (i >= 0) incidents[i] = inc;
  else incidents.push(inc);
}

function onIncident(inc: Incident, alert?: { caption?: string; audio?: string; stage_changed?: boolean }) {
  const prev = seenStage.get(inc.id);
  upsert(inc);
  seenStage.set(inc.id, inc.stage);

  if (prev === undefined) {
    showingReal = false; // a new live check takes over the 3D view
    viewingId = null;
    diagramKey = "";
    banner = { text: tr(inc.headline, prefs.lang), until: Date.now() + 6000 };
    buzz(prefs, HAPTICS.newCheck);
    shout(inc.headline, true);
    say(alert?.audio || inc.headline, true);
  } else if (prev !== inc.stage) {
    if (inc.stage === "decision" && inc.decision) {
      buzz(prefs, HAPTICS.decision);
      banner = { text: `${tr("Decision", prefs.lang)}: ${tr(inc.decision.text, prefs.lang)}`, until: Date.now() + 8000 };
      shout(`Decision: ${inc.decision.text}`, true);
      say(`Decision: ${inc.decision.text}. ${alert?.audio ?? ""}`, true);
    } else {
      buzz(prefs, inc.stage === "at_monitor" && prefs.calm ? HAPTICS.decisionSoon : HAPTICS.stage);
      const label = STAGES[stageIndex(inc.stage)].label;
      shout(alert?.caption || label);
      say(alert?.audio || label);
      if (inc.stage === "at_monitor" && prefs.calm) say("Decision coming soon. The crowd may get loud.");
    }
  } else if (alert?.audio) {
    shout(alert.caption || alert.audio);
    say(alert.audio);
  }
  ensureTranslated();
  render();
}

function connect() {
  const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  let ping: number | undefined;
  ws.onopen = () => {
    connected = true;
    ping = window.setInterval(() => ws.readyState === 1 && ws.send("ping"), 20000);
    render();
  };
  ws.onclose = () => {
    connected = false;
    clearInterval(ping);
    render();
    setTimeout(connect, 1500);
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "snapshot") {
      incidents = msg.state.incidents;
      feed = msg.state.feed;
      incidents.forEach((i) => seenStage.set(i.id, i.stage));
      ensureTranslated();
      render();
    } else if (msg.type === "incident") {
      onIncident(msg.incident, msg.alert);
    } else if (msg.type === "feed") {
      feed.push(msg.line);
      if (!settingsOpen) render();
    } else if (msg.type === "poll") {
      const inc = incidents.find((i) => i.id === msg.id);
      if (inc) {
        inc.poll = msg.poll;
        render();
      }
    }
  };
}

// ------------------------------------------------------------------ ops page (?ops)
// Not for fans or broadcasters. In the real setup a source device sits on the broadcast or
// radio commentary feed and listens continuously; nobody presses anything during the match.
async function setupOps() {
  const el = document.getElementById("presenter");
  if (!el) return;
  const health = await fetch("/api/health").then((r) => r.json()).catch(() => null);
  el.innerHTML = `
    <h2>Ops · source device</h2>
    <p class="muted">Mistral: ${health?.mistral ? `✅ ${esc(health.chat_model)} + ${esc(health.stt_model)}` : "⚠️ no key, using fallback"}</p>
    <button id="pListen" class="primary wide">🎧 Start listening to commentary</button>
    <p class="muted">Sends the commentary audio to Voxtral in 6-second chunks, hands-free. Play the broadcast or radio near this device.</p>
    <div class="row"><button id="pSim">▶ Backup demo match</button><button id="pReset">Reset</button></div>
    <details><summary class="muted">Manual inputs (testing)</summary>
      <textarea id="pText" rows="2" placeholder="Commentary line or notification text"></textarea>
      <div class="row"><button id="pSend">Send as commentary</button><button id="pNotify">Send as notification</button></div>
    </details>
    <ol id="pLog" class="feed muted"></ol>`;
  const log = (msg: string) => {
    const li = document.createElement("li");
    li.textContent = msg;
    el.querySelector("#pLog")!.prepend(li);
  };
  const post = (url: string, body?: unknown) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
  const ta = el.querySelector<HTMLTextAreaElement>("#pText")!;
  const sendText = async (url: string) => {
    if (!ta.value.trim()) return;
    const r = await post(url, { text: ta.value });
    log(`“${ta.value}” → ${r.action} (${r.source})`);
    ta.value = "";
  };
  el.querySelector("#pSend")!.addEventListener("click", () => sendText("/api/commentary"));
  el.querySelector("#pNotify")!.addEventListener("click", () => sendText("/api/notify"));
  el.querySelector("#pSim")!.addEventListener("click", async () => {
    const r = await post("/api/sim/start", { speed: 1 });
    log(r.started ? "Backup demo match running" : "Already running");
  });
  el.querySelector("#pReset")!.addEventListener("click", async () => {
    await post("/api/reset");
    viewingId = null;
    seenStage.clear();
    log("Reset");
  });

  // Continuous listening: record back-to-back 6 s clips so each is a standalone file.
  const btn = el.querySelector<HTMLButtonElement>("#pListen")!;
  let stream: MediaStream | null = null;
  let listening = false;
  const recordChunk = () => {
    if (!listening || !stream) return;
    const rec = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      recordChunk(); // start the next clip immediately
      const type = rec.mimeType || "audio/webm";
      const fd = new FormData();
      fd.append("file", new Blob(chunks, { type }), type.includes("mp4") ? "clip.mp4" : "clip.webm");
      try {
        const r = await fetch("/api/transcribe?source=commentary", { method: "POST", body: fd }).then((r) => r.json());
        if (r.text) log(`🎧 “${r.text}” → ${r.action}`);
        else if (r.detail) log(`⚠️ ${r.detail}`);
      } catch (err) {
        log(`⚠️ ${err}`);
      }
    };
    rec.start();
    setTimeout(() => rec.state === "recording" && rec.stop(), 6000);
  };
  btn.addEventListener("click", async () => {
    if (listening) {
      listening = false;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      btn.textContent = "🎧 Start listening to commentary";
      log("Stopped listening");
      return;
    }
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: true } });
    listening = true;
    btn.textContent = "■ Stop listening";
    log("Listening… (Voxtral, 6 s chunks)");
    recordChunk();
  });
}

render();
connect();
setupOps();
ensureTranslated();
