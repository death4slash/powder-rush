// A whole race without waiting: two players (simulated here) and two bots.
import assert from "node:assert/strict";
import { Room } from "../../shared/room.ts";
import { Course } from "../../shared/course.ts";
import { newSled, stepSled, type SledState } from "../../shared/sled.ts";
import { BotBrain } from "../../shared/bot.ts";
import { encodeState, F_AIR, TICK_RATE, SEND_EVERY, type RosterMsg, type ServerJson } from "../../shared/protocol.ts";

const DT = 1 / TICK_RATE;
const inbox: Record<string, ServerJson[]> = { A: [], B: [] };
let snapshots = 0;
const conn = (who: string) => ({
  send: (d: string | ArrayBuffer) => { if (typeof d === "string") inbox[who].push(JSON.parse(d)); else snapshots++; },
  isOpen: () => true,
});
const room = new Room("t", () => {}, { autoStart: false, bots: true });
const a = room.join(conn("A"), "Alice")!;
const b = room.join(conn("B"), "Bob", true, 3)!;
assert.equal(room.phase, "lobby");
room.setReady(a, true);
assert.equal(room.phase, "lobby", "waits for everyone");
room.setReady(b, true);
assert.equal(room.phase, "countdown");
assert.equal(room.racers.size, 4, "bots fill the start line to 4");
const lastRoster = () => inbox.A.filter((m): m is RosterMsg => m.t === "roster").at(-1)!;
assert.equal(lastRoster().phase, "countdown");
assert.equal(lastRoster().players.find((p) => p.id === b.id)!.skin, 3);
const lanes = new Set([...room.racers.values()].map((r) => r.lane));
assert.equal(lanes.size, 4, "everyone has their own lane");

// countdown, then the two "browsers" race their own sleds with the same course as the server
let guard = 0;
while (room.phase === "countdown" && guard++ < 1000) room.step();
assert.equal(room.phase, "race");
const course = new Course(room.seed);
assert.equal(course.obstacles.length, room.course!.obstacles.length, "same seed, same course");
const players = [a, b].map((m, i) => {
  const r = room.racers.get(m.id)!;
  return { m, sled: newSled(course, r.st.x) as SledState, brain: new BotBrain(i ? 0.9 : 0.5, i + 1) };
});
let t = 0;
while (room.phase === "race" && t < 250) {
  for (const p of players) {
    stepSled(course, p.sled, p.brain.input(course, p.sled, DT), DT, null);
    if (room.tick % SEND_EVERY === 0) {
      const s = p.sled;
      room.onState(p.m, new Uint8Array(encodeState({ s: s.s, x: s.x, y: s.y, vx: s.vx, speed: s.speed, flip: s.flip, flags: s.air ? F_AIR : 0, coins: s.coins })));
    }
  }
  room.step();
  t += DT;
}
assert.equal(room.phase, "results", `race should end (t=${t.toFixed(0)})`);
const res = lastRoster().results!;
assert.ok(res && res.length === 4, "results list everyone");
const humans = res.filter((r) => !r.bot);
assert.ok(humans.every((r) => r.time !== null && r.time > 50), `both players finished: ${JSON.stringify(humans)}`);
assert.deepEqual(res.map((r) => r.place), [1, 2, 3, 4]);
const finishes = inbox.B.filter((m) => m.t === "finish");
assert.ok(finishes.length >= 2, "finish messages go to everyone");
console.log("results:", res.map((r) => `${r.place}. ${r.name} ${r.time?.toFixed(1) ?? "DNF"} (${r.coins} coins)`).join(", "));

// a cheater who reports a huge jump down the hill gets held back
{
  const r2 = new Room("c", () => {}, { autoStart: false });
  const c = r2.join(conn("A"), "Cheat")!;
  r2.setReady(c, true);
  while (r2.phase !== "race") r2.step();
  r2.step();
  r2.onState(c, new Uint8Array(encodeState({ s: 2000, x: 0, y: 0, vx: 0, speed: 30, flip: 0, flags: 0, coins: 0 })));
  assert.ok(r2.racers.get(c.id)!.st.s < 10, "no teleporting");
  r2.stop();
}

// the lobby: a host, a start-now button, and an auto start once half are ready
{
  const box: ServerJson[] = [];
  const cn = () => ({ send: (d: string | ArrayBuffer) => { if (typeof d === "string") box.push(JSON.parse(d)); }, isOpen: () => true });
  const r3 = new Room("l", () => {}, { autoStart: false });
  const h = r3.join(cn(), "Host")!, p2 = r3.join(cn(), "Two")!, p3 = r3.join(cn(), "Three")!;
  const roster = () => box.filter((m): m is RosterMsg => m.t === "roster").at(-1)!;
  assert.equal(roster().host, h.id, "first in is the host");
  r3.onJson(p2, { t: "bots", on: true });
  assert.equal(r3.bots, false, "only the host switches computer racers");
  r3.onJson(h, { t: "bots", on: true });
  assert.equal(r3.bots, true);
  r3.onJson(h, { t: "bots", on: false });
  r3.onJson(p2, { t: "start" });
  assert.equal(r3.phase, "lobby", "only the host starts early");
  r3.setReady(p2, true);
  assert.equal(roster().autoStart, null, "1 of 3 ready: no timer yet");
  r3.setReady(p3, true);
  assert.ok(roster().autoStart! > 14, "2 of 3 ready: the timer starts");
  r3.setReady(p3, false);
  assert.equal(roster().autoStart, null, "timer stops when it drops below half");
  r3.setReady(p3, true);
  for (let i = 0; i < 15 * TICK_RATE + 2; i++) r3.step();
  assert.equal(r3.phase, "countdown", "auto start after the wait");
  assert.ok(!r3.racers.has(h.id) && r3.racers.has(p2.id) && r3.racers.has(p3.id), "only the ready riders race");
  r3.setReady(p3, false);
  assert.ok(!r3.racers.has(p3.id) && r3.phase === "countdown", "backing out in the countdown sits this race out");
  r3.setReady(p2, false);
  assert.equal(r3.phase, "lobby", "nobody left: back to the lobby");
  r3.setReady(p2, true);
  r3.onJson(h, { t: "start" });
  assert.equal(r3.phase, "countdown", "host starts now");
  assert.ok(r3.racers.has(h.id) && r3.racers.has(p2.id) && !r3.racers.has(p3.id), "host rides, the unready one waits");
  r3.leave(h);
  assert.equal(roster().host, p2.id, "host passes on when they leave");
  r3.stop();
}

// results go back to the lobby and everyone readies up again
while (room.phase === "results") room.step();
assert.equal(room.phase, "lobby");
assert.equal(a.ready, false);
room.leave(a); room.leave(b);
console.log(`room: all checks passed (${snapshots} snapshots, ~${(room.bytesSent / t / 2 / 1024).toFixed(1)} KB/s per player)`);
