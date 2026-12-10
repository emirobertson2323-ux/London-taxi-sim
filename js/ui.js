/**
 * ui.js - all DOM work: menus, settings panel, HUD, ride request card,
 * dialogue panel, toasts and error screens. The game logic never touches the
 * DOM directly; it calls these methods and listens for UI events:
 *
 *   ui.on('start' | 'resume' | 'quit' | 'accept' | 'decline' | 'reply' | 'lang' |
 *         'toggleEngine' | 'toggleMute' | 'fast' | 'pause' | 'mic' | 'retry' | 'dismiss', handler)
 */
import { NAV_LANGS } from './phrases.js';
import { SETTING_CHOICES } from './settings.js';
import { REPLIES, REPLY_STYLES, langFamily } from './dialogue.js';
import { drawAvatar } from './avatar.js';
import { START_CITIES } from './locations.js';

const $ = (id) => document.getElementById(id);

/** Controls shown in the Settings > Keys table (and mirrored in the README). */
export const KEY_HELP = [
  ['W / ↑', 'Accelerate'],
  ['S / ↓', 'Brake'],
  ['Space', 'Handbrake'],
  ['H', 'Horn'],
  ['Y / N', 'Accept / decline a ride request'],
  ['1 – 4', 'Reply to the passenger'],
  ['R', 'Voice reply (microphone), if enabled'],
  ['L', 'Cycle GPS language'],
  ['V', 'Switch voice engine'],
  ['M', 'Mute / unmute GPS voice'],
  ['F', 'Autopilot fast-travel (long trips)'],
  ['+ / −', 'Zoom the map'],
  ['P / Esc', 'Pause menu'],
];

const SETTING_ROWS = [
  { section: 'Voice' },
  { key: 'voiceEngine', label: 'Voice engine', options: { elevenlabs: 'ElevenLabs (cloud)', browser: 'Browser (built-in)' }, note: true },
  { key: 'gpsLang', label: 'GPS language', options: Object.fromEntries(Object.entries(NAV_LANGS).map(([k, v]) => [k, `${v.flag} ${v.label}`])) },
  { key: 'gpsVoiceOn', label: 'GPS voice', type: 'toggle' },
  { key: 'passengerVoiceOn', label: 'Passenger voice', type: 'toggle' },
  { key: 'voiceReply', label: 'Voice replies (microphone)', type: 'toggle' },
  { section: 'Audio' },
  { key: 'volMaster', label: 'Master volume', type: 'range' },
  { key: 'volSfx', label: 'Sound effects', type: 'range' },
  { key: 'volGps', label: 'GPS voice volume', type: 'range' },
  { key: 'volPassenger', label: 'Passenger voice volume', type: 'range' },
  { section: 'Driving' },
  { key: 'units', label: 'Units', options: { auto: 'Automatic (by country)', mph: 'mph / miles', kmh: 'km/h / km' } },
  { key: 'corneringAssist', label: 'Cornering assist (auto-brake)', type: 'toggle' },
  { section: 'World' },
  { key: 'timeOfDay', label: 'Time-of-day speed', options: { frozen: 'Frozen', real: 'Real time', fast: 'Fast (1 hour/min)', vfast: 'Very fast (4 hours/min)' } },
  { key: 'weather', label: 'Weather', options: { off: 'Off', auto: 'Auto', drizzle: 'Drizzle', rain: 'Rain', fog: 'Fog' } },
  { key: 'traffic', label: 'Traffic density', options: { off: 'Off', low: 'Low', medium: 'Medium', high: 'High' } },
  { key: 'quality', label: 'Graphics quality', options: { low: 'Low', medium: 'Medium', high: 'High' } },
];

export class UI {
  /** @param {import('./settings.js').Settings} settings */
  constructor(settings) {
    this.settings = settings;
    this.handlers = {};
    this.returnTo = 'main';
    this.cache = new Map();
    this.offerShown = false;
    this._buildSettings();
    this._buildMenus();
    this._buildHud();
    settings.onChange((k) => this._syncSetting(k));
  }

  on(evt, fn) {
    (this.handlers[evt] ||= []).push(fn);
  }
  emit(evt, ...args) {
    (this.handlers[evt] || []).forEach((fn) => fn(...args));
  }

  // ------------------------------------------------------------- screens

  showScreen(name) {
    for (const el of document.querySelectorAll('.screen')) el.hidden = el.id !== `screen-${name}` && el.id !== name;
    this.current = name;
  }
  hideScreens() {
    for (const el of document.querySelectorAll('.screen')) el.hidden = true;
    this.current = null;
  }
  setLoading(text) {
    $('loading').hidden = !text;
    if (text) $('loading-text').textContent = text;
  }

  /**
   * Full-screen error (missing/invalid key, API not enabled, ...).
   * @param {{title:string, message:string, steps?:string[], retryLabel?:string, dismissable?:boolean}} e
   */
  showError({ title, message, steps = [], retryLabel = 'Reload', dismissable = false }) {
    $('error-title').textContent = title;
    $('error-message').textContent = message;
    $('error-steps').innerHTML = steps.map((s) => `<li>${s}</li>`).join('');
    $('error-retry').textContent = retryLabel;
    $('error-dismiss').hidden = !dismissable;
    this.setLoading(null);
    for (const el of document.querySelectorAll('.screen')) el.hidden = el.id !== 'screen-error';
    this.current = 'error';
  }

  setMenuReady(ready, note = '') {
    $('menu-start').disabled = !ready;
    $('menu-note').textContent = note;
  }

  get startCity() {
    return $('start-city').value;
  }

  _buildMenus() {
    const sel = $('start-city');
    sel.innerHTML = START_CITIES.map((c) => `<option value="${c.id}">${c.name}</option>`).join('');
    $('menu-start').onclick = () => this.emit('start');
    $('menu-settings').onclick = () => { this.returnTo = 'main'; this.showScreen('settings'); };
    $('menu-howto').onclick = () => { this.returnTo = 'main'; this.showScreen('howto'); };
    $('menu-credits').onclick = () => this.showScreen('credits');
    $('credits-close').onclick = () => this.showScreen('main');
    $('pause-resume').onclick = () => this.emit('resume');
    $('pause-settings').onclick = () => { this.returnTo = 'pause'; this.showScreen('settings'); };
    $('pause-howto').onclick = () => { this.returnTo = 'pause'; this.showScreen('howto'); };
    $('pause-quit').onclick = () => this.emit('quit');
    $('settings-close').onclick = () => this.showScreen(this.returnTo);
    $('howto-close').onclick = () => this.showScreen(this.returnTo);
    $('settings-reset').onclick = () => this.emit('resetSettings');
    $('error-retry').onclick = () => this.emit('retry');
    $('error-dismiss').onclick = () => this.emit('dismiss');
    $('keys-table').innerHTML = KEY_HELP.map(([k, d]) => `<tr><td><kbd>${k}</kbd></td><td>${d}</td></tr>`).join('');
  }

  // ------------------------------------------------------------ settings

  _buildSettings() {
    const body = $('settings-body');
    body.innerHTML = '';
    this.controls = {};
    for (const row of SETTING_ROWS) {
      if (row.section) {
        const h = document.createElement('div');
        h.className = 'sec';
        h.textContent = row.section;
        body.appendChild(h);
        continue;
      }
      const label = document.createElement('label');
      label.className = 'field';
      const name = document.createElement('div');
      name.innerHTML = `<div>${row.label}</div>${row.note ? '<span class="note" id="note-' + row.key + '"></span>' : ''}`;
      let input;
      if (row.options) {
        input = document.createElement('select');
        const allowed = SETTING_CHOICES[row.key] || Object.keys(row.options);
        for (const v of allowed) {
          const o = document.createElement('option');
          o.value = v;
          o.textContent = row.options[v] || v;
          input.appendChild(o);
        }
        input.onchange = () => this.settings.set(row.key, input.value);
      } else if (row.type === 'range') {
        input = document.createElement('input');
        input.type = 'range';
        input.min = 0;
        input.max = 1;
        input.step = 0.05;
        input.oninput = () => this.settings.set(row.key, Number(input.value));
      } else {
        input = document.createElement('input');
        input.type = 'checkbox';
        input.onchange = () => this.settings.set(row.key, input.checked);
      }
      label.append(name, input);
      body.appendChild(label);
      this.controls[row.key] = input;
      this._syncSetting(row.key);
    }
  }

  _syncSetting(key) {
    const c = this.controls && this.controls[key];
    if (!c) return;
    const v = this.settings.get(key);
    if (c.type === 'checkbox') c.checked = !!v;
    else c.value = String(v);
    if (key === 'gpsLang') {
      document.querySelectorAll('.lang-btn').forEach((b) => b.classList.toggle('active', b.dataset.lang === v));
      this._buildReplies(langFamily(v));
    }
  }

  /** Text under "Voice engine" (e.g. whether an ElevenLabs key was found). */
  setVoiceNote(text) {
    const el = $('note-voiceEngine');
    if (el) el.textContent = text;
  }

  // ----------------------------------------------------------------- HUD

  _buildHud() {
    document.querySelectorAll('.lang-btn').forEach((b) => {
      b.onclick = () => this.emit('lang', b.dataset.lang);
    });
    $('btn-engine').onclick = () => this.emit('toggleEngine');
    $('btn-mute').onclick = () => this.emit('toggleMute');
    $('btn-pause').onclick = () => this.emit('pause');
    $('btn-fast').onclick = () => this.emit('fast');
    $('btn-accept').onclick = () => this.emit('accept');
    $('btn-decline').onclick = () => this.emit('decline');
    $('btn-mic').onclick = () => this.emit('mic');
    $('dlg-min').onclick = () => $('dialogue').classList.toggle('min');
    this._syncSetting('gpsLang');
  }

  showHud(on) {
    $('hud').hidden = !on;
  }

  _set(id, text) {
    if (this.cache.get(id) === text) return;
    this.cache.set(id, text);
    $(id).textContent = text;
  }

  /** Update every HUD element (values are cached so unchanged text is not re-written). */
  updateHud(d) {
    this._set('status-text', d.status);
    this._set('where-text', d.where || '');
    this._set('clock', d.clock);
    this._set('weather-icon', d.weatherIcon);
    this._set('stat-earnings', d.earnings);
    this._set('stat-rating', d.rating);
    this._set('stat-accept', d.accept);
    this._set('stat-trips', String(d.trips));
    this._set('speed-num', String(d.speed));
    this._set('speed-unit', d.unit);
    $('throttle-bar').style.width = `${Math.round(d.throttle * 100)}%`;
    const sign = $('limit-sign');
    this._set('limit-sign', String(d.limit));
    sign.classList.toggle('over', !!d.over);

    $('meter').hidden = !d.meter.show;
    if (d.meter.show) {
      this._set('meter-fare', d.meter.fare);
      this._set('meter-dist', d.meter.dist);
      this._set('meter-time', d.meter.time);
      this._set('meter-dest', d.meter.dest);
      const sg = $('meter-surge');
      sg.hidden = !d.meter.surge;
      if (d.meter.surge) this._set('meter-surge', d.meter.surge);
    }
    const fast = $('btn-fast');
    fast.hidden = !d.fast.show;
    if (d.fast.show) this._set('btn-fast', d.fast.label);

    const li = $('light-indicator');
    li.hidden = !d.light;
    if (d.light) {
      li.dataset.state = d.light.state;
      this._set('light-dist', d.light.text);
    }
    const nav = $('nav-banner');
    nav.hidden = !d.nav;
    if (d.nav) {
      this._set('nav-icon', d.nav.icon);
      this._set('nav-text', d.nav.text);
      this._set('nav-dist', d.nav.sub);
    }
    this._set('btn-engine', d.engineLabel);
    this._set('btn-mute', d.muteLabel);
  }

  /** Short red banner for rule violations. */
  ruleBanner(text) {
    const b = $('rule-banner');
    b.textContent = text;
    b.hidden = false;
    clearTimeout(this._ruleT);
    this._ruleT = setTimeout(() => (b.hidden = true), 3200);
  }

  toast(text, kind = '') {
    const box = $('toasts');
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = text;
    box.appendChild(el);
    while (box.children.length > 4) box.removeChild(box.firstChild);
    setTimeout(() => el.remove(), kind === 'bad' || kind === 'warn' ? 6500 : 4500);
  }

  // ---------------------------------------------------------- ride offer

  /**
   * @param {object} req ride request (fares.js makeRideRequest)
   * @param {{dist:(m:number)=>string, time:(s:number)=>string, money:(n:number)=>string, away:string}} f formatters
   */
  showOffer(req, f) {
    this.offerShown = true;
    $('offer-card').hidden = false;
    drawAvatar($('offer-avatar'), req.passenger);
    $('offer-name').textContent = req.passenger.name;
    $('offer-rating').textContent = `★ ${(4.2 + ((req.id * 37) % 80) / 100).toFixed(2)}`;
    $('offer-pickup').textContent = req.pickup.name;
    $('offer-dest').textContent = `${req.destination.name} · ${req.destination.city}`;
    const tags = [];
    if (req.surge > 1) tags.push(`<span class="tag surge">Surge ×${req.surge.toFixed(1)}</span>`);
    if (req.estimate.international) tags.push('<span class="tag intl">International</span>');
    if (req.category === 'long') tags.push('<span class="tag">Long haul</span>');
    if (req.category === 'regional') tags.push('<span class="tag">Regional</span>');
    $('offer-tags').innerHTML = tags.join('');
    $('offer-away').textContent = f.away;
    this.updateOffer(req, f);
  }

  updateOffer(req, f) {
    const e = req.estimate;
    $('offer-fare').textContent = f.money(e.fare);
    $('offer-exact').textContent = e.exact ? 'route confirmed' : 'estimate';
    $('offer-dist').textContent = `🛣 ${f.dist(e.distanceM)}`;
    $('offer-eta').textContent = `⏱ ${f.time(e.durationS)}${e.exact ? '' : ' (est.)'}`;
  }

  setOfferTimer(left, total) {
    $('offer-timer').textContent = `${Math.max(0, Math.ceil(left))}s`;
    $('offer-timerbar-fill').style.width = `${Math.max(0, (left / total) * 100)}%`;
  }

  hideOffer() {
    this.offerShown = false;
    $('offer-card').hidden = true;
  }

  // ------------------------------------------------------------ dialogue

  _buildReplies(fam) {
    const box = $('dlg-replies');
    box.innerHTML = '';
    REPLY_STYLES.forEach((style, i) => {
      const b = document.createElement('button');
      b.className = 'btn small';
      b.innerHTML = `${REPLIES[fam][style].label}<kbd>${i + 1}</kbd>`;
      b.onclick = () => this.emit('reply', style);
      box.appendChild(b);
    });
  }

  showDialogue(passenger) {
    $('dialogue').hidden = false;
    $('dialogue').classList.remove('min');
    $('dlg-name').textContent = passenger.name;
    $('dlg-log').innerHTML = '';
    this.setMood(passenger);
  }

  hideDialogue() {
    $('dialogue').hidden = true;
  }

  get dialogueOpen() {
    return !$('dialogue').hidden;
  }

  addChat({ who, text }) {
    const log = $('dlg-log');
    const m = document.createElement('div');
    m.className = `msg ${who}`;
    m.textContent = text;
    log.appendChild(m);
    while (log.children.length > 30) log.removeChild(log.firstChild);
    log.scrollTop = log.scrollHeight;
  }

  setMood(passenger) {
    const m = passenger.mood;
    const bar = $('dlg-mood');
    bar.style.width = `${m}%`;
    bar.style.background = m >= 66 ? '#2ee05a' : m >= 40 ? '#ffb400' : '#ff4d4d';
    drawAvatar($('dlg-avatar'), passenger, m);
  }

  setPrompt(on) {
    $('dlg-prompt').hidden = !on;
  }

  setMicAvailable(show, status = '') {
    $('btn-mic').hidden = !show;
    $('mic-status').textContent = status;
  }

  // ------------------------------------------------------------- summary

  /**
   * @param {{title:string, stars:number, lines:[string,string][]}} s
   */
  showSummary(s, ms = 6000) {
    const el = $('summary');
    const full = Math.round(s.stars);
    el.innerHTML = `<h3>${s.title}</h3><div class="stars">${'★'.repeat(full)}${'☆'.repeat(5 - full)}</div>` +
      `<div class="lines">${s.lines.map(([a, b]) => `<span>${a}</span><b>${b}</b>`).join('')}</div>`;
    el.hidden = false;
    clearTimeout(this._sumT);
    this._sumT = setTimeout(() => (el.hidden = true), ms);
  }
  hideSummary() {
    $('summary').hidden = true;
  }
}
