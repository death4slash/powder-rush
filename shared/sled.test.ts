// Checks for the course and sled physics: node --experimental-strip-types shared/sled.test.ts
import assert from "node:assert/strict";
import { Course, HALF_WIDTH } from "./course.ts";
import { newSled, stepSled, bumpRiders, type SledEvent, IDLE } from "./sled.ts";
import { BotBrain } from "./bot.ts";

const DT = 1 / 60;

// same seed, same course
const a = new Course(1234), b = new Course(1234), c2 = new Course(99);
assert.equal(a.obstacles.length, b.obstacles.length);
assert.deepEqual(a.coins.slice(0, 5), b.coins.slice(0, 5));
assert.notEqual(JSON.stringify(a.obstacles.slice(0, 3)), JSON.stringify(c2.obstacles.slice(0, 3)));
assert.ok(a.ramps.length >= 4, `ramps: ${a.ramps.length}`);
assert.ok(a.coins.length >= 40, `coins: ${a.coins.length}`);
for (const o of a.obstacles) assert.ok(Math.abs(o.x) <= HALF_WIDTH + 1, "obstacles stay on the run");
// downhill all the way to the finish
for (let s = 0; s < a.length; s += 10) assert.ok(a.ground(s + 10, 0) < a.ground(s, 0), `downhill at ${s}`);

// straight down the middle with no input: crashes into something but still moves
{
  const st = newSled(a);
  for (let i = 0; i < 60 * 10; i++) stepSled(a, st, IDLE, DT, null);
  assert.ok(st.s > 120, `coasting went ${st.s.toFixed(0)} m`);
}

// a flip off a ramp: hold until one full turn, then land clean and get a boost
{
  const ramp = a.ramps[0];
  const st = newSled(a, ramp.x);
  st.s = ramp.s0 - 30; st.speed = 26; st.ghost = 99; // ghost: ignore obstacles for this check
  const ev: SledEvent[] = [];
  let launched = false;
  for (let i = 0; i < 60 * 5; i++) {
    const jump = st.air && st.flip < Math.PI * 2 - 0.8;
    stepSled(a, st, { steer: (ramp.x - st.x) * 0.5, jump }, DT, ev);
    if (ev.some((e) => e.type === "launch")) launched = true;
    if (ev.some((e) => e.type === "land" && launched)) break;
  }
  assert.ok(launched, "launched off the ramp");
  const land = ev.find((e) => e.type === "land");
  assert.ok(land && land.type === "land" && land.flips === 1, `landed ${JSON.stringify(ev)}`);
  assert.ok(st.boost > 0, "clean flip gives a boost");
}

// holding a flip too long crashes on landing
{
  const ramp = a.ramps[0];
  const st = newSled(a, ramp.x);
  st.s = ramp.s0 - 30; st.speed = 26; st.ghost = 99;
  const ev: SledEvent[] = [];
  for (let i = 0; i < 60 * 5; i++) {
    stepSled(a, st, { steer: (ramp.x - st.x) * 0.5, jump: st.air && st.flip < Math.PI }, DT, ev);
    if (ev.some((e) => e.type === "crash" || e.type === "land")) break;
  }
  assert.ok(ev.some((e) => e.type === "crash" && e.why === "landing"), `half flip should crash: ${JSON.stringify(ev)}`);
}

// tucking is faster but ignores steering; a coin gives a small push
{
  const run = (tuck: boolean) => {
    const st = newSled(a); st.s = 300; st.speed = 25; st.ghost = 999;
    for (let i = 0; i < 60 * 8; i++) stepSled(a, st, { steer: 1, jump: false, tuck }, DT, null);
    return st;
  };
  const tucked = run(true), normal = run(false);
  assert.ok(tucked.s > normal.s + 20, `tucked ${tucked.s.toFixed(0)} vs ${normal.s.toFixed(0)}`);
  assert.ok(Math.abs(tucked.x) < 0.01, "no steering while tucked");
  assert.ok(tucked.speed > 33 && tucked.speed < 42, `tucked top speed ${tucked.speed.toFixed(1)}`);
  const k = a.coins[0];
  const st = newSled(a, k.x); st.s = k.s - 0.5; st.speed = 20; st.ghost = 999;
  st.y = a.ground(st.s, st.x);
  const ev: SledEvent[] = [];
  stepSled(a, st, IDLE, DT, ev);
  if (ev.some((e) => e.type === "coin")) assert.ok(st.speed > 20.4, `coin push ${st.speed}`);
}

// riders who touch slow each other down, both of them
{
  const c = new Course(11);
  const back = newSled(c, 0), front = newSled(c, 0.3);
  back.s = 200; front.s = 201.2; back.speed = 30; front.speed = 26;
  back.y = c.ground(back.s, back.x); front.y = c.ground(front.s, front.x);
  const view = (o: typeof back) => ({ s: o.s, x: o.x, y: o.y, speed: o.speed, flags: 0 });
  const evB: SledEvent[] = [];
  assert.ok(bumpRiders(back, [view(front)], evB), "the one behind bumps");
  assert.ok(back.speed < 26 * 0.75, `rear rider slowed to ${back.speed.toFixed(1)}`);
  assert.ok(evB.some((e) => e.type === "bump"));
  assert.ok(bumpRiders(front, [{ s: 200, x: 0, y: back.y, speed: 30, flags: 0 }]), "the one in front gets hit");
  assert.ok(front.speed < 26 && front.speed > 20, `front rider slowed to ${front.speed.toFixed(1)}`);
  assert.ok(Math.sign(back.vx) !== Math.sign(front.vx) && back.vx !== 0, "pushed apart");
  assert.ok(!bumpRiders(back, [view(front)]), "cooldown stops a double bump");
  const far = newSled(c, 5); far.s = 200; far.speed = 30; far.y = c.ground(200, 5);
  assert.ok(!bumpRiders(far, [{ s: 200, x: 0, y: back.y, speed: 30, flags: 0 }]), "no bump from a lane away");
  const ghost = newSled(c, 0); ghost.s = 200; ghost.speed = 30; ghost.y = back.y;
  assert.ok(!bumpRiders(ghost, [{ s: 200.5, x: 0, y: back.y, speed: 20, flags: 16 }]), "no bump with a rider who just crashed");
  const flyer = newSled(c, 0); flyer.s = 200; flyer.speed = 30; flyer.y = back.y + 2;
  assert.ok(!bumpRiders(flyer, [{ s: 200.5, x: 0, y: back.y, speed: 20, flags: 0 }]), "jump over someone");
}

// bots finish every course in a sensible time
const times: number[] = [];
for (const seed of [1, 2, 3, 4, 5, 6]) {
  const c = new Course(seed);
  for (const skill of [0.35, 0.9]) {
    const st = newSled(c);
    const bot = new BotBrain(skill, seed * 7);
    const ev: SledEvent[] = [];
    let t = 0;
    while (!st.finished && t < 240) {
      stepSled(c, st, bot.input(c, st, DT), DT, ev);
      t += DT;
    }
    assert.ok(st.finished, `bot ${skill} on seed ${seed} didn't finish (at ${st.s.toFixed(0)} m)`);
    times.push(t);
    console.log(`seed ${seed} skill ${skill}: ${t.toFixed(1)} s, ${st.crashes} crashes, ${st.flips} flips, ${st.coins}/${c.coins.length} coins`);
  }
}
assert.ok(Math.min(...times) > 55 && Math.max(...times) < 160, `race times ${times.map((t) => t.toFixed(0))}`);
console.log("sled: all checks passed");
