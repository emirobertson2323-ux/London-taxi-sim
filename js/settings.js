/**
 * settings.js - player settings, persisted in localStorage.
 *
 * Usage:
 *   const settings = new Settings();
 *   settings.get('units');            // -> 'auto'
 *   settings.set('weather', 'rain');  // saved + listeners notified
 *   settings.onChange((key, value) => { ... });
 *
 * Works without localStorage too (private mode / Node tests): values then
 * simply live in memory for the session.
 */

export const STORAGE_KEY = 'londonTaxiSim.settings.v1';

/** Default values. Every key here gets a control in the Settings panel. */
export const DEFAULT_SETTINGS = {
  voiceEngine: 'elevenlabs', // 'elevenlabs' | 'browser'   (ElevenLabs needs a key in config.js)
  gpsLang: 'en-GB',          // 'en-GB' | 'en-US' | 'pt-BR'
  gpsVoiceOn: true,
  passengerVoiceOn: true,
  voiceReply: false,         // use the microphone to answer passengers
  volMaster: 0.8,
  volSfx: 0.7,
  volGps: 1.0,
  volPassenger: 1.0,
  units: 'auto',             // 'auto' (by country) | 'mph' | 'kmh'
  timeOfDay: 'fast',         // 'frozen' | 'real' | 'fast' | 'vfast'
  weather: 'auto',           // 'off' | 'auto' | 'drizzle' | 'rain' | 'fog'
  traffic: 'medium',         // 'off' | 'low' | 'medium' | 'high'
  quality: 'medium',         // 'low' | 'medium' | 'high'
  corneringAssist: true,     // auto-brake for corners (turn off for full manual)
};

/** Allowed values for the option-style settings (used by the UI and for validation). */
export const SETTING_CHOICES = {
  voiceEngine: ['elevenlabs', 'browser'],
  gpsLang: ['en-GB', 'en-US', 'pt-BR'],
  units: ['auto', 'mph', 'kmh'],
  timeOfDay: ['frozen', 'real', 'fast', 'vfast'],
  weather: ['off', 'auto', 'drizzle', 'rain', 'fog'],
  traffic: ['off', 'low', 'medium', 'high'],
  quality: ['low', 'medium', 'high'],
};

/** Game-seconds that pass per real second for each time-of-day option. */
export const TIME_SPEED = { frozen: 0, real: 1, fast: 60, vfast: 240 };

export class Settings {
  /**
   * @param {object} [overrides] first-run defaults (e.g. DEFAULT_LANGUAGE from config.js)
   * @param {Storage|null} [storage] defaults to window.localStorage when available
   */
  constructor(overrides = {}, storage = undefined) {
    this.storage = storage !== undefined ? storage : safeLocalStorage();
    this.values = { ...DEFAULT_SETTINGS, ...overrides };
    this.listeners = [];
    this._load();
  }

  _load() {
    if (!this.storage) return;
    try {
      const saved = JSON.parse(this.storage.getItem(STORAGE_KEY) || '{}');
      for (const k of Object.keys(DEFAULT_SETTINGS)) {
        if (k in saved && this._valid(k, saved[k])) this.values[k] = saved[k];
      }
    } catch (e) {
      /* corrupt JSON -> ignore and use defaults */
    }
  }

  _valid(key, value) {
    const choices = SETTING_CHOICES[key];
    if (choices) return choices.includes(value);
    return typeof value === typeof DEFAULT_SETTINGS[key];
  }

  _save() {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify(this.values));
    } catch (e) {
      /* quota / private mode: ignore */
    }
  }

  get(key) {
    return this.values[key];
  }

  set(key, value) {
    if (!(key in DEFAULT_SETTINGS) || !this._valid(key, value)) return false;
    if (this.values[key] === value) return true;
    this.values[key] = value;
    this._save();
    this.listeners.forEach((fn) => fn(key, value));
    return true;
  }

  onChange(fn) {
    this.listeners.push(fn);
  }

  /** Restore every setting to its default value. */
  reset(overrides = {}) {
    Object.assign(this.values, DEFAULT_SETTINGS, overrides);
    this._save();
    this.listeners.forEach((fn) => Object.keys(DEFAULT_SETTINGS).forEach((k) => fn(k, this.values[k])));
  }
}

function safeLocalStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (e) {
    return null;
  }
}
