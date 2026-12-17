import * as THREE from "three";
import type { Scene, ScenePlayer } from "./types";

/**
 * Relay 3D for the web: a port of the Godot scene (godot/main.gd).
 *  - live:  the current VAR check, estimated from commentary. Involved players highlighted and animated
 *           (slow motion at contact, no overlapping); others greyed out as a typical shape.
 *  - real:  a real Euro 2024 incident at exact StatsBomb 360 positions (public/real-incident.json).
 * Pitch coords: x 0-120 (attacking to +x), y 0-80 (small y = attacking team's left). 1 yd = 0.9144 m.
 */
const K = 0.9144;
const wv = (x: number, y: number, h = 0) => new THREE.Vector3((x - 60) * K, h, (y - 40) * K);
const HIGHLIGHT = 0xffd166;
const KITS = {
  real: { attack: { shirt: "checks", shorts: 0xffffff, socks: 0xcc1226 }, defence: { shirt: 0x0d40a6, shorts: 0xffffff, socks: 0x0d40a6 } },
  live: { attack: { shirt: 0xf7f7f7, shorts: 0x111111, socks: 0xf7f7f7 }, defence: { shirt: 0xc8102e, shorts: 0xffffff, socks: 0xc8102e } },
  keeper: { shirt: 0xf2cc1a, shorts: 0x1a1a1a, socks: 0xf2cc1a },
} as const;

type Kit = { shirt: number | string; shorts: number; socks: number };
const TEAM_KITS: Record<string, Kit> = {
  Croatia: { shirt: "checks", shorts: 0xffffff, socks: 0xcc1226 }, Italy: { shirt: 0x0d40a6, shorts: 0xffffff, socks: 0x0d40a6 },
  Spain: { shirt: 0xc8102e, shorts: 0x0b2a6b, socks: 0x0b2a6b }, France: { shirt: 0x14213d, shorts: 0xffffff, socks: 0xc8102e },
  Poland: { shirt: 0xffffff, shorts: 0xc8102e, socks: 0xffffff }, England: { shirt: 0xffffff, shorts: 0x1b2a4a, socks: 0xffffff },
  Serbia: { shirt: 0xb5121b, shorts: 0x1b2a6b, socks: 0xffffff }, Slovenia: { shirt: 0xffffff, shorts: 0x2e7d32, socks: 0xffffff },
  Hungary: { shirt: 0xb5121b, shorts: 0xffffff, socks: 0x2e7d32 }, Switzerland: { shirt: 0xd52b1e, shorts: 0xffffff, socks: 0xd52b1e },
  Portugal: { shirt: 0x8b0d1a, shorts: 0x14532d, socks: 0x8b0d1a }, "Czech Republic": { shirt: 0xffffff, shorts: 0x1b2a6b, socks: 0xffffff },
};
interface Fig {
  root: THREE.Group; tilt: THREE.Group; arm: THREE.Group; armMesh: THREE.Mesh;
  legL: THREE.Group; legR: THREE.Group; armL: THREE.Group; data: ScenePlayer; prev: [number, number]; phase: number;
}

export interface RealIncident {
  title: string; attacking_team: string; defending_team: string; fouler: string; kind: string;
  penalty_awarded: boolean; focus: [number, number]; ball_path: [number, number][];
  players: { x: number; y: number; team: "attack" | "defence"; keeper: boolean; actor: boolean }[];
}

const matCache = new Map<string, THREE.Material>();
function mat(c: number, opts: { emissive?: boolean; alpha?: number } = {}): THREE.Material {
  const key = `${c}|${opts.emissive}|${opts.alpha ?? 1}`;
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color: c, roughness: 0.8,
      emissive: opts.emissive ? c : 0x000000, emissiveIntensity: opts.emissive ? 0.8 : 0,
      transparent: (opts.alpha ?? 1) < 1, opacity: opts.alpha ?? 1,
    });
    matCache.set(key, m);
  }
  return m;
}
let checks: THREE.Material | null = null;
function checksMat(): THREE.Material {
  if (checks) return checks;
  const c = document.createElement("canvas");
  c.width = c.height = 8;
  const g = c.getContext("2d")!;
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
    g.fillStyle = (i + j) % 2 === 0 ? "#d9142a" : "#ffffff";
    g.fillRect(i, j, 1, 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.colorSpace = THREE.SRGBColorSpace;
  checks = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8 });
  return checks;
}

function mesh(geo: THREE.BufferGeometry, m: THREE.Material, pos: THREE.Vector3, parent: THREE.Object3D): THREE.Mesh {
  const me = new THREE.Mesh(geo, m);
  me.position.copy(pos);
  me.castShadow = true;
  parent.add(me);
  return me;
}

function label(text: string): THREE.Sprite {
  const lines = text.split("\n");
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 64 * lines.length + 16;
  const g = c.getContext("2d")!;
  g.font = "bold 44px system-ui, sans-serif";
  g.textAlign = "center";
  g.lineWidth = 10;
  g.strokeStyle = "#0b0f14";
  g.fillStyle = "#ffd166";
  lines.forEach((l, i) => {
    g.strokeText(l, 256, 52 + i * 64);
    g.fillText(l, 256, 52 + i * 64);
  });
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
  s.scale.set(4, (4 * c.height) / 512, 1);
  s.renderOrder = 10;
  return s;
}

function sample(path: number[][], t: number): [number, number] {
  if (t <= path[0][0]) return [path[0][1], path[0][2]];
  for (let i = 1; i < path.length; i++) {
    if (t <= path[i][0]) {
      const k = (t - path[i - 1][0]) / Math.max(1e-4, path[i][0] - path[i - 1][0]);
      return [path[i - 1][1] + (path[i][1] - path[i - 1][1]) * k, path[i - 1][2] + (path[i][2] - path[i - 1][2]) * k];
    }
  }
  const l = path[path.length - 1];
  return [l[1], l[2]];
}

export class View3D {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 500);
  private layer = new THREE.Group();
  private figs: Fig[] = [];
  private ball?: THREE.Mesh;
  private ballPath: number[][] = [];
  private focus = new THREE.Vector3();
  private t = 0;
  private hold = 0;
  private duration = 5;
  private keyMoment = 2.8;
  private last = performance.now();
  private sceneKey = "";
  private running = false;
  yaw = -0.9;
  pitch = 0.42;
  dist = 24;
  autoOrbit = true;
  mode: "live" | "real" = "live";
  calm = false;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    host.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color(0x05080e);
    this.scene.fog = new THREE.Fog(0x05080e, 80, 170);
    this.scene.add(new THREE.HemisphereLight(0xc9d6ff, 0x1a2a1a, 0.7));
    const sun = new THREE.DirectionalLight(0xf2f5ff, 1.6); // main floodlight bank (casts shadows)
    sun.position.set(-30, 50, 25);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -60, right: 60, top: 45, bottom: -45 });
    this.scene.add(sun);
    this.buildPitch();
    this.buildFloodlights();
    this.scene.add(this.layer);
    this.bindControls();
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.last = performance.now();
    requestAnimationFrame(this.loop);
  }

  stop() {
    this.running = false;
  }

  private resize() {
    const w = this.host.clientWidth || 320, h = this.host.clientHeight || 240;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // ------------------------------------------------------------ world
  private seg(x0: number, y0: number, x1: number, y1: number) {
    const a = wv(x0, y0, 0.012), b = wv(x1, y1, 0.012);
    const m = mesh(new THREE.BoxGeometry(a.distanceTo(b), 0.01, 0.12), mat(0xffffff), a.clone().add(b).multiplyScalar(0.5), this.scene);
    m.castShadow = false;
    m.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
  }

  private arc(cx: number, cy: number, r: number, a0: number, a1: number, n = 32) {
    for (let i = 0; i < n; i++) {
      const t0 = a0 + ((a1 - a0) * i) / n, t1 = a0 + ((a1 - a0) * (i + 1)) / n;
      this.seg(cx + r * Math.cos(t0), cy + r * Math.sin(t0), cx + r * Math.cos(t1), cy + r * Math.sin(t1));
    }
  }

  private buildPitch() {
    for (let i = 0; i < 14; i++) {
      const m = mesh(new THREE.BoxGeometry((130 * K) / 14, 0.02, 92 * K), mat(i % 2 ? 0x338a3a : 0x2c7a33),
        new THREE.Vector3((-65 + (130 * (i + 0.5)) / 14) * K, -0.01, 0), this.scene);
      m.castShadow = false;
      m.receiveShadow = true;
    }
    const lines = [[0, 0, 120, 0], [120, 0, 120, 80], [120, 80, 0, 80], [0, 80, 0, 0], [60, 0, 60, 80],
      [102, 18, 120, 18], [102, 18, 102, 62], [102, 62, 120, 62], [114, 30, 120, 30], [114, 30, 114, 50], [114, 50, 120, 50],
      [18, 18, 0, 18], [18, 18, 18, 62], [18, 62, 0, 62], [6, 30, 0, 30], [6, 30, 6, 50], [6, 50, 0, 50]];
    for (const [a, b, c, d] of lines) this.seg(a, b, c, d);
    this.arc(60, 40, 10, 0, Math.PI * 2, 48);
    this.arc(108, 40, 10, Math.PI * 0.705, Math.PI * 1.295, 16);
    this.arc(12, 40, 10, -Math.PI * 0.295, Math.PI * 0.295, 16);
    for (const gx of [0, 120]) {
      const dir = gx === 0 ? -1 : 1;
      for (const gy of [36.3, 43.7]) mesh(new THREE.CylinderGeometry(0.06, 0.06, 2.44), mat(0xffffff), wv(gx, gy, 1.22), this.scene);
      const bar = mesh(new THREE.CylinderGeometry(0.06, 0.06, 7.32), mat(0xffffff), wv(gx, 40, 2.44), this.scene);
      bar.rotation.x = Math.PI / 2;
      mesh(new THREE.BoxGeometry(2, 2.44, 7.32), mat(0xffffff, { alpha: 0.18 }), wv(gx, 40, 1.22).add(new THREE.Vector3(dir, 0, 0)), this.scene);
    }
    this.buildCrowd();
  }

  /** Four corner floodlight towers: a pylon, a glowing lamp bank and a spotlight aimed at the pitch. */
  private buildFloodlights() {
    const pylon = mat(0x3a3f4a);
    const lamp = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff6e0, emissiveIntensity: 3 });
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const base = new THREE.Vector3(sx * (60 * K + 16), 0, sz * (40 * K + 16));
      const pole = mesh(new THREE.CylinderGeometry(0.35, 0.6, 34, 8), pylon, base.clone().setY(17), this.scene);
      pole.castShadow = false;
      const head = mesh(new THREE.BoxGeometry(5, 3, 0.6), lamp, base.clone().setY(35), this.scene);
      head.lookAt(new THREE.Vector3(0, 0, 0));
      head.castShadow = false;
      const spot = new THREE.SpotLight(0xfff4e0, 900, 160, Math.PI / 5, 0.6, 1.2);
      spot.position.copy(base).setY(35);
      spot.target.position.set(sx * -8, 0, sz * -6);
      this.scene.add(spot, spot.target);
    }
  }

  /** Tiered stands on all four sides with ~6,000 fans (one InstancedMesh, cheap on phones). */
  private buildCrowd() {
    const step = mat(0x262a33);
    const rows = 12;
    const halfL = 60 * K + 5, halfW = 40 * K + 5;
    const seats: { x: number; y: number; z: number; ry: number }[] = [];
    // Long sides run along X; ends run along Z.
    for (const side of [-1, 1]) {
      for (let r = 0; r < rows; r++) {
        const z = side * (halfW + r * 1.1), y = 0.4 + r * 0.75;
        const tier = mesh(new THREE.BoxGeometry(halfL * 2 + 8, 0.75, 1.1), step, new THREE.Vector3(0, y - 0.4, z), this.scene);
        tier.castShadow = false;
        for (let x = -halfL; x <= halfL; x += 0.7) if (Math.random() > 0.12) seats.push({ x: x + (Math.random() - 0.5) * 0.15, y, z, ry: side > 0 ? Math.PI : 0 });
      }
      for (let r = 0; r < rows; r++) {
        const x = side * (halfL + r * 1.1), y = 0.4 + r * 0.75;
        const tier = mesh(new THREE.BoxGeometry(1.1, 0.75, halfW * 2 + 8), step, new THREE.Vector3(x, y - 0.4, 0), this.scene);
        tier.castShadow = false;
        for (let z = -halfW; z <= halfW; z += 0.7) if (Math.random() > 0.12) seats.push({ x, y, z: z + (Math.random() - 0.5) * 0.15, ry: side > 0 ? -Math.PI / 2 : Math.PI / 2 });
      }
    }
    // Each fan: a body + head merged into one small box-and-ball silhouette (two instanced meshes).
    const bodies = new THREE.InstancedMesh(new THREE.BoxGeometry(0.42, 0.62, 0.3), new THREE.MeshStandardMaterial({ roughness: 0.9 }), seats.length);
    const heads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.12, 8, 6), new THREE.MeshStandardMaterial({ color: 0xd8a882, roughness: 0.9 }), seats.length);
    const palette = [0xffffff, 0xf2f2f2, 0x111111, 0x1a1a1a, 0xc8102e, 0x9e0b24, 0x2b3a55, 0x7a7f8a, 0xe8e2d0];
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), c = new THREE.Color();
    seats.forEach((st, i) => {
      q.setFromEuler(new THREE.Euler(0, st.ry, 0));
      const h = 0.9 + Math.random() * 0.2;
      m4.compose(new THREE.Vector3(st.x, st.y + 0.31 * h, st.z), q, new THREE.Vector3(1, h, 1));
      bodies.setMatrixAt(i, m4);
      bodies.setColorAt(i, c.setHex(palette[(Math.random() * palette.length) | 0]));
      m4.compose(new THREE.Vector3(st.x, st.y + 0.62 * h + 0.14, st.z), q, new THREE.Vector3(1, 1, 1));
      heads.setMatrixAt(i, m4);
    });
    this.scene.add(bodies, heads);
  }

  // ------------------------------------------------------------ figures
  private figure(p: ScenePlayer, kit: Kit, ghost: boolean, name?: string): Fig {
    const alpha = ghost ? 0.35 : 1;
    const shirt = typeof kit.shirt === "string" ? checksMat() : mat(kit.shirt, { alpha });
    const root = new THREE.Group();
    const tilt = new THREE.Group();
    root.add(tilt);
    this.layer.add(root);
    // Legs and arms hang from hip / shoulder pivots so they can swing.
    const leg = new THREE.CapsuleGeometry(0.085, 0.75, 4, 8);
    const legs: THREE.Group[] = [];
    for (const s of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(0.11 * s, 0.92, 0);
      tilt.add(pivot);
      mesh(leg, mat(kit.socks, { alpha }), new THREE.Vector3(0, -0.46, 0), pivot);
      mesh(new THREE.BoxGeometry(0.11, 0.07, 0.24), mat(0x111111, { alpha }), new THREE.Vector3(0, -0.9, -0.05), pivot);
      legs.push(pivot);
    }
    mesh(new THREE.BoxGeometry(0.42, 0.26, 0.26), mat(kit.shorts, { alpha }), new THREE.Vector3(0, 0.95, 0), tilt);
    mesh(new THREE.BoxGeometry(0.48, 0.62, 0.26), shirt, new THREE.Vector3(0, 1.36, 0), tilt);
    const armGeo = new THREE.CapsuleGeometry(0.06, 0.5, 4, 8);
    const arms: THREE.Group[] = [];
    let armMesh!: THREE.Mesh;
    for (const s of [-1, 1]) {
      const pivot = new THREE.Group();
      pivot.position.set(0.3 * s, 1.62, 0);
      tilt.add(pivot);
      const m = mesh(armGeo, shirt, new THREE.Vector3(0, -0.28, 0), pivot);
      if (s > 0) armMesh = m;
      arms.push(pivot);
    }
    const arm = arms[1];
    mesh(new THREE.SphereGeometry(0.12, 16, 12), mat(0xdbad85, { alpha }), new THREE.Vector3(0, 1.82, 0), tilt);
    if (p.key) {
      const ring = mesh(new THREE.TorusGeometry(0.85, 0.1, 8, 32), mat(HIGHLIGHT, { emissive: true }), new THREE.Vector3(0, 0.05, 0), root);
      ring.rotation.x = Math.PI / 2;
      const l = label(name ?? p.label ?? "");
      l.position.y = 2.6;
      root.add(l);
    }
    return { root, tilt, arm, armMesh, legL: legs[0], legR: legs[1], armL: arms[0], data: p,
      prev: [p.path[0][1], p.path[0][2]], phase: Math.random() * Math.PI * 2 };
  }

  private clear() {
    this.scene.remove(this.layer);
    this.layer = new THREE.Group();
    this.scene.add(this.layer);
    this.figs = [];
    this.ball = undefined;
    this.ballPath = [];
  }

  private addBall(pos: THREE.Vector3) {
    this.ball = mesh(new THREE.SphereGeometry(0.11, 16, 12), mat(0xffffff), pos, this.layer);
  }

  private dotted(points: [number, number][]) {
    const geo = new THREE.SphereGeometry(0.07, 8, 6);
    for (let i = 0; i < points.length - 1; i++) {
      const a = wv(points[i][0], points[i][1], 0.08), b = wv(points[i + 1][0], points[i + 1][1], 0.08);
      const n = Math.floor(a.distanceTo(b) / 1.2);
      for (let k = 0; k < n; k++) mesh(geo, mat(HIGHLIGHT, { emissive: true }), a.clone().lerp(b, k / Math.max(1, n)), this.layer);
    }
  }

  // ------------------------------------------------------------ modes
  showLive(id: string, sc: Scene) {
    const key = JSON.stringify([id, sc]);
    this.mode = "live";
    if (key === this.sceneKey) return;
    this.sceneKey = key;
    this.clear();
    this.focus = wv(sc.focus.x, sc.focus.y);
    this.duration = sc.duration;
    this.keyMoment = sc.key_moment;
    this.t = 0;
    for (const p of sc.players) {
      const kit = p.keeper ? KITS.keeper : KITS.live[p.team];
      this.figs.push(this.figure(p, kit, !p.key));
    }
    this.addBall(this.focus.clone());
    this.ballPath = sc.ball;
    if (sc.overlay.type === "offside_line") {
      const m = mesh(new THREE.BoxGeometry(0.12, 0.02, 80 * K), mat(0x4cc9f0, { emissive: true }), wv(sc.overlay.x, 40, 0.02), this.layer);
      m.castShadow = false;
    } else {
      const r = mesh(new THREE.TorusGeometry(1.6, 0.12, 8, 48), mat(HIGHLIGHT, { emissive: true, alpha: 0.7 }), this.focus.clone().setY(0.05), this.layer);
      r.rotation.x = Math.PI / 2;
    }
    this.yaw = -0.9;
    this.autoOrbit = !this.calm;
  }

  showReal(d: RealIncident) {
    this.mode = "real";
    this.sceneKey = "";
    this.clear();
    this.focus = wv(d.focus[0], d.focus[1]);
    for (const p of d.players) {
      const team = p.team === "attack" ? d.attacking_team : d.defending_team;
      const kit: Kit = p.keeper ? KITS.keeper : TEAM_KITS[team] ?? KITS.real[p.team];
      const sp: ScenePlayer = { id: "", team: p.team, label: "", key: p.actor, keeper: p.keeper, path: [[0, p.x, p.y]] as any };
      const f = this.figure(sp, kit, false, `${d.fouler}\n(${d.defending_team})`);
      f.root.position.copy(wv(p.x, p.y));
      const to = this.focus.clone().sub(f.root.position);
      f.root.rotation.y = Math.atan2(-to.x, -to.z);
      if (p.actor && d.kind === "handball") {
        f.arm.rotation.z = THREE.MathUtils.degToRad(75);
        f.armMesh.material = mat(HIGHLIGHT, { emissive: true });
      }
    }
    this.addBall(this.focus.clone().setY(d.kind === "handball" ? 1.5 : 0.11));
    this.dotted(d.ball_path);
    this.autoOrbit = !this.calm;
  }

  preset(yaw: number, pitch: number, dist: number) {
    Object.assign(this, { yaw, pitch, dist, autoOrbit: false });
  }

  // ------------------------------------------------------------ animation
  private animate(dt: number) {
    if (!this.figs.length || this.mode !== "live") return;
    if (this.t >= this.duration) {
      this.hold += dt;
      if (this.hold > 1.5) {
        this.t = 0;
        this.hold = 0;
      }
    } else {
      const slow = Math.abs(this.t - this.keyMoment) < 0.6 ? 0.3 : 1;
      this.t = Math.min(this.duration, this.t + dt * slow * (this.calm ? 0.6 : 1));
    }
    const pos = this.figs.map((f) => sample(f.data.path as unknown as number[][], this.t));
    const nearKey = Math.abs(this.t - this.keyMoment) < 0.7;
    for (let it = 0; it < 3; it++) {
      for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) {
        const a = this.figs[i].data, b = this.figs[j].data;
        const min = nearKey && a.key && b.key && a.team !== b.team ? 0.8 : 1.3;
        const dx = pos[j][0] - pos[i][0], dy = pos[j][1] - pos[i][1];
        let l = Math.hypot(dx, dy);
        if (l >= min) continue;
        const nx = l > 1e-3 ? dx / l : 0, ny = l > 1e-3 ? dy / l : 1;
        l = Math.max(l, 1e-3);
        const push = (min - l) / 2;
        const wi = a.key && !b.key ? 0.2 : !a.key && b.key ? 1.8 : 1;
        pos[i][0] -= nx * push * wi; pos[i][1] -= ny * push * wi;
        pos[j][0] += nx * push * (2 - wi); pos[j][1] += ny * push * (2 - wi);
      }
    }
    this.figs.forEach((f, i) => {
      const [x, y] = pos[i];
      const vx = (x - f.prev[0]) / Math.max(dt, 1e-3), vy = (y - f.prev[1]) / Math.max(dt, 1e-3);
      f.prev = [x, y];
      f.root.position.copy(wv(x, y));
      if (Math.hypot(vx, vy) > 0.8) {
        const target = Math.atan2(vx, vy) + Math.PI;
        let d = target - f.root.rotation.y;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        f.root.rotation.y += d * Math.min(1, dt * 8);
      }
      const p = f.data, at = p.action_t ?? this.keyMoment;
      f.tilt.rotation.x = 0;
      f.tilt.position.y = 0;
      const cl = (v: number) => Math.max(0, Math.min(1, v));
      // Run cycle: stride and arm swing scale with speed (yards/second).
      const speed = Math.hypot(vx, vy);
      const stride = Math.min(1, speed / 6);
      f.phase += dt * (3 + speed * 1.4);
      const sw = Math.sin(f.phase) * 0.85 * stride;
      f.legL.rotation.x = sw;
      f.legR.rotation.x = -sw;
      f.armL.rotation.set(-sw * 0.8, 0, -0.08);
      f.arm.rotation.set(sw * 0.8, 0, 0.08);
      f.tilt.rotation.x = -0.12 * stride; // lean into the run
      f.tilt.position.y = Math.abs(Math.sin(f.phase)) * 0.05 * stride;
      if (p.action === "slide_tackle" || p.action === "tackle") {
        const m = cl((this.t - (at - 0.45)) / 0.45) * (1 - cl((this.t - (at + 0.9)) / 0.7));
        f.tilt.rotation.x = f.tilt.rotation.x * (1 - m) + (p.action === "slide_tackle" ? 1.0 : 0.2) * m;
        f.legR.rotation.x = f.legR.rotation.x * (1 - m) + 1.3 * m; // lead leg out at the ball
        f.legL.rotation.x = f.legL.rotation.x * (1 - m) + 0.2 * m;
      } else if (p.action === "handball") {
        const m = cl((this.t - (at - 0.5)) / 0.4);
        f.arm.rotation.set(f.arm.rotation.x * (1 - m), 0, 0.08 + THREE.MathUtils.degToRad(75) * m);
        if (m > 0.5) f.armMesh.material = mat(HIGHLIGHT, { emissive: true });
      } else if (p.action === "header") {
        f.tilt.position.y = Math.sin(Math.PI * cl((this.t - (at - 0.3)) / 0.6)) * 0.5;
      }
      if (p.after === "fall") {
        const fall = cl((this.t - (at + 0.05)) / 0.7);
        f.tilt.rotation.x = f.tilt.rotation.x * (1 - fall) - 1.45 * fall;
        f.legL.rotation.x *= 1 - fall;
        f.legR.rotation.x *= 1 - fall;
        f.armL.rotation.x = f.armL.rotation.x * (1 - fall) + 1.5 * fall; // arms forward to break the fall
        f.arm.rotation.x = f.arm.rotation.x * (1 - fall) + 1.5 * fall;
      }
    });
    if (this.ball && this.ballPath.length) {
      const [bx, by] = sample(this.ballPath, this.t);
      this.ball.position.copy(wv(bx, by, this.ballHeight(bx)));
    }
  }

  /** Ball flight: long passes, crosses and shots arc through the air; short passes stay on the grass. */
  private ballHeight(bx: number): number {
    const path = this.ballPath;
    for (let i = 1; i < path.length; i++) {
      if (this.t <= path[i][0]) {
        const k = (this.t - path[i - 1][0]) / Math.max(1e-4, path[i][0] - path[i - 1][0]);
        const len = Math.hypot(path[i][1] - path[i - 1][1], path[i][2] - path[i - 1][2]);
        const end = path[i][1] > 120 ? 0.9 : 0.11; // into the net at shot height
        const peak = len > 15 ? Math.min(5, len * 0.12) : 0;
        return 0.11 + (end - 0.11) * k + peak * Math.sin(Math.PI * k);
      }
    }
    return bx > 120 ? 0.9 : 0.11;
  }

  private loop = () => {
    if (!this.running) return;
    requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.animate(dt);
    if (this.autoOrbit) this.yaw += dt * 0.18;
    const target = this.focus.clone().setY(1);
    this.camera.position.set(
      target.x + Math.cos(this.pitch) * Math.sin(this.yaw) * this.dist,
      target.y + Math.sin(this.pitch) * this.dist,
      target.z + Math.cos(this.pitch) * Math.cos(this.yaw) * this.dist,
    );
    this.camera.lookAt(target);
    this.renderer.render(this.scene, this.camera);
  };

  // ------------------------------------------------------------ controls (mouse + touch)
  private bindControls() {
    const el = this.renderer.domElement;
    el.style.touchAction = "none";
    const pts = new Map<number, { x: number; y: number }>();
    let pinch = 0;
    el.addEventListener("pointerdown", (e) => {
      el.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      this.autoOrbit = false;
    });
    el.addEventListener("pointermove", (e) => {
      const prev = pts.get(e.pointerId);
      if (!prev) return;
      if (pts.size === 1) {
        this.yaw -= (e.clientX - prev.x) * 0.006;
        this.pitch = Math.max(0.08, Math.min(1.5, this.pitch + (e.clientY - prev.y) * 0.004));
      }
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinch) this.dist = Math.max(6, Math.min(80, this.dist * (pinch / d)));
        pinch = d;
      }
    });
    const up = (e: PointerEvent) => {
      pts.delete(e.pointerId);
      pinch = 0;
    };
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.dist = Math.max(6, Math.min(80, this.dist * (e.deltaY > 0 ? 1.1 : 0.9)));
    }, { passive: false });
  }
}
