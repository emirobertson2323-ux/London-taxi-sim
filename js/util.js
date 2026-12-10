/**
 * util.js - small geo / maths / formatting helpers shared by every module.
 * Pure functions only (no DOM, no Google Maps) so they can be unit-tested in Node.
 */

export const EARTH_RADIUS_M = 6371008.8;
export const M_PER_MILE = 1609.344;
export const M_PER_YARD = 0.9144;
export const M_PER_FOOT = 0.3048;
/** metres/second -> miles/hour */
export const MS_TO_MPH = 2.236936;
export const MPH_TO_MS = 1 / MS_TO_MPH;

export const toRad = (d) => (d * Math.PI) / 180;
export const toDeg = (r) => (r * 180) / Math.PI;
export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const lerp = (a, b, t) => a + (b - a) * t;

/**
 * Accepts a google.maps.LatLng, a LatLngAltitude, {lat, lng} or {latLng: ...}
 * and always returns a plain {lat, lng} object of numbers.
 */
export function toLatLng(p) {
  if (!p) return null;
  if (p.latLng) return toLatLng(p.latLng);
  const lat = typeof p.lat === 'function' ? p.lat() : p.lat;
  const lng = typeof p.lng === 'function' ? p.lng() : p.lng;
  return { lat: Number(lat), lng: Number(lng) };
}

/** Great-circle distance in metres between two {lat,lng} points. */
export function haversine(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Initial compass bearing (0 = north, 90 = east) from a to b, in degrees. */
export function bearing(a, b) {
  const p1 = toRad(a.lat);
  const p2 = toRad(b.lat);
  const dl = toRad(b.lng - a.lng);
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Signed smallest difference b - a in degrees, in the range (-180, 180]. */
export function angleDiff(a, b) {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** Interpolate between two compass angles along the shortest arc. */
export function lerpAngle(a, b, t) {
  return (a + angleDiff(a, b) * t + 360) % 360;
}

/** Linear interpolation between two {lat,lng} points (fine over short distances). */
export function lerpLatLng(a, b, t) {
  return { lat: lerp(a.lat, b.lat, t), lng: lerp(a.lng, b.lng, t) };
}

// ---------------------------------------------------------------- random

export const randInt = (lo, hi) => Math.floor(lo + Math.random() * (hi - lo + 1));
export const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

/** Pick from [[value, weight], ...] */
export function weightedPick(pairs) {
  const total = pairs.reduce((s, [, w]) => s + w, 0);
  let r = Math.random() * total;
  for (const [v, w] of pairs) {
    r -= w;
    if (r <= 0) return v;
  }
  return pairs[pairs.length - 1][0];
}

// ------------------------------------------------------------ formatting

export const formatGBP = (n) => '£' + n.toFixed(2);
export const formatMiles = (m) => (m / M_PER_MILE).toFixed(1);

/** Seconds -> "m:ss" */
export function formatClock(sec) {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Strip HTML tags + entities that the legacy Directions API puts in instructions. */
export function stripHtml(s) {
  return String(s || '')
    .replace(/<div[^>]*>/gi, '. ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}
