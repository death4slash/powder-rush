// Sled physics, the same file in the browser (your own sled) and on the server (bots).
// Everything is in course coordinates (s down the run, x across it); see course.ts.
import { Course, HALF_WIDTH } from "./course.ts";

export const SLED = {
  gravity: 22, // in the air (arcade: snappier than real)
  accel: 9, // push from the slope at the usual steepness
  drag: 0.0095, // air and snow: top speed ~31 m/s on a normal slope
  maxSpeed: 48,
  hop: 6.5,
  steerBase: 5,
  steerPerSpeed: 0.28,
  steerAccel: 30,
  airSteerAccel: 8,
  flipRate: 8.4, // rad/s when holding: a full flip in ~0.75 s
  flipSpinUp: 28,
  landTolerance: 0.75, // rad either side of upright that still counts as a clean landing
  rightingWindow: 1.25, // let go within this of upright and the rider straightens up
  crashTime: 1.0,
  ghostTime: 2.2, // after a crash you pass through obstacles for a moment
  boostAccel: 7,
  draftAccel: 3.5,
  radius: 0.6,
  coinKick: 0.6, // m/s for every coin picked up
  tuckDrag: 0.7, // tucked in, the wind holds you back less: top speed ~38 m/s instead of ~31
  tuckAccel: 1,
  // riders bumping into each other
  bumpReachX: 1.05, // side to side, about two sled halves
  bumpReachS: 1.9, // front to back, about a sled length
  bumpReachY: 1.0, // one in the air passes over one on the snow
  bumpLossBehind: 0.7, // the one who runs into the other drops to this share of the slower speed
  bumpLossAhead: 0.85, // the one who gets hit loses some speed too
  bumpPush: 4.5, // m/s sideways, apart
  bumpCooldown: 0.6,
} as const;

const TAU = Math.PI * 2;

export interface SledInput {
  /** -1 left … 1 right */
  steer: number;
  /** held: hop on the snow, flip in the air */
  jump: boolean;
  /** held: crouch low for speed, but no steering */
  tuck?: boolean;
}
export const IDLE: SledInput = { steer: 0, jump: false };

export interface SledState {
  s: number; x: number; y: number;
  vx: number; vy: number; speed: number;
  air: boolean;
  onRamp: boolean;
  /** backflip angle in radians, 0 = upright */
  flip: number;
  flipVel: number;
  /** seconds left: crashed (no control), ghost (no obstacle hits), boost */
  crash: number;
  ghost: number;
  boost: number;
  airTime: number;
  /** predicted time in the air when launched (bots use it to plan flips) */
  airPredict: number;
  jumpHeld: boolean;
  /** a hop only flips once you let go and press again; a ramp flips straight away */
  flipArmed: boolean;
  /** crouched for speed (only on the snow, not while crashed) */
  tuck: boolean;
  finished: boolean;
  coins: number;
  flips: number;
  crashes: number;
  /** seconds before this rider can bump into someone again */
  bump: number;
  bumps: number;
  /** one flag per coin of the course */
  collected: Uint8Array;
}

export type SledEvent =
  | { type: "hop" }
  | { type: "launch" }
  | { type: "land"; flips: number }
  | { type: "crash"; why: "obstacle" | "landing" }
  | { type: "coin"; index: number }
  | { type: "bump"; from: number }
  | { type: "finish" };

export function newSled(course: Course, x = 0): SledState {
  return {
    s: 0, x, y: course.ground(0, x), vx: 0, vy: 0, speed: 0,
    air: false, onRamp: false, flip: 0, flipVel: 0, flipArmed: false, tuck: false,
    crash: 0, ghost: 0, boost: 0, airTime: 0, airPredict: 0, jumpHeld: false,
    finished: false, coins: 0, flips: 0, crashes: 0, bump: 0, bumps: 0,
    collected: new Uint8Array(course.coins.length),
  };
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
const approach = (v: number, target: number, rate: number) => v + clamp(target - v, -rate, rate);

// the flag bits other riders carry (same numbers as protocol.ts)
const OTHER_CRASH = 2, OTHER_FINISHED = 8, OTHER_GHOST = 16;

/**
 * Riders who touch slow each other down. Each browser runs this for its own sled
 * against where it sees everyone else, and the server runs it for the bots, so both
 * riders in a bump slow down. Returns true on a bump.
 */
export function bumpRiders(
  st: SledState,
  others: Iterable<{ s: number; x: number; y: number; speed: number; flags: number }>,
  events: SledEvent[] | null = null,
): boolean {
  if (st.bump > 0 || st.ghost > 0 || st.crash > 0 || st.finished) return false;
  for (const o of others) {
    if (o.flags & (OTHER_CRASH | OTHER_FINISHED | OTHER_GHOST)) continue;
    const ds = o.s - st.s, dx = st.x - o.x;
    if (Math.abs(ds) > SLED.bumpReachS || Math.abs(dx) > SLED.bumpReachX || Math.abs(st.y - o.y) > SLED.bumpReachY) continue;
    if (ds > 0) st.speed = Math.min(st.speed, o.speed) * SLED.bumpLossBehind; // ran into them
    else st.speed *= SLED.bumpLossAhead; // got hit from behind
    const side = dx !== 0 ? Math.sign(dx) : st.x >= 0 ? -1 : 1;
    st.vx = side * SLED.bumpPush;
    st.x = Math.max(-HALF_WIDTH, Math.min(HALF_WIDTH, st.x + side * 0.3));
    st.boost = 0;
    st.tuck = false;
    st.bump = SLED.bumpCooldown;
    st.bumps++;
    events?.push({ type: "bump", from: side });
    return true;
  }
  return false;
}

/** 0..1: how much someone ahead is shielding you from the wind */
export function draftFactor(me: { s: number; x: number }, others: Iterable<{ s: number; x: number }>): number {
  let best = 0;
  for (const o of others) {
    const ds = o.s - me.s;
    if (ds < 2 || ds > 16) continue;
    const dx = Math.abs(o.x - me.x);
    if (dx > 2.4) continue;
    best = Math.max(best, (1 - dx / 2.4) * (ds < 10 ? 1 : (16 - ds) / 6));
  }
  return best;
}

export function stepSled(c: Course, st: SledState, input: SledInput, dt: number, events: SledEvent[] | null, draft = 0) {
  const pressed = input.jump && !st.jumpHeld;
  st.jumpHeld = input.jump;
  st.crash = Math.max(0, st.crash - dt);
  st.ghost = Math.max(0, st.ghost - dt);
  st.boost = Math.max(0, st.boost - dt);
  st.bump = Math.max(0, st.bump - dt);
  const control = st.crash <= 0 && !st.finished;
  st.tuck = !!input.tuck && control && !st.air;
  const steer = control && !st.tuck ? clamp(input.steer, -1, 1) : 0;
  const targetVx = steer * (SLED.steerBase + SLED.steerPerSpeed * st.speed);

  if (!st.air) {
    st.vx = approach(st.vx, st.crash > 0 ? 0 : targetVx, (st.crash > 0 ? 6 : SLED.steerAccel) * dt);
    const slope = c.slope(st.s);
    const drag = SLED.drag * (st.tuck ? SLED.tuckDrag : 1);
    let a = SLED.accel * clamp(slope / 0.3, 0.25, 1.7) - drag * st.speed * st.speed - 1.2 * Math.abs(st.vx) / 10;
    if (st.tuck) a += SLED.tuckAccel;
    if (st.boost > 0) a += SLED.boostAccel;
    a += draft * SLED.draftAccel;
    if (st.crash > 0) a = -3;
    if (st.finished) a = -6 - st.speed * 0.4; // past the line: coast to a stop
    st.speed = clamp(st.speed + a * dt, 0, SLED.maxSpeed);
    st.s += st.speed * dt;
    st.x += st.vx * dt;
    edges(st, dt);
    const g = c.ground(st.s, st.x);
    const ramp = c.rampAt(st.s, st.x);
    if (ramp) {
      st.y = g + ramp.h;
      st.vy = st.speed * (ramp.k - c.slope(st.s));
      st.onRamp = true;
    } else if (st.onRamp) {
      // off the lip: airborne with the ramp's upward speed
      st.onRamp = false;
      takeOff(c, st, RAMP_LIP_GUESS(c, st));
      st.flipArmed = true;
      events?.push({ type: "launch" });
    } else {
      st.y = g;
      st.vy = -st.speed * c.slope(st.s);
    }
    if (pressed && control && !st.air) {
      st.vy += SLED.hop;
      takeOff(c, st, st.y - g);
      st.flipArmed = false;
      events?.push({ type: "hop" });
    }
  } else {
    st.airTime += dt;
    st.vx = approach(st.vx, targetVx, SLED.airSteerAccel * dt);
    st.speed = clamp(st.speed - SLED.drag * 0.5 * st.speed * st.speed * dt, 0, SLED.maxSpeed);
    st.s += st.speed * dt;
    st.x += st.vx * dt;
    edges(st, dt);
    st.vy -= SLED.gravity * dt;
    st.y += st.vy * dt;
    // flipping: hold to spin backwards; let go near upright and the rider straightens up
    if (!input.jump) st.flipArmed = true;
    if (input.jump && control && st.flipArmed) {
      st.flipVel = approach(st.flipVel, SLED.flipRate, SLED.flipSpinUp * dt);
    } else {
      const nearest = Math.round(st.flip / TAU) * TAU;
      const err = nearest - st.flip;
      if (Math.abs(err) < SLED.rightingWindow) st.flipVel = err * 6;
      else st.flipVel *= Math.max(0, 1 - 6 * dt);
    }
    st.flip += st.flipVel * dt;
    // touchdown
    const g = c.ground(st.s, st.x);
    const ramp = c.rampAt(st.s, st.x);
    const surface = g + (ramp ? ramp.h : 0);
    if (st.y <= surface) {
      st.y = surface;
      st.air = false;
      st.onRamp = !!ramp;
      const n = Math.round(st.flip / TAU);
      const err = Math.abs(st.flip - n * TAU);
      if (err <= SLED.landTolerance || !control) {
        if (n >= 1 && control) {
          st.flips += n;
          st.boost = Math.max(st.boost, 1.0 + 0.9 * n);
          st.speed = Math.min(SLED.maxSpeed, st.speed + 3 * n);
          events?.push({ type: "land", flips: n });
        } else events?.push({ type: "land", flips: 0 });
      } else {
        crash(st, 0, events, "landing");
      }
      st.flip = 0;
      st.flipVel = 0;
      st.airTime = 0;
    }
  }

  // obstacles
  if (st.ghost <= 0 && st.crash <= 0) {
    const above = st.y - c.ground(st.s, st.x);
    for (const o of c.obstaclesNear(st.s, 2, 2)) {
      if (above >= o.h) continue;
      if (o.kind === "log") {
        if (Math.abs(st.s - o.s) < o.r + 0.5 && st.x > o.x0! - SLED.radius && st.x < o.x1! + SLED.radius) {
          crash(st, 0, events, "obstacle");
          break;
        }
      } else {
        const ds = st.s - o.s, dx = st.x - o.x, rr = o.r + SLED.radius;
        if (ds * ds + dx * dx < rr * rr) {
          crash(st, dx >= 0 ? 1 : -1, events, "obstacle");
          break;
        }
      }
    }
  }

  // coins
  const [a, b] = c.coinRange(st.s, 1.5, 1.5);
  for (let i = a; i < b; i++) {
    if (st.collected[i]) continue;
    const k = c.coins[i];
    if (Math.abs(k.x - st.x) > 1.3) continue;
    const ky = c.ground(k.s, k.x) + k.h;
    if (Math.abs(st.y + 0.6 - ky) > 1.8) continue;
    st.collected[i] = 1;
    st.coins++;
    st.speed = Math.min(SLED.maxSpeed, st.speed + SLED.coinKick);
    events?.push({ type: "coin", index: i });
  }

  if (!st.finished && st.s >= c.length) {
    st.finished = true;
    events?.push({ type: "finish" });
  }
  if (st.s > c.end - 5) { st.s = c.end - 5; st.speed = 0; }
}

// the ramp's lip height above the snow, for the air time guess
function RAMP_LIP_GUESS(c: Course, st: SledState): number {
  return Math.max(0, st.y - c.ground(st.s, st.x));
}

function takeOff(c: Course, st: SledState, heightAboveSnow: number) {
  st.air = true;
  st.airTime = 0;
  // vertical speed relative to the falling slope below
  const rel = st.vy + st.speed * c.slope(st.s);
  const g = SLED.gravity;
  st.airPredict = (rel + Math.sqrt(Math.max(0, rel * rel + 2 * g * heightAboveSnow))) / g;
}

function edges(st: SledState, dt: number) {
  const lim = HALF_WIDTH - SLED.radius;
  if (st.x > lim || st.x < -lim) {
    st.x = clamp(st.x, -lim, lim);
    st.vx *= -0.3;
    st.speed *= 1 - 1.5 * dt;
  }
}

function crash(st: SledState, side: number, events: SledEvent[] | null, why: "obstacle" | "landing") {
  st.speed = Math.max(3, st.speed * 0.3);
  st.crash = SLED.crashTime;
  st.ghost = SLED.ghostTime;
  st.boost = 0;
  st.crashes++;
  if (side) st.vx = side * 4;
  events?.push({ type: "crash", why });
}
