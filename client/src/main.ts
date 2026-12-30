// Powder Rush: downhill sled racing for Discord Activities.
import "./style.css";
import * as THREE from "three";
import { Course } from "../../shared/course.ts";
import { bumpRiders, draftFactor, newSled, stepSled, SLED, type SledEvent, type SledState } from "../../shared/sled.ts";
import { laneX } from "../../shared/room.ts";
import { BotBrain } from "../../shared/bot.ts";
import {
  F_AIR, F_BOOST, F_CRASH, F_FINISHED, F_GHOST, F_DRAFT, F_TUCK, SEND_EVERY, SKINS, TICK_RATE,
  type RacerState, type RosterMsg,
} from "../../shared/protocol.ts";
import { Controls, type TiltState } from "./controls.ts";
import { GameAudio } from "./audio.ts";
import { connectDiscord, inDiscord } from "./discord.ts";
import { RaceNet, socketUrl } from "./net.ts";
import { CourseView, makeBackdrop } from "./world.ts";
import { makeRider, shadowGeo, shadowMat, type RiderModel } from "./models.ts";

const $ = (id: string) => document.getElementById(id)!;
const DT = 1 / TICK_RATE;
const TAU = Math.PI * 2;

// ---------- saved settings and coins ----------
const store = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? { ...d, ...JSON.parse(v) } : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const profile = store.get("pr-profile", { coins: 0, skin: 0, best: 0 });
const saveProfile = () => store.set("pr-profile", profile);

// ---------- renderer ----------
const canvas = $("game") as HTMLCanvasElement;
const controls = new Controls(canvas);
const audio = new GameAudio();
controls.onFirstInput = () => audio.start();
let renderScale = controls.isTouch ? 0.75 : 1;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: !controls.isTouch, powerPreference: "high-performance" });
function resize() {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, controls.isTouch ? 2 : 1.5) * renderScale);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
}
const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0xd6ebfb, 70, 320);
const camera = new THREE.PerspectiveCamera(62, 1, 0.3, 1200);
window.addEventListener("resize", resize);
resize();
scene.add(new THREE.HemisphereLight(0xe6f4ff, 0x8fa8c4, 1.9));
const sun = new THREE.DirectionalLight(0xfff3dc, 1.7);
sun.position.set(-0.6, 1, 0.35);
scene.add(sun);
const backdrop = makeBackdrop();
scene.add(backdrop);

const dotTex = (() => {
  const c = document.createElement("canvas"); c.width = c.height = 32;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, "rgba(255,255,255,1)"); grad.addColorStop(0.5, "rgba(255,255,255,.8)"); grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad; g.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
})();

// ---------- snow: falling flakes around the camera, and spray from the runners ----------
const FLAKES = controls.isTouch ? 350 : 700;
const flakeGeo = new THREE.BufferGeometry();
const flakePos = new Float32Array(FLAKES * 3);
for (let i = 0; i < FLAKES; i++) { flakePos[i * 3] = (Math.random() - 0.5) * 80; flakePos[i * 3 + 1] = Math.random() * 40; flakePos[i * 3 + 2] = (Math.random() - 0.5) * 80; }
flakeGeo.setAttribute("position", new THREE.BufferAttribute(flakePos, 3));
const flakes = new THREE.Points(flakeGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.3, map: dotTex, transparent: true, opacity: 0.9, depthWrite: false }));
flakes.frustumCulled = false;
scene.add(flakes);

const SPRAY = 400;
const sprayGeo = new THREE.BufferGeometry();
const sprayPos = new Float32Array(SPRAY * 3);
const sprayVel = new Float32Array(SPRAY * 3);
const sprayLife = new Float32Array(SPRAY);
sprayGeo.setAttribute("position", new THREE.BufferAttribute(sprayPos, 3));
const spray = new THREE.Points(sprayGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 0.45, map: dotTex, transparent: true, opacity: 0.95, depthWrite: false }));
spray.frustumCulled = false;
scene.add(spray);
let sprayNext = 0;
function emit(p: THREE.Vector3, n: number, spread: number, up: number, fwd: THREE.Vector3, fwdSpeed: number) {
  for (let i = 0; i < n; i++) {
    const k = sprayNext; sprayNext = (sprayNext + 1) % SPRAY;
    sprayPos[k * 3] = p.x + (Math.random() - 0.5) * 0.8; sprayPos[k * 3 + 1] = p.y + 0.1; sprayPos[k * 3 + 2] = p.z + (Math.random() - 0.5) * 0.8;
    sprayVel[k * 3] = fwd.x * fwdSpeed + (Math.random() - 0.5) * spread;
    sprayVel[k * 3 + 1] = Math.random() * up + 0.5;
    sprayVel[k * 3 + 2] = fwd.z * fwdSpeed + (Math.random() - 0.5) * spread;
    sprayLife[k] = 0.5 + Math.random() * 0.4;
  }
}
function updateSpray(dt: number) {
  for (let k = 0; k < SPRAY; k++) {
    if (sprayLife[k] <= 0) { sprayPos[k * 3 + 1] = -1e5; continue; }
    sprayLife[k] -= dt;
    sprayVel[k * 3 + 1] -= 9 * dt;
    sprayPos[k * 3] += sprayVel[k * 3] * dt; sprayPos[k * 3 + 1] += sprayVel[k * 3 + 1] * dt; sprayPos[k * 3 + 2] += sprayVel[k * 3 + 2] * dt;
  }
  sprayGeo.attributes.position.needsUpdate = true;
}

// ---------- the course ----------
let course = new Course(0);
let view = new CourseView(course);
scene.add(view.group);
function ensureCourse(seed: number) {
  if (course.seed === seed) return;
  view.dispose();
  course = new Course(seed);
  view = new CourseView(course);
  scene.add(view.group);
  renderer.compile(scene, camera);
}

// ---------- riders ----------
interface Rider { id: number; skin: number; model: RiderModel; shadow: THREE.Mesh; tag: HTMLDivElement; crashSpin: number; color: number; name: string; sprayAcc: number; tuckAmt: number }
const riders = new Map<number, Rider>();
const tagsEl = $("tags");
function riderFor(id: number, skin: number, name: string, color: number): Rider {
  let r = riders.get(id);
  if (r && r.skin !== skin) { removeRider(id); r = undefined; }
  if (!r) {
    const model = makeRider(skin);
    scene.add(model.root);
    const shadow = new THREE.Mesh(shadowGeo, shadowMat);
    shadow.renderOrder = 1;
    scene.add(shadow);
    const tag = document.createElement("div");
    tag.className = "tag";
    tagsEl.appendChild(tag);
    r = { id, skin, model, shadow, tag, crashSpin: 0, color, name: "", sprayAcc: 0, tuckAmt: 0 };
    riders.set(id, r);
  }
  if (r.name !== name || r.color !== color) {
    r.name = name; r.color = color;
    r.tag.textContent = name;
    r.tag.style.background = `#${color.toString(16).padStart(6, "0")}cc`;
  }
  return r;
}
function removeRider(id: number) {
  const r = riders.get(id);
  if (!r) return;
  r.model.root.removeFromParent(); r.model.dispose(); r.shadow.removeFromParent(); r.tag.remove();
  riders.delete(id);
}

const tmpV = new THREE.Vector3(), tmpF = new THREE.Vector3();
/** Put a rider model where a sled is. */
const riderPos = new THREE.Vector3();
function placeRider(r: Rider, st: RacerState, dt: number, now: number, me: boolean) {
  const c = course;
  const pos = view.world(st.s, st.x, 0, riderPos);
  pos.y = st.y;
  const root = r.model.root;
  root.position.copy(pos);
  const dX = c.heading(st.s) + st.vx / Math.max(st.speed, 4);
  root.rotation.y = -Math.atan(dX);
  const g = c.ground(st.s, st.x);
  const ramp = c.rampAt(st.s, st.x);
  const air = (st.flags & F_AIR) !== 0;
  let pitch = -Math.atan(c.slope(st.s));
  if (ramp && st.y - g - ramp.h < 0.3) pitch = Math.atan(ramp.k - c.slope(st.s));
  root.rotation.x += (pitch - root.rotation.x) * Math.min(1, dt * (air ? 3 : 14));
  root.rotation.z += (-st.vx * 0.035 - root.rotation.z) * Math.min(1, dt * 8);
  const crashing = (st.flags & F_CRASH) !== 0;
  if (crashing) r.crashSpin += dt * 11; else r.crashSpin *= Math.max(0, 1 - dt * 10);
  r.model.spin.rotation.set(st.flip, r.crashSpin, crashing ? Math.sin(now * 0.02) * 0.4 : 0);
  // tucked: crouch low and lean forward
  const tk = (st.flags & F_TUCK) !== 0 ? 1 : 0;
  r.tuckAmt += (tk - r.tuckAmt) * Math.min(1, dt * 10);
  r.model.spin.scale.set(1, 1 - 0.28 * r.tuckAmt, 1 + 0.08 * r.tuckAmt);
  r.model.spin.position.y = 0.6 - 0.12 * r.tuckAmt;
  // blink while passing through obstacles after a crash
  root.visible = !((st.flags & F_GHOST) && !crashing && Math.floor(now / 90) % 2 === 0);
  // shadow on the snow (or the ramp)
  r.shadow.position.set(pos.x, g + (ramp?.h ?? 0) + 0.06, pos.z);
  const hgt = Math.max(0, st.y - g - (ramp?.h ?? 0));
  r.shadow.scale.setScalar(Math.max(0.35, 1 - hgt * 0.12));
  // snow spray
  if (!air && st.speed > 6) {
    r.sprayAcc += dt * (st.speed * 0.5 + Math.abs(st.vx) * 2) * (controls.isTouch ? 0.5 : 1);
    const n = Math.floor(r.sprayAcc);
    if (n > 0) {
      r.sprayAcc -= n;
      tmpF.set(dX, 0, -1).normalize();
      emit(tmpV.copy(pos).addScaledVector(tmpF, -0.8), n, 2.5, 2.5, tmpF, st.speed * 0.25);
    }
  }
  // name tag
  if (!me) {
    tmpV.copy(pos); tmpV.y += 2.2;
    tmpV.project(camera);
    const dist = camera.position.distanceTo(pos);
    if (tmpV.z < 1 && dist < 120 && Math.abs(tmpV.x) < 1.1 && Math.abs(tmpV.y) < 1.1) {
      r.tag.style.display = "block";
      r.tag.style.left = `${(tmpV.x * 0.5 + 0.5) * window.innerWidth}px`;
      r.tag.style.top = `${(-tmpV.y * 0.5 + 0.5) * window.innerHeight}px`;
      r.tag.style.opacity = String(Math.min(1, (130 - dist) / 40));
    } else r.tag.style.display = "none";
  } else r.tag.style.display = "none";
}

// ---------- game state ----------
let net!: RaceNet;
let me: SledState | null = null; // my own sled while I'm racing
let prevOwn = { s: 0, x: 0, y: 0, flip: 0, vx: 0, speed: 0 };
let racingSeed = -1; // the course my sled was set up for
let simAcc = 0;
let simTick = 0;
let others = new Map<number, RacerState>();
let myFinish: { place: number; time: number } | null = null;
let coinsBanked = false;
let lastBeep = -1;
let goShownUntil = 0;
let shake = 0;
let coinStreak = 0, coinStreakT = 0;
let settingsOpen = false;
let lastRoster: RosterMsg | null = null;
let bannerText = "", bannerUntil = 0;

const myEntry = () => net?.roster.find((p) => p.id === net.id);
const iAmRacing = () => !!me && racingSeed === net.seed && (net.phase === "countdown" || net.phase === "race" || net.phase === "results");

function onRoster(m: RosterMsg) {
  lastRoster = m;
  ensureCourse(m.seed);
  const mine = m.players.find((p) => p.id === net.id);
  if ((m.phase === "countdown" || m.phase === "race") && mine?.racing && racingSeed !== m.seed) {
    // a new race: line up at my lane
    const count = m.players.filter((p) => p.racing).length;
    me = newSled(course, laneX(mine.lane, count));
    prevOwn = { s: me.s, x: me.x, y: me.y, flip: 0, vx: 0, speed: 0 };
    racingSeed = m.seed;
    simAcc = 0; simTick = 0;
    myFinish = null; coinsBanked = false;
    view.resetCoins();
    lastBeep = -1;
  }
  if (m.phase === "lobby") { me = null; racingSeed = -1; myFinish = null; }
  if (m.phase === "race" && net.phase === "race" && performance.now() - net.raceStartAt < 1500 && goShownUntil === 0) {
    goShownUntil = performance.now() + 900;
    if (me) audio.play("go");
  }
  if (m.phase !== "race") goShownUntil = 0;
  audio.intensity = m.phase === "race" || m.phase === "countdown" ? 1 : 0;
  // drop riders who left
  const ids = new Set(m.players.map((p) => p.id));
  for (const id of [...riders.keys()]) if (!ids.has(id)) removeRider(id);
  renderLobby();
}

function onFinish(f: { id: number; place: number; time: number }) {
  if (f.id === net.id) myFinish = { place: f.place, time: f.time };
  else if (f.place === 1) {
    const p = net.roster.find((q) => q.id === f.id);
    if (p) { bannerText = `${p.name} crossed the line first`; bannerUntil = performance.now() + 3500; }
  }
}

// ---------- local physics for my own sled ----------
function stepOwn() {
  if (!me) return;
  prevOwn = { s: me.s, x: me.x, y: me.y, flip: me.flip, vx: me.vx, speed: me.speed };
  if (net.phase !== "race") return;
  const input = autopilot ? autopilot.input(course, me, DT) : controls.read();
  const ev: SledEvent[] = [];
  const draft = draftFactor(me, others.values());
  stepSled(course, me, input, DT, ev, draft);
  // others are drawn a moment in the past: bump against where they are now
  bumpRiders(me, [...others.values()].map((o) => ({ ...o, s: o.s + o.speed * 0.12 })), ev);
  for (const e of ev) onSledEvent(e);
  simTick++;
  if (simTick % SEND_EVERY === 0) {
    net.sendState({
      s: me.s, x: me.x, y: me.y, vx: me.vx, speed: me.speed, flip: me.flip, coins: me.coins,
      flags: (me.air ? F_AIR : 0) | (me.crash > 0 ? F_CRASH : 0) | (me.boost > 0 ? F_BOOST : 0) | (me.ghost > 0 ? F_GHOST : 0) | (me.finished ? F_FINISHED : 0) | (draft > 0.3 ? F_DRAFT : 0) | (me.tuck ? F_TUCK : 0),
    });
  }
  draftOn = draft > 0.3 && !me.air;
}
let draftOn = false;
let autopilot: BotBrain | null = null;

const FLIP_NAMES = ["", "BACKFLIP!", "DOUBLE BACKFLIP!", "TRIPLE BACKFLIP!", "QUAD BACKFLIP!"];
function onSledEvent(e: SledEvent) {
  if (!me) return;
  const pos = view.world(me.s, me.x);
  pos.y = me.y;
  tmpF.set(course.heading(me.s), 0, -1).normalize();
  if (e.type === "hop") audio.play("hop");
  else if (e.type === "launch") audio.play("hop", 0.6, 0.8);
  else if (e.type === "land") {
    if (e.flips > 0) {
      toast(FLIP_NAMES[Math.min(4, e.flips)] || `${e.flips}× BACKFLIP!`, "Speed boost");
      audio.play("flip"); audio.play("boost", 0.8);
      net.sendFlips(me.flips);
    } else audio.play("land", 0.7);
    emit(pos, 18, 5, 3, tmpF, me.speed * 0.3);
  } else if (e.type === "crash") {
    toast(e.why === "landing" ? "BAD LANDING!" : "WIPEOUT!", "", true);
    audio.play("crash");
    shake = 0.6;
    emit(pos, 40, 7, 5, tmpF, me.speed * 0.4);
  } else if (e.type === "bump") {
    toast("BUMP!", "Slowed down", true);
    audio.play("land", 1, 0.7);
    shake = 0.25;
    emit(pos, 14, 4, 3, tmpF, me.speed * 0.3);
  } else if (e.type === "coin") {
    view.hideCoin(e.index);
    coinStreak = coinStreakT > 0 ? coinStreak + 1 : 0;
    coinStreakT = 0.6;
    audio.play("coin", 0.7, 1 + Math.min(8, coinStreak) * 0.06);
    const el = $("coins"); el.classList.add("pop"); setTimeout(() => el.classList.remove("pop"), 90);
  } else if (e.type === "finish") {
    audio.play("finish");
    toast("FINISH!", "");
    bankCoins();
  }
}
function bankCoins() {
  if (!me || coinsBanked) return;
  coinsBanked = true;
  profile.coins += me.coins;
  saveProfile();
}

let toastTimer = 0;
function toast(text: string, sub: string, bad = false) {
  const el = $("toast");
  el.innerHTML = `${text}${sub ? `<small>${sub}</small>` : ""}`;
  el.classList.toggle("bad", bad);
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("show"), 1300);
}

// ---------- camera ----------
const camPos = new THREE.Vector3(0, 8, 20);
const camLook = new THREE.Vector3();
let camFov = 62;
function updateCamera(target: RacerState | null, dt: number, now: number) {
  const c = course;
  if (!target) {
    // lobby: a slow look at the start line
    const t = now / 1000;
    const p = view.world(-16, Math.sin(t * 0.15) * 8, 6 + Math.sin(t * 0.2));
    camPos.lerp(p, Math.min(1, dt * 2));
    camLook.lerp(view.world(14, 0, 0.5), Math.min(1, dt * 3));
  } else {
    const dX = c.heading(target.s) + target.vx / Math.max(target.speed, 6) * 0.35;
    const dir = tmpF.set(dX, 0, -1).normalize();
    const dist = 7.2 + target.speed * 0.07;
    const sBack = target.s - dist;
    const want = new THREE.Vector3(c.centreX(target.s) + target.x - dir.x * dist, 0, -target.s - dir.z * dist);
    const groundBelow = c.ground(sBack, target.x * 0.85);
    want.y = Math.max(target.y + 3 + target.speed * 0.025, groundBelow + 2.2);
    camPos.lerp(want, Math.min(1, dt * 7));
    camPos.y = Math.max(camPos.y, groundBelow + 1.6);
    const look = view.world(target.s + 9, target.x, 0, tmpV);
    look.y = Math.max(target.y, c.ground(target.s + 9, target.x)) + 0.8;
    camLook.lerp(look, Math.min(1, dt * 10));
  }
  camera.position.copy(camPos);
  if (shake > 0) {
    camera.position.x += (Math.random() - 0.5) * shake;
    camera.position.y += (Math.random() - 0.5) * shake;
    shake = Math.max(0, shake - dt * 1.5);
  }
  camera.lookAt(camLook);
  const speed = target?.speed ?? 0;
  const boosting = target && (target.flags & F_BOOST) !== 0;
  const fov = 62 + Math.min(16, speed * 0.32) + (boosting ? 6 : 0);
  camFov += (fov - camFov) * Math.min(1, dt * 3);
  camera.fov = camFov;
  camera.updateProjectionMatrix();
  backdrop.position.set(camera.position.x, camera.position.y * 0.6 + c.ground(Math.max(0, -camera.position.z), 0) * 0.4, camera.position.z);
}

// ---------- HUD ----------
const ordinal = (n: number) => `${n}${n % 10 === 1 && n % 100 !== 11 ? "st" : n % 10 === 2 && n % 100 !== 12 ? "nd" : n % 10 === 3 && n % 100 !== 13 ? "rd" : "th"}`;
const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
const hex = (c: number) => `#${c.toString(16).padStart(6, "0")}`;
const dots = new Map<number, HTMLDivElement>();
const placeEl = $("place"), timerEl = $("timer"), coinEl = $("coin-count"), speedEl = $("speed"), bigEl = $("big"), bannerEl = $("banner");
const netEl = $("net"), draftEl = $("draft"), glowEl = $("boost-glow"), hintEl = $("hint"), trackEl = $("progress-track");
let hudAcc = 0;

function updateHud(states: Map<number, RacerState>, now: number, dt: number) {
  const phase = net.phase;
  const racingNow = phase === "race" || phase === "countdown";
  document.body.classList.toggle("racing", (racingNow && iAmRacing()) || (phase === "race" && !iAmRacing()));
  $("hud").style.display = phase === "lobby" ? "none" : "";
  // countdown numbers and GO
  if (phase === "countdown" && iAmRacing()) {
    const left = Math.ceil(net.timeLeft(now));
    bigEl.style.display = "block";
    bigEl.textContent = String(Math.max(1, left));
    if (left !== lastBeep && left > 0 && left <= 3) { lastBeep = left; audio.play("beep"); }
  } else if (goShownUntil > now && iAmRacing()) { bigEl.style.display = "block"; bigEl.textContent = "GO!"; }
  else bigEl.style.display = "none";
  hintEl.style.display = phase === "countdown" && iAmRacing() ? "block" : "none";
  hintEl.textContent = controls.isTouch
    ? (controls.settings.tilt && controls.tiltState === "on" ? "Tilt to steer · hold JUMP to hop and flip · hold TUCK for speed" : "Drag the left side to steer · hold JUMP to hop and flip · hold TUCK for speed")
    : "A / D steer · Space hops, hold it in the air to flip · S or Shift tucks for speed";

  hudAcc -= dt;
  if (hudAcc > 0) return;
  hudAcc = 0.08;
  // standings: finished riders by place, everyone else by distance
  const racers = net.roster.filter((p) => p.racing);
  const finishedPlace = new Map<number, number>();
  if (net.results) for (const r of net.results) if (r.time !== null) finishedPlace.set(r.id, r.place);
  // others are drawn a moment in the past, so add the distance they've covered since then
  const ahead = (id: number, st: RacerState) => st.s + (id === net.id ? 0 : st.speed * 0.12);
  const ranked = racers.map((p) => ({ p, st: states.get(p.id) })).filter((r) => r.st).sort((a, b) => {
    const fa = (a.st!.flags & F_FINISHED) !== 0, fb = (b.st!.flags & F_FINISHED) !== 0;
    if (fa !== fb) return fa ? -1 : 1;
    return ahead(b.p.id, b.st!) - ahead(a.p.id, a.st!);
  });
  if (myFinish) {
    // the server's word on my place
    const i = ranked.findIndex((r) => r.p.id === net.id);
    if (i >= 0) { const [mine] = ranked.splice(i, 1); ranked.splice(Math.min(ranked.length, myFinish.place - 1), 0, mine); }
  }
  const myIdx = ranked.findIndex((r) => r.p.id === net.id);
  const live = phase === "race" || phase === "countdown";
  placeEl.innerHTML = live && iAmRacing() && myIdx >= 0 ? `${ordinal(myIdx + 1)}<small>/ ${ranked.length}</small>` : "";
  // timer
  if (phase === "race") timerEl.textContent = myFinish ? fmt(myFinish.time) : fmt(Math.max(0, (now - net.raceStartAt) / 1000));
  else if (phase === "countdown") timerEl.textContent = fmt(0);
  else timerEl.textContent = "";
  coinEl.textContent = String(me?.coins ?? 0);
  $("coins").style.display = live && iAmRacing() ? "" : "none";
  const mySt = states.get(net.id);
  speedEl.innerHTML = live && iAmRacing() && mySt ? `${Math.round(mySt.speed * 3.6)}<small>km/h</small>` : "";
  draftEl.classList.toggle("on", draftOn && phase === "race");
  $("tuck").classList.toggle("on", !!me?.tuck && phase === "race");
  glowEl.style.opacity = me && me.boost > 0 ? String(Math.min(0.9, me.boost)) : "0";
  // progress bar
  const seen = new Set<number>();
  for (const { p, st } of ranked) {
    seen.add(p.id);
    let d = dots.get(p.id);
    if (!d) { d = document.createElement("div"); d.className = "pdot"; trackEl.appendChild(d); dots.set(p.id, d); }
    d.style.left = `${Math.min(100, (st!.s / course.length) * 100)}%`;
    d.style.background = hex(p.color);
    d.classList.toggle("me", p.id === net.id);
  }
  for (const [id, d] of dots) if (!seen.has(id) || phase === "lobby") { d.remove(); dots.delete(id); }
  $("progress").style.display = racingNow || phase === "results" ? "" : "none";
  // banner: finished, watching, or news
  let b = "";
  if (myFinish && phase === "race") b = `You finished ${ordinal(myFinish.place)} in ${fmt(myFinish.time)}. Waiting for the others…`;
  else if (phase === "race" && !iAmRacing()) b = "Race in progress. You're watching, and you'll join the next one.";
  if (bannerUntil > now) b = b ? `${bannerText} · ${b}` : bannerText;
  bannerEl.style.display = b ? "block" : "none";
  bannerEl.textContent = b;
  netEl.textContent = net.practice ? "Practice (offline)" : net.connected ? `Online · ${net.roster.filter((p) => !p.bot).length} here` : "Offline";
}

// ---------- lobby and results ----------
const lobbyEl = $("lobby"), headEl = $("lobby-head"), subEl = $("lobby-sub"), listEl = $("lobby-list");
const readyBtn = $("ready-btn") as HTMLButtonElement;
const botsBox = $("bots") as HTMLInputElement;
const startBtn = $("start-btn") as HTMLButtonElement;
function esc(s: string) { return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!); }

function renderLobby() {
  if (!net) return;
  const phase = net.phase;
  const show = phase === "lobby" || phase === "results" || (phase === "countdown" && !iAmRacing());
  lobbyEl.classList.toggle("show", show);
  document.body.classList.toggle("lobby", show);
  controls.enabled = !show && !settingsOpen;
  const mine = myEntry();
  botsBox.checked = net.bots;
  const host = net.isHost || net.practice;
  botsBox.disabled = !host;
  $("bots-row").classList.toggle("locked", !host);
  $("bots-note").textContent = host ? "(fill the start line to 4, for everyone)" : `(${net.roster.find((p) => p.id === net.host)?.name ?? "the host"} decides)`;
  const humansNow = net.roster.filter((p) => !p.bot);
  startBtn.classList.toggle("show", phase === "lobby" && net.isHost && !net.practice && humansNow.length > 1 && humansNow.some((p) => p.ready && p.id !== net.id));
  readyBtn.style.display = phase === "lobby" || phase === "countdown" ? "" : "none";
  readyBtn.textContent = mine?.ready ? "Not ready" : "Ready";
  readyBtn.classList.toggle("on", !!mine?.ready);
  const humans = net.roster.filter((p) => !p.bot);
  if (phase === "results" && net.results) {
    const win = net.results[0];
    headEl.textContent = win ? (win.id === net.id ? "You win!" : `${win.name} wins!`) : "Race over";
    const earned = net.results.find((r) => r.id === net.id)?.coins;
    subEl.textContent = `${earned !== undefined ? `+${earned} coins this race · ` : ""}next race in ${Math.ceil(net.timeLeft())}s`;
    listEl.innerHTML = net.results.map((r) => `<li class="${r.id === net.id ? "me" : ""}">
      <span class="medal">${r.place}</span><span class="dot" style="background:${hex(r.color)}"></span>
      <span class="name">${esc(r.name)}${r.bot ? ' <span class="extra">(computer)</span>' : ""}</span>
      <span class="extra">${r.flips} flips · ${r.coins} coins</span>
      <span class="state ${r.time !== null ? "ok" : ""}">${r.time !== null ? fmt(r.time) : `${Math.round(r.distance)} m`}</span></li>`).join("");
  } else {
    if (phase === "countdown") { headEl.textContent = "Race starting"; subEl.textContent = "You'll join the next race."; }
    else if (phase === "race") { headEl.textContent = "Race in progress"; subEl.textContent = "You'll join the next race."; }
    else {
      const readyCount = humans.filter((p) => p.ready).length;
      headEl.textContent = net.practice ? "Practice run" : humans.length > 1 ? `Lobby · ${readyCount} of ${humans.length} ready` : "Lobby";
      const auto = net.autoStartAt ? Math.ceil(Math.max(0, net.autoStartAt - performance.now()) / 1000) : 0;
      subEl.textContent = humans.every((p) => p.ready) ? "Starting…"
        : auto ? `Starting in ${auto}s with the riders who are ready.`
        : humans.length > 1 ? (net.isHost ? "The race starts when everyone is ready, or press Start now." : "The race starts when everyone is ready, or when the host starts it.")
        : net.practice ? "Race the computer. Tick Ready to start." : "Tick Ready to start. Friends who open the game in this voice channel join this lobby.";
    }
    listEl.innerHTML = humans.map((p) => `<li class="${p.id === net.id ? "me" : ""}">
      <span class="dot" style="background:${hex(p.color)}"></span><span class="name">${esc(p.name)}${p.id === net.id ? " (you)" : ""}${p.id === net.host && humans.length > 1 ? '<span class="host">HOST</span>' : ""}</span>
      <span class="extra">${esc(SKINS[p.skin]?.name ?? "")}</span>
      ${phase === "race" || phase === "countdown"
        ? `<span class="state ${p.racing ? "ok" : "watch"}">${p.racing ? "Racing" : "Next race"}</span>`
        : `<span class="state ${p.ready ? "ok" : ""}">${p.ready ? "Ready" : "Not ready"}</span>`}</li>`).join("")
      + (net.bots && humans.length < 4 ? `<li><span class="name extra">+ ${4 - humans.length} computer racer${4 - humans.length > 1 ? "s" : ""}</span></li>` : "");
  }
  renderSkins();
}

function renderSkins() {
  $("wallet").innerHTML = `<span class="coin-icon" style="width:11px;height:11px;vertical-align:-1px"></span> ${profile.coins}`;
  $("skins").innerHTML = SKINS.map((s, i) => {
    const locked = profile.coins < s.cost;
    return `<button type="button" class="skin ${i === profile.skin ? "on" : ""} ${locked ? "locked" : ""}" data-i="${i}">
      <span class="sw" style="background:linear-gradient(90deg, ${hex(s.sled)} 60%, ${hex(s.hat)} 60%)"></span>${esc(s.name)}<br>${locked ? `🔒 ${s.cost}` : i === profile.skin ? "Riding" : "Pick"}</button>`;
  }).join("");
}
$("skins").addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest(".skin") as HTMLElement | null;
  if (!b) return;
  const i = Number(b.dataset.i);
  if (profile.coins < SKINS[i].cost) { audio.play("land", 0.5); return; }
  profile.skin = i; saveProfile();
  net.setSkin(i);
  audio.play("coin", 0.5);
  renderSkins();
});
readyBtn.addEventListener("click", () => { audio.start(); net.setReady(!myEntry()?.ready); });
botsBox.addEventListener("change", () => net.setBots(botsBox.checked));
startBtn.addEventListener("click", () => { audio.start(); net.startNow(); });

// ---------- settings ----------
const settings = store.get("pr-settings", { sensitivity: 1, tilt: false, tiltFlip: false, music: 0.4, sfx: 0.8, muted: false });
const sens = $("sens") as HTMLInputElement, tilt = $("tilt") as HTMLInputElement, tiltFlip = $("tilt-flip") as HTMLInputElement;
const volM = $("vol-music") as HTMLInputElement, volS = $("vol-sfx") as HTMLInputElement, mute = $("mute") as HTMLInputElement;
function applySettings() {
  controls.settings.sensitivity = settings.sensitivity;
  controls.settings.tiltFlip = settings.tiltFlip;
  audio.settings = { music: settings.music, sfx: settings.sfx, muted: settings.muted };
  audio.apply();
  $("sens-label").textContent = settings.sensitivity < 0.85 ? "(gentle)" : settings.sensitivity > 1.15 ? "(sharp)" : "(normal)";
  store.set("pr-settings", settings);
}
sens.value = String(settings.sensitivity); tilt.checked = settings.tilt; tiltFlip.checked = settings.tiltFlip;
volM.value = String(settings.music); volS.value = String(settings.sfx); mute.checked = settings.muted;
applySettings();
if (settings.tilt && controls.isTouch) void controls.setTilt(true);
sens.addEventListener("input", () => { settings.sensitivity = Number(sens.value); applySettings(); });
tiltFlip.addEventListener("change", () => { settings.tiltFlip = tiltFlip.checked; applySettings(); });
tilt.addEventListener("change", () => { settings.tilt = tilt.checked; applySettings(); void controls.setTilt(tilt.checked); });
$("tilt-center").addEventListener("click", () => controls.recenterTilt());
$("btn-center").addEventListener("click", () => controls.recenterTilt());
volM.addEventListener("input", () => { settings.music = Number(volM.value); applySettings(); });
volS.addEventListener("input", () => { settings.sfx = Number(volS.value); applySettings(); });
mute.addEventListener("change", () => { settings.muted = mute.checked; applySettings(); });
window.addEventListener("keydown", (e) => { if (e.code === "KeyM") { settings.muted = !settings.muted; mute.checked = settings.muted; applySettings(); } });
const tiltNote = $("tilt-note");
controls.onTiltState = (s: TiltState) => {
  tiltNote.textContent = s === "denied" ? "Motion access was turned down. Allow it in your browser settings, or use the drag control." :
    s === "unavailable" ? "This device isn't sending tilt data here, so drag steering stays on." :
    s === "waiting" ? "Tap the screen once to turn on tilt." : "";
};
function openSettings(on: boolean) {
  settingsOpen = on;
  $("help").style.display = on ? "block" : "none";
  renderLobby();
}
$("btn-settings").addEventListener("click", () => { audio.start(); openSettings(true); });
$("lobby-settings").addEventListener("click", () => { audio.start(); openSettings(true); });
$("help-close").addEventListener("click", () => openSettings(false));

// ---------- connect ----------
function roomFromHash() {
  const h = location.hash.replace(/^#/, "").replace(/[^\w-]/g, "").slice(0, 64);
  return h || "lobby";
}
function attach(n: RaceNet) {
  net = n;
  n.onRoster = (m) => { if (n === net) onRoster(m); };
  n.onFinish = (f) => { if (n === net) onFinish(f); };
  n.onClose = (reason) => {
    if (n !== net) return;
    headEl.textContent = "Disconnected";
    subEl.textContent = `${reason}. Close and reopen the game to race again.`;
    lobbyEl.classList.add("show");
  };
}
async function start() {
  const touch = controls.isTouch;
  if (inDiscord()) {
    try {
      const d = await connectDiscord((thermal) => {
        renderScale = thermal >= 3 ? 0.5 : thermal === 2 ? 0.6 : controls.isTouch ? 0.75 : 1;
        resize();
      });
      const name = d.username ?? `Rider ${Math.floor(Math.random() * 900 + 100)}`;
      attach(new RaceNet({ url: socketUrl(true), room: d.instanceId.replace(/[^\w-]/g, "").slice(0, 64), name, touch, skin: profile.skin }));
    } catch (err) {
      console.warn("Discord login failed, practising offline", err);
      attach(new RaceNet({ url: null, room: "practice", name: "You", touch, skin: profile.skin }));
    }
    return;
  }
  // a normal browser: try the server this page came from, else practice offline
  const online = new RaceNet({ url: socketUrl(false), room: roomFromHash(), name: `Rider ${Math.floor(Math.random() * 900 + 100)}`, touch, skin: profile.skin });
  attach(online);
  const fallback = () => { if (net === online && !online.welcomed) { online.close(); attach(new RaceNet({ url: null, room: "practice", name: "You", touch, skin: profile.skin })); } };
  online.onClose = () => fallback();
  setTimeout(fallback, 5000);
}
// net exists from the start so the loop can run; replaced as soon as we connect
attach(new RaceNet({ url: null, room: "boot", name: "You", touch: controls.isTouch, skin: profile.skin }));
const bootNet = net;
bootNet.close();
void start();

// ---------- the loop ----------
let last = performance.now();
renderer.compile(scene, camera);
function frame(now: number) {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  // my sled: fixed steps, drawn between the last two
  if (me && racingSeed === net.seed) {
    simAcc += dt;
    while (simAcc >= DT) { stepOwn(); simAcc -= DT; }
  }
  coinStreakT -= dt;
  const alpha = simAcc / DT;
  const sampled = net.sample(now);
  others = new Map([...sampled].filter(([id]) => id !== net.id));
  const states = new Map(sampled);
  let mySt: RacerState | null = null;
  if (me && iAmRacing()) {
    mySt = {
      s: prevOwn.s + (me.s - prevOwn.s) * alpha, x: prevOwn.x + (me.x - prevOwn.x) * alpha, y: prevOwn.y + (me.y - prevOwn.y) * alpha,
      vx: me.vx, speed: me.speed, flip: Math.abs(me.flip - prevOwn.flip) > 2 ? me.flip : prevOwn.flip + (me.flip - prevOwn.flip) * alpha, coins: me.coins,
      flags: (me.air ? F_AIR : 0) | (me.crash > 0 ? F_CRASH : 0) | (me.boost > 0 ? F_BOOST : 0) | (me.ghost > 0 ? F_GHOST : 0) | (me.finished ? F_FINISHED : 0) | (me.tuck ? F_TUCK : 0),
    };
    states.set(net.id, mySt);
  }
  // riders: everyone in the race, or everyone in the room lined up at the start
  const phase = net.phase;
  const shown = new Set<number>();
  if (phase === "lobby" || (phase === "countdown" && states.size === 0)) {
    const list = net.roster.filter((p) => !p.bot);
    list.forEach((p, i) => {
      const x = laneX(i, list.length);
      const r = riderFor(p.id, p.skin, p.name, p.color);
      placeRider(r, { s: 0, x, y: course.ground(0, x), vx: 0, speed: 0, flip: 0, flags: 0, coins: 0 }, dt, now, p.id === net.id);
      shown.add(p.id);
    });
  } else {
    for (const p of net.roster) {
      if (!p.racing) continue;
      const st = states.get(p.id) ?? (phase === "countdown" ? { s: 0, x: laneX(p.lane, net.roster.filter((q) => q.racing).length), y: 0, vx: 0, speed: 0, flip: 0, flags: 0, coins: 0 } : null);
      if (!st) continue;
      if (st.y === 0 && st.s === 0) st.y = course.ground(0, st.x);
      const r = riderFor(p.id, p.skin, p.name, p.color);
      placeRider(r, st, dt, now, p.id === net.id);
      shown.add(p.id);
    }
  }
  for (const [id, r] of riders) {
    const vis = shown.has(id);
    r.shadow.visible = vis;
    if (!vis) { r.model.root.visible = false; r.tag.style.display = "none"; }
  }

  // camera: my sled, or the leader when I'm watching
  let target: RacerState | null = null;
  if (mySt) target = mySt;
  else if (phase === "race" || phase === "results") {
    let best: RacerState | null = null;
    for (const st of states.values()) if (!best || (!(st.flags & F_FINISHED) && st.s > best.s) || (best.flags & F_FINISHED && !(st.flags & F_FINISHED))) best = st;
    target = best;
  } else if (phase === "countdown") target = null;
  updateCamera(target, dt, now);
  if (debugCam) { camera.position.copy(debugCam.pos); camera.lookAt(debugCam.look); }
  view.update(target ? target.s : 0, dt);

  // falling snow follows the camera
  const fp = flakeGeo.attributes.position.array as Float32Array;
  const cp = camera.position;
  for (let i = 0; i < FLAKES; i++) {
    let x = fp[i * 3], y = fp[i * 3 + 1], z = fp[i * 3 + 2];
    y -= dt * (1.6 + (i % 5) * 0.3); x += dt * Math.sin(now / 1300 + i) * 0.6;
    if (y < cp.y - 15) y += 40;
    if (x < cp.x - 40) x += 80; else if (x > cp.x + 40) x -= 80;
    if (z < cp.z - 50) z += 80; else if (z > cp.z + 30) z -= 80;
    if (y > cp.y + 25) y -= 40;
    fp[i * 3] = x; fp[i * 3 + 1] = y; fp[i * 3 + 2] = z;
  }
  flakeGeo.attributes.position.needsUpdate = true;
  updateSpray(dt);

  audio.sled(mySt?.speed ?? 0, Math.min(1, Math.abs(me?.vx ?? 0) / 8), !(me?.air ?? true), phase === "race" && !!mySt && !me?.finished, !!me?.tuck);
  updateHud(states, now, dt);
  if (lastRoster && (phase === "results" || phase === "countdown" || (phase === "lobby" && net.autoStartAt))) lobbyTick(now);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
let lobbyAcc = 0;
function lobbyTick(now: number) {
  if (now - lobbyAcc < 250) return;
  lobbyAcc = now;
  renderLobby();
}
requestAnimationFrame(frame);

// expose a little for debugging in the console and for automated checks
let debugCam: { pos: THREE.Vector3; look: THREE.Vector3 } | null = null;
(window as unknown as { pr: unknown }).pr = {
  get net() { return net; }, get me() { return me; }, get course() { return course; }, SLED, TAU,
  /** let the computer drive my sled (for automated checks) */
  set autopilot(on: boolean) { autopilot = on ? new BotBrain(0.8, 7) : null; },
  /** look at the course from (s, x, height) toward (s2, x2); null to go back */
  cam(s: number | null, x = 0, h = 10, s2 = s ?? 0, x2 = 0) {
    debugCam = s === null ? null : { pos: view.world(s, x, h), look: view.world(s2, x2, 0) };
  },
};
