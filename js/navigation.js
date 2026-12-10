/**
 * navigation.js - turn-by-turn guidance on top of a Route.
 *
 * Builds a list of "events" (maneuvers + arrival) from the route's steps, then,
 * as the car progresses, announces each one at three distances (far / near / now)
 * using OUR phrase tables (phrases.js) in the currently selected language.
 *
 * Changing language mid-ride (`setLanguage`) immediately re-announces the next
 * instruction in the new language. The speech back-end is injected (`speak`),
 * so this module has no browser dependencies and is unit-tested in Node.
 */
import { announcement, bannerText, maneuverIcon, tableFor, formatDistance, NAV_LANGS } from './phrases.js';

/** Maneuvers that are not worth speaking about. */
const SILENT = new Set(['', 'straight', 'depart', 'name-change']);

export class Navigator {
  /**
   * @param {object} deps
   * @param {(text:string, opts:{interrupt?:boolean, lang:string})=>void} deps.speak
   * @param {string} [deps.lang]
   */
  constructor({ speak, lang = 'en-GB' }) {
    this.speak = speak;
    this.lang = lang;
    this.route = null;
    this.kind = 'dropoff';
    this.destName = '';
    this.events = [];
    this.announced = [];
    this.current = 0;
    this.lastS = 0;
    this.lastSpeed = 0;
    this.enabled = true;
  }

  /**
   * @param {import('./route.js').Route} route
   * @param {{kind:'pickup'|'dropoff', destinationName:string, silentStart?:boolean}} opts
   */
  setRoute(route, { kind = 'dropoff', destinationName = '', silentStart = false } = {}) {
    this.route = route;
    this.kind = kind;
    this.destName = destinationName;
    this.events = [];
    for (const st of route.steps) {
      if (st.index === 0 || SILENT.has(st.maneuver)) continue;
      this.events.push({
        dist: st.startDist,
        maneuver: st.maneuver,
        street: st.street,
        exit: st.roundaboutExit,
        stepIndex: st.index,
      });
    }
    this.events.push({ dist: route.length, maneuver: 'arrive', street: '', exit: null, stepIndex: -1 });
    this.announced = this.events.map(() => 0);
    this.current = 0;
    this.lastS = 0;
    if (!silentStart && this.enabled) {
      this.speak(tableFor(this.lang).start(destinationName), { interrupt: true, lang: this.lang });
    }
  }

  clear() {
    this.route = null;
    this.events = [];
  }

  /** Distances (m) at which far / near / now announcements trigger, scaled by speed. */
  levels(speed = this.lastSpeed) {
    return [Math.max(350, speed * 20), Math.max(130, speed * 8), Math.max(32, speed * 2.6)];
  }

  /**
   * Call every frame.
   * @param {number} s progress along the route (m)
   * @param {number} speed m/s
   * @returns {null|{maneuver,street,distance,icon,text,eventIndex}} next maneuver for the HUD
   */
  update(s, speed) {
    if (!this.route) return null;
    this.lastS = s;
    this.lastSpeed = speed;
    while (this.current < this.events.length - 1 && this.events[this.current].dist - s < -6) this.current++;
    const ev = this.events[this.current];
    const dist = Math.max(0, ev.dist - s);

    const lv = this.levels(speed);
    const isArrival = ev.maneuver === 'arrive';
    // number of thresholds already crossed: 0..3 (arrival skips the "far" call to keep it short)
    let level = 0;
    if (dist <= lv[0]) level = 1;
    if (dist <= lv[1]) level = 2;
    if (dist <= (isArrival ? Math.min(lv[2], 20) : lv[2])) level = 3;
    if (level > this.announced[this.current]) {
      this.announced[this.current] = level;
      if (this.enabled) {
        this._say(ev, level === 1 ? 'far' : level === 2 ? 'near' : 'now', dist, false);
      }
    }
    return this.next(s);
  }

  /** Info about the upcoming maneuver for the HUD banner. */
  next(s = this.lastS) {
    if (!this.route) return null;
    const ev = this.events[this.current];
    const distance = Math.max(0, ev.dist - s);
    return {
      maneuver: ev.maneuver,
      street: ev.street,
      distance,
      distanceText: formatDistance(this.lang, distance),
      icon: maneuverIcon(ev.maneuver),
      text: bannerText(this.lang, ev.maneuver, { street: ev.street, exit: ev.exit }),
      eventIndex: this.current,
    };
  }

  _say(ev, level, dist, interrupt) {
    const text = announcement(this.lang, level, {
      maneuver: ev.maneuver,
      street: ev.street,
      exit: ev.exit,
      distance: dist,
      kind: this.kind,
    });
    this.speak(text, { interrupt, lang: this.lang });
    return text;
  }

  /** Voice on/off for guidance (the banner keeps updating). */
  setEnabled(on) {
    this.enabled = !!on;
  }

  /**
   * Switch the guidance language. If a route is active the next instruction is
   * announced again immediately, in the new language, interrupting any speech.
   * @returns {string|null} the text that was spoken
   */
  setLanguage(lang) {
    if (!NAV_LANGS[lang]) return null;
    this.lang = lang;
    if (!this.route || !this.enabled) return null;
    const ev = this.events[this.current];
    const dist = Math.max(0, ev.dist - this.lastS);
    const t = tableFor(lang);
    const level = dist < 40 ? 'now' : 'near';
    const text = `${t.langSet(NAV_LANGS[lang].name)} ${this._textFor(ev, level, dist)}`;
    this.announced[this.current] = Math.max(this.announced[this.current], level === 'now' ? 3 : 2);
    this.speak(text, { interrupt: true, lang });
    return text;
  }

  _textFor(ev, level, dist) {
    return announcement(this.lang, level, {
      maneuver: ev.maneuver,
      street: ev.street,
      exit: ev.exit,
      distance: dist,
      kind: this.kind,
    });
  }
}
