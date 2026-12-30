// One race room. The server runs one per Discord launch; the page runs one by
// itself for practice when there's no server. It only needs something to send through.
import { Course, HALF_WIDTH } from "./course.ts";
import { newSled, stepSled, draftFactor, bumpRiders, type SledState } from "./sled.ts";
import { BotBrain } from "./bot.ts";
import {
  TICK_RATE, SEND_EVERY, MAX_PLAYERS, MIN_RACERS, COUNTDOWN_SECONDS, RACE_SECONDS, AFTER_FIRST_FINISH, RESULTS_SECONDS, LOBBY_WAIT_SECONDS,
  PLAYER_COLORS, SKINS, BOT_NAMES, F_AIR, F_CRASH, F_BOOST, F_FINISHED, F_GHOST, F_TUCK,
  decodeState, encodeSnapshot,
  type Phase, type RacerState, type ResultRow, type RosterMsg, type ServerJson,
} from "./protocol.ts";

export interface Conn {
  send(data: string | ArrayBuffer): void;
  isOpen(): boolean;
}

export interface Member {
  id: number;
  name: string;
  color: number;
  skin: number;
  conn: Conn;
  ready: boolean;
  touch: boolean;
}

interface Racer {
  id: number;
  name: string;
  color: number;
  skin: number;
  bot: boolean;
  lane: number;
  st: RacerState;
  flips: number;
  sled?: SledState;
  brain?: BotBrain;
  finishTime: number | null;
  place: number;
  lastReportTick: number;
}

const DT = 1 / TICK_RATE;
const MAX_REPORTED_SPEED = 55; // m/s, a little above the fastest a sled can go

export const laneX = (lane: number, count: number) => (lane - (count - 1) / 2) * Math.min(3.2, (HALF_WIDTH * 2 - 4) / Math.max(1, count - 1));

export class Room {
  readonly id: string;
  readonly members = new Map<number, Member>();
  racers = new Map<number, Racer>();
  phase: Phase = "lobby";
  bots: boolean;
  seed = 0;
  course: Course | null = null;
  tick = 0;
  bytesSent = 0;
  hostId = 0;
  private phaseEnd = 0; // tick when the countdown, race or results end
  private lobbyEnd = 0; // tick when the lobby starts with whoever is ready (0 = not counting)
  private raceStart = 0;
  private finishCount = 0;
  private results: ResultRow[] | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private onEmpty: (room: Room) => void;

  constructor(id: string, onEmpty: (room: Room) => void, opts: { bots?: boolean; autoStart?: boolean } = {}) {
    this.id = id;
    this.onEmpty = onEmpty;
    this.bots = opts.bots ?? false;
    if (opts.autoStart !== false) {
      let acc = 0;
      let last = performance.now();
      this.timer = setInterval(() => {
        const now = performance.now();
        acc += Math.min(0.25, (now - last) / 1000);
        last = now;
        while (acc >= DT) { this.step(); acc -= DT; }
      }, 1000 / TICK_RATE);
    }
  }

  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  join(conn: Conn, name: string, touch = false, skin = 0): Member | null {
    if (this.members.size >= MAX_PLAYERS) return null;
    let id = 1;
    while (this.members.has(id) || this.racers.has(id)) id++;
    const used = new Set([...this.members.values()].map((m) => m.color));
    const color = PLAYER_COLORS.find((c) => !used.has(c)) ?? PLAYER_COLORS[id % PLAYER_COLORS.length];
    const m: Member = { id, name: name.slice(0, 32) || `Rider ${id}`, color, skin: validSkin(skin), conn, ready: false, touch };
    this.members.set(id, m);
    if (!this.members.has(this.hostId)) this.hostId = id;
    this.send(m, { t: "welcome", id, room: this.id });
    this.checkReady();
    this.broadcastRoster();
    return m;
  }

  leave(m: Member) {
    this.members.delete(m.id);
    this.racers.delete(m.id);
    if (m.id === this.hostId) this.hostId = [...this.members.keys()].sort((a, b) => a - b)[0] ?? 0;
    if (this.members.size === 0) {
      this.stop();
      this.onEmpty(this);
      return;
    }
    this.checkReady();
    this.checkRaceOver();
    this.broadcastRoster();
  }

  setReady(m: Member, on: boolean) {
    if (this.phase !== "lobby" && this.phase !== "countdown") return;
    m.ready = on;
    this.checkReady();
    this.broadcastRoster();
  }

  setBots(on: boolean, by?: Member) {
    if (by && by.id !== this.hostId) return;
    if (on === this.bots) return;
    this.bots = on;
    this.broadcastRoster();
  }

  /** the host starts the race now with everyone who is ready (the host rides too) */
  startNow(m: Member) {
    if (m.id !== this.hostId || this.phase !== "lobby") return;
    m.ready = true;
    this.lobbyEnd = 0;
    this.startCountdown();
    this.broadcastRoster();
  }

  setSkin(m: Member, skin: number) {
    m.skin = validSkin(skin);
    const r = this.racers.get(m.id);
    if (r && this.phase !== "race") r.skin = m.skin;
    this.broadcastRoster();
  }

  setFlips(m: Member, n: number) {
    const r = this.racers.get(m.id);
    if (r && Number.isInteger(n) && n >= 0 && n < 1000) r.flips = n;
  }

  /** A browser reports where its sled is. */
  onState(m: Member, data: Uint8Array) {
    if (this.phase !== "race" || !this.course) return;
    const r = this.racers.get(m.id);
    const st = decodeState(data);
    if (!r || !st || r.bot) return;
    // keep the numbers honest: no teleporting down the hill
    const elapsed = Math.max(1, this.tick - r.lastReportTick) * DT;
    const maxStep = MAX_REPORTED_SPEED * elapsed + 4;
    if (st.s > r.st.s + maxStep) st.s = r.st.s + maxStep;
    st.s = Math.min(st.s, this.course.end);
    st.x = Math.max(-HALF_WIDTH, Math.min(HALF_WIDTH, st.x));
    st.speed = Math.min(st.speed, MAX_REPORTED_SPEED);
    if (r.finishTime !== null) st.flags |= F_FINISHED; else st.flags &= ~F_FINISHED;
    r.st = st;
    r.lastReportTick = this.tick;
  }

  // ---------- phases ----------
  private checkReady() {
    const all = [...this.members.values()];
    const ready = all.filter((m) => m.ready).length;
    if (this.phase === "lobby") {
      if (all.length > 0 && ready === all.length) { this.lobbyEnd = 0; this.startCountdown(); }
      else if (ready >= 2 && ready * 2 >= all.length) {
        if (!this.lobbyEnd) this.lobbyEnd = this.tick + LOBBY_WAIT_SECONDS * TICK_RATE;
      } else this.lobbyEnd = 0;
    } else if (this.phase === "countdown") {
      // a rider who backs out during the countdown sits this race out
      for (const m of all) if (!m.ready) this.racers.delete(m.id);
      if (![...this.racers.values()].some((r) => !r.bot)) { this.phase = "lobby"; this.racers.clear(); this.checkReady(); }
    }
  }

  private startCountdown() {
    this.phase = "countdown";
    this.phaseEnd = this.tick + COUNTDOWN_SECONDS * TICK_RATE;
    this.seed = (Math.random() * 0xffffffff) >>> 0;
    this.course = new Course(this.seed);
    this.results = null;
    this.finishCount = 0;
    this.racers.clear();
    const entries: Omit<Racer, "lane" | "st">[] = [];
    for (const m of this.members.values()) {
      if (!m.ready) continue;
      entries.push({ id: m.id, name: m.name, color: m.color, skin: m.skin, bot: false, flips: 0, finishTime: null, place: 0, lastReportTick: this.tick });
    }
    if (this.bots) {
      const taken = new Set([...this.members.values()].map((m) => m.color));
      const free = PLAYER_COLORS.filter((c) => !taken.has(c));
      let n = 0;
      let id = 100;
      while (entries.length < MIN_RACERS) {
        while (this.members.has(id)) id++;
        const skill = 0.35 + Math.random() * 0.6;
        entries.push({
          id, name: BOT_NAMES[(this.seed + n) % BOT_NAMES.length], color: free[n % Math.max(1, free.length)] ?? 0x9aa7b8, skin: (this.seed + n * 3) % SKINS.length, bot: true,
          flips: 0, finishTime: null, place: 0, lastReportTick: this.tick,
          brain: new BotBrain(skill, this.seed + id),
        });
        id++; n++;
      }
    }
    // shuffle the start line
    entries.sort(() => Math.random() - 0.5);
    entries.forEach((e, lane) => {
      const x = laneX(lane, entries.length);
      const sled = e.bot ? newSled(this.course!, x) : undefined;
      const st: RacerState = { s: 0, x, y: this.course!.ground(0, x), vx: 0, speed: 0, flip: 0, flags: 0, coins: 0 };
      this.racers.set(e.id, { ...e, lane, st, sled });
    });
  }

  private advancePhase() {
    if (this.phase === "lobby") {
      if (this.lobbyEnd && this.tick >= this.lobbyEnd) {
        this.lobbyEnd = 0;
        if ([...this.members.values()].some((m) => m.ready)) { this.startCountdown(); this.broadcastRoster(); }
      }
      return;
    }
    if (this.tick < this.phaseEnd) return;
    if (this.phase === "countdown") {
      this.phase = "race";
      this.raceStart = this.tick;
      for (const r of this.racers.values()) r.lastReportTick = this.tick;
      this.phaseEnd = this.tick + RACE_SECONDS * TICK_RATE;
    } else if (this.phase === "race") {
      this.endRace();
    } else if (this.phase === "results") {
      this.phase = "lobby";
      this.racers.clear();
      for (const m of this.members.values()) m.ready = false;
      this.lobbyEnd = 0;
    }
    this.broadcastRoster();
  }

  private endRace() {
    this.phase = "results";
    this.phaseEnd = this.tick + RESULTS_SECONDS * TICK_RATE;
    const rows = [...this.racers.values()].map((r) => ({
      id: r.id, name: r.name, bot: r.bot, color: r.color, place: 0, time: r.finishTime,
      flips: r.flips, coins: r.st.coins, distance: Math.min(this.course?.length ?? 0, r.st.s),
    }));
    rows.sort((a, b) => (a.time !== null && b.time !== null ? a.time - b.time : a.time !== null ? -1 : b.time !== null ? 1 : b.distance - a.distance));
    rows.forEach((r, i) => (r.place = i + 1));
    this.results = rows;
  }

  private checkRaceOver() {
    if (this.phase !== "race") return;
    const humans = [...this.racers.values()].filter((r) => !r.bot);
    if (humans.length === 0) { this.phaseEnd = this.tick; return; }
    if (humans.every((r) => r.finishTime !== null)) this.phaseEnd = Math.min(this.phaseEnd, this.tick + 2 * TICK_RATE);
  }

  // ---------- the loop ----------
  step() {
    this.tick++;
    const c = this.course;
    if (this.phase === "race" && c) {
      const all = [...this.racers.values()];
      for (const r of all) {
        if (!r.bot || !r.sled || !r.brain) continue;
        const sled = r.sled;
        const draft = draftFactor(sled, all.filter((o) => o !== r).map((o) => o.st));
        const flipsBefore = sled.flips;
        stepSled(c, sled, r.brain.input(c, sled, DT), DT, null, draft);
        bumpRiders(sled, all.filter((o) => o !== r).map((o) => o.st));
        if (sled.flips !== flipsBefore) r.flips = sled.flips;
        r.st = {
          s: sled.s, x: sled.x, y: sled.y, vx: sled.vx, speed: sled.speed, flip: sled.flip, coins: sled.coins,
          flags: (sled.air ? F_AIR : 0) | (sled.crash > 0 ? F_CRASH : 0) | (sled.boost > 0 ? F_BOOST : 0) | (sled.ghost > 0 ? F_GHOST : 0) | (sled.finished ? F_FINISHED : 0) | (sled.tuck ? F_TUCK : 0),
        };
      }
      for (const r of all) {
        if (r.finishTime === null && r.st.s >= c.length) {
          r.finishTime = (this.tick - this.raceStart) / TICK_RATE;
          r.place = ++this.finishCount;
          r.st.flags |= F_FINISHED;
          this.broadcast({ t: "finish", id: r.id, place: r.place, time: r.finishTime });
          if (this.finishCount === 1) this.phaseEnd = Math.min(this.phaseEnd, this.tick + AFTER_FIRST_FINISH * TICK_RATE);
          this.checkRaceOver();
        }
      }
    }
    this.advancePhase();
    if (this.phase !== "lobby" && this.tick % SEND_EVERY === 0) this.sendSnapshot();
  }

  private sendSnapshot() {
    const buf = encodeSnapshot(this.tick, [...this.racers.values()].map((r) => ({ id: r.id, st: r.st })));
    for (const m of this.members.values()) {
      if (!m.conn.isOpen()) continue;
      m.conn.send(buf);
      this.bytesSent += buf.byteLength;
    }
  }

  rosterMsg(): RosterMsg {
    const players = [...this.members.values()].map((m) => {
      const r = this.racers.get(m.id);
      return { id: m.id, name: m.name, bot: false, color: m.color, skin: m.skin, ready: m.ready, racing: !!r, lane: r?.lane ?? -1 };
    });
    for (const r of this.racers.values()) if (r.bot) players.push({ id: r.id, name: r.name, bot: true, color: r.color, skin: r.skin, ready: true, racing: true, lane: r.lane });
    const clock = this.phase === "race" ? (this.tick - this.raceStart) / TICK_RATE : Math.max(0, (this.phaseEnd - this.tick) / TICK_RATE);
    const autoStart = this.phase === "lobby" && this.lobbyEnd ? Math.max(0, (this.lobbyEnd - this.tick) / TICK_RATE) : null;
    return { t: "roster", phase: this.phase, clock, bots: this.bots, seed: this.seed, players, results: this.phase === "results" ? this.results : null, host: this.hostId, autoStart };
  }

  broadcastRoster() { this.broadcast(this.rosterMsg()); }

  private broadcast(msg: ServerJson) {
    const s = JSON.stringify(msg);
    for (const m of this.members.values()) if (m.conn.isOpen()) m.conn.send(s);
  }
  private send(m: Member, msg: ServerJson) {
    if (m.conn.isOpen()) m.conn.send(JSON.stringify(msg));
  }

  /** JSON from a member after joining. */
  onJson(m: Member, msg: unknown) {
    const o = msg as { t?: unknown; on?: unknown; id?: unknown; n?: unknown };
    if (o?.t === "ready" && typeof o.on === "boolean") this.setReady(m, o.on);
    else if (o?.t === "bots" && typeof o.on === "boolean") this.setBots(o.on, m);
    else if (o?.t === "start") this.startNow(m);
    else if (o?.t === "skin" && typeof o.id === "number") this.setSkin(m, o.id);
    else if (o?.t === "flips" && typeof o.n === "number") this.setFlips(m, o.n);
  }
}

function validSkin(n: number) {
  return Number.isInteger(n) && n >= 0 && n < SKINS.length ? n : 0;
}
