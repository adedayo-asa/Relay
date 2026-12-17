import type { Incident, ScenePlayer } from "./types";

/**
 * 2D incident diagram, like a TV pundit graphic. The attacking team plays UP the screen,
 * so "left" on screen is the attacking team's left. Pitch coords: x 0-120, y 0-80.
 * Screen: X = y, Y = 121 - x (only the attacking half is drawn).
 */
const SX = (y: number) => y;
const SY = (x: number) => 121 - x;

const KIT = {
  attack: { fill: "#f7f7f7", text: "#111" },
  defence: { fill: "#c8102e", text: "#fff" },
  keeper: { fill: "#22c55e", text: "#0b0f14" },
};

const ACTION_LABEL: Record<string, string> = {
  dribble: "dribbles", run: "runs", pass: "passes", cross: "crosses", shoot: "shoots", header: "heads",
  tackle: "tackles", slide_tackle: "slide tackle", handball: "ball hits arm", block: "blocks", save: "saves",
  stand: "", push: "pushes", pull: "pulls",
};

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function zoneName(zone: string | undefined | null): string {
  if (!zone) return "";
  return zone.replace(/_/g, " ").replace("box edge", "edge of the box,").replace(/,\s*centre$/, " (centre)")
    .replace(/^box (left|right|centre)$/, "inside the box, $1").replace("final third", "final third,")
    .replace(/,\s*$/, "");
}

function pitch(): string {
  const l = 'stroke="#fff" stroke-width="0.35" fill="none" opacity="0.9"';
  let stripes = "";
  for (let i = 0; i < 7; i++) stripes += `<rect x="-2" y="${i * 10}" width="84" height="10" fill="${i % 2 ? "#2e7d32" : "#34883a"}"/>`;
  return `
    <rect x="-2" y="-3" width="84" height="72" fill="#2e7d32"/>${stripes}
    <rect x="0" y="1" width="80" height="60" ${l}/>
    <rect x="${SX(18)}" y="${SY(120)}" width="44" height="18" ${l}/>
    <rect x="${SX(30)}" y="${SY(120)}" width="20" height="6" ${l}/>
    <path d="M ${SX(32)} ${SY(102)} A 10 10 0 0 0 ${SX(48)} ${SY(102)}" ${l}/>
    <circle cx="${SX(40)}" cy="${SY(108)}" r="0.45" fill="#fff"/>
    <path d="M ${SX(30)} ${SY(60)} A 10 10 0 0 1 ${SX(50)} ${SY(60)}" ${l}/>
    <rect x="${SX(36)}" y="-1.2" width="8" height="2.2" fill="none" stroke="#fff" stroke-width="0.4"/>`;
}

function player(p: ScenePlayer, animate: boolean, lang: (s: string) => string): string {
  const kit = p.keeper ? KIT.keeper : KIT[p.team];
  const [, x0, y0] = p.path[0];
  const [, x1, y1] = p.path[Math.min(1, p.path.length - 1)];
  const sx0 = SX(y0), sy0 = SY(x0), sx1 = SX(y1), sy1 = SY(x1);
  const moved = Math.hypot(sx1 - sx0, sy1 - sy0) > 2.5;
  const arrowColor = p.team === "attack" ? "#ffffff" : "#ff6b81";
  const label = [ACTION_LABEL[p.action ?? ""] ?? "", p.after === "fall" ? "goes down" : ""].filter(Boolean).join(", ");
  const dot = `
    <circle r="2.3" fill="${kit.fill}" stroke="#ffd166" stroke-width="0.5"/>
    <text y="0.95" text-anchor="middle" font-size="2.6" font-weight="800" fill="${kit.text}">${esc(p.label || "?")}</text>`;
  const anim = animate && moved
    ? `<animateMotion dur="2.2s" fill="freeze" begin="0.3s" path="M ${sx0 - sx1} ${sy0 - sy1} L 0 0" />`
    : "";
  return `
    ${moved ? `<line x1="${sx0}" y1="${sy0}" x2="${sx1}" y2="${sy1}" stroke="${arrowColor}" stroke-width="0.5"
      stroke-dasharray="1.2 0.8" marker-end="url(#arrow-${p.team})" opacity="0.85"
      ${animate ? 'class="draw"' : ""}/>` : ""}
    <g transform="translate(${sx1} ${sy1})">
      <g>${anim}${dot}</g>
      ${label ? `<text y="4.6" text-anchor="middle" font-size="2" fill="#fff" stroke="#0b0f14" stroke-width="0.5"
        paint-order="stroke">${esc(lang(label))}</text>` : ""}
    </g>`;
}

export function renderDiagram(inc: Incident, opts: { animate: boolean; tr: (s: string) => string }): string {
  const sc = inc.scene;
  const key = (inc as any).spec?.key_zone as string | undefined;
  const fx = SX(sc.focus.y), fy = SY(sc.focus.x);
  const o = sc.overlay;
  let overlay = "";
  if (o.type === "offside_line") {
    const y = SY(o.x);
    overlay = `<line x1="0" x2="80" y1="${y}" y2="${y}" stroke="#4cc9f0" stroke-width="0.6" stroke-dasharray="2 1"/>
      <text x="1" y="${y - 1}" font-size="2.2" fill="#4cc9f0" font-weight="700">${esc(opts.tr("Offside line (second-last defender)"))}</text>`;
  } else if (o.type === "goal_line") {
    overlay = `<line x1="${SX(36)}" x2="${SX(44)}" y1="1" y2="1" stroke="#ffd166" stroke-width="0.9"/>
      <text x="${SX(46)}" y="2.6" font-size="2.2" fill="#ffd166" font-weight="700">${esc(opts.tr("Goal line"))}</text>`;
  }
  const keyPlayers = sc.players.filter((p) => p.key);
  const zone = zoneName(key);
  return `
  <svg viewBox="-2 -3 84 72" role="img" aria-labelledby="dgTitle" class="diagram ${opts.animate ? "anim" : ""}">
    <title id="dgTitle">${esc(opts.tr("Diagram of the incident"))}: ${esc(zone)}</title>
    <defs>
      <marker id="arrow-attack" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
        <path d="M0,0 L10,5 L0,10 z" fill="#ffffff"/></marker>
      <marker id="arrow-defence" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse">
        <path d="M0,0 L10,5 L0,10 z" fill="#ff6b81"/></marker>
    </defs>
    ${pitch()}
    <circle cx="${fx}" cy="${fy}" r="6.5" fill="#ffd166" fill-opacity="0.22" stroke="#ffd166" stroke-width="0.4"
      stroke-dasharray="1.2 0.8" class="zone"/>
    ${o.type === "contact" ? `<text x="${fx}" y="${fy - 7.4}" text-anchor="middle" font-size="2.4" font-weight="800"
      fill="#ffd166" stroke="#0b0f14" stroke-width="0.6" paint-order="stroke">${esc(opts.tr("Where VAR is looking"))}</text>` : ""}
    ${overlay}
    ${keyPlayers.map((p) => player(p, opts.animate, opts.tr)).join("")}
  </svg>`;
}
