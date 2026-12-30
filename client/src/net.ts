// Connection to a race room: the real server over a WebSocket, or a room running
// inside the page for practice (when there's no server, like on a test page).
import { Room, type Member } from "../../shared/room.ts";
import {
  decodeSnapshot, encodeState, TICK_RATE,
  type Phase, type RacerState, type ResultRow, type RosterMsg, type RosterPlayer, type ServerJson,
} from "../../shared/protocol.ts";

const INTERP_DELAY_MS = 120;
const MAX_EXTRAPOLATE_MS = 250;

export function socketUrl(discord: boolean): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}${discord ? "/.proxy" : ""}/ws`;
}

interface Snap { t: number; racers: Map<number, RacerState> }

export class RaceNet {
  id = -1;
  roomId = "";
  roster: RosterPlayer[] = [];
  phase: Phase = "lobby";
  bots = false;
  seed = 0;
  results: ResultRow[] | null = null;
  host = 0;
  /** performance.now() when the lobby starts the race with whoever is ready, or 0 */
  autoStartAt = 0;
  /** performance.now() when the countdown or results end, or when the race started */
  phaseEndsAt = 0;
  raceStartAt = 0;
  connected = false;
  welcomed = false;
  readonly practice: boolean;
  bytesIn = 0;
  onRoster?: (m: RosterMsg) => void;
  onFinish?: (m: { id: number; place: number; time: number }) => void;
  onClose?: (reason: string) => void;

  private ws: WebSocket | null = null;
  private room: Room | null = null;
  private member: Member | null = null;
  private buffer: Snap[] = [];
  private clockOffset: number | null = null;
  private lastTick = -1;

  constructor(opts: { url: string | null; room: string; name: string; touch: boolean; skin: number }) {
    this.practice = opts.url === null;
    if (opts.url) {
      const ws = new WebSocket(opts.url);
      this.ws = ws;
      ws.binaryType = "arraybuffer";
      ws.onopen = () => { this.connected = true; ws.send(JSON.stringify({ t: "join", room: opts.room, name: opts.name, touch: opts.touch, skin: opts.skin })); };
      ws.onclose = (e) => { this.connected = false; this.onClose?.(e.reason || "disconnected"); };
      ws.onmessage = (e) => this.onData(e.data);
    } else {
      this.connected = true;
      this.room = new Room("practice", () => {}, { bots: true });
      // deliver on the next microtask, like a network would (never inside the room's own call)
      const conn = { send: (d: string | ArrayBuffer) => queueMicrotask(() => this.onData(d)), isOpen: () => true };
      this.member = this.room.join(conn, opts.name, opts.touch, opts.skin);
    }
  }

  close() {
    this.ws?.close();
    if (this.room && this.member) this.room.leave(this.member);
  }

  private onData(d: string | ArrayBuffer) {
    if (typeof d === "string") this.onJson(JSON.parse(d) as ServerJson);
    else this.onSnapshot(d);
  }

  private onJson(m: ServerJson) {
    if (m.t === "welcome") { this.id = m.id; this.roomId = m.room; this.welcomed = true; }
    else if (m.t === "roster") {
      const now = performance.now();
      if (m.seed !== this.seed) { this.buffer = []; this.lastTick = -1; }
      this.roster = m.players; this.phase = m.phase; this.bots = m.bots; this.seed = m.seed; this.results = m.results;
      this.host = m.host; this.autoStartAt = m.autoStart !== null ? now + m.autoStart * 1000 : 0;
      if (m.phase === "race") this.raceStartAt = now - m.clock * 1000;
      else this.phaseEndsAt = now + m.clock * 1000;
      this.onRoster?.(m);
    } else if (m.t === "finish") this.onFinish?.(m);
    else if (m.t === "full") this.onClose?.("This race room is full (8 riders).");
  }

  private onSnapshot(buf: ArrayBuffer) {
    this.bytesIn += buf.byteLength;
    const snap = decodeSnapshot(buf);
    if (!snap) return;
    const now = performance.now();
    const serverMs = snap.tick * (1000 / TICK_RATE);
    const offset = now - serverMs;
    this.clockOffset = this.clockOffset === null || offset < this.clockOffset || Math.abs(offset - this.clockOffset) > 2000 ? offset : this.clockOffset + (offset - this.clockOffset) * 0.01;
    if (this.buffer.length && snap.tick <= this.lastTick) return;
    this.lastTick = snap.tick;
    const racers = new Map<number, RacerState>();
    for (const r of snap.racers) racers.set(r.id, r.st);
    this.buffer.push({ t: serverMs + this.clockOffset, racers });
    while (this.buffer.length > 40) this.buffer.shift();
  }

  /** Everyone's sled as of a moment ago, blended between snapshots. */
  sample(now = performance.now()): Map<number, RacerState> {
    const out = new Map<number, RacerState>();
    const b = this.buffer;
    if (!b.length) return out;
    const t = now - INTERP_DELAY_MS;
    let i = b.length - 1;
    while (i > 0 && b[i - 1].t > t) i--;
    const a = i > 0 ? b[i - 1] : b[0];
    const c = b[i];
    if (t >= c.t || a === c) {
      // past the newest snapshot: keep sliding downhill for a moment
      const ahead = Math.min(MAX_EXTRAPOLATE_MS, Math.max(0, t - c.t)) / 1000;
      for (const [id, st] of c.racers) out.set(id, { ...st, s: st.s + st.speed * ahead, x: st.x + st.vx * ahead });
      return out;
    }
    const k = Math.max(0, Math.min(1, (t - a.t) / (c.t - a.t)));
    for (const [id, s1] of c.racers) {
      const s0 = a.racers.get(id);
      if (!s0) { out.set(id, s1); continue; }
      out.set(id, {
        s: s0.s + (s1.s - s0.s) * k, x: s0.x + (s1.x - s0.x) * k, y: s0.y + (s1.y - s0.y) * k,
        vx: s0.vx + (s1.vx - s0.vx) * k, speed: s0.speed + (s1.speed - s0.speed) * k,
        flip: Math.abs(s1.flip - s0.flip) > 3 ? s1.flip : s0.flip + (s1.flip - s0.flip) * k,
        flags: s1.flags, coins: s1.coins,
      });
    }
    return out;
  }

  sendState(st: RacerState) {
    if (this.room && this.member) this.room.onState(this.member, new Uint8Array(encodeState(st)));
    else if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(encodeState(st));
  }
  private sendJson(m: object) {
    if (this.room && this.member) this.room.onJson(this.member, m);
    else if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }
  setReady(on: boolean) { this.sendJson({ t: "ready", on }); }
  setBots(on: boolean) { this.sendJson({ t: "bots", on }); }
  startNow() { this.sendJson({ t: "start" }); }
  get isHost() { return this.id === this.host; }
  setSkin(id: number) { this.sendJson({ t: "skin", id }); }
  sendFlips(n: number) { this.sendJson({ t: "flips", n }); }
  get me() { return this.roster.find((p) => p.id === this.id); }
  timeLeft(now = performance.now()) { return Math.max(0, (this.phaseEndsAt - now) / 1000); }
}
