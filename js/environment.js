/**
 * environment.js - game clock (day/night) and weather.
 *
 * Pure logic. The renderer (world.js) reads `daylight`, `weather` and
 * `visibility`; the car physics reads `grip`.
 */
import { clamp } from './util.js';
import { TIME_SPEED } from './settings.js';

const smooth = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

export const WEATHER_GRIP = { clear: 1, drizzle: 0.85, rain: 0.7, fog: 0.95 };
export const WEATHER_VISIBILITY = { clear: 1, drizzle: 0.9, rain: 0.75, fog: 0.4 };

export class Environment {
  /**
   * @param {import('./settings.js').Settings} settings
   * @param {Date} [startAt] real clock time to start from
   */
  constructor(settings, startAt = new Date()) {
    this.settings = settings;
    this.seconds = startAt.getHours() * 3600 + startAt.getMinutes() * 60 + startAt.getSeconds();
    this.weatherType = 'clear'; // what is currently targeted
    this.intensity = 0; // 0..1 fade for the current weather
    this._fadeTo = 0;
    this._autoTimer = 20 + Math.random() * 40;
    this._shown = 'clear'; // weather being drawn while fading out
  }

  /** Hour of day, 0..24 */
  get hour() {
    return (this.seconds / 3600) % 24;
  }

  /** 1 = full daylight, 0 = night (smooth dawn ~6-8h, dusk ~17-19.5h). */
  get daylight() {
    const h = this.hour;
    return Math.min(smooth(5.8, 8, h), 1 - smooth(16.8, 19.6, h));
  }
  get night() {
    return 1 - this.daylight;
  }

  /** Weather type being drawn (stays until a fade-out completes). */
  get weather() {
    return this._shown;
  }

  get grip() {
    const base = WEATHER_GRIP[this._shown] ?? 1;
    return 1 - (1 - base) * this.intensity;
  }
  get visibility() {
    const base = WEATHER_VISIBILITY[this._shown] ?? 1;
    return 1 - (1 - base) * this.intensity;
  }

  clockString() {
    const h = Math.floor(this.hour);
    const m = Math.floor((this.hour - h) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  /** Force the time (used by tests and the harness). */
  setHour(h) {
    this.seconds = h * 3600;
  }

  update(dt) {
    this.seconds = (this.seconds + dt * (TIME_SPEED[this.settings.get('timeOfDay')] ?? 0)) % 86400;

    // --- weather target from settings
    const mode = this.settings.get('weather');
    if (mode === 'off') this._setTarget('clear');
    else if (mode === 'auto') {
      this._autoTimer -= dt;
      if (this._autoTimer <= 0) {
        this._autoTimer = 90 + Math.random() * 150;
        const r = Math.random();
        this._setTarget(r < 0.5 ? 'clear' : r < 0.72 ? 'drizzle' : r < 0.92 ? 'rain' : 'fog');
      }
    } else this._setTarget(mode);

    // --- fade intensity toward the target (fade out first when the type changes)
    const goal = this.weatherType === 'clear' ? 0 : 1;
    if (this._shown !== this.weatherType && this.intensity > 0.01) {
      this.intensity = Math.max(0, this.intensity - dt * 0.35);
    } else {
      this._shown = this.weatherType;
      this.intensity += clamp(goal - this.intensity, -dt * 0.2, dt * 0.2);
    }
    if (this._shown === 'clear' && this.intensity <= 0.01) this.intensity = 0;
  }

  _setTarget(type) {
    this.weatherType = type;
  }
}
