// Input. Desktop: A/D or arrows steer, Space (or W, Up, click) hops and flips.
// S, Down or Shift tucks (faster, no steering).
// Phone: drag on the left half to steer (or tilt the phone), hold the right half to hop and flip,
// hold TUCK (bottom left) to tuck.
import type { SledInput } from "../../shared/sled.ts";

const DRAG_FULL = 70; // px of thumb travel for a full turn
const DEADZONE = 0.08;
const TILT_FULL = 24 * Math.PI / 180;

export interface ControlSettings { sensitivity: number; tilt: boolean; tiltFlip: boolean }
export type TiltState = "off" | "waiting" | "on" | "denied" | "unavailable";

const needsMotionPermission = () =>
  typeof (DeviceMotionEvent as unknown as { requestPermission?: unknown }).requestPermission === "function";

function shape(v: number, sens: number) {
  const a = Math.abs(v);
  if (a <= DEADZONE) return 0;
  const n = Math.min(1, (a - DEADZONE) / (1 - DEADZONE));
  return Math.sign(v) * Math.min(1, (0.55 * n + 0.45 * n * n) * sens);
}

export class Controls {
  isTouch = matchMedia("(pointer: coarse)").matches || "ontouchstart" in window;
  settings: ControlSettings = { sensitivity: 1, tilt: false, tiltFlip: false };
  tiltState: TiltState = "off";
  onTiltState?: (s: TiltState) => void;
  /** set by the game: whether taps should count (not while menus are open) */
  enabled = true;
  /** any key, click or tap: used to start audio */
  onFirstInput?: () => void;

  private keys = new Set<string>();
  private steerId: number | null = null;
  private steerOrigin = 0;
  private steerX = 0;
  private jumpTouches = new Set<number>();
  private mouseJump = false;
  private tiltRoll = 0;
  private tiltCenter = 0;
  private tiltListening = false;
  private recenterPending = false;
  private tiltTimeout = 0;
  private knob = document.getElementById("steer-knob")!;
  private steerEl = document.getElementById("steer")!;
  private jumpBtn = document.getElementById("btn-jump")!;
  private tuckBtn = document.getElementById("btn-tuck")!;
  private tuckTouches = new Set<number>();

  constructor(canvas: HTMLElement) {
    if (this.isTouch) document.body.classList.add("touch");
    const first = () => this.onFirstInput?.();
    canvas.addEventListener("pointerdown", (e) => { first(); this.down(e); });
    this.jumpBtn.addEventListener("pointerdown", (e) => { e.preventDefault(); first(); this.jumpTouches.add(e.pointerId); this.jumpBtn.classList.add("active"); });
    this.tuckBtn.addEventListener("pointerdown", (e) => { e.preventDefault(); first(); this.tuckTouches.add(e.pointerId); this.tuckBtn.classList.add("active"); });
    window.addEventListener("pointermove", (e) => this.move(e));
    window.addEventListener("pointerup", (e) => this.up(e));
    window.addEventListener("pointercancel", (e) => this.up(e));
    window.addEventListener("keydown", (e) => {
      first();
      if (e.target instanceof HTMLInputElement) return;
      this.keys.add(e.code);
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.code));
    window.addEventListener("blur", () => { this.keys.clear(); this.mouseJump = false; this.jumpTouches.clear(); this.tuckTouches.clear(); });
    document.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  private down(e: PointerEvent) {
    if (e.pointerType === "mouse") { if (e.button === 0) this.mouseJump = true; return; }
    if (e.clientX < window.innerWidth * 0.5 && this.steerId === null) {
      this.steerId = e.pointerId;
      this.steerOrigin = e.clientX;
      this.steerX = 0;
      this.steerEl.style.left = `${e.clientX}px`;
      this.steerEl.style.top = `${e.clientY}px`;
      this.steerEl.style.display = "block";
      this.knob.style.transform = "translate(0,0)";
    } else if (e.clientX >= window.innerWidth * 0.5) {
      this.jumpTouches.add(e.pointerId);
      this.jumpBtn.classList.add("active");
    }
  }
  private move(e: PointerEvent) {
    if (e.pointerId !== this.steerId) return;
    const dx = Math.max(-DRAG_FULL, Math.min(DRAG_FULL, e.clientX - this.steerOrigin));
    this.steerX = dx / DRAG_FULL;
    this.knob.style.transform = `translate(${dx}px,0)`;
  }
  private up(e: PointerEvent) {
    if (e.pointerType === "mouse") { if (e.button === 0) this.mouseJump = false; return; }
    if (e.pointerId === this.steerId) { this.steerId = null; this.steerX = 0; this.steerEl.style.display = "none"; }
    this.jumpTouches.delete(e.pointerId);
    if (!this.jumpTouches.size) this.jumpBtn.classList.remove("active");
    this.tuckTouches.delete(e.pointerId);
    if (!this.tuckTouches.size) this.tuckBtn.classList.remove("active");
  }

  // ---------- tilt ----------
  async setTilt(on: boolean) {
    this.settings.tilt = on;
    if (!on) { this.setTiltState("off"); return; }
    if (needsMotionPermission()) {
      try {
        const res = await (DeviceMotionEvent as unknown as { requestPermission: () => Promise<string> }).requestPermission();
        if (res !== "granted") { this.setTiltState("denied"); return; }
      } catch {
        this.setTiltState("waiting");
        window.addEventListener("pointerdown", () => { if (this.settings.tilt && this.tiltState !== "on") void this.setTilt(true); }, { once: true });
        return;
      }
    }
    if (!this.tiltListening) { this.tiltListening = true; window.addEventListener("devicemotion", (e) => this.motion(e)); }
    this.recenterPending = true;
    if (this.tiltState !== "on") this.setTiltState("waiting");
    clearTimeout(this.tiltTimeout);
    this.tiltTimeout = window.setTimeout(() => { if (this.tiltState === "waiting") this.setTiltState("unavailable"); }, 2000);
  }
  recenterTilt() { this.recenterPending = true; }
  private setTiltState(s: TiltState) {
    this.tiltState = s;
    document.body.classList.toggle("tilt", s === "on");
    this.onTiltState?.(s);
  }
  private motion(e: DeviceMotionEvent) {
    if (!this.settings.tilt) return;
    const g = e.accelerationIncludingGravity;
    if (!g || g.x === null || g.y === null || g.z === null) return;
    const sgn = needsMotionPermission() ? -1 : 1;
    const ax = g.x * sgn, ay = g.y * sgn, az = g.z * sgn;
    const o = (screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0) * Math.PI / 180;
    let right = ax * Math.cos(o) - ay * Math.sin(o);
    let up = ax * Math.sin(o) + ay * Math.cos(o);
    if (up < 0) { right = -right; up = -up; }
    const roll = Math.atan2(right, Math.hypot(up, az));
    this.tiltRoll += (roll - this.tiltRoll) * 0.3;
    if (this.recenterPending) { this.tiltRoll = roll; this.tiltCenter = roll; this.recenterPending = false; }
    if (this.tiltState !== "on") this.setTiltState("on");
  }

  read(): SledInput {
    const k = this.keys;
    const sens = this.settings.sensitivity;
    let steer = 0;
    const keySteer = (k.has("KeyD") || k.has("ArrowRight") ? 1 : 0) - (k.has("KeyA") || k.has("ArrowLeft") ? 1 : 0);
    if (this.steerId !== null) steer = shape(this.steerX, sens);
    else if (this.settings.tilt && this.tiltState === "on") {
      let r = -(this.tiltRoll - this.tiltCenter) / TILT_FULL; // tilt right = steer right
      if (this.settings.tiltFlip) r = -r;
      steer = shape(Math.max(-1, Math.min(1, r)), sens);
    } else if (keySteer) steer = keySteer * Math.min(1, 0.85 * sens + 0.15);
    const jump = this.enabled && (k.has("Space") || k.has("KeyW") || k.has("ArrowUp") || this.mouseJump || this.jumpTouches.size > 0);
    const tuck = this.enabled && (k.has("KeyS") || k.has("ArrowDown") || k.has("ShiftLeft") || k.has("ShiftRight") || this.tuckTouches.size > 0);
    return { steer: this.enabled ? steer : 0, jump, tuck };
  }
}
