// The mountain as 3D: snow, banks, forest, obstacles, ramps, coins, gates.
// Split into 150 m chunks; only the ones near the camera are drawn.
import * as THREE from "three";
import { Course, HALF_WIDTH, type Obstacle } from "../../shared/course.ts";
import {
  bannerTexture, coinGeometry, coinMat, logGeometry, paint, poleGeometry, rockGeometry, snowmanGeometry, treeGeometry, vertexMat,
} from "./models.ts";

const CHUNK = 150;
const ROW = 4; // metres between terrain rows
const XS = [-80, -62, -48, -38, -31, -26, -22, -19, -17, -15.5, -14, -11, -8, -5, -2.5, 0, 2.5, 5, 8, 11, 14, 15.5, 17, 19, 22, 26, 31, 38, 48, 62, 80];

const geos = {
  tree: treeGeometry(), rock: rockGeometry(), snowman: snowmanGeometry(), log: logGeometry(), pole: poleGeometry(), coin: coinGeometry(),
};

interface Chunk {
  s0: number;
  s1: number;
  group: THREE.Group;
  coins: THREE.InstancedMesh | null;
  coinIndex: number[]; // course coin index for each instance
}

export class CourseView {
  readonly group = new THREE.Group();
  private chunks: Chunk[] = [];
  private coinSpin = 0;
  private tmp = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private v = new THREE.Vector3();
  private one = new THREE.Vector3(1, 1, 1);
  private hiddenCoins = new Set<number>();
  private owned: { dispose(): void }[] = [];
  readonly course: Course;

  constructor(course: Course) {
    this.course = course;
    for (let s0 = -80; s0 < course.end + 40; s0 += CHUNK) this.chunks.push(this.buildChunk(s0, s0 + CHUNK));
    this.buildGates();
  }

  /** world position of a point on the course */
  world(s: number, x: number, h = 0, out = new THREE.Vector3()) {
    return out.set(this.course.centreX(s) + x, this.course.ground(s, x) + h, -s);
  }

  private buildChunk(s0: number, s1: number): Chunk {
    const c = this.course;
    const group = new THREE.Group();
    // ---------- snow ----------
    const rows = Math.ceil((s1 - s0) / ROW) + 1;
    const cols = XS.length;
    const pos = new Float32Array(rows * cols * 3);
    const col = new Float32Array(rows * cols * 3);
    const run = new THREE.Color(0xf6f9ff), bank = new THREE.Color(0xdce8f6), edge = new THREE.Color(0xe7f0fb), tmpC = new THREE.Color();
    for (let r = 0; r < rows; r++) {
      const s = s0 + r * ROW;
      const cx = c.centreX(s);
      for (let k = 0; k < cols; k++) {
        const x = XS[k];
        const i = (r * cols + k) * 3;
        pos[i] = cx + x; pos[i + 1] = c.ground(s, x); pos[i + 2] = -s;
        const ax = Math.abs(x);
        if (ax <= HALF_WIDTH) tmpC.copy(run).offsetHSL(0, 0, (Math.sin(s * 0.9 + x * 0.4) * 0.5 + 0.5) * -0.025);
        else if (ax < HALF_WIDTH + 3) tmpC.copy(edge);
        else tmpC.copy(bank).offsetHSL(0, 0, Math.sin(s * 0.05 + x) * 0.02);
        col[i] = tmpC.r; col[i + 1] = tmpC.g; col[i + 2] = tmpC.b;
      }
    }
    const idx: number[] = [];
    for (let r = 0; r < rows - 1; r++) for (let k = 0; k < cols - 1; k++) {
      const a = r * cols + k, b = a + 1, d = a + cols, e = d + 1;
      idx.push(a, b, d, b, e, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    group.add(new THREE.Mesh(g, vertexMat));
    this.owned.push(g);

    // ---------- trees (solid ones on the run and the forest on the banks) ----------
    const inChunk = (o: { s: number }) => o.s >= s0 && o.s < s1;
    const obs = c.obstacles.filter(inChunk);
    const trees: { s: number; x: number; scale: number; rot: number }[] = [...c.forest.filter(inChunk), ...obs.filter((o) => o.kind === "tree")];
    this.instanced(group, geos.tree, vertexMat, trees.map((t) => this.mat(t.s, t.x, t.rot, t.scale)));
    const of = (k: Obstacle["kind"]) => obs.filter((o) => o.kind === k);
    this.instanced(group, geos.rock, vertexMat, of("rock").map((o) => this.mat(o.s, o.x, o.rot, o.scale, 0.85 * o.scale, o.scale)));
    this.instanced(group, geos.snowman, vertexMat, of("snowman").map((o) => this.mat(o.s, o.x, o.rot, 1)));
    this.instanced(group, geos.log, vertexMat, of("log").map((o) => this.mat(o.s, o.x, o.rot, o.x1! - o.x0!, 1, 1)));
    // run-edge poles every 24 m
    const poles: THREE.Matrix4[] = [];
    for (let s = Math.ceil(s0 / 24) * 24; s < s1; s += 24) if (s > -10 && s < c.end) for (const x of [-HALF_WIDTH - 0.6, HALF_WIDTH + 0.6]) poles.push(this.mat(s, x, 0, 1));
    this.instanced(group, geos.pole, vertexMat, poles);

    // ---------- ramps: built to the real slope under them ----------
    const ramps = c.ramps.filter((rp) => rp.s0 >= s0 && rp.s0 < s1);
    if (ramps.length) {
      const parts: THREE.BufferGeometry[] = [];
      for (const rp of ramps) parts.push(...this.rampParts(rp.s0, rp.s1, rp.x, rp.w));
      const merged = mergeAll(parts);
      group.add(new THREE.Mesh(merged, vertexMat));
      this.owned.push(merged);
    }

    // ---------- coins ----------
    const coinIndex: number[] = [];
    c.coins.forEach((k, i) => { if (k.s >= s0 && k.s < s1) coinIndex.push(i); });
    let coins: THREE.InstancedMesh | null = null;
    if (coinIndex.length) {
      coins = new THREE.InstancedMesh(geos.coin, coinMat, coinIndex.length);
      coins.frustumCulled = false;
      group.add(coins);
    }
    group.visible = false;
    this.group.add(group);
    return { s0, s1, group, coins, coinIndex };
  }

  private rampParts(s0: number, s1: number, x: number, w: number): THREE.BufferGeometry[] {
    const c = this.course;
    const steps = 6;
    const top: THREE.Vector3[][] = [];
    const bot: THREE.Vector3[][] = [];
    for (let i = 0; i <= steps; i++) {
      const s = s0 + (s1 - s0) * (i / steps);
      const rampH = (c.rampAt(Math.min(s, s1 - 0.001), x)?.h ?? 0);
      top.push([-w / 2, w / 2].map((dx) => this.world(s, x + dx, rampH + 0.02)));
      bot.push([-w / 2, w / 2].map((dx) => this.world(s, x + dx, -0.2)));
    }
    const tris: number[] = [];
    const cols: number[] = [];
    const quad = (a: THREE.Vector3, b: THREE.Vector3, d: THREE.Vector3, e: THREE.Vector3, color: number) => {
      const cc = new THREE.Color(color);
      for (const p of [a, b, d, b, e, d]) { tris.push(p.x, p.y, p.z); cols.push(cc.r, cc.g, cc.b); }
    };
    for (let i = 0; i < steps; i++) {
      quad(top[i][0], top[i][1], top[i + 1][0], top[i + 1][1], i % 2 ? 0x9ad8f5 : 0xb7e6fa); // icy top
      quad(bot[i][0], top[i][0], bot[i + 1][0], top[i + 1][0], 0x5aa9d6); // left side
      quad(top[i][1], bot[i][1], top[i + 1][1], bot[i + 1][1], 0x5aa9d6); // right side
    }
    quad(top[steps][0], top[steps][1], bot[steps][0], bot[steps][1], 0xff6b35); // the lip face
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(tris, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
    g.computeVertexNormals();
    // a stripe of flags at the lip
    const lip = this.world(s1, x, (c.rampAt(s1 - 0.001, x)?.h ?? 0));
    const flags = [-1, 1].map((side) => paint(new THREE.ConeGeometry(0.25, 0.6, 4), 0xffc93c, new THREE.Matrix4().makeTranslation(lip.x + side * (w / 2), lip.y + 0.4, lip.z)));
    return [g, ...flags];
  }

  private buildGates() {
    const c = this.course;
    for (const [s, text, checker] of [[5, "POWDER RUSH", false], [c.length, "FINISH", true]] as const) {
      const g = new THREE.Group();
      const w = HALF_WIDTH * 2 + 2;
      const left = this.world(s, -w / 2), right = this.world(s, w / 2);
      const postGeo = paint(new THREE.CylinderGeometry(0.3, 0.3, 7, 6), checker ? 0xe63946 : 0x1d3557);
      this.owned.push(postGeo);
      for (const p of [left, right]) { const m = new THREE.Mesh(postGeo, vertexMat); m.position.set(p.x, p.y + 3.5, p.z); g.add(m); }
      const tex = bannerTexture(text, checker);
      const bm = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide });
      const bg = new THREE.PlaneGeometry(w * 0.55, w * 0.55 * 96 / 512);
      const banner = new THREE.Mesh(bg, bm);
      const mid = this.world(s, 0);
      banner.position.set(mid.x, Math.max(left.y, right.y) + 6.2, mid.z);
      g.add(banner);
      const barGeo = paint(new THREE.BoxGeometry(w, 0.3, 0.3), checker ? 0xe63946 : 0x1d3557);
      const bar = new THREE.Mesh(barGeo, vertexMat);
      bar.position.set(mid.x, Math.max(left.y, right.y) + 7, mid.z);
      g.add(bar);
      this.owned.push(tex, bm, bg, barGeo);
      this.group.add(g);
    }
  }

  private mat(s: number, x: number, rot: number, sx: number, sy = sx, sz = sx) {
    const p = this.world(s, x);
    return new THREE.Matrix4().compose(p, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot), new THREE.Vector3(sx, sy, sz));
  }

  private instanced(group: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[]) {
    if (!list.length) return;
    const m = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((mx, i) => m.setMatrixAt(i, mx));
    m.computeBoundingSphere();
    group.add(m);
  }

  hideCoin(index: number) { this.hiddenCoins.add(index); }
  resetCoins() { this.hiddenCoins.clear(); }

  /** Show the chunks near the camera and spin the coins in them. */
  update(camS: number, dt: number) {
    this.coinSpin += dt * 3;
    for (const ch of this.chunks) {
      const vis = ch.s1 > camS - 40 && ch.s0 < camS + 330;
      ch.group.visible = vis;
      if (!vis || !ch.coins) continue;
      ch.coinIndex.forEach((ci, i) => {
        const k = this.course.coins[ci];
        if (this.hiddenCoins.has(ci) || k.s < camS - 20 || k.s > camS + 200) {
          this.tmp.makeScale(0, 0, 0);
        } else {
          this.world(k.s, k.x, k.h, this.v);
          this.q.setFromAxisAngle(THREE.Object3D.DEFAULT_UP, this.coinSpin + ci * 0.4);
          this.tmp.compose(this.v, this.q, this.one);
        }
        ch.coins!.setMatrixAt(i, this.tmp);
      });
      ch.coins.instanceMatrix.needsUpdate = true;
    }
  }

  dispose() {
    this.group.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
    for (const o of this.owned) o.dispose();
    this.group.removeFromParent();
  }
}

function mergeAll(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  // all parts are non-indexed with position, normal, color
  let n = 0;
  for (const p of parts) n += p.getAttribute("position").count;
  const out = new THREE.BufferGeometry();
  for (const name of ["position", "normal", "color"]) {
    const arr = new Float32Array(n * 3);
    let o = 0;
    for (const p of parts) { const a = p.getAttribute(name).array as Float32Array; arr.set(a, o); o += a.length; }
    out.setAttribute(name, new THREE.BufferAttribute(arr, 3));
  }
  for (const p of parts) p.dispose();
  return out;
}

/** Far mountains and sky that travel with the camera. */
export function makeBackdrop(): THREE.Group {
  const g = new THREE.Group();
  const sky = new THREE.SphereGeometry(900, 16, 10);
  const top = new THREE.Color(0x4f9ee8), mid = new THREE.Color(0xbfe3ff);
  const col: number[] = [];
  const p = sky.getAttribute("position");
  for (let i = 0; i < p.count; i++) {
    const t = Math.max(0, p.getY(i) / 900);
    const cc = mid.clone().lerp(top, Math.pow(t, 0.6));
    col.push(cc.r, cc.g, cc.b);
  }
  sky.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.add(new THREE.Mesh(sky, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false })));
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2 + Math.sin(i * 7) * 0.1;
    const d = 560 + (i % 3) * 90;
    const h = 140 + ((i * 53) % 110);
    const r = 120 + ((i * 31) % 90);
    parts.push(paint(new THREE.ConeGeometry(r, h, 6), i % 2 ? 0x8aa6c8 : 0x7b97bb, new THREE.Matrix4().makeTranslation(Math.sin(a) * d, h / 2 - 140, Math.cos(a) * d)));
    parts.push(paint(new THREE.ConeGeometry(r * 0.42, h * 0.42, 6), 0xf4f8ff, new THREE.Matrix4().makeTranslation(Math.sin(a) * d, h - h * 0.21 - 140 + 1, Math.cos(a) * d)));
  }
  const mountains = new THREE.Mesh(mergeAll(parts), new THREE.MeshBasicMaterial({ vertexColors: true, fog: false }));
  g.add(mountains);
  return g;
}
