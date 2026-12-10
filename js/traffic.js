/**
 * traffic.js - AI cars, pedestrians, zebra crossings and the traffic-rules referee.
 *
 * Everything lives in "route space": a vehicle is a distance `s` along the SAME
 * Directions polyline the player is driving, plus a direction (+1 same way as the
 * player, -1 oncoming). Lateral lane offsets are applied at draw time, so the
 * simulation is 1-D and cheap, yet traffic follows real streets.
 *
 * AI rules: keep a safe following distance, stop at red lights and for people on
 * zebra crossings, slow for corners, respect the road's speed limit.
 */
import { clamp } from './util.js';
import { lightState } from './route.js';

export const TRAFFIC_COUNTS = { off: 0, low: 4, medium: 8, high: 14 };
export const QUALITY_CAP = { low: 0.5, medium: 1, high: 1.4 };
export const WALKER_COUNTS = { low: 2, medium: 5, high: 9 };
const CAR_COLOURS = ['#c0392b', '#2980b9', '#27ae60', '#f1c40f', '#ecf0f1', '#7f8c8d', '#8e44ad', '#e67e22', '#2c3e50', '#16a085'];
const CAR_LEN = 4.4;
const BRAKE = 3.5; // comfortable AI braking, m/s^2

export class Traffic {
  /** @param {{density:string, quality:string}} opts */
  constructor(opts = {}) {
    this.density = opts.density || 'medium';
    this.quality = opts.quality || 'medium';
    this.route = null;
    this.cars = [];
    this.walkers = [];
    this.crossings = new Map(); // id -> {phase, t, p, dirSign, shirt}
    this._id = 0;
    this._playerCooldown = 0;
  }

  get maxCars() {
    return Math.round((TRAFFIC_COUNTS[this.density] ?? 0) * (QUALITY_CAP[this.quality] ?? 1));
  }
  get maxWalkers() {
    return this.density === 'off' ? 0 : Math.round((WALKER_COUNTS[this.quality] ?? 5));
  }

  setRoute(route) {
    this.route = route;
    this.cars = [];
    this.walkers = [];
    this.crossings.clear();
    if (route) {
      for (const z of route.crossings) {
        this.crossings.set(z.id, { phase: 'idle', t: 2 + z.idleSeed * 16, p: 0, dirSign: z.idleSeed > 0.5 ? 1 : -1, shirt: CAR_COLOURS[Math.floor(z.idleSeed * 9.99)] });
      }
    }
  }

  clear() {
    this.setRoute(null);
  }

  /** True while someone is on (or about to step onto) the zebra crossing. */
  crossingBusy(id) {
    const c = this.crossings.get(id);
    return !!c && (c.phase === 'wait' || c.phase === 'cross');
  }

  // ------------------------------------------------------------- update

  /**
   * @param {number} dt
   * @param {{s:number, speed:number}} player
   * @param {number} t game time (s) for light phases
   * @returns {{type:string, rel?:number}[]} collision events with the player
   */
  update(dt, player, t) {
    const route = this.route;
    const events = [];
    if (!route) return events;
    this._playerCooldown = Math.max(0, this._playerCooldown - dt);

    this._updateCrossings(dt, player);
    this._spawnCars(player);
    for (const c of this.cars) this._driveCar(c, dt, player, t);

    // player <-> car collisions (same lane, player behind)
    for (const c of this.cars) {
      if (c.dir !== 1 || this._playerCooldown > 0) continue;
      const gap = c.s - player.s - CAR_LEN;
      if (gap < 0 && gap > -CAR_LEN * 1.5) {
        const rel = player.speed - c.v;
        if (rel > 0.4) {
          events.push({ type: rel > 3 ? 'collision' : 'bump', rel, car: c });
          this._playerCooldown = 3;
          c.v = Math.max(c.v, player.speed * 0.6);
        }
      }
    }

    // cull
    this.cars = this.cars.filter((c) => {
      const rel = c.s - player.s;
      const far = c.dir === 1 ? rel > 460 || rel < -280 : rel < -240 || rel > 460;
      return !far && c.s > 3 && c.s < route.length - 3;
    });
    this._updateWalkers(dt, player);
    return events;
  }

  _updateCrossings(dt, player) {
    for (const z of this.route.crossings) {
      const c = this.crossings.get(z.id);
      if (!c || Math.abs(z.dist - player.s) > 380) continue;
      c.t -= dt;
      if (c.phase === 'idle' && c.t <= 0) {
        const carComing = z.dist - player.s < 45 && z.dist - player.s > -5 && player.speed > 3;
        if (!carComing) {
          c.phase = 'wait';
          c.t = 3;
          c.p = 0;
          c.dirSign = -c.dirSign;
        } else c.t = 1;
      } else if (c.phase === 'wait' && c.t <= 0) {
        c.phase = 'cross';
        c.p = 0;
      } else if (c.phase === 'cross') {
        c.p += dt / 6.5;
        if (c.p >= 1) {
          c.phase = 'idle';
          c.t = 8 + Math.random() * 14;
        }
      }
    }
  }

  _spawnCars(player) {
    const route = this.route;
    if (this.cars.length >= this.maxCars || route.length < 120 || Math.random() > 0.08) return;
    const r = Math.random();
    let dir;
    let off;
    if (r < 0.5) { dir = 1; off = 90 + Math.random() * 180; }
    else if (r < 0.88) { dir = -1; off = 120 + Math.random() * 200; }
    else { dir = 1; off = -(70 + Math.random() * 90); }
    const s = player.s + off;
    if (s < 25 || s > route.length - 25) return;
    if (this.cars.some((c) => c.dir === dir && Math.abs(c.s - s) < 18)) return;
    const limit = route.limitAt(s);
    const factor = 0.8 + Math.random() * 0.25;
    this.cars.push({
      id: ++this._id,
      s,
      dir,
      v: limit * factor * 0.8,
      v0f: factor,
      color: CAR_COLOURS[Math.floor(Math.random() * CAR_COLOURS.length)],
      braking: false,
    });
  }

  _driveCar(c, dt, player, t) {
    const route = this.route;
    const limit = route.limitAt(c.s);
    let v0 = limit * c.v0f;
    let gap = Infinity;
    let vLead = 0;
    const consider = (g, v) => {
      if (g < gap) { gap = g; vLead = v; }
    };

    if (c.dir === 1) {
      for (const o of this.cars) if (o !== c && o.dir === 1 && o.s > c.s) consider(o.s - c.s - CAR_LEN, o.v);
      if (player.s > c.s) consider(player.s - c.s - CAR_LEN, player.speed);
      // lights
      for (const l of route.lights) {
        if (l.dist < c.s + 1) continue;
        if (l.dist - c.s > 120) break;
        const st = lightState(l, t);
        const ahead = l.dist - c.s - CAR_LEN * 0.5;
        const canStopForAmber = ahead > (c.v * c.v) / (2 * 4);
        if (st === 'red' || (st === 'amber' && canStopForAmber)) consider(ahead - 0.5, 0);
        break; // only the nearest light matters
      }
      // zebra crossings
      for (const z of route.crossings) {
        if (z.dist < c.s) continue;
        if (z.dist - c.s > 90) break;
        if (this.crossingBusy(z.id)) consider(z.dist - 3.5 - c.s - CAR_LEN * 0.5, 0);
        break;
      }
      v0 = Math.min(v0, this._cornerCapAhead(c.s, 1));
    } else {
      for (const o of this.cars) if (o !== c && o.dir === -1 && o.s < c.s) consider(c.s - o.s - CAR_LEN, o.v);
      for (const z of route.crossings) {
        if (z.dist > c.s) continue;
        if (c.s - z.dist > 90) continue;
        if (this.crossingBusy(z.id)) consider(c.s - z.dist - 3.5 - CAR_LEN * 0.5, 0);
      }
      v0 = Math.min(v0, this._cornerCapAhead(c.s, -1));
    }
    const safeGap = Math.max(0, gap - 2.5);
    const target = Math.min(v0, Math.sqrt(vLead * vLead + 2 * BRAKE * safeGap));
    const dv = clamp(target - c.v, -7 * dt, 2.2 * dt);
    c.braking = dv < -0.02;
    c.v = Math.max(0, c.v + dv);
    c.s += c.dir * c.v * dt;
  }

  /** Highest speed allowed for the next corner within 90 m in direction dir. */
  _cornerCapAhead(s, dir) {
    const corners = this.route.corners;
    let cap = Infinity;
    const i0 = this.route.firstCornerIndex(dir === 1 ? s : s - 90);
    for (let i = i0; i < corners.length; i++) {
      const c = corners[i];
      const d = (c.dist - s) * dir;
      if (dir === 1 && d > 90) break;
      if (dir === -1 && c.dist > s) break;
      if (d < 0 || d > 90) continue;
      cap = Math.min(cap, Math.sqrt(c.safe * c.safe * 1.2 + 2 * BRAKE * d));
    }
    return cap;
  }

  _updateWalkers(dt, player) {
    const route = this.route;
    if (route.length > 120 && this.walkers.length < this.maxWalkers && Math.random() < 0.05) {
      const s = player.s + (Math.random() - 0.5) * 300;
      if (s > 10 && s < route.length - 10 && route.limitAt(s) < 14) {
        this.walkers.push({
          id: ++this._id,
          s,
          lat: (Math.random() < 0.5 ? -1 : 1) * (6 + Math.random() * 2),
          dir: Math.random() < 0.5 ? 1 : -1,
          shirt: CAR_COLOURS[Math.floor(Math.random() * CAR_COLOURS.length)],
        });
      }
    }
    for (const w of this.walkers) w.s += w.dir * 1.3 * dt;
    this.walkers = this.walkers.filter((w) => Math.abs(w.s - player.s) < 230 && w.s > 0 && w.s < route.length);
  }
}

// ------------------------------------------------------------------ rules

/** Watches the player's driving and reports rule breaks. */
export class RulesMonitor {
  constructor() {
    this.reset();
  }

  reset() {
    this.overTime = 0;
    this.speedCooldown = 0;
    this.lastS = 0;
    this.zebraCooldown = 0;
  }

  /**
   * @param {number} dt
   * @param {{s:number, speed:number, limit:number}} p
   * @param {number} t game time for traffic lights
   * @param {import('./route.js').Route} route
   * @param {Traffic} traffic
   * @returns {{type:string, level?:number}[]}
   */
  update(dt, p, t, route, traffic) {
    const events = [];
    const prev = this.lastS;
    this.lastS = p.s;
    this.speedCooldown = Math.max(0, this.speedCooldown - dt);
    this.zebraCooldown = Math.max(0, this.zebraCooldown - dt);

    // speeding: limit + 10% + 5 mph-ish tolerance
    const threshold = p.limit + Math.max(2.2, p.limit * 0.1);
    if (p.speed > threshold) this.overTime += dt;
    else this.overTime = Math.max(0, this.overTime - dt * 2);
    if (this.overTime >= 2.5 && this.speedCooldown <= 0) {
      const level = p.speed > p.limit * 1.4 ? 2 : p.speed > p.limit * 1.2 ? 1 : 0;
      events.push({ type: 'speeding', level });
      this.speedCooldown = 18;
      this.overTime = 0;
    }

    // red lights: crossing a stop line while red
    if (p.s > prev) {
      for (const l of route.lights) {
        if (l.dist > p.s) break;
        if (l.dist > prev && lightState(l, t) === 'red' && p.speed > 0.3) events.push({ type: 'redlight', light: l });
      }
      // zebra crossings
      for (const z of route.crossings) {
        if (z.dist > p.s + 3) break;
        if (z.dist > prev - 3 && p.speed > 2 && traffic.crossingBusy(z.id) && this.zebraCooldown <= 0) {
          events.push({ type: 'zebra', crossing: z });
          this.zebraCooldown = 8;
        }
      }
    }
    return events;
  }
}

/** Info for the HUD: the next traffic light within 90 m ahead, if any. */
export function upcomingLight(route, s, t, range = 90) {
  const l = route.nextLight(s);
  if (!l || l.dist - s > range) return null;
  return { distance: l.dist - s, state: lightState(l, t), light: l };
}
