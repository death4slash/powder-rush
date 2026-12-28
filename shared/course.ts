// The mountain: one seeded course per race, so every racer (and the server's
// bots) sees the same slope, obstacles, ramps and coins. No dependencies.
//
// Course coordinates: s = metres down the course from the start gate,
// x = metres left (-) or right (+) of the course's centre line.
// World coordinates: X = centreX(s) + x, Y = ground height, Z = -s.

export const HALF_WIDTH = 15; // groomed run is 30 m wide; snow banks rise beyond it
export const COURSE_LENGTH = 2200; // start gate to finish line
export const RUNOUT = 260; // flat-ish area past the finish where sleds coast to a stop
export const NOMINAL_SLOPE = 0.3;
export const RAMP = { width: 6, length: 6, lip: 2.8 } as const;

export type ObstacleKind = "tree" | "rock" | "snowman" | "log";
export interface Obstacle {
  kind: ObstacleKind;
  s: number;
  x: number;
  /** circles: radius. logs: half thickness along s */
  r: number;
  /** how high above the snow it reaches; lower than this and you hit it */
  h: number;
  /** logs only: left and right ends */
  x0?: number;
  x1?: number;
  /** look only (rotation, scale) */
  rot: number;
  scale: number;
}
export interface Ramp { s0: number; s1: number; x: number; w: number; lip: number }
export interface Coin { s: number; x: number; /** height above the snow */ h: number }

/** Small fast seeded random generator (mulberry32). */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function lowerBound<T extends { s: number }>(arr: T[], s: number): number {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].s < s) lo = m + 1; else hi = m; }
  return lo;
}

export class Course {
  readonly length = COURSE_LENGTH;
  readonly end = COURSE_LENGTH + RUNOUT;
  readonly obstacles: Obstacle[] = [];
  readonly ramps: Ramp[] = [];
  readonly coins: Coin[] = [];
  /** off-run scenery trees on the banks (not solid: you can't reach them) */
  readonly forest: { s: number; x: number; scale: number; rot: number }[] = [];
  private heights: Float32Array; // centre-line height every metre
  private slopes: Float32Array;
  private bend: { a: number; f: number; p: number }[];

  readonly seed: number;

  constructor(seed: number) {
    this.seed = seed;
    const r = rng(seed);
    const n = Math.ceil(this.end) + 80;
    this.heights = new Float32Array(n);
    this.slopes = new Float32Array(n);
    // slope profile: steeper and gentler stretches, a gentle start and a run-out after the finish
    const p1 = r() * 6.28, p2 = r() * 6.28, p3 = r() * 6.28;
    let y = 0;
    for (let i = 0; i < n; i++) {
      const s = i - 40; // table starts 40 m above the start gate
      let k = NOMINAL_SLOPE + 0.1 * Math.sin(s / 60 + p1) + 0.08 * Math.sin(s / 110 + p2) + 0.04 * Math.sin(s / 23 + p3);
      if (s < 50) k = 0.12 + (k - 0.12) * Math.max(0, s / 50);
      if (s > COURSE_LENGTH) k = k + (-0.05 - k) * Math.min(1, (s - COURSE_LENGTH) / 70);
      this.slopes[i] = k;
      this.heights[i] = y;
      y -= k;
    }
    // gentle left and right bends
    this.bend = [
      { a: 14 + r() * 10, f: 1 / (170 + r() * 80), p: r() * 6.28 },
      { a: 6 + r() * 6, f: 1 / (60 + r() * 30), p: r() * 6.28 },
    ];
    this.place(r);
  }

  // ---------- shape ----------
  centreX(s: number): number {
    let v = 0;
    for (const b of this.bend) v += b.a * Math.sin(s * b.f + b.p);
    // keep the start straight
    return v * Math.min(1, Math.max(0, (s + 20) / 160));
  }
  /** direction of the centre line: dX/ds */
  heading(s: number): number {
    return (this.centreX(s + 1) - this.centreX(s - 1)) / 2;
  }
  private table(arr: Float32Array, s: number): number {
    const f = Math.min(arr.length - 1.001, Math.max(0, s + 40));
    const i = Math.floor(f), t = f - i;
    return arr[i] + (arr[i + 1] - arr[i]) * t;
  }
  /** downhill slope along the course (positive = going down) */
  slope(s: number): number { return this.table(this.slopes, s); }
  /** height of the snow at (s, x), banks included, ramps not */
  ground(s: number, x: number): number {
    const base = this.table(this.heights, s);
    const ax = Math.abs(x);
    if (ax <= HALF_WIDTH) return base;
    const d = ax - HALF_WIDTH;
    // banks curve up, then level off into the forest
    const wob = d > 3 ? (Math.sin(s * 0.07 + x * 0.3) * 1.2 + Math.sin(s * 0.023 - x * 0.11) * 2) * Math.min(1, (d - 3) / 6) : 0;
    return base + wob + (d < 14 ? 0.09 * d * d : 17.64 + 20.16 * (1 - Math.exp(-(d - 14) / 8)));
  }
  /** ramp surface above the snow at (s, x): height and steepness, or null */
  rampAt(s: number, x: number): { h: number; k: number } | null {
    for (const rp of this.ramps) {
      if (rp.s0 > s) break;
      if (s >= rp.s0 && s <= rp.s1 && Math.abs(x - rp.x) <= rp.w / 2) {
        const t = (s - rp.s0) / (rp.s1 - rp.s0);
        return { h: rp.lip * t * t * 0.35 + rp.lip * t * 0.65, k: (rp.lip * (0.7 * t + 0.65)) / (rp.s1 - rp.s0) };
      }
    }
    return null;
  }

  // ---------- queries ----------
  obstaclesNear(s: number, ahead: number, behind = 2): Obstacle[] {
    const out: Obstacle[] = [];
    for (let i = lowerBound(this.obstacles, s - behind); i < this.obstacles.length && this.obstacles[i].s <= s + ahead; i++) out.push(this.obstacles[i]);
    return out;
  }
  rampsNear(s: number, ahead: number): Ramp[] {
    return this.ramps.filter((rp) => rp.s1 >= s && rp.s0 <= s + ahead);
  }
  /** index range of coins between s-behind and s+ahead */
  coinRange(s: number, ahead: number, behind = 2): [number, number] {
    const a = lowerBound(this.coins, s - behind);
    let b = a;
    while (b < this.coins.length && this.coins[b].s <= s + ahead) b++;
    return [a, b];
  }

  // ---------- generation ----------
  private place(r: () => number) {
    const W = HALF_WIDTH - 1.2;
    const rx = () => (r() * 2 - 1) * W;
    const pick = <T,>(items: [T, number][]): T => {
      const total = items.reduce((t, [, w]) => t + w, 0);
      let v = r() * total;
      for (const [it, w] of items) { if ((v -= w) <= 0) return it; }
      return items[items.length - 1][0];
    };
    const tree = (s: number, x: number) =>
      this.obstacles.push({ kind: "tree", s, x, r: 0.9, h: 8, rot: r() * 6.28, scale: 0.8 + r() * 0.5 });
    const coinLine = (s: number, x: number, count: number, wave: number) => {
      const ph = r() * 6.28;
      for (let i = 0; i < count; i++) this.coins.push({ s: s + i * 3.2, x: Math.max(-W, Math.min(W, x + Math.sin(i * 0.6 + ph) * wave)), h: 0.9 });
    };

    let s = 70;
    let rampsPlaced = 0;
    while (s < COURSE_LENGTH - 60) {
      const progress = s / COURSE_LENGTH;
      // the first ramp comes early so everyone learns to flip
      const kind = s > 120 && rampsPlaced === 0 ? "ramp" : pick<string>([
        ["trees", 3], ["rock", 2], ["snowman", 1], ["log", 1.4 + progress], ["ramp", 1.3], ["coins", 1.8], ["slalom", 0.8 + progress],
      ]);
      let len = 4;
      if (kind === "trees") {
        const n = 1 + Math.floor(r() * 3);
        const xs: number[] = [];
        for (let i = 0; i < n * 3 && xs.length < n; i++) {
          const x = rx();
          if (xs.every((o) => Math.abs(o - x) > 5)) xs.push(x);
        }
        xs.forEach((x, i) => tree(s + i * (2 + r() * 4), x));
        len = 10;
      } else if (kind === "rock") {
        const n = 1 + (r() < 0.4 ? 1 : 0);
        for (let i = 0; i < n; i++) {
          const rad = 1.1 + r() * 0.8;
          this.obstacles.push({ kind: "rock", s: s + i * 5, x: rx(), r: rad, h: 1.6, rot: r() * 6.28, scale: rad });
        }
        len = 8;
      } else if (kind === "snowman") {
        this.obstacles.push({ kind: "snowman", s, x: rx(), r: 0.9, h: 2.2, rot: (r() - 0.5) * 1.2, scale: 1 });
        if (r() < 0.5) coinLine(s + 6, rx(), 5, 0);
        len = 8;
      } else if (kind === "log") {
        // a fallen log across part of the run: hop over it or go round the gap
        const span = 11 + r() * 8;
        const fromLeft = r() < 0.5;
        const x0 = fromLeft ? -HALF_WIDTH - 1 : HALF_WIDTH + 1 - span;
        const x1 = x0 + span;
        this.obstacles.push({ kind: "log", s, x: (x0 + x1) / 2, r: 0.45, h: 0.6, x0, x1, rot: (r() - 0.5) * 0.1, scale: span });
        if (r() < 0.6) coinLine(s - 2.5, (x0 + x1) / 2, 1, 0); // a reward for hopping
        len = 8;
      } else if (kind === "ramp") {
        const x = (r() * 2 - 1) * (HALF_WIDTH - RAMP.width / 2 - 1);
        this.ramps.push({ s0: s, s1: s + RAMP.length, x, w: RAMP.width, lip: RAMP.lip });
        // coins along the flight path at a typical speed: a hint to go for it
        const v = 30, k = RAMP.lip * 1.35 / RAMP.length;
        for (let t = 0.35; t < 1.3; t += 0.2) this.coins.push({ s: s + RAMP.length + v * t, x, h: Math.max(0.9, RAMP.lip + v * k * t - 11 * t * t) });
        rampsPlaced++;
        len = 48;
      } else if (kind === "coins") {
        coinLine(s, rx(), 6 + Math.floor(r() * 5), r() < 0.5 ? 0 : 3 + r() * 4);
        len = 36;
      } else {
        // slalom: alternating trees
        const n = 3 + Math.floor(r() * 2);
        let side = r() < 0.5 ? -1 : 1;
        for (let i = 0; i < n; i++, side = -side) tree(s + i * 14, side * (3 + r() * 6));
        len = n * 14 + 4;
      }
      s += len + (22 - progress * 8) * (0.6 + r() * 0.8);
    }
    // a few lone trees in the run-out so the finish area doesn't look bare (off the line)
    this.obstacles.sort((a, b) => a.s - b.s);
    this.coins.sort((a, b) => a.s - b.s);
    this.ramps.sort((a, b) => a.s0 - b.s0);

    // forest on both banks
    for (let fs = -60; fs < this.end + 40; fs += 5 + r() * 4) {
      for (const side of [-1, 1]) {
        if (r() < 0.75) this.forest.push({ s: fs + r() * 3, x: side * (HALF_WIDTH + 3 + r() * 6), scale: 0.8 + r() * 0.6, rot: r() * 6.28 });
        if (r() < 0.9) this.forest.push({ s: fs + r() * 4, x: side * (HALF_WIDTH + 10 + r() * 30), scale: 0.9 + r() * 0.9, rot: r() * 6.28 });
      }
    }
  }
}
