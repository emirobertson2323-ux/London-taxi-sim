/**
 * audio.js - every sound effect is synthesised with the Web Audio API
 * (no audio files). Call `init()` from a user gesture (the Start button).
 *
 *   engine hum   - two detuned oscillators through a low-pass filter, pitch follows speed
 *   horn         - two square waves a major third apart
 *   ka-ching     - bright bell tones + a short noise "drawer" burst
 *   pickup chime - two-note ding-dong
 *   request ping - soft rising double beep
 *   crash/skid   - filtered noise bursts
 *   rain + wipers- looping filtered noise bed and periodic swish
 */
export class GameAudio {
  /** @param {import('./settings.js').Settings} settings */
  constructor(settings) {
    this.settings = settings;
    this.ctx = null;
    this.enabled = true;
    this._wiperTimer = 0;
    this._rainGain = null;
  }

  /** Create the AudioContext (must be called from a click/keypress). */
  init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.connect(this.ctx.destination);
    this._noise = this._makeNoise();
    this._buildEngine();
    this._buildRain();
    this.applyVolume();
  }

  applyVolume() {
    if (!this.ctx) return;
    const v = this.settings.get('volMaster') * this.settings.get('volSfx');
    this.master.gain.setTargetAtTime(this.enabled ? v : 0, this.ctx.currentTime, 0.05);
  }

  setPaused(paused) {
    if (!this.ctx) return;
    paused ? this.ctx.suspend() : this.ctx.resume();
  }

  // ---------------------------------------------------------------- engine

  _buildEngine() {
    const c = this.ctx;
    this.eng = {
      o1: c.createOscillator(),
      o2: c.createOscillator(),
      filter: c.createBiquadFilter(),
      gain: c.createGain(),
    };
    this.eng.o1.type = 'sawtooth';
    this.eng.o2.type = 'square';
    this.eng.filter.type = 'lowpass';
    this.eng.filter.frequency.value = 400;
    this.eng.gain.gain.value = 0;
    this.eng.o1.connect(this.eng.filter);
    this.eng.o2.connect(this.eng.filter);
    this.eng.filter.connect(this.eng.gain);
    this.eng.gain.connect(this.master);
    this.eng.o1.start();
    this.eng.o2.start();
  }

  /**
   * @param {number} speedRatio 0..1 (speed / top speed)
   * @param {number} throttle 0..1
   */
  updateEngine(speedRatio, throttle) {
    if (!this.ctx || !this.eng) return;
    const t = this.ctx.currentTime;
    // fake gearbox: revs climb and drop back in 5 "gears"
    const gearPos = (speedRatio * 5) % 1;
    const rpm = 0.25 + 0.55 * gearPos + 0.2 * throttle;
    const f = 38 + rpm * 70 + speedRatio * 20;
    this.eng.o1.frequency.setTargetAtTime(f, t, 0.08);
    this.eng.o2.frequency.setTargetAtTime(f * 0.5 * 1.005, t, 0.08);
    this.eng.filter.frequency.setTargetAtTime(220 + rpm * 500 + throttle * 250, t, 0.1);
    this.eng.gain.gain.setTargetAtTime(0.03 + 0.07 * throttle + 0.03 * speedRatio, t, 0.1);
  }

  silenceEngine() {
    if (this.ctx && this.eng) this.eng.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.1);
  }

  // ------------------------------------------------------------------ rain

  _makeNoise() {
    const c = this.ctx;
    const buf = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return buf;
  }

  _noiseSource() {
    const src = this.ctx.createBufferSource();
    src.buffer = this._noise;
    src.loop = true;
    return src;
  }

  _buildRain() {
    const c = this.ctx;
    const src = this._noiseSource();
    const filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 3200;
    filter.Q.value = 0.4;
    this._rainGain = c.createGain();
    this._rainGain.gain.value = 0;
    src.connect(filter);
    filter.connect(this._rainGain);
    this._rainGain.connect(this.master);
    src.start();
  }

  /** Rain bed + wiper swish. `intensity` 0..1, only for rain/drizzle. */
  updateWeather(dt, kind, intensity) {
    if (!this.ctx) return;
    const rainy = kind === 'rain' || kind === 'drizzle';
    const level = rainy ? intensity * (kind === 'rain' ? 0.1 : 0.045) : 0;
    this._rainGain.gain.setTargetAtTime(level, this.ctx.currentTime, 0.3);
    if (rainy && intensity > 0.2) {
      this._wiperTimer -= dt;
      if (this._wiperTimer <= 0) {
        this._wiperTimer = kind === 'rain' ? 1.1 : 2.4;
        this._wiper();
      }
    }
  }

  _wiper() {
    const c = this.ctx;
    const t = c.currentTime;
    const src = this._noiseSource();
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.Q.value = 1.2;
    f.frequency.setValueAtTime(900, t);
    f.frequency.linearRampToValueAtTime(1800, t + 0.28);
    f.frequency.linearRampToValueAtTime(900, t + 0.56);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(0.05, t + 0.14);
    g.gain.linearRampToValueAtTime(0.0001, t + 0.56);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t);
    src.stop(t + 0.6);
  }

  // ---------------------------------------------------------------- one-shots

  _tone(freq, start, dur, { type = 'sine', gain = 0.2, attack = 0.005, slideTo = null } = {}) {
    const c = this.ctx;
    const t = c.currentTime + start;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  _burst(start, dur, { freq = 800, q = 1, gain = 0.2, type = 'bandpass' } = {}) {
    const c = this.ctx;
    const t = c.currentTime + start;
    const src = this._noiseSource();
    const f = c.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f);
    f.connect(g);
    g.connect(this.master);
    src.start(t);
    src.stop(t + dur + 0.05);
  }

  horn() {
    if (!this.ctx) return;
    this._tone(392, 0, 0.45, { type: 'square', gain: 0.1, attack: 0.02 });
    this._tone(494, 0, 0.45, { type: 'square', gain: 0.1, attack: 0.02 });
  }

  kaChing() {
    if (!this.ctx) return;
    this._burst(0, 0.08, { freq: 2500, q: 2, gain: 0.12 }); // drawer click
    [1318.5, 1760, 2093].forEach((f, i) => this._tone(f, 0.08 + i * 0.07, 0.6, { type: 'triangle', gain: 0.16 }));
    this._tone(3136, 0.3, 0.8, { type: 'sine', gain: 0.08 });
  }

  pickupChime() {
    if (!this.ctx) return;
    this._tone(659, 0, 0.5, { gain: 0.18 });
    this._tone(523, 0.28, 0.7, { gain: 0.18 });
  }

  requestPing() {
    if (!this.ctx) return;
    this._tone(740, 0, 0.12, { type: 'triangle', gain: 0.14 });
    this._tone(988, 0.14, 0.2, { type: 'triangle', gain: 0.14 });
  }

  decline() {
    if (!this.ctx) return;
    this._tone(300, 0, 0.25, { type: 'triangle', gain: 0.12, slideTo: 180 });
  }

  /** Penalty "bong" for fines. */
  fine() {
    if (!this.ctx) return;
    this._tone(220, 0, 0.35, { type: 'sawtooth', gain: 0.1 });
    this._tone(165, 0.12, 0.45, { type: 'sawtooth', gain: 0.1 });
  }

  crash(strong = true) {
    if (!this.ctx) return;
    this._burst(0, strong ? 0.45 : 0.18, { freq: strong ? 300 : 600, q: 0.6, gain: strong ? 0.5 : 0.25 });
    if (strong) this._tone(90, 0, 0.3, { type: 'square', gain: 0.2, slideTo: 40 });
  }

  skid() {
    if (!this.ctx) return;
    this._burst(0, 0.7, { freq: 2200, q: 4, gain: 0.12 });
  }

  click() {
    if (!this.ctx) return;
    this._tone(900, 0, 0.05, { type: 'square', gain: 0.05 });
  }
}
