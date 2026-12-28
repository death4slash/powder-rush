// Computer racers: look down the run, pick the clearest lane (ramps and coins
// are a bonus), hop logs, and flip off ramps when there's time.
import { Course, HALF_WIDTH, rng } from "./course.ts";
import { type SledInput, type SledState } from "./sled.ts";

const TAU = Math.PI * 2;

export class BotBrain {
  private targetX = 0;
  private clear = false;
  private think = 0;
  private hopHeld = 0;
  private wantFlips = 0;
  private planned = false;
  private rand: () => number;

  /** skill 0..1: how far ahead it looks, how often it goes for ramps and flips, how often it slips up */
  readonly skill: number;
  constructor(skill: number, seed: number) {
    this.skill = skill;
    this.rand = rng(seed);
  }

  input(c: Course, st: SledState, dt: number): SledInput {
    const r = this.rand;
    this.think -= dt;
    if (this.think <= 0 && !st.air) {
      this.think = 0.12 + (1 - this.skill) * 0.2;
      this.targetX = this.pickLane(c, st);
      // nothing in the way for a while and already in line: tuck for speed
      const look = 25 + st.speed * (0.8 + this.skill * 0.8);
      this.clear = this.skill > 0.45 && Math.abs(this.targetX - st.x) < 0.6 &&
        c.obstaclesNear(st.s + 2, look, 0).every((o) => (o.kind === "log" ? st.x < o.x0! - 2.5 || st.x > o.x1! + 2.5 : Math.abs(o.x - st.x) > o.r + 2.5));
    }
    let jump = false;
    if (!st.air) {
      this.planned = false;
      // hop a log that's right in front
      if (this.hopHeld > 0) { this.hopHeld -= dt; jump = true; }
      else {
        const lead = st.speed * (0.16 + r() * 0.05);
        for (const o of c.obstaclesNear(st.s + lead - 1.5, 3, 0)) {
          if (o.kind === "log" && st.x > o.x0! - 1 && st.x < o.x1! + 1 && st.crash <= 0) {
            if (r() < 0.8 + this.skill * 0.2) { this.hopHeld = 0.05; jump = true; }
            break;
          }
        }
      }
    } else {
      if (!this.planned) {
        this.planned = true;
        const room = st.airPredict - 0.3;
        const max = Math.max(0, Math.floor(room / 0.78));
        // braver bots go for more flips; everyone sometimes plays it safe
        this.wantFlips = r() < 0.25 + this.skill * 0.6 ? Math.min(max, this.skill > 0.7 ? 2 : 1) : 0;
        // and sometimes overcooks it
        if (this.wantFlips > 0 && r() < (1 - this.skill) * 0.35) this.wantFlips += 0.35;
      }
      jump = st.flip < this.wantFlips * TAU - 0.85;
    }
    const steer = Math.max(-1, Math.min(1, (this.targetX - st.x) * 0.4 - st.vx * 0.04));
    return { steer, jump, tuck: this.clear && !st.air && !jump };
  }

  private pickLane(c: Course, st: SledState): number {
    const range = 10 + st.speed * (0.9 + this.skill * 0.9);
    const obs = c.obstaclesNear(st.s + 3, range, 0);
    const ramps = c.rampsNear(st.s + 4, range);
    const [ca, cb] = c.coinRange(st.s + 3, range * 0.6, 0);
    let best = st.x, bestCost = Infinity;
    for (let x = -HALF_WIDTH + 1.5; x <= HALF_WIDTH - 1.5; x += 1) {
      let cost = Math.abs(x - st.x) * 0.06 + Math.abs(x) * 0.01;
      for (const o of obs) {
        const near = 1 - (o.s - st.s) / (range + 5);
        if (o.kind === "log") {
          if (x > o.x0! - 1.4 && x < o.x1! + 1.4) cost += 2.5 * near;
        } else if (Math.abs(x - o.x) < o.r + 1.5) cost += 12 * near;
      }
      for (const rp of ramps) if (Math.abs(x - rp.x) < rp.w / 2 - 0.8) cost -= 3 * this.skill;
      for (let i = ca; i < cb; i++) if (!st.collected[i] && Math.abs(c.coins[i].x - x) < 1.2) cost -= 0.25;
      cost += (this.rand() - 0.5) * (1 - this.skill) * 2;
      if (cost < bestCost) { bestCost = cost; best = x; }
    }
    return best;
  }
}
