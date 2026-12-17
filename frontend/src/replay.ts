import * as THREE from "three";
import type { PathPoint, Scene } from "./types";

// Pitch coords (x 0-120, y 0-80) -> three.js world (x, z), centred on the pitch.
const W = (x: number) => x - 60;
const D = (y: number) => y - 40;

const COLORS = {
  attack: 0xf5f5f5, // Fulham white
  defence: 0xd7263d,
  key: 0xffd166,
};

function sample(path: PathPoint[], t: number): [number, number] {
  if (t <= path[0][0]) return [path[0][1], path[0][2]];
  for (let i = 1; i < path.length; i++) {
    const [t1, x1, y1] = path[i];
    if (t <= t1) {
      const [t0, x0, y0] = path[i - 1];
      const k = (t - t0) / Math.max(1e-6, t1 - t0);
      const e = k * k * (3 - 2 * k); // smoothstep
      return [x0 + (x1 - x0) * e, y0 + (y1 - y0) * e];
    }
  }
  const last = path[path.length - 1];
  return [last[1], last[2]];
}

function labelSprite(text: string, highlight: boolean): THREE.Sprite {
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  g.fillStyle = highlight ? "#ffd166" : "rgba(11,15,20,0.85)";
  g.beginPath();
  g.arc(64, 64, 56, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = highlight ? "#0b0f14" : "#ffffff";
  g.font = "bold 64px system-ui, sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, 64, 68);
  const tex = new THREE.CanvasTexture(c);
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  s.scale.set(2.6, 2.6, 1);
  s.renderOrder = 10;
  return s;
}

function buildPitch(): THREE.Group {
  const g = new THREE.Group();
  // Grass stripes
  for (let i = 0; i < 12; i++) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(10, 80),
      new THREE.MeshLambertMaterial({ color: i % 2 ? 0x2f7d3b : 0x358a42 }),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.set(-55 + i * 10, 0, 0);
    g.add(m);
  }
  const lineMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 });
  const line = (pts: [number, number][]) => {
    const geo = new THREE.BufferGeometry().setFromPoints(pts.map(([x, y]) => new THREE.Vector3(W(x), 0.02, D(y))));
    g.add(new THREE.Line(geo, lineMat));
  };
  const rect = (x0: number, y0: number, x1: number, y1: number) =>
    line([[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]);
  rect(0, 0, 120, 80);
  line([[60, 0], [60, 80]]);
  rect(102, 18, 120, 62);
  rect(114, 30, 120, 50);
  rect(0, 18, 18, 62);
  rect(0, 30, 6, 50);
  const circle: [number, number][] = [];
  for (let a = 0; a <= 64; a++) circle.push([60 + 10 * Math.cos((a / 64) * Math.PI * 2), 40 + 10 * Math.sin((a / 64) * Math.PI * 2)]);
  line(circle);
  // Penalty spots
  for (const x of [12, 108]) {
    const spot = new THREE.Mesh(new THREE.CircleGeometry(0.3, 16), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    spot.rotation.x = -Math.PI / 2;
    spot.position.set(W(x), 0.03, D(40));
    g.add(spot);
  }
  // Goals
  const postMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  for (const gx of [0, 120]) {
    const dir = gx === 0 ? -1 : 1;
    for (const gy of [36, 44]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 2.4), postMat);
      post.position.set(W(gx), 1.2, D(gy));
      g.add(post);
    }
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 8), postMat);
    bar.rotation.x = Math.PI / 2;
    bar.position.set(W(gx), 2.4, 0);
    g.add(bar);
    const net = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2.4, 8),
      new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.25 }),
    );
    net.position.set(W(gx) + dir * 1, 1.2, 0);
    g.add(net);
  }
  return g;
}

export type ViewMode = "broadcast" | "top";

export class Replay {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 0.1, 500);
  private actors = new THREE.Group();
  private players: { mesh: THREE.Group; path: PathPoint[] }[] = [];
  private ball?: { mesh: THREE.Mesh; path: PathPoint[] };
  private overlay?: THREE.Object3D;
  private data?: Scene;
  private t = 0;
  private last = performance.now();
  private hold = 0;
  playing = true;
  speed = 1;
  view: ViewMode = "broadcast";
  onTime?: (t: number, data: Scene) => void;

  constructor(private host: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    host.appendChild(this.renderer.domElement);
    this.scene.background = new THREE.Color(0x0b0f14);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x223322, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(-30, 60, 20);
    this.scene.add(sun);
    this.scene.add(buildPitch());
    this.scene.add(this.actors);
    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.loop();
  }

  private resize() {
    const w = this.host.clientWidth || 320;
    const h = this.host.clientHeight || 240;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  load(data: Scene) {
    const same = this.data && JSON.stringify(this.data) === JSON.stringify(data);
    if (same) return;
    this.data = data;
    this.actors.clear();
    this.players = [];
    for (const p of data.players) {
      const grp = new THREE.Group();
      const color = p.key ? COLORS.key : COLORS[p.team];
      const body = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.55, 1.2, 4, 12),
        new THREE.MeshLambertMaterial({ color: p.team === "attack" ? COLORS.attack : COLORS.defence }),
      );
      body.position.y = 1.15;
      grp.add(body);
      if (p.key) {
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(1.0, 1.35, 32),
          new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide }),
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.04;
        grp.add(ring);
      }
      const label = labelSprite(p.label, p.key);
      label.position.y = 3.3;
      grp.add(label);
      this.actors.add(grp);
      this.players.push({ mesh: grp, path: p.path });
    }
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.35, 16, 16), new THREE.MeshLambertMaterial({ color: 0xffffff }));
    this.actors.add(ball);
    this.ball = { mesh: ball, path: data.ball };

    const o = data.overlay;
    if (o.type === "offside_line" || o.type === "goal_line") {
      const m = new THREE.Mesh(
        new THREE.PlaneGeometry(0.35, 80),
        new THREE.MeshBasicMaterial({ color: o.type === "offside_line" ? 0x4cc9f0 : 0xffd166, transparent: true, opacity: 0.9 }),
      );
      m.rotation.x = -Math.PI / 2;
      m.position.set(W(o.x), 0.05, 0);
      this.overlay = m;
    } else {
      const m = new THREE.Mesh(
        new THREE.RingGeometry(1.6, 2.1, 40),
        new THREE.MeshBasicMaterial({ color: COLORS.key, transparent: true, opacity: 0, side: THREE.DoubleSide }),
      );
      m.rotation.x = -Math.PI / 2;
      m.position.set(W(o.x), 0.06, D(o.y));
      this.overlay = m;
    }
    this.actors.add(this.overlay);
    this.t = 0;
    this.hold = 0;
  }

  restart() {
    this.t = 0;
    this.hold = 0;
    this.playing = true;
  }

  stepTo(t: number) {
    this.t = t;
    this.playing = false;
  }

  get time() {
    return this.t;
  }

  private placeCamera() {
    if (!this.data) return;
    const f = this.data.focus;
    const target = new THREE.Vector3(W(f.x), 0, D(f.y));
    if (this.view === "top") {
      this.camera.position.set(target.x - 4, 55, target.z + 0.01);
    } else {
      // Behind and to the side of the play, like a high broadcast camera.
      this.camera.position.set(target.x - 26, 16, target.z + 24);
    }
    this.camera.lookAt(target);
  }

  private loop = () => {
    requestAnimationFrame(this.loop);
    const now = performance.now();
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const data = this.data;
    if (data) {
      if (this.playing) {
        if (this.t >= data.duration) {
          this.hold += dt;
          if (this.hold > 1.2) {
            this.t = 0;
            this.hold = 0;
          }
        } else {
          this.t = Math.min(data.duration, this.t + dt * this.speed);
        }
      }
      for (const p of this.players) {
        const [x, y] = sample(p.path, this.t);
        p.mesh.position.set(W(x), 0, D(y));
      }
      if (this.ball) {
        const [x, y] = sample(this.ball.path, this.t);
        const air = x > 120 ? 0.9 : 0.35;
        this.ball.mesh.position.set(W(x), air, D(y));
      }
      if (this.overlay && data.overlay.type === "contact") {
        const mat = (this.overlay as THREE.Mesh).material as THREE.MeshBasicMaterial;
        const d = Math.abs(this.t - data.key_moment);
        mat.opacity = d < 1.2 ? 1 - d / 1.2 : 0;
        const s = 1 + (1 - Math.min(1, d)) * 0.4;
        this.overlay.scale.set(s, s, s);
      }
      this.onTime?.(this.t, data);
    }
    this.placeCamera();
    this.renderer.render(this.scene, this.camera);
  };
}
