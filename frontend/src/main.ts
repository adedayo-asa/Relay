import "./style.css";
import { HAPTICS, LANGUAGES, announce, buzz, loadPrefs, savePrefs, speak, tr, translateMany } from "./a11y";
import { Replay } from "./replay";
import type { FeedLine, Incident, Prefs, Stage } from "./types";

// ------------------------------------------------------------------ state
let prefs: Prefs = loadPrefs();
let incidents: Incident[] = [];
let feed: FeedLine[] = [];
let viewingId: string | null = null; // incident the fan picked from history
let settingsOpen = !prefs.onboarded;
let connected = false;
let banner: { text: string; until: number } | null = null;
let calmApplied: boolean | null = null;
const seenStage = new Map<string, Stage>();
const voted: Record<string, string> = JSON.parse(localStorage.getItem("relay.voted") || "{}");
const presenter = new URLSearchParams(location.search).has("presenter");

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
  "VAR check", "Review advised", "Ref at monitor", "Building the replay…",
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
    <section id="replayWrap" class="replay-wrap" hidden>
      <div id="replayHost" class="replay-host" aria-hidden="true"></div>
      <div id="badge" class="badge"></div>
      <div id="caption" class="caption" aria-hidden="true"></div>
    </section>
    <div id="bottom"></div>
  </main>
  ${presenter ? `<aside id="presenter" class="presenter"></aside>` : ""}
`;
const top = document.getElementById("top")!;
const bottom = document.getElementById("bottom")!;
const replayWrap = document.getElementById("replayWrap")!;
const captionEl = document.getElementById("caption")!;
const badgeEl = document.getElementById("badge")!;

const replay = new Replay(document.getElementById("replayHost")!);
replay.onTime = (t, scene) => {
  const inc = current();
  if (!inc || !prefs.captions) {
    captionEl.textContent = "";
    return;
  }
  let text = "";
  for (const c of inc.captions) if (c.t <= t) text = c.text;
  if (inc.decision && t >= scene.key_moment + 0.8) text = `Decision: ${inc.decision.text}`;
  captionEl.textContent = tr(text, prefs.lang);
};

// ------------------------------------------------------------------ helpers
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
    inc.decision?.text ?? "", ...inc.checklist, ...inc.poll_options, ...inc.captions.map((c) => c.text),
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
  document.documentElement.lang = prefs.lang;
  document.documentElement.dir = prefs.lang === "ar" ? "rtl" : "ltr";
  document.body.classList.toggle("calm", prefs.calm);
  const conn = document.getElementById("conn")!;
  conn.textContent = tr(connected ? "Live" : "Offline", prefs.lang);
  conn.className = `conn ${connected ? "on" : "off"}`;

  if (settingsOpen) {
    replayWrap.hidden = true;
    bottom.innerHTML = "";
    top.innerHTML = renderSettings();
    bindSettings();
    return;
  }

  const inc = current();
  if (!inc) {
    replayWrap.hidden = true;
    top.innerHTML = `
      ${renderBanner()}
      <section class="card idle">
        <div class="pulse" aria-hidden="true"></div>
        <h1>${T("No VAR checks right now")}</h1>
        <p>${T("We'll buzz you the moment a check starts.")}</p>
      </section>`;
    bottom.innerHTML = renderFeed();
    bindCommon();
    return;
  }

  replay.load(inc.scene);
  if (calmApplied !== prefs.calm) {
    replay.speed = prefs.calm ? 0.5 : 1;
    calmApplied = prefs.calm;
  }
  replayWrap.hidden = false;
  badgeEl.textContent = tr(inc.scene.accuracy === "data" ? "Data-accurate" : "Illustrative reconstruction", prefs.lang);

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
    <div class="controls" role="group" aria-label="${T("Replay")}">
      <button id="rPlay">${replay.playing ? "❚❚" : "▶"} ${T("Replay")}</button>
      <button id="rSlow" aria-pressed="${replay.speed < 1}">🐢 ${T("Slow")}</button>
      <button id="rView">${T(replay.view === "top" ? "Broadcast view" : "Top view")}</button>
    </div>
    <section class="card">
      <p class="what">${esc(tr(inc.what_happened, prefs.lang))}</p>
      ${inc.audio_description ? `<button class="wide" id="describe">🔈 ${T("Describe the replay")}</button>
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
    ${renderPoll(inc)}
    ${renderFeed()}
    ${renderHistory()}`;
  bindCommon();
  bindIncident(inc);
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
      replay.restart();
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
  document.getElementById("rPlay")!.addEventListener("click", () => {
    if (replay.playing) replay.playing = false;
    else replay.playing = true;
    render();
  });
  document.getElementById("rSlow")!.addEventListener("click", () => {
    replay.speed = replay.speed < 1 ? 1 : prefs.calm ? 0.25 : 0.4;
    render();
  });
  document.getElementById("rView")!.addEventListener("click", () => {
    replay.view = replay.view === "top" ? "broadcast" : "top";
    render();
  });
  document.getElementById("describe")?.addEventListener("click", () => {
    replay.restart();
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
    viewingId = null;
    replay.restart();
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

// ------------------------------------------------------------------ presenter panel (?presenter)
async function setupPresenter() {
  const el = document.getElementById("presenter");
  if (!el) return;
  const health = await fetch("/api/health").then((r) => r.json()).catch(() => null);
  el.innerHTML = `
    <h2>Presenter</h2>
    <p class="muted">Mistral: ${health?.mistral ? `✅ ${esc(health.chat_model)} + ${esc(health.stt_model)}` : "⚠️ no key, using fallback"}</p>
    <textarea id="pText" rows="3" placeholder="Type commentary, e.g. VAR are checking a possible penalty for Fulham"></textarea>
    <div class="row"><button id="pSend">Send text</button><button id="pMic">🎙 Record (Voxtral)</button></div>
    <div class="row"><button id="pSim">▶ Demo match</button><button id="pReset">Reset</button></div>
    <p id="pOut" class="muted"></p>`;
  const out = el.querySelector("#pOut")!;
  const post = (url: string, body?: unknown) =>
    fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined }).then((r) => r.json());
  el.querySelector("#pSend")!.addEventListener("click", async () => {
    const ta = el.querySelector<HTMLTextAreaElement>("#pText")!;
    if (!ta.value.trim()) return;
    out.textContent = "…";
    const r = await post("/api/commentary", { text: ta.value });
    out.textContent = `→ ${r.action} (${r.source})`;
    ta.value = "";
  });
  el.querySelector("#pSim")!.addEventListener("click", async () => {
    const r = await post("/api/sim/start", { speed: 1 });
    out.textContent = r.started ? "Demo match running" : "Already running";
  });
  el.querySelector("#pReset")!.addEventListener("click", async () => {
    await post("/api/reset");
    viewingId = null;
    seenStage.clear();
    out.textContent = "Reset";
  });

  let rec: MediaRecorder | null = null;
  const mic = el.querySelector<HTMLButtonElement>("#pMic")!;
  mic.addEventListener("click", async () => {
    if (rec && rec.state === "recording") {
      rec.stop();
      return;
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks: Blob[] = [];
    rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      mic.textContent = "🎙 Record (Voxtral)";
      out.textContent = "Transcribing with Voxtral…";
      const type = rec!.mimeType || "audio/webm";
      const fd = new FormData();
      fd.append("file", new Blob(chunks, { type }), type.includes("mp4") ? "clip.mp4" : "clip.webm");
      const r = await fetch("/api/transcribe", { method: "POST", body: fd }).then((r) => r.json());
      out.textContent = r.text ? `“${r.text}” → ${r.action}` : `Error: ${r.detail ?? "no speech"}`;
    };
    rec.start();
    mic.textContent = "■ Stop & send";
    out.textContent = "Recording… speak the commentary";
  });
}

render();
connect();
setupPresenter();
ensureTranslated();
