/**
 * Sound — all synthesized live with WebAudio. No audio files.
 *
 * Four cues, matching the beats of a race:
 *   - bell()      the starting-gate bell when the field breaks ("THEY'RE OFF!")
 *   - hoofbeat()  gallop ticks while the race runs; the caller passes the
 *                 leader's speed and the engine throttles the beat rate ∝
 *                 speed, so the gallop quickens as the pack does
 *   - winJingle() a short rising arpeggio when the player's own bet wins
 *
 * Browsers refuse to start an AudioContext before a user gesture, so the
 * context is created/resumed by unlock() on the first pointer/key
 * interaction (wired in main.ts). Sound defaults ON; the mute toggle is
 * persisted in localStorage ('dh-muted'). Everything is a no-op until
 * unlocked, and a no-op while muted.
 *
 * Step 21 — title ambience: while the home screen is shown, a soft
 * race-day bed plays underneath it — a distant crowd murmur (looped
 * brown noise through a lowpass, swelling on slow LFOs) plus a gentle
 * carnival waltz (bass + chord stabs + a music-box melody, scheduled
 * beat by beat). It starts only after the first user gesture (the
 * autoplay rule), only while the title is visible, stops when the
 * race starts, resumes on HOME, and obeys the same mute toggle. It is
 * deliberately NOT routed through the race gate: silenceRace() is
 * about race cues behind the title, and the ambience is the title's
 * own sound. main.ts drives the lifecycle via setTitleVisible().
 */

const MUTE_KEY = 'dh-muted';

/**
 * Step 21 title waltz — 8 bars of 3/4 in C, one beat per step (0.46 s),
 * ≈11 s a loop. Chords: C · Am · F · G · C · Am · G · C. Frequencies
 * in Hz; a melody entry of 0 is a rest.
 */
const TITLE_MELODY = [
  659.25, 783.99, 1046.5, // C — E5 G5 C6
  880.0, 783.99, 659.25, // Am — A5 G5 E5
  698.46, 880.0, 783.99, // F — F5 A5 G5
  880.0, 783.99, 698.46, // G — A5 G5 F5 (passing)
  659.25, 783.99, 1046.5, // C
  880.0, 783.99, 659.25, // Am
  698.46, 587.33, 493.88, // G — F5 D5 B4
  523.25, 0, 0, // C — C5, held, then rest
];
/** Bass root on beat 1 of each bar. */
const TITLE_BASS = [130.81, 110.0, 87.31, 98.0, 130.81, 110.0, 98.0, 130.81];
/** Soft two-note chord stab on beats 2 and 3 of each bar. */
const TITLE_STABS: Array<[number, number]> = [
  [329.63, 392.0], // C — E4 G4
  [261.63, 329.63], // Am — C4 E4
  [220.0, 261.63], // F — A3 C4
  [246.94, 293.66], // G — B3 D4
  [329.63, 392.0],
  [261.63, 329.63],
  [246.94, 293.66],
  [329.63, 392.0],
];
const TITLE_BEAT_S = 0.46;

class SoundEngine {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastHoofAt = 0;
  /**
   * Step 17 — the HOME gate. While the player is on the title screen
   * the race scene is stopped, and every race-originated cue (gate
   * bell, gallop, dead-heat sting, win jingle) is silenced at the
   * engine, so nothing from a race can sound behind the title — even
   * a late async caller (a result landing just after HOME) hits this
   * gate. PLAY lifts it before the transition bell rings.
   */
  private raceSilenced = false;
  /**
   * Step 21 — title ambience state. The app boots onto the title
   * screen, so `titleVisible` starts true; main.ts flips it on PLAY
   * (false) and HOME (true). The ambience graph hangs off `ambGain`
   * (null while stopped) and the waltz scheduler off `ambTimer`.
   */
  private titleVisible = true;
  private ambGain: GainNode | null = null;
  private ambNoise: AudioBufferSourceNode | null = null;
  private ambLfos: OscillatorNode[] = [];
  private ambTimer: ReturnType<typeof setInterval> | null = null;
  private ambStep = 0;
  private ambNextAt = 0;
  muted: boolean;

  constructor() {
    try {
      this.muted = localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      this.muted = false;
    }
  }

  /** Create/resume the context. Must be called from a user gesture. */
  unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.5;
      this.master.connect(this.ctx.destination);
      // 0.25 s of white noise, reused by every hoofbeat.
      const len = Math.floor(this.ctx.sampleRate * 0.25);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const data = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') {
      // Once the context is actually running, the title ambience may
      // start (Step 21) — ready() would still see 'suspended' here.
      void this.ctx.resume().then(() => this.reconcileTitleAmbience());
    }
    this.reconcileTitleAmbience();
  }

  toggleMuted(): boolean {
    this.muted = !this.muted;
    try {
      localStorage.setItem(MUTE_KEY, this.muted ? '1' : '0');
    } catch {
      /* storage unavailable — the toggle still applies for this session */
    }
    // Step 21: the title ambience obeys the same toggle.
    this.reconcileTitleAmbience();
    return this.muted;
  }

  private ready(): boolean {
    return !!this.ctx && !!this.master && this.ctx.state === 'running' && !this.muted;
  }

  /** Step 17: silence every race cue (HOME). One-shots already
   * scheduled decay in under a second; nothing new can start. */
  silenceRace(): void {
    this.raceSilenced = true;
  }

  /** Step 17: race cues may sound again (PLAY from HOME). */
  unsilenceRace(): void {
    this.raceSilenced = false;
  }

  /** Ready for a RACE-originated cue — the HOME gate applies. */
  private raceReady(): boolean {
    return this.ready() && !this.raceSilenced;
  }

  // ------------------------------------------------------ title ambience
  /**
   * Step 21: main.ts reports whether the title screen is on show.
   * The ambience runs only while it is — and only once the context
   * is unlocked and unmuted (reconcile settles every transition:
   * first gesture, PLAY, HOME, mute toggle).
   */
  setTitleVisible(v: boolean): void {
    this.titleVisible = v;
    this.reconcileTitleAmbience();
  }

  private reconcileTitleAmbience(): void {
    if (this.titleVisible && this.ready()) this.startTitleAmbience();
    else if (this.ambGain) this.stopTitleAmbience();
  }

  private startTitleAmbience(): void {
    if (!this.ctx || !this.master || this.ambGain) return;
    const ctx = this.ctx;
    const out = ctx.createGain();
    out.gain.value = 0;
    out.gain.linearRampToValueAtTime(1, ctx.currentTime + 1.4); // gentle fade-in
    out.connect(this.master);
    this.ambGain = out;

    // Crowd murmur: 4 s of brown noise (much softer than white)
    // looped through a lowpass; two slow LFOs make it swell and ebb
    // like a distant stand full of people.
    const len = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = last * 3.2;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 430;
    lp.Q.value = 0.4;
    const murmur = ctx.createGain();
    murmur.gain.value = 0.05;
    src.connect(lp).connect(murmur).connect(out);
    src.start();
    this.ambNoise = src;
    const lfo = (freq: number, depth: number, param: AudioParam, base: number) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = depth;
      osc.connect(g).connect(param);
      param.value = base;
      osc.start();
      this.ambLfos.push(osc);
    };
    lfo(0.08, 0.02, murmur.gain, 0.05); // the swell
    lfo(0.053, 110, lp.frequency, 430); // the drift

    // Carnival waltz: a lookahead scheduler walks the 24 beats.
    this.ambStep = 0;
    this.ambNextAt = ctx.currentTime + 0.15;
    this.ambTimer = setInterval(() => this.pumpTitleMusic(), 180);
  }

  private stopTitleAmbience(): void {
    if (this.ambTimer) {
      clearInterval(this.ambTimer);
      this.ambTimer = null;
    }
    // Capture the live graph, then fade and tear it down — a restart
    // inside the fade builds a fresh graph and is never touched here.
    const out = this.ambGain;
    const noise = this.ambNoise;
    const lfos = this.ambLfos;
    this.ambGain = null;
    this.ambNoise = null;
    this.ambLfos = [];
    if (!out || !this.ctx) return;
    const now = this.ctx.currentTime;
    out.gain.cancelScheduledValues(now);
    out.gain.setValueAtTime(out.gain.value, now);
    out.gain.linearRampToValueAtTime(0, now + 0.6);
    setTimeout(() => {
      try {
        noise?.stop();
      } catch {
        /* already stopped */
      }
      for (const o of lfos) {
        try {
          o.stop();
        } catch {
          /* already stopped */
        }
      }
      out.disconnect();
    }, 700);
  }

  private pumpTitleMusic(): void {
    if (!this.ctx || !this.ambGain) return;
    while (this.ambNextAt < this.ctx.currentTime + 0.55) {
      this.scheduleTitleBeat(this.ambStep, this.ambNextAt);
      this.ambStep = (this.ambStep + 1) % TITLE_MELODY.length;
      this.ambNextAt += TITLE_BEAT_S;
    }
  }

  private scheduleTitleBeat(step: number, t: number): void {
    const bar = Math.floor(step / 3);
    const beat = step % 3;
    if (beat === 0) {
      this.titleTone(TITLE_BASS[bar], t, 0.06, 0.55, 'sine');
    } else {
      for (const f of TITLE_STABS[bar]) this.titleTone(f, t, 0.014, 0.3, 'triangle');
    }
    const melody = TITLE_MELODY[step];
    if (melody > 0) {
      // The final C5 of the loop rings a little longer before the rest.
      this.titleTone(melody, t, 0.05, step === 21 ? 1.3 : 0.6, 'triangle');
    }
  }

  /** One soft music-box note into the ambience bus. */
  private titleTone(
    freq: number,
    t: number,
    peak: number,
    decay: number,
    type: OscillatorType,
  ): void {
    if (!this.ctx || !this.ambGain) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(peak, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + decay);
    osc.connect(gain).connect(this.ambGain);
    osc.start(t);
    osc.stop(t + decay + 0.05);
  }

  /** One bright bell strike at `freq`, starting at ctx-time `t`. */
  private strike(freq: number, t: number, peak = 0.22): void {
    if (!this.ctx || !this.master) return;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(peak, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0008, t + 0.55);
    osc.connect(gain).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.6);
    // A quiet octave-up shimmer on top.
    const osc2 = this.ctx.createOscillator();
    const gain2 = this.ctx.createGain();
    osc2.type = 'sine';
    osc2.frequency.value = freq * 2;
    gain2.gain.setValueAtTime(0, t);
    gain2.gain.linearRampToValueAtTime(peak * 0.35, t + 0.005);
    gain2.gain.exponentialRampToValueAtTime(0.0008, t + 0.3);
    osc2.connect(gain2).connect(this.master);
    osc2.start(t);
    osc2.stop(t + 0.35);
  }

  /** Starting-gate bell: three quick strikes as the field breaks. */
  bell(): void {
    if (!this.raceReady() || !this.ctx) return;
    const t0 = this.ctx.currentTime;
    this.strike(1568, t0);
    this.strike(1568, t0 + 0.14);
    this.strike(2093, t0 + 0.28, 0.26);
  }

  /**
   * Gallop tick. `intensity` is 0..1 (leader speed, normalised). The
   * beat interval shrinks from ~430 ms at a crawl to ~150 ms at full
   * stretch; calls arriving inside the interval are dropped.
   */
  hoofbeat(intensity: number): void {
    if (!this.raceReady() || !this.ctx || !this.master || !this.noiseBuf) return;
    const nowMs = performance.now();
    const interval = 430 - 280 * Math.max(0, Math.min(1, intensity));
    if (nowMs - this.lastHoofAt < interval) return;
    this.lastHoofAt = nowMs;

    const t = this.ctx.currentTime;
    // Low thump: a sine that drops 130 → 55 Hz and dies in 90 ms.
    const osc = this.ctx.createOscillator();
    const og = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(130, t);
    osc.frequency.exponentialRampToValueAtTime(55, t + 0.09);
    og.gain.setValueAtTime(0.16, t);
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    osc.connect(og).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.11);
    // Dirt scuff: a 45 ms slice of band-passed noise.
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.playbackRate.value = 0.8 + Math.random() * 0.3;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 700 + Math.random() * 500;
    bp.Q.value = 0.9;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.07, t);
    ng.gain.exponentialRampToValueAtTime(0.001, t + 0.05);
    src.connect(bp).connect(ng).connect(this.master);
    src.start(t, Math.random() * 0.15);
    src.stop(t + 0.06);
  }

  /** Rising arpeggio for the player's own win: E5 G5 B5 E6. */
  winJingle(): void {
    if (!this.raceReady() || !this.ctx || !this.master) return;
    const t0 = this.ctx.currentTime;
    const notes = [659.25, 783.99, 987.77, 1318.51];
    notes.forEach((freq, i) => {
      if (!this.ctx || !this.master) return;
      const t = t0 + i * 0.12;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(0.2, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0008, t + (i === notes.length - 1 ? 0.7 : 0.32));
      osc.connect(gain).connect(this.master);
      osc.start(t);
      osc.stop(t + 0.75);
    });
  }

  /**
   * DEAD HEAT sting: a low drum thump under a tense brass-ish chord —
   * the photo-finish moment when the two finalists cannot be split.
   */
  sting(): void {
    if (!this.raceReady() || !this.ctx || !this.master) return;
    const t0 = this.ctx.currentTime;
    // Drum: a sine dropping 110 → 42 Hz, gone in half a second.
    const drum = this.ctx.createOscillator();
    const dg = this.ctx.createGain();
    drum.type = 'sine';
    drum.frequency.setValueAtTime(110, t0);
    drum.frequency.exponentialRampToValueAtTime(42, t0 + 0.4);
    dg.gain.setValueAtTime(0.34, t0);
    dg.gain.exponentialRampToValueAtTime(0.001, t0 + 0.5);
    drum.connect(dg).connect(this.master);
    drum.start(t0);
    drum.stop(t0 + 0.55);
    // Chord: three detuned triangles (A3 · C#4 · E4) swelling then fading.
    for (const freq of [220, 277.18, 329.63]) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t0);
      gain.gain.linearRampToValueAtTime(0.075, t0 + 0.09);
      gain.gain.exponentialRampToValueAtTime(0.0008, t0 + 1.1);
      osc.connect(gain).connect(this.master);
      osc.start(t0);
      osc.stop(t0 + 1.15);
    }
  }
}

/** The one shared engine for the page. */
export const sound = new SoundEngine();
