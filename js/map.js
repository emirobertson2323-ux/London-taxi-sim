/**
 * map.js - everything that talks to Google Maps.
 *
 *   loadGoogleMaps(key)   injects the Maps JavaScript API script (or reuses window.google)
 *   MapController         creates the map, follows the car, draws the route polyline,
 *                         switches to dark styling at night, and fetches driving routes
 *
 * Routing uses the newer Routes library (`google.maps.routes.Route.computeRoutes`)
 * first and falls back to the legacy `DirectionsService`, so it works whichever of
 * "Routes API" / "Directions API" is enabled on your key's project. Both are
 * normalised to the same plain object: { path, steps, distanceMeters, durationSec }.
 *
 * The map is non-interactive (the camera belongs to the car); the car, traffic and
 * lighting are drawn on canvases by world.js in the same Web-Mercator projection.
 */
import { toLatLng, stripHtml } from './util.js';
import { normalizeManeuver } from './route.js';

/** Error with a machine-readable code: ZERO_RESULTS | DENIED | LIMIT | NETWORK | UNSUPPORTED | UNKNOWN */
export class MapError extends Error {
  constructor(code, message, cause) {
    super(message || code);
    this.code = code;
    this.cause = cause;
  }
}

const authFailureHandlers = [];
export const onMapsAuthFailure = (fn) => authFailureHandlers.push(fn);
if (typeof window !== 'undefined') window.gm_authFailure = () => authFailureHandlers.forEach((fn) => fn());

let loadPromise = null;

/**
 * Load the Maps JavaScript API.
 * @param {string} apiKey
 * @returns {Promise<void>}
 */
export function loadGoogleMaps(apiKey, { language = 'en-GB', region = 'GB' } = {}) {
  if (window.google && window.google.maps && window.google.maps.importLibrary) return Promise.resolve();
  if (loadPromise) return loadPromise;
  loadPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new MapError('NETWORK', 'Timed out loading the Google Maps script.')), 20000);
    window.__taxiMapsReady = () => {
      clearTimeout(timeout);
      resolve();
    };
    const s = document.createElement('script');
    s.async = true;
    s.src =
      'https://maps.googleapis.com/maps/api/js?' +
      new URLSearchParams({ key: apiKey, v: 'weekly', loading: 'async', language, region, callback: '__taxiMapsReady' });
    s.onerror = () => {
      clearTimeout(timeout);
      reject(new MapError('NETWORK', 'Could not reach maps.googleapis.com (offline or blocked).'));
    };
    document.head.appendChild(s);
  });
  return loadPromise;
}

/** Dark "night" map style (classic Google night-mode JSON). */
export const NIGHT_STYLE = [
  { elementType: 'geometry', stylers: [{ color: '#242f3e' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#242f3e' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#746855' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#d59563' }] },
  { featureType: 'poi', elementType: 'labels.text.fill', stylers: [{ color: '#d59563' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#263c3f' }] },
  { featureType: 'poi.park', elementType: 'labels.text.fill', stylers: [{ color: '#6b9a76' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#38414e' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#212a37' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#9ca5b3' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#746855' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#1f2835' }] },
  { featureType: 'road.highway', elementType: 'labels.text.fill', stylers: [{ color: '#f3d19c' }] },
  { featureType: 'transit', elementType: 'geometry', stylers: [{ color: '#2f3948' }] },
  { featureType: 'transit.station', elementType: 'labels.text.fill', stylers: [{ color: '#d59563' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#17263c' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#515c6d' }] },
];

/** Map any Google routing error onto our small set of codes. */
export function toMapError(e) {
  if (e instanceof MapError) return e;
  const code = String((e && (e.code || e.status)) || '').toUpperCase();
  const msg = String((e && e.message) || e || '');
  const hay = `${code} ${msg}`.toUpperCase();
  if (/ZERO_RESULTS|NOT_FOUND|NO ROUTE/.test(hay)) return new MapError('ZERO_RESULTS', msg, e);
  if (/REQUEST_DENIED|PERMISSION_DENIED|API_NOT_ACTIVATED|NOT AUTHORIZED|NOT ENABLED|API KEY|REFERER|UNAUTHENTICATED/.test(hay)) return new MapError('DENIED', msg, e);
  if (/OVER_QUERY_LIMIT|RESOURCE_EXHAUSTED|OVER_DAILY_LIMIT|QUOTA/.test(hay)) return new MapError('LIMIT', msg, e);
  if (/NETWORK|FAILED TO FETCH|OFFLINE/.test(hay)) return new MapError('NETWORK', msg, e);
  return new MapError('UNKNOWN', msg, e);
}

/** Squared distance used only to find the nearest vertex. */
const d2 = (a, b) => (a.lat - b.lat) ** 2 + ((a.lng - b.lng) * 0.62) ** 2;

export class MapController {
  /**
   * @param {HTMLElement} el
   * @param {{mapId?:string, center?:{lat:number,lng:number}}} opts
   */
  constructor(el, opts = {}) {
    this.el = el;
    this.mapId = opts.mapId || '';
    this.center = opts.center || { lat: 51.5074, lng: -0.1278 };
    this.map = null;
    this.routeLines = [];
    this.night = false;
    this.mode = 'routes'; // which routing API worked last: 'routes' | 'directions'
    this.cache = new Map();
    this.lastHeading = 0;
  }

  async init() {
    const { Map } = await google.maps.importLibrary('maps');
    this.map = new Map(this.el, {
      center: this.center,
      zoom: 18,
      mapId: this.mapId || undefined,
      disableDefaultUI: true,
      gestureHandling: 'none',
      keyboardShortcuts: false, // arrow keys drive the car, not the map
      clickableIcons: false,
      draggable: false,
      scrollwheel: false,
      disableDoubleClickZoom: true,
      backgroundColor: '#e8e6e0',
    });
    try { await google.maps.importLibrary('routes'); } catch (e) { /* surfaced on first route call */ }
  }

  /** Move the camera. heading only has an effect on vector maps (with a mapId). */
  setView(center, zoom, heading = null) {
    if (!this.map) return;
    this.center = center;
    this.map.setCenter(center);
    if (zoom !== undefined && this.map.getZoom() !== zoom) this.map.setZoom(zoom);
    if (heading !== null && this.mapId && Math.abs(heading - this.lastHeading) > 1) {
      this.lastHeading = heading;
      if (this.map.setHeading) this.map.setHeading(heading);
    }
  }

  /** Dark styling at night. (Ignored on cloud-styled maps that use a mapId.) */
  setNight(on) {
    if (on === this.night || !this.map) return;
    this.night = on;
    if (!this.mapId) this.map.setOptions({ styles: on ? NIGHT_STYLE : null });
  }

  drawRoute(path) {
    this.clearRoute();
    if (!this.map || !path || path.length < 2) return;
    const base = { path, map: this.map, clickable: false, geodesic: false };
    this.routeLines.push(new google.maps.Polyline({ ...base, strokeColor: '#0b2a66', strokeOpacity: 0.85, strokeWeight: 9, zIndex: 1 }));
    this.routeLines.push(new google.maps.Polyline({ ...base, strokeColor: '#4da3ff', strokeOpacity: 1, strokeWeight: 5, zIndex: 2 }));
  }

  clearRoute() {
    this.routeLines.forEach((l) => l.setMap(null));
    this.routeLines = [];
  }

  // -------------------------------------------------------------- routing

  /**
   * Driving route between two points.
   * @returns {Promise<{path:object[], steps:object[], distanceMeters:number, durationSec:number}>}
   * @throws {MapError} code ZERO_RESULTS when the destination is not reachable by road
   */
  async getRoute(origin, destination) {
    const key = [origin, destination].map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`).join('>');
    if (this.cache.has(key)) return this.cache.get(key);
    const order = this.mode === 'routes' ? ['routes', 'directions'] : ['directions', 'routes'];
    let firstError = null;
    for (const api of order) {
      try {
        const raw = api === 'routes' ? await this._viaRoutesLibrary(origin, destination) : await this._viaDirectionsService(origin, destination);
        this.mode = api;
        if (this.cache.size > 40) this.cache.delete(this.cache.keys().next().value);
        this.cache.set(key, raw);
        return raw;
      } catch (e) {
        const err = toMapError(e);
        if (err.code === 'ZERO_RESULTS' || err.code === 'LIMIT' || err.code === 'NETWORK') throw err;
        firstError = firstError || err;
        // DENIED / UNSUPPORTED / UNKNOWN: try the other API before giving up
        if (api === order[1]) throw firstError.code === 'DENIED' ? firstError : err;
      }
    }
    throw firstError || new MapError('UNKNOWN', 'Routing failed');
  }

  async _viaRoutesLibrary(origin, destination) {
    const lib = await google.maps.importLibrary('routes');
    const Route = lib.Route || (google.maps.routes && google.maps.routes.Route);
    if (!Route || !Route.computeRoutes) throw new MapError('UNSUPPORTED', 'Routes library not available');
    const { routes } = await Route.computeRoutes({
      origin,
      destination,
      travelMode: 'DRIVING',
      polylineQuality: 'HIGH_QUALITY',
      language: 'en-GB',
      fields: ['path', 'legs', 'distanceMeters', 'durationMillis'],
    });
    if (!routes || !routes.length) throw new MapError('ZERO_RESULTS', 'No route found');
    const r = routes[0];
    const rawSteps = [];
    for (const leg of r.legs || []) {
      for (const st of leg.steps || []) {
        rawSteps.push({
          path: st.path ? Array.from(st.path, toLatLng) : null,
          start: toLatLng(st.startLocation),
          maneuver: st.maneuver,
          instruction: st.instructions || '',
        });
      }
    }
    return assemble(r.path ? Array.from(r.path, toLatLng) : [], rawSteps, r.distanceMeters, (r.durationMillis || 0) / 1000);
  }

  async _viaDirectionsService(origin, destination) {
    const lib = await google.maps.importLibrary('routes');
    const Service = lib.DirectionsService || google.maps.DirectionsService;
    if (!Service) throw new MapError('UNSUPPORTED', 'DirectionsService not available');
    const svc = new Service();
    const result = await svc.route({ origin, destination, travelMode: 'DRIVING', region: 'gb' });
    const r = result && result.routes && result.routes[0];
    if (!r) throw new MapError('ZERO_RESULTS', 'No route found');
    const rawSteps = [];
    let dist = 0;
    let dur = 0;
    for (const leg of r.legs) {
      dist += leg.distance ? leg.distance.value : 0;
      dur += leg.duration ? leg.duration.value : 0;
      for (const st of leg.steps) {
        rawSteps.push({
          path: st.path ? Array.from(st.path, toLatLng) : (st.lat_lngs ? Array.from(st.lat_lngs, toLatLng) : null),
          start: toLatLng(st.start_location),
          maneuver: st.maneuver,
          instruction: stripHtml(st.instructions || ''),
        });
      }
    }
    return assemble(r.overview_path ? Array.from(r.overview_path, toLatLng) : [], rawSteps, dist, dur);
  }
}

/**
 * Combine per-step paths into one polyline and record where each step starts.
 * Falls back to snapping step start points onto the overall path when steps
 * come without geometry (e.g. ferry/rail legs).
 */
export function assemble(overallPath, rawSteps, distanceMeters, durationSec) {
  const haveAll = rawSteps.length > 0 && rawSteps.every((s) => s.path && s.path.length > 1);
  let path = [];
  const steps = [];
  if (haveAll) {
    for (const st of rawSteps) {
      if (path.length) path.pop(); // consecutive steps share their joining vertex
      steps.push({ startIndex: path.length, maneuver: normalizeManeuver(st.maneuver), instruction: st.instruction });
      for (const p of st.path) path.push(p);
    }
  } else {
    path = overallPath.length ? overallPath : rawSteps.flatMap((s) => s.path || (s.start ? [s.start] : []));
    let from = 0;
    for (const st of rawSteps) {
      let best = from;
      if (st.start) {
        let bd = Infinity;
        for (let i = from; i < path.length; i++) {
          const d = d2(path[i], st.start);
          if (d < bd) { bd = d; best = i; }
          if (bd < 1e-12) break;
        }
      }
      from = best;
      steps.push({ startIndex: best, maneuver: normalizeManeuver(st.maneuver), instruction: st.instruction });
    }
  }
  if (path.length < 2) throw new MapError('ZERO_RESULTS', 'Route has no geometry');
  return { path, steps, distanceMeters, durationSec };
}
