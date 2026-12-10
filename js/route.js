/**
 * route.js - turns raw road geometry (from the Google routing service, already
 * normalised by map.js) into a `Route` the game can drive along.
 *
 * A Route knows:
 *   - the polyline and cumulative distances (so "progress" is just metres, `s`)
 *   - the navigation steps (maneuver, street, road ref, speed limit)
 *   - corners (radius -> safe speed) used by car physics
 *   - traffic lights and zebra crossings generated along the road
 *
 * Pure logic - no DOM or Google Maps - so it can be unit-tested in Node.
 */
import { haversine, bearing, toRad, clamp, MPH_TO_MS, stripHtml, lerp } from './util.js';
import { countryAt, nearestCity } from './locations.js';

const kmh = (v) => v / 3.6;

/** Maneuver names from either Google API -> one canonical lower-case form. */
export function normalizeManeuver(m) {
  if (!m) return '';
  const s = String(m).toLowerCase().replace(/_/g, '-');
  if (s === 'maneuver-unspecified' || s === 'unspecified') return '';
  if (s === 'name-change') return 'straight';
  return s;
}

/** Pull "Euston Rd" and "A40" style info out of an instruction string. */
export function parseRoadInfo(rawText) {
  const text = stripHtml(rawText);
  let street = '';
  const m =
    text.match(/\b(?:onto|on)\s+([^.,()]+?)(?=\s+(?:toward|towards|at|to|and|for)\b|[.,(]|$)/i) ||
    text.match(/\b(?:toward|towards)\s+([^.,()]+?)(?=[.,(]|$)/i);
  if (m) street = m[1].trim();
  const refMatch = text.match(/\b(M\d{1,3}(?:\(M\))?|A\d{1,4}(?:\(M\))?|B\d{3,4}|[END]\d{1,4})\b/);
  const exitMatch = text.match(/(\d+)(?:st|nd|rd|th)\s+exit/i);
  return { text, street, ref: refMatch ? refMatch[1] : '', roundaboutExit: exitMatch ? Number(exitMatch[1]) : null };
}

/**
 * Speed limit (m/s) for a road, by country and road type (heuristic: Google does
 * not return limits, so we infer them from the road reference/name and whether
 * the road is near a city).
 */
export function speedLimitFor({ ref = '', street = '', country = 'GB', urban = false, centralLondon = false, ferry = false }) {
  if (ferry) return 7;
  const motorway = /^M\d|\(M\)$/.test(ref);
  const aRoad = /^A\d/.test(ref);
  const bRoad = /^B\d/.test(ref);
  const smallStreet = /\b(Mews|Close|Court|Gardens|Place|Row|Walk|Yard|Passage|Alley|Rue Piétonne)\b/i.test(street);
  if (country === 'GB') {
    if (motorway) return 70 * MPH_TO_MS;
    if (aRoad) return (urban ? 40 : 60) * MPH_TO_MS;
    if (bRoad) return (urban ? 30 : 60) * MPH_TO_MS;
    if (urban) return (smallStreet || centralLondon ? 20 : 30) * MPH_TO_MS;
    return 60 * MPH_TO_MS;
  }
  if (country === 'FR') {
    if (/^A\d/.test(ref) && !urban) return kmh(130);
    if (/^A\d/.test(ref)) return kmh(90);
    if (urban) return kmh(smallStreet ? 30 : 50);
    return kmh(80);
  }
  // Portugal
  if (/^A\d/.test(ref) && !urban) return kmh(120);
  if (urban) return kmh(smallStreet ? 30 : 50);
  return kmh(90);
}

/** Small deterministic RNG so a given route always gets the same lights/crossings. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const CORNER_WINDOW_M = 14;
export const LATERAL_ACCEL = 0.55 * 9.81; // comfortable lateral acceleration (dry road)
export const LIGHT_CYCLE = { green: 16, amber: 3, red: 12 };

export class Route {
  /**
   * @param {object} data
   * @param {{lat:number,lng:number}[]} data.path
   * @param {object[]} [data.steps]  { startIndex, maneuver, instruction, distance }
   * @param {number} [data.distanceMeters]
   * @param {number} [data.durationSec]
   * @param {object} [opts] { lights: true, crossings: true }
   */
  constructor(data, opts = {}) {
    // 1. polyline, with consecutive duplicates removed
    this.path = [];
    const remap = []; // original index -> deduped index
    for (const p of data.path) {
      const last = this.path[this.path.length - 1];
      if (!last || last.lat !== p.lat || last.lng !== p.lng) this.path.push({ lat: p.lat, lng: p.lng });
      remap.push(this.path.length - 1);
    }
    if (this.path.length < 2) {
      const p = this.path[0] || { lat: 0, lng: 0 };
      this.path = [p, { lat: p.lat + 1e-6, lng: p.lng }];
    }
    this.cum = [0];
    for (let i = 1; i < this.path.length; i++) {
      this.cum.push(this.cum[i - 1] + haversine(this.path[i - 1], this.path[i]));
    }
    this.length = this.cum[this.cum.length - 1];
    this.distanceMeters = data.distanceMeters || this.length;
    this.durationSec = data.durationSec || this.length / 12;
    this.start = this.path[0];
    this.end = this.path[this.path.length - 1];

    // 2. steps -> start distances, road info and speed limits
    this.steps = this._buildSteps(data.steps || [], remap);
    // 3. corner list for physics
    this.corners = this._buildCorners();
    // 4. lights + zebra crossings
    const rng = mulberry32(Math.floor(this.length * 1000) ^ Math.floor(Math.abs(this.start.lat) * 1e5));
    this.lights = opts.lights === false ? [] : this._buildLights(rng);
    this.crossings = opts.crossings === false ? [] : this._buildCrossings(rng);
  }

  // ---------------------------------------------------------------- build

  _buildSteps(rawSteps, remap) {
    const out = [];
    const sorted = rawSteps
      .map((s) => ({ ...s, startIndex: remap[Math.min(s.startIndex || 0, remap.length - 1)] ?? 0 }))
      .sort((a, b) => a.startIndex - b.startIndex);
    if (!sorted.length || sorted[0].startIndex !== 0) {
      sorted.unshift({ startIndex: 0, maneuver: 'depart', instruction: '' });
    }
    for (let i = 0; i < sorted.length; i++) {
      const s = sorted[i];
      const info = parseRoadInfo(s.instruction);
      const startDist = this.cum[s.startIndex];
      const endIndex = i + 1 < sorted.length ? sorted[i + 1].startIndex : this.path.length - 1;
      const endDist = this.cum[endIndex];
      const pos = this.path[s.startIndex];
      const maneuver = normalizeManeuver(s.maneuver);
      const ferry = maneuver.includes('ferry');
      const city = nearestCity(pos);
      const limit = speedLimitFor({
        ref: info.ref,
        street: info.street,
        country: countryAt(pos),
        urban: city.distance < 9000,
        centralLondon: city.city.id === 'London' && city.distance < 4500,
        ferry,
      });
      out.push({
        index: i,
        startIndex: s.startIndex,
        startDist,
        endDist,
        maneuver,
        instruction: info.text,
        street: info.street,
        ref: info.ref,
        roundaboutExit: info.roundaboutExit,
        limit,
        ferry,
        country: countryAt(pos),
      });
    }
    return out;
  }

  /** Point at distance d along the path (interpolated). */
  pointAt(d) {
    const i = this.indexAt(d);
    const a = this.path[i];
    const b = this.path[Math.min(i + 1, this.path.length - 1)];
    const segLen = this.cum[Math.min(i + 1, this.cum.length - 1)] - this.cum[i];
    const t = segLen > 0 ? clamp((d - this.cum[i]) / segLen, 0, 1) : 0;
    return { lat: lerp(a.lat, b.lat, t), lng: lerp(a.lng, b.lng, t) };
  }

  /** Index i such that cum[i] <= d < cum[i+1] (binary search). */
  indexAt(d) {
    const c = this.cum;
    if (d <= 0) return 0;
    if (d >= this.length) return c.length - 2;
    let lo = 0;
    let hi = c.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (c[mid] <= d) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  /** Position and compass heading at distance s. */
  positionAt(s) {
    const d = clamp(s, 0, this.length);
    const i = this.indexAt(d);
    const p = this.pointAt(d);
    const a = this.path[i];
    const b = this.path[i + 1] || this.path[i];
    return { lat: p.lat, lng: p.lng, heading: bearing(a, b), index: i };
  }

  _buildCorners() {
    const corners = [];
    const W = CORNER_WINDOW_M;
    let lastKept = -1e9;
    for (let i = 1; i < this.path.length - 1; i++) {
      const d = this.cum[i];
      if (d < W || d > this.length - W) continue;
      const a = this.pointAt(d - W);
      const b = this.pointAt(d + W);
      const p = this.path[i];
      const b1 = bearing(a, p);
      const b2 = bearing(p, b);
      const theta = Math.abs(((b2 - b1 + 540) % 360) - 180);
      if (theta < 10) continue;
      const rad = toRad(Math.min(theta, 175));
      const radius = Math.max(5, W / (2 * Math.sin(rad / 2)));
      const safe = clamp(Math.sqrt(LATERAL_ACCEL * radius), 2.5, 60);
      const last = corners[corners.length - 1];
      if (last && d - lastKept < 8) {
        if (safe < last.safe) corners[corners.length - 1] = { dist: d, radius, safe, angle: theta };
        continue;
      }
      corners.push({ dist: d, radius, safe, angle: theta });
      lastKept = d;
    }
    return corners;
  }

  _buildLights(rng) {
    const lights = [];
    const minGap = 160;
    const add = (junctionDist) => {
      const stop = junctionDist - 7;
      if (stop < 40 || stop > this.length - 60) return;
      if (lights.length && stop - lights[lights.length - 1].dist < minGap) return;
      lights.push({
        id: `L${lights.length}`,
        dist: stop,
        junction: junctionDist,
        offset: rng() * (LIGHT_CYCLE.green + LIGHT_CYCLE.amber + LIGHT_CYCLE.red),
      });
    };
    // Junctions (step boundaries) on urban roads.
    for (const st of this.steps) {
      if (st.index === 0 || st.ferry || st.maneuver.includes('roundabout')) continue;
      if (st.limit <= 40 * MPH_TO_MS + 0.1 && rng() < 0.55) add(st.startDist);
    }
    // Extra mid-block lights on long urban stretches.
    for (const st of this.steps) {
      if (st.limit > 30 * MPH_TO_MS + 0.1 || st.ferry) continue;
      for (let d = st.startDist + 400 + rng() * 300; d < st.endDist - 150; d += 450 + rng() * 450) {
        if (rng() < 0.5) add(d);
      }
    }
    lights.sort((a, b) => a.dist - b.dist);
    return lights.filter((l, i) => i === 0 || l.dist - lights[i - 1].dist >= minGap);
  }

  _buildCrossings(rng) {
    const out = [];
    const nearAny = (d, list, key, r) => list.some((x) => Math.abs(x[key] - d) < r);
    for (const st of this.steps) {
      if (st.limit > 30 * MPH_TO_MS + 0.1 || st.ferry) continue;
      for (let d = st.startDist + 150 + rng() * 250; d < st.endDist - 60; d += 320 + rng() * 480) {
        if (nearAny(d, this.corners, 'dist', 30) || nearAny(d, this.lights, 'dist', 35)) continue;
        if (out.length && d - out[out.length - 1].dist < 180) continue;
        out.push({ id: `Z${out.length}`, dist: d, idleSeed: rng() });
      }
    }
    return out;
  }

  // -------------------------------------------------------------- queries

  stepAt(s) {
    const steps = this.steps;
    let lo = 0;
    let hi = steps.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (steps[mid].startDist <= s) lo = mid;
      else hi = mid - 1;
    }
    return steps[lo];
  }

  limitAt(s) {
    return this.stepAt(s).limit;
  }

  /** Index of the first corner at or after distance s (binary search). */
  firstCornerIndex(s) {
    const c = this.corners;
    let lo = 0;
    let hi = c.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (c[mid].dist < s) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  /**
   * Highest speed (m/s) allowed *right now* so the car can still slow to every
   * corner within `lookahead` metres using a comfortable `decel` (m/s^2).
   * `gripScale` (0..1) lowers the corner safe speeds on slippery roads.
   */
  cornerLimit(s, lookahead, decel, gripScale = 1) {
    let allowed = Infinity;
    const k = Math.sqrt(gripScale);
    for (let i = this.firstCornerIndex(s - 2); i < this.corners.length; i++) {
      const c = this.corners[i];
      const d = c.dist - s;
      if (d > lookahead) break;
      const safe = c.safe * k;
      allowed = Math.min(allowed, Math.sqrt(safe * safe + 2 * decel * Math.max(0, d)));
    }
    return allowed;
  }

  /** Distance in metres from s to the next light's stop line (or Infinity). */
  nextLight(s) {
    for (const l of this.lights) if (l.dist >= s - 1) return l;
    return null;
  }
}

/** State of a light at game-time t seconds: 'green' | 'amber' | 'red'. */
export function lightState(light, t) {
  const total = LIGHT_CYCLE.green + LIGHT_CYCLE.amber + LIGHT_CYCLE.red;
  const x = (((t + light.offset) % total) + total) % total;
  if (x < LIGHT_CYCLE.green) return 'green';
  if (x < LIGHT_CYCLE.green + LIGHT_CYCLE.amber) return 'amber';
  return 'red';
}
