// Starts the real server and connects two players over WebSockets.
import assert from "node:assert/strict";
import WebSocket from "ws";
import { decodeSnapshot, encodeState, type RosterMsg, type ServerJson } from "../../shared/protocol.ts";

process.env.PORT = "3917";
const { server } = await import("../src/index.ts");
await new Promise((r) => setTimeout(r, 300));

function player(name: string) {
  const ws = new WebSocket("ws://localhost:3917/ws");
  ws.binaryType = "arraybuffer";
  const p = { ws, id: -1, json: [] as ServerJson[], snaps: [] as NonNullable<ReturnType<typeof decodeSnapshot>>[] };
  ws.on("open", () => ws.send(JSON.stringify({ t: "join", room: "test-room", name })));
  ws.on("message", (d, bin) => {
    if (!bin) { const m = JSON.parse(d.toString()) as ServerJson; p.json.push(m); if (m.t === "welcome") p.id = m.id; }
    else { const s = decodeSnapshot(d as ArrayBuffer); if (s) p.snaps.push(s); }
  });
  return p;
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 6000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error("timed out"); await wait(20); } };
const roster = (p: ReturnType<typeof player>) => p.json.filter((m): m is RosterMsg => m.t === "roster").at(-1);

const a = player("Alice"), b = player("Bob");
await until(() => a.id > 0 && b.id > 0);
await until(() => roster(a)?.players.length === 2);
a.ws.send(JSON.stringify({ t: "ready", on: true }));
b.ws.send(JSON.stringify({ t: "ready", on: true }));
await until(() => roster(a)?.phase === "countdown");
const seed = roster(a)!.seed;
assert.equal(roster(b)!.seed, seed, "both get the same course");
await until(() => roster(a)?.phase === "race", 5000);

// Alice reports moving down the hill; Bob should see it
for (let i = 1; i <= 20; i++) {
  a.ws.send(encodeState({ s: i * 1.5, x: 2, y: 0, vx: 0, speed: 30, flip: 0, flags: 0, coins: 1 }));
  await wait(50);
}
await wait(150);
const last = b.snaps.at(-1)!;
const alice = last.racers.find((r) => r.id === a.id)!;
assert.ok(alice && Math.abs(alice.st.s - 30) < 0.01 && alice.st.coins === 1, `Bob sees Alice at ${alice?.st.s}`);
const gaps = b.snaps.slice(-15).map((s, i, arr) => (i ? s.tick - arr[i - 1].tick : 3)).slice(1);
assert.ok(gaps.every((g) => g === 3), `snapshots every 3 ticks: ${gaps}`);

a.ws.close(); b.ws.close();
await wait(200);
server.close();
console.log("multiplayer: all checks passed");
process.exit(0);
