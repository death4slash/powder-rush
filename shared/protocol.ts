// Wire format between the browser and the server.
// Each browser runs its own sled and reports where it is 20 times a second; the
// server checks the numbers, runs the bots, keeps the race clock and decides places.

export const TICK_RATE = 60; // physics steps per second (browser and server)
export const SEND_EVERY = 3; // ticks between snapshots / state reports (20 per second)
export const MAX_PLAYERS = 8;
export const MIN_RACERS = 4; // bots (when switched on) fill the start line to this
export const COUNTDOWN_SECONDS = 3;
export const RACE_SECONDS = 200; // hard cap
export const AFTER_FIRST_FINISH = 30; // everyone else gets this long once someone crosses the line
export const RESULTS_SECONDS = 12;
/** once two or more riders and at least half the lobby are ready, the race starts after this long even if some riders aren't */
export const LOBBY_WAIT_SECONDS = 15;

export type Phase = "lobby" | "countdown" | "race" | "results";

/** Dot and name-tag colours, one per player. */
export const PLAYER_COLORS = [0xff5a5f, 0x3fb6ff, 0xffc93c, 0x6ee26e, 0xc77dff, 0xff9f43, 0x2ee6d6, 0xff7ac6];

/** Sled and outfit looks; coins from every race add up toward unlocking them. */
export const SKINS = [
  { name: "Ember", cost: 0, sled: 0xe63946, jacket: 0xe63946, hat: 0xffffff, trim: 0x1d3557 },
  { name: "Glacier", cost: 0, sled: 0x2a9df4, jacket: 0x48cae4, hat: 0x023e8a, trim: 0xffffff },
  { name: "Lemon Drop", cost: 60, sled: 0xffd60a, jacket: 0xffb703, hat: 0x6a4c93, trim: 0x222222 },
  { name: "Pine", cost: 150, sled: 0x2d6a4f, jacket: 0x52b788, hat: 0xd8f3dc, trim: 0x6b3e26 },
  { name: "Midnight", cost: 300, sled: 0x22223b, jacket: 0x4a4e69, hat: 0xf72585, trim: 0x4cc9f0 },
  { name: "Candy", cost: 500, sled: 0xff70a6, jacket: 0xffffff, hat: 0xff006e, trim: 0xff70a6 },
  { name: "Gold Rush", cost: 900, sled: 0xd4a017, jacket: 0x3d2c00, hat: 0xffd700, trim: 0xffd700 },
] as const;

export const BOT_NAMES = ["Pip", "Juniper", "Sleet", "Nova", "Maple", "Tundra", "Biscuit", "Flurry"];

// ---------- JSON messages ----------
export interface RosterPlayer {
  id: number; name: string; bot: boolean; color: number; skin: number;
  ready: boolean; racing: boolean; lane: number;
}
export interface ResultRow {
  id: number; name: string; bot: boolean; color: number;
  place: number; time: number | null; flips: number; coins: number; distance: number;
}
export interface RosterMsg {
  t: "roster";
  phase: Phase;
  /** seconds left in the countdown or results; seconds since the start in a race */
  clock: number;
  bots: boolean;
  seed: number;
  players: RosterPlayer[];
  results: ResultRow[] | null;
  /** the rider who can start the race early and switch computer racers on or off */
  host: number;
  /** seconds until the lobby starts the race with the riders who are ready, or null */
  autoStart: number | null;
}
export type ServerJson =
  | { t: "welcome"; id: number; room: string }
  | RosterMsg
  | { t: "finish"; id: number; place: number; time: number }
  | { t: "full" };
export type ClientJson =
  | { t: "join"; room: string; name: string; touch?: boolean; skin?: number }
  | { t: "ready"; on: boolean }
  | { t: "bots"; on: boolean }
  | { t: "skin"; id: number }
  | { t: "flips"; n: number }
  | { t: "start" };

// ---------- binary: one racer's state ----------
export const F_AIR = 1, F_CRASH = 2, F_BOOST = 4, F_FINISHED = 8, F_GHOST = 16, F_DRAFT = 32, F_TUCK = 64;
export interface RacerState { s: number; x: number; y: number; vx: number; speed: number; flip: number; flags: number; coins: number }

/** browser -> server: 1 type + 1 flags + 2 coins + 6 floats = 28 bytes */
export function encodeState(st: RacerState): ArrayBuffer {
  const buf = new ArrayBuffer(28);
  const v = new DataView(buf);
  v.setUint8(0, 1);
  v.setUint8(1, st.flags);
  v.setUint16(2, Math.min(65535, st.coins), true);
  writeFloats(v, 4, st);
  return buf;
}
export function decodeState(data: Uint8Array): RacerState | null {
  if (data.byteLength !== 28 || data[0] !== 1) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const st = { flags: v.getUint8(1), coins: v.getUint16(2, true), ...readFloats(v, 4) };
  for (const k of ["s", "x", "y", "vx", "speed", "flip"] as const) if (!Number.isFinite(st[k])) return null;
  return st;
}

/** server -> browser: 1 type + 1 count + 4 tick, then per racer 1 id + 1 flags + 2 coins + 6 floats (28 bytes) */
export function encodeSnapshot(tick: number, racers: { id: number; st: RacerState }[]): ArrayBuffer {
  const buf = new ArrayBuffer(6 + racers.length * 28);
  const v = new DataView(buf);
  v.setUint8(0, 2);
  v.setUint8(1, racers.length);
  v.setUint32(2, tick, true);
  let o = 6;
  for (const r of racers) {
    v.setUint8(o, r.id);
    v.setUint8(o + 1, r.st.flags);
    v.setUint16(o + 2, Math.min(65535, r.st.coins), true);
    writeFloats(v, o + 4, r.st);
    o += 28;
  }
  return buf;
}
export function decodeSnapshot(buf: ArrayBuffer): { tick: number; racers: { id: number; st: RacerState }[] } | null {
  const v = new DataView(buf);
  if (buf.byteLength < 6 || v.getUint8(0) !== 2) return null;
  const n = v.getUint8(1);
  if (buf.byteLength !== 6 + n * 28) return null;
  const racers: { id: number; st: RacerState }[] = [];
  let o = 6;
  for (let i = 0; i < n; i++, o += 28) racers.push({ id: v.getUint8(o), st: { flags: v.getUint8(o + 1), coins: v.getUint16(o + 2, true), ...readFloats(v, o + 4) } });
  return { tick: v.getUint32(2, true), racers };
}

function writeFloats(v: DataView, o: number, st: RacerState) {
  v.setFloat32(o, st.s, true);
  v.setFloat32(o + 4, st.x, true);
  v.setFloat32(o + 8, st.y, true);
  v.setFloat32(o + 12, st.vx, true);
  v.setFloat32(o + 16, st.speed, true);
  v.setFloat32(o + 20, st.flip, true);
}
function readFloats(v: DataView, o: number) {
  return {
    s: v.getFloat32(o, true), x: v.getFloat32(o + 4, true), y: v.getFloat32(o + 8, true),
    vx: v.getFloat32(o + 12, true), speed: v.getFloat32(o + 16, true), flip: v.getFloat32(o + 20, true),
  };
}
