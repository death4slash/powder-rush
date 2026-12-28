// All sound is made in the browser with the Web Audio API: no files, nothing to license.
// Browsers only allow sound after a tap, click or key press, so start() runs from the first one.

const midi = (n: number) => 440 * Math.pow(2, (n - 69) / 12);

function noise(ctx: BaseAudioContext, dest: AudioNode, buf: AudioBuffer, at: number, dur: number, gain: number, type: BiquadFilterType, f0: number, f1 = f0, q = 1) {
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const f = ctx.createBiquadFilter();
  f.type = type; f.Q.value = q;
  f.frequency.setValueAtTime(f0, at);
  f.frequency.exponentialRampToValueAtTime(Math.max(30, f1), at + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain, at);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  src.connect(f).connect(g).connect(dest);
  src.start(at, Math.random() * 0.5, dur + 0.05);
}
function tone(ctx: BaseAudioContext, dest: AudioNode, at: number, dur: number, gain: number, type: OscillatorType, f0: number, f1 = f0) {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, at);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), at + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(gain, at + 0.006);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(dest);
  o.start(at);
  o.stop(at + dur + 0.02);
}

type Maker = (c: BaseAudioContext, d: AudioNode, n: AudioBuffer) => void;
const SOUNDS: Record<string, { dur: number; make: Maker }> = {
  hop: { dur: 0.25, make: (c, d, n) => { noise(c, d, n, 0, 0.2, 0.35, "bandpass", 600, 2200, 1.5); tone(c, d, 0, 0.12, 0.08, "sine", 300, 600); } },
  land: { dur: 0.3, make: (c, d, n) => { noise(c, d, n, 0, 0.22, 0.6, "lowpass", 1400, 200); tone(c, d, 0, 0.15, 0.25, "sine", 120, 60); } },
  crash: { dur: 0.7, make: (c, d, n) => { noise(c, d, n, 0, 0.55, 0.9, "lowpass", 3000, 120); tone(c, d, 0, 0.3, 0.4, "triangle", 160, 50); noise(c, d, n, 0.08, 0.3, 0.4, "bandpass", 900, 300, 3); } },
  coin: { dur: 0.3, make: (c, d) => { tone(c, d, 0, 0.09, 0.18, "square", midi(88)); tone(c, d, 0.07, 0.2, 0.16, "square", midi(95)); } },
  flip: { dur: 0.6, make: (c, d) => { [76, 79, 84, 88].forEach((m, i) => tone(c, d, i * 0.06, 0.22, 0.13, "triangle", midi(m))); } },
  boost: { dur: 0.6, make: (c, d, n) => { noise(c, d, n, 0, 0.5, 0.35, "bandpass", 500, 4000, 2); tone(c, d, 0, 0.45, 0.12, "sawtooth", 220, 880); } },
  beep: { dur: 0.25, make: (c, d) => tone(c, d, 0, 0.2, 0.25, "square", midi(72)) },
  go: { dur: 0.5, make: (c, d) => { tone(c, d, 0, 0.45, 0.25, "square", midi(84)); tone(c, d, 0, 0.45, 0.15, "square", midi(79)); } },
  finish: { dur: 1.6, make: (c, d) => { [[72, 0], [76, 0.12], [79, 0.24], [84, 0.36], [79, 0.6], [84, 0.72]].forEach(([m, t]) => tone(c, d, t, t > 0.5 ? 0.8 : 0.16, 0.18, "square", midi(m))); } },
  kick: { dur: 0.22, make: (c, d) => tone(c, d, 0, 0.18, 0.5, "sine", 150, 45) },
  snare: { dur: 0.18, make: (c, d, n) => noise(c, d, n, 0, 0.14, 0.2, "bandpass", 1900) },
  hat: { dur: 0.06, make: (c, d, n) => noise(c, d, n, 0, 0.04, 0.05, "highpass", 7000) },
  bell: { dur: 0.6, make: (c, d) => { tone(c, d, 0, 0.5, 0.08, "sine", midi(96)); tone(c, d, 0, 0.3, 0.04, "sine", midi(103)); } },
};

// An original, cheerful loop in G major, 8 bars (one step = an eighth note).
const BPM = 132;
const CHORDS = [[55, 59, 62], [52, 55, 59], [48, 52, 55], [50, 54, 57], [55, 59, 62], [52, 55, 59], [48, 52, 55], [50, 54, 57, 60]];
const BASS = [43, 40, 36, 38, 43, 40, 36, 38];
const LEAD: (number | null)[] = [
  74, null, 71, 74, 76, null, 74, null, 71, null, 67, 71, 72, null, 71, null,
  67, null, 72, 71, 69, null, 67, null, 69, 71, 72, null, 74, null, 76, 78,
  79, null, 78, 76, 74, null, 71, null, 72, null, 74, 76, 74, 72, 71, null,
  67, 69, 71, null, 72, 71, 69, null, 66, null, 67, 69, 67, null, null, null,
];

export interface AudioSettings { music: number; sfx: number; muted: boolean }

export class GameAudio {
  settings: AudioSettings = { music: 0.4, sfx: 0.8, muted: false };
  /** 0 calm (lobby), 1 race with drums */
  intensity = 0;
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private music!: GainNode;
  private sfx!: GainNode;
  private noiseBuf!: AudioBuffer;
  private baked: Record<string, AudioBuffer> = {};
  private windGain!: GainNode;
  private windFilter!: BiquadFilterNode;
  private carveGain!: GainNode;
  private next = 0;
  private stepN = 0;
  private timer = 0;

  start() {
    if (this.ctx) { if (this.ctx.state === "suspended") void this.ctx.resume(); return; }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    this.ctx = ctx;
    this.master = ctx.createGain();
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -12; comp.ratio.value = 6;
    this.master.connect(comp).connect(ctx.destination);
    this.music = ctx.createGain(); this.music.connect(this.master);
    this.sfx = ctx.createGain(); this.sfx.connect(this.master);
    this.apply();
    this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;

    // wind rushing past and snow hissing under the runners, both from looping noise
    const loop = (type: BiquadFilterType, f: number, q: number) => {
      const src = ctx.createBufferSource(); src.buffer = this.noiseBuf; src.loop = true;
      const filt = ctx.createBiquadFilter(); filt.type = type; filt.frequency.value = f; filt.Q.value = q;
      const g = ctx.createGain(); g.gain.value = 0;
      src.connect(filt).connect(g).connect(this.sfx); src.start();
      return { filt, g };
    };
    const wind = loop("bandpass", 500, 0.8);
    this.windFilter = wind.filt; this.windGain = wind.g;
    this.carveGain = loop("highpass", 3500, 0.7).g;

    void this.bake();
    this.next = ctx.currentTime + 0.1;
    this.timer = window.setInterval(() => this.schedule(), 50);
  }

  private async bake() {
    const ctx = this.ctx!;
    for (const [name, s] of Object.entries(SOUNDS)) {
      const off = new OfflineAudioContext(1, Math.ceil(ctx.sampleRate * s.dur), ctx.sampleRate);
      s.make(off, off.destination, this.noiseBuf);
      this.baked[name] = await off.startRendering();
    }
  }

  apply() {
    if (!this.ctx) return;
    const s = this.settings;
    this.master.gain.value = s.muted ? 0 : 1;
    this.music.gain.value = s.music * 0.55;
    this.sfx.gain.value = s.sfx;
  }

  play(name: keyof typeof SOUNDS, gain = 1, rate = 1) {
    const ctx = this.ctx, buf = this.baked[name];
    if (!ctx || !buf) return;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const g = ctx.createGain(); g.gain.value = gain;
    src.connect(g).connect(this.sfx);
    src.start();
  }

  /** speed in m/s; carving 0..1; on the snow or in the air */
  sled(speed: number, carving: number, onSnow: boolean, active: boolean, tucked = false) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const v = active ? Math.min(1, speed / 40) : 0;
    this.windGain.gain.setTargetAtTime(0.05 + v * (tucked ? 0.45 : 0.35), t, 0.1);
    this.windFilter.frequency.setTargetAtTime(300 + v * (tucked ? 1300 : 900), t, 0.1);
    this.carveGain.gain.setTargetAtTime(active && onSnow ? v * (0.04 + carving * 0.12) : 0, t, 0.05);
  }

  private schedule() {
    const ctx = this.ctx!;
    const step = 60 / BPM / 2;
    while (this.next < ctx.currentTime + 0.2) {
      const n = this.stepN % 64;
      const bar = Math.floor(n / 8);
      const at = this.next;
      const m = this.music;
      const race = this.intensity > 0.5;
      // bass on beats, chords off-beat, lead line, drums in a race
      if (n % 2 === 0) tone(ctx, m, at, step * 1.6, 0.16, "triangle", midi(BASS[bar] + (n % 4 === 2 ? 12 : 0)));
      if (n % 4 === 2) for (const c of CHORDS[bar]) tone(ctx, m, at, step * 1.2, 0.035, "square", midi(c + 12));
      const lead = LEAD[n];
      if (lead !== null && (race || n % 2 === 0)) tone(ctx, m, at, step * 1.8, race ? 0.07 : 0.045, "square", midi(lead));
      if (race) {
        if (n % 4 === 0) this.drum("kick", at, 0.8);
        if (n % 8 === 4) this.drum("snare", at, 0.9);
        this.drum("hat", at, n % 2 ? 0.5 : 0.9);
      } else if (n % 16 === 0) this.drum("bell", at, 0.6);
      this.next += step;
      this.stepN++;
    }
  }
  private drum(name: string, at: number, gain: number) {
    const buf = this.baked[name];
    if (!buf || !this.ctx) return;
    const src = this.ctx.createBufferSource(); src.buffer = buf;
    const g = this.ctx.createGain(); g.gain.value = gain;
    src.connect(g).connect(this.music);
    src.start(at);
  }
}
