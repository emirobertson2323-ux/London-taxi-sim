/**
 * voice.js - speech output for the GPS and the passengers.
 *
 * Two back-ends:
 *   1. ElevenLabs text-to-speech (when ELEVENLABS_API_KEY is set in config.js and the
 *      player has "ElevenLabs" selected). Audio is cached (memory + Cache Storage).
 *   2. The browser's speechSynthesis (Web Speech API) - used when there is no key, when
 *      ElevenLabs errors/rate-limits, or when the device is offline.
 *
 * Two channels share ONE speaker so they never overlap:
 *   - 'gps'        has priority. It interrupts passenger speech (the passenger line is
 *                  put back at the front of its queue and replayed afterwards).
 *   - 'passenger'  lines queue up (max 3) and wait for the GPS to finish.
 *
 * Browser voices load asynchronously (`voiceschanged`), so selection happens at
 * speak-time. If no voice for the requested language exists we fall back to the
 * closest one (same language family, then any) and tell the player once.
 */

const norm = (l) => String(l || '').replace('_', '-').toLowerCase();

/**
 * Choose a browser voice for a language.
 * @param {SpeechSynthesisVoice[]} voices
 * @param {string} lang e.g. 'pt-BR'
 * @param {number} variant 0 = GPS voice; 1+ = passenger voices (different from the GPS one where possible)
 * @returns {{voice: object|null, exact: boolean, family: boolean}}
 */
export function pickBrowserVoice(voices, lang, variant = 0) {
  const want = norm(lang);
  const fam = want.split('-')[0];
  const rank = (v) => (v.localService ? 0 : 1) + (/natural|neural|google/i.test(v.name) ? -0.5 : 0);
  const sort = (arr) => arr.slice().sort((a, b) => rank(a) - rank(b));
  const exact = sort(voices.filter((v) => norm(v.lang) === want));
  const family = sort(voices.filter((v) => norm(v.lang).split('-')[0] === fam && norm(v.lang) !== want));
  const pool = [...exact, ...family];
  if (!pool.length) return { voice: null, exact: false, family: false };
  // variant 0 is the GPS voice; passengers cycle through the *other* voices when there are any
  const voice = variant === 0 || pool.length === 1 ? pool[0] : pool[1 + ((variant - 1) % (pool.length - 1))];
  return { voice, exact: exact.includes(voice), family: !exact.includes(voice) };
}

/** Tiny string hash for cache keys. */
function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

const CACHE_NAME = 'london-taxi-sim-tts-v1';

export class VoiceEngine {
  /**
   * @param {object} o
   * @param {object} o.config  window.TAXI_CONFIG
   * @param {import('./settings.js').Settings} o.settings
   * @param {(msg:string, kind?:string)=>void} [o.onNotice] show a toast
   */
  constructor({ config = {}, settings, onNotice = () => {} }) {
    this.config = config;
    this.settings = settings;
    this.onNotice = onNotice;
    this.synth = typeof speechSynthesis !== 'undefined' ? speechSynthesis : null;
    this.voices = [];
    this.memoryCache = new Map();
    this.gpsPending = null;
    this.paxQueue = [];
    this.current = null;
    this._gen = 0;
    this.elevenDisabled = false;
    this.elevenBlockedUntil = 0;
    this._noticed = new Set();
    this.lastError = '';
    this.stats = { eleven: 0, browser: 0, cacheHits: 0 };
  }

  // ----------------------------------------------------------- engine info

  get hasKey() {
    const k = this.config.ELEVENLABS_API_KEY;
    return !!k && !/^YOUR_|^$/.test(k);
  }

  /** Which back-end will be used for the next line. */
  get engine() {
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    const ok = this.hasKey && !this.elevenDisabled && Date.now() >= this.elevenBlockedUntil && online;
    return this.settings.get('voiceEngine') === 'elevenlabs' && ok ? 'elevenlabs' : 'browser';
  }

  /** Wait (briefly) for browser voices; they load asynchronously in Chrome/Safari. */
  async init() {
    if (!this.synth) return;
    this.voices = this.synth.getVoices();
    this.synth.addEventListener?.('voiceschanged', () => {
      this.voices = this.synth.getVoices();
    });
    if (!this.voices.length) {
      await new Promise((res) => {
        const t = setTimeout(res, 1500);
        this.synth.addEventListener?.('voiceschanged', () => {
          clearTimeout(t);
          res();
        }, { once: true });
      });
      this.voices = this.synth.getVoices();
    }
  }

  /** For the settings panel: which browser voice a language resolves to. */
  describeBrowserVoice(lang) {
    const r = pickBrowserVoice(this._voices(), lang, 0);
    return r.voice ? `${r.voice.name} (${r.voice.lang})${r.exact ? '' : ' - closest match'}` : 'default voice (none installed for this language)';
  }

  _voices() {
    if (this.synth && !this.voices.length) this.voices = this.synth.getVoices();
    return this.voices;
  }

  // ------------------------------------------------------------- queueing

  /**
   * Speak a line.
   * @param {string} text
   * @param {{channel?:'gps'|'passenger', lang:string, interrupt?:boolean, passenger?:object}} opts
   */
  say(text, { channel = 'gps', lang = 'en-GB', interrupt = false, passenger = null } = {}) {
    if (!text) return;
    if (channel === 'gps' && !this.settings.get('gpsVoiceOn')) return;
    if (channel === 'passenger' && !this.settings.get('passengerVoiceOn')) return;
    const item = { text, channel, lang, interrupt, passenger, at: Date.now() };
    if (channel === 'gps') {
      this.gpsPending = item;
      // GPS always preempts passenger speech; it only preempts GPS speech when asked to.
      if (this.current && (this.current.item.channel === 'passenger' || interrupt)) this._stopCurrent();
    } else {
      this.paxQueue.push(item);
      if (this.paxQueue.length > 3) this.paxQueue.shift();
    }
    this._pump();
  }

  /** Cancel queued/ongoing speech for one channel (or everything). */
  stop(channel = null) {
    if (!channel || channel === 'gps') this.gpsPending = null;
    if (!channel || channel === 'passenger') this.paxQueue = [];
    if (this.current && (!channel || this.current.item.channel === channel)) {
      this.current.item._requeued = true; // do not replay
      this._stopCurrent();
    }
  }

  pause() {
    this.current?.audio?.pause?.();
    this.synth?.pause?.();
  }
  resume() {
    this.current?.audio?.play?.().catch(() => {});
    this.synth?.resume?.();
  }

  refreshVolume() {
    if (this.current?.audio) this.current.audio.volume = this._volume(this.current.item);
  }

  _volume(item) {
    const ch = item.channel === 'gps' ? this.settings.get('volGps') : this.settings.get('volPassenger');
    return Math.min(1, Math.max(0, this.settings.get('volMaster') * ch));
  }

  _stopCurrent() {
    const cur = this.current;
    if (!cur) return;
    this._gen++; // anything still running for this item is now stale
    cur.stopped = true;
    try { cur.audio?.pause(); } catch (e) { /* ignore */ }
    try { this.synth?.cancel(); } catch (e) { /* ignore */ }
    cur.release?.();
    if (cur.item.channel === 'passenger' && !cur.item._requeued) {
      cur.item._requeued = true; // replay once, after the GPS
      this.paxQueue.unshift(cur.item);
    }
    this.current = null;
  }

  _pump() {
    if (this.current) return;
    let item = null;
    if (this.gpsPending) {
      item = this.gpsPending;
      this.gpsPending = null;
      if (Date.now() - item.at > 8000 && !item.interrupt) item = null; // stale guidance
    }
    if (!item && this.paxQueue.length) item = this.paxQueue.shift();
    if (!item) return;
    const gen = ++this._gen;
    this.current = { item, gen, stopped: false };
    this._run(item, gen).finally(() => {
      if (this.current && this.current.gen === gen) {
        this.current = null;
        this._pump();
      } else if (!this.current) {
        this._pump();
      }
    });
  }

  async _run(item, gen) {
    const stale = () => gen !== this._gen;
    if (this.engine === 'elevenlabs') {
      try {
        const url = await this._tts(item);
        if (stale()) return;
        await this._playUrl(url, item, gen);
        this.stats.eleven++;
        return;
      } catch (e) {
        if (stale()) return;
        this._elevenFailed(e);
      }
    }
    if (stale()) return;
    await this._speakBrowser(item, gen);
    this.stats.browser++;
  }

  // ----------------------------------------------------------- ElevenLabs

  _voiceId(item) {
    const table = item.channel === 'gps' ? this.config.ELEVENLABS_GPS_VOICES : this.config.ELEVENLABS_PASSENGER_VOICES;
    let v = (table && (table[item.lang] || table.default)) || null;
    if (Array.isArray(v)) v = v[(item.passenger?.voiceIndex || 0) % v.length];
    if (typeof v === 'string' && /^YOUR_/.test(v)) return null; // untouched placeholder from config.example.js
    return v;
  }

  async _tts(item) {
    const voiceId = this._voiceId(item);
    if (!voiceId) throw Object.assign(new Error('No ElevenLabs voice ID configured for ' + item.lang), { status: 0, soft: true });
    const model = this.config.ELEVENLABS_MODEL || 'eleven_multilingual_v2';
    const key = `${voiceId}|${model}|${item.text}`;
    if (this.memoryCache.has(key)) {
      this.stats.cacheHits++;
      return this.memoryCache.get(key);
    }
    // persistent cache (saves credits across sessions)
    const cacheUrl = `https://tts-cache.invalid/${hash(key)}`;
    try {
      if (typeof caches !== 'undefined') {
        const store = await caches.open(CACHE_NAME);
        const hit = await store.match(cacheUrl);
        if (hit) {
          const blobUrl = URL.createObjectURL(await hit.blob());
          this.memoryCache.set(key, blobUrl);
          this.stats.cacheHits++;
          return blobUrl;
        }
      }
    } catch (e) { /* cache unavailable: carry on */ }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 9000);
    let res;
    try {
      res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_64`, {
        method: 'POST',
        headers: { 'xi-api-key': this.config.ELEVENLABS_API_KEY, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
        body: JSON.stringify({
          text: item.text,
          model_id: model,
          voice_settings: {
            stability: item.channel === 'gps' ? 0.6 : 0.4,
            similarity_boost: 0.75,
            style: item.channel === 'gps' ? 0 : 0.25,
            use_speaker_boost: true,
          },
        }),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) throw Object.assign(new Error(`ElevenLabs HTTP ${res.status}`), { status: res.status });
    const blob = await res.blob();
    try {
      if (typeof caches !== 'undefined') {
        const store = await caches.open(CACHE_NAME);
        await store.put(cacheUrl, new Response(blob.slice(), { headers: { 'Content-Type': 'audio/mpeg' } }));
      }
    } catch (e) { /* ignore */ }
    const url = URL.createObjectURL(blob);
    this.memoryCache.set(key, url);
    return url;
  }

  _elevenFailed(err) {
    this.lastError = String(err && err.message ? err.message : err);
    const status = err && err.status;
    if (status === 401 || status === 403) {
      this.elevenDisabled = true; // key rejected: stop trying this session
      this._noticeOnce('auth', 'ElevenLabs rejected the API key - using the browser voice instead.', 'warn');
    } else if (err && err.soft) {
      this._noticeOnce('voiceid', this.lastError + ' - using the browser voice.', 'warn');
    } else {
      this.elevenBlockedUntil = Date.now() + (status === 429 ? 90000 : 45000);
      this._noticeOnce('net' + Math.floor(Date.now() / 60000), 'ElevenLabs unavailable (' + this.lastError + ') - using the browser voice for a while.', 'warn');
    }
  }

  _noticeOnce(key, msg, kind) {
    if (this._noticed.has(key)) return;
    this._noticed.add(key);
    this.onNotice(msg, kind);
  }

  /** Play an audio URL; resolves when finished or when stopped. */
  _playUrl(url, item, gen) {
    return new Promise((resolve, reject) => {
      const audio = new Audio(url);
      audio.volume = this._volume(item);
      const cur = this.current;
      if (cur && cur.gen === gen) {
        cur.audio = audio;
        cur.release = () => resolve();
      }
      audio.onended = () => resolve();
      audio.onerror = () => reject(new Error('audio playback failed'));
      audio.play().catch(reject);
    });
  }

  // ------------------------------------------------------ browser speech

  _speakBrowser(item, gen) {
    return new Promise((resolve) => {
      if (!this.synth || typeof SpeechSynthesisUtterance === 'undefined') return resolve();
      const variant = item.channel === 'gps' ? 0 : 1 + (item.passenger?.voiceIndex || 0);
      const pick = pickBrowserVoice(this._voices(), item.lang, variant);
      if (!pick.exact) {
        this._noticeOnce('novoice-' + item.lang, pick.voice
          ? `No ${item.lang} voice installed - using "${pick.voice.name}" (${pick.voice.lang}).`
          : `No ${item.lang} voice installed on this device - using the default voice.`, 'warn');
      }
      const u = new SpeechSynthesisUtterance(item.text);
      u.lang = item.lang;
      if (pick.voice) u.voice = pick.voice;
      // passengers get a different pitch/rate so they never sound like the GPS
      u.pitch = item.channel === 'gps' ? 1 : Math.min(2, Math.max(0.5, item.passenger?.pitch || 1.25));
      u.rate = item.channel === 'gps' ? 1 : 1.05;
      u.volume = this._volume(item);
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(watchdog);
        resolve();
      };
      const watchdog = setTimeout(finish, 3000 + item.text.length * 90); // some engines never fire onend
      u.onend = finish;
      u.onerror = finish;
      if (this.current && this.current.gen === gen) this.current.release = finish;
      try {
        this.synth.cancel();
        this.synth.speak(u);
      } catch (e) {
        finish();
      }
    });
  }
}
