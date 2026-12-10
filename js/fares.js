/**
 * fares.js - pricing, ride requests, ride scoring and the driver's rating.
 *
 * Currency is GBP throughout. Pure logic (no DOM / Maps) so it is unit-tested.
 *
 *   fare = max(minimum, (base + tieredDistance + perMinute*minutes) * surge
 *                         + bookingFee + internationalSurcharge)
 */
import { haversine, clamp, M_PER_MILE } from './util.js';
import { createPassenger } from './dialogue.js';

export const FARE_RULES = {
  baseFare: 2.5,
  perMinute: 0.22,
  bookingFee: 1.5,
  minimumFare: 6,
  // Distance tiers: [miles up to, GBP per mile]. The last tier has no upper limit.
  tiers: [
    [5, 1.35],
    [20, 1.1],
    [Infinity, 0.85],
  ],
  internationalFlat: 12, // GBP, added when a trip crosses a border
  internationalPct: 0.15, // plus this fraction of the metered subtotal
};

export function mergeRules(overrides = {}) {
  return { ...FARE_RULES, ...overrides, tiers: overrides.tiers || FARE_RULES.tiers };
}

/** Distance charge using the mile tiers. */
export function distanceCharge(rules, meters) {
  let miles = meters / M_PER_MILE;
  let from = 0;
  let total = 0;
  for (const [upTo, rate] of rules.tiers) {
    const inTier = Math.max(0, Math.min(miles, upTo - from));
    total += inTier * rate;
    miles -= inTier;
    from = upTo;
    if (miles <= 0) break;
  }
  return total;
}

/**
 * Fare breakdown.
 * @param {object} rules
 * @param {{meters:number, seconds:number, surge?:number, international?:boolean}} trip
 */
export function calcFare(rules, { meters, seconds, surge = 1, international = false }) {
  const base = rules.baseFare;
  const distance = distanceCharge(rules, meters);
  const time = (rules.perMinute * seconds) / 60;
  const metered = base + distance + time;
  const surged = metered * surge;
  const intl = international ? rules.internationalFlat + metered * rules.internationalPct : 0;
  const raw = surged + rules.bookingFee + intl;
  const total = Math.max(rules.minimumFare, raw);
  return { base, distance, time, surgeExtra: surged - metered, booking: rules.bookingFee, international: intl, total };
}

// ------------------------------------------------------------ estimates

/** Typical driving speeds (m/s) used to guess a trip duration before routing. */
function avgSpeed(straightM) {
  if (straightM < 10000) return 8.5; // city streets
  if (straightM < 60000) return 14;
  return 24; // motorway running
}

/**
 * Guess distance/time/fare for a pickup -> destination before Directions has answered.
 */
export function estimateRide(rules, pickup, dest, surge = 1) {
  const straight = haversine(pickup, dest);
  const international = pickup.country !== dest.country;
  const roadM = straight * (straight < 15000 ? 1.35 : 1.22);
  let seconds = roadM / avgSpeed(straight);
  const crossesSea = international && (pickup.country === 'GB' || dest.country === 'GB');
  if (crossesSea) seconds += 35 * 60; // tunnel/ferry crossing
  const fare = calcFare(rules, { meters: roadM, seconds, surge, international }).total;
  return { distanceM: roadM, durationS: seconds, fare, international, exact: false };
}

// -------------------------------------------------------------- requests

const SURGE_TABLE = [
  [1.0, 55],
  [1.2, 18],
  [1.5, 14],
  [1.8, 8],
  [2.2, 5],
];

/** Surge multiplier for a pickup. Busy places and a good rating make surge likelier. */
export function rollSurge(pickup, rating = 4.8, rng = Math.random) {
  const quality = clamp((rating - 4) / 1, 0.1, 1);
  const weights = SURGE_TABLE.map(([m, w]) => [m, m === 1 ? w * (1.3 - quality * 0.3) : w * quality * (0.7 + pickup.demand * 0.2)]);
  const total = weights.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [m, w] of weights) {
    r -= w;
    if (r <= 0) return m;
  }
  return 1;
}

let requestCounter = 0;

/**
 * Build a ride request card's data.
 * @param {object} pickup  location
 * @param {{loc:object, category:string}} dest
 */
export function makeRideRequest(rules, pickup, dest, { rating = 4.8, lang = 'en-GB', expiresIn = 25 } = {}) {
  const surge = rollSurge(pickup, rating);
  const estimate = estimateRide(rules, pickup, dest.loc, surge);
  return {
    id: ++requestCounter,
    passenger: createPassenger(lang),
    pickup,
    destination: dest.loc,
    category: dest.category,
    surge,
    estimate,
    expiresIn,
  };
}

/** Seconds until the next request appears; low ratings mean fewer requests. */
export function nextRequestDelay(rating, rng = Math.random) {
  const base = 3 + rng() * 5;
  const penalty = 1 + Math.max(0, 4.6 - rating) * 3;
  return base * penalty;
}

// ---------------------------------------------------------- ride scoring

/** Rating deductions (stars) and fines (GBP) per kind of event. */
export const PENALTIES = {
  speeding: { stars: [0.3, 0.6], fine: [40, 80, 150] },
  redlight: { stars: [0.6], fine: [100] },
  zebra: { stars: [0.5], fine: [60] },
  collision: { stars: [0.9, 0.25], fine: [75, 0] }, // [crash, bump]
  cornering: { stars: [0.15, 0.3], fine: [0, 0] },
  harshBrake: { stars: [0.12], fine: [0] },
};

/** Collects what happened during one ride and turns it into a star rating. */
export class RideScore {
  constructor() {
    this.events = [];
    this.deduction = 0;
    this.fines = 0;
  }

  /**
   * @param {string} type key of PENALTIES
   * @param {number} [level] index into the stars/fine arrays
   * @returns {{stars:number, fine:number}}
   */
  add(type, level = 0) {
    const p = PENALTIES[type];
    if (!p) return { stars: 0, fine: 0 };
    const stars = p.stars[Math.min(level, p.stars.length - 1)];
    const fine = p.fine[Math.min(level, p.fine.length - 1)] || 0;
    this.events.push({ type, level });
    this.deduction += stars;
    this.fines += fine;
    return { stars, fine };
  }

  count(type) {
    return this.events.filter((e) => e.type === type).length;
  }

  /**
   * Final 1..5 stars for the ride.
   * @param {object} p
   * @param {number} p.mood passenger mood 0..100
   * @param {number} p.etaRatio elapsed / expected time for the trip
   * @param {number} p.pickupRatio elapsed / expected time for the pickup leg
   * @param {boolean} p.long a long trip (bonus for finishing)
   */
  stars({ mood = 60, etaRatio = 1, pickupRatio = 1 }) {
    let s = 5 - Math.min(3.5, this.deduction);
    s += clamp((mood - 55) / 45, -1, 0.3) * 0.9; // mood -45 => -0.9, mood 100 => +0.27 (cap at 5 below)
    if (etaRatio > 2.2) s -= 0.8;
    else if (etaRatio > 1.6) s -= 0.4;
    if (pickupRatio > 2.5) s -= 0.4;
    else if (pickupRatio > 1.8) s -= 0.2;
    return clamp(Math.round(s * 10) / 10, 1, 5);
  }
}

/** Tip in GBP. */
export function tipFor(stars, mood, fare, { long = false, rng = Math.random } = {}) {
  if (stars < 4.2 || mood < 55) return 0;
  const pct = 0.04 + rng() * 0.08 + (mood - 55) / 45 * 0.06 + (long ? 0.05 : 0);
  return Math.round(fare * pct * 100) / 100;
}

// ----------------------------------------------------------- driver stats

export const ACCEPT_WINDOW = 10; // number of recent offers considered
export const ACCEPT_THRESHOLD = 0.7;
export const START_RATING = 4.8;

export class DriverStats {
  constructor() {
    this.earnings = 0;
    this.fines = 0;
    this.trips = 0;
    this.offers = []; // 'accepted' | 'declined' | 'expired'
    this.samples = []; // {stars, weight}
    this.declinePenalty = 0;
  }

  /** Average of recent ride ratings, seeded with a few "starting" 4.80 ratings. */
  get baseRating() {
    const recent = this.samples.slice(-20);
    // the seed weight fades out as real ratings accumulate
    const seedFade = Math.max(0, 5 - recent.length * 0.25);
    let sum = START_RATING * seedFade;
    let w = seedFade;
    for (const s of recent) {
      sum += s.stars * s.weight;
      w += s.weight;
    }
    return w > 0 ? sum / w : START_RATING;
  }

  get rating() {
    return clamp(Math.round((this.baseRating - this.declinePenalty) * 100) / 100, 1, 5);
  }

  /** Accepted / (accepted + declined + half of expired) over the rolling window. */
  get acceptanceRate() {
    const recent = this.offers.slice(-ACCEPT_WINDOW);
    if (!recent.length) return 1;
    const acc = recent.filter((o) => o === 'accepted').length;
    const dec = recent.filter((o) => o === 'declined').length;
    const exp = recent.filter((o) => o === 'expired').length;
    return acc / (acc + dec + 0.5 * exp);
  }

  /**
   * Record the player's decision on an offer.
   * @param {'accepted'|'declined'|'expired'} kind
   * @returns {{penalty:number}} rating penalty applied by this decision (0 if none)
   */
  recordOffer(kind) {
    this.offers.push(kind);
    if (this.offers.length > 50) this.offers.shift();
    let penalty = 0;
    const enough = this.offers.slice(-ACCEPT_WINDOW).length >= 5;
    if (kind === 'accepted') {
      this.declinePenalty = Math.max(0, this.declinePenalty - 0.03);
    } else if (enough && this.acceptanceRate < ACCEPT_THRESHOLD) {
      penalty = kind === 'declined' ? 0.05 : 0.025;
      this.declinePenalty = Math.min(0.6, this.declinePenalty + penalty);
    }
    return { penalty };
  }

  recordRide({ stars, fare, tip = 0, long = false }) {
    this.samples.push({ stars, weight: long ? 2 : 1 });
    this.trips += 1;
    this.earnings += fare + tip;
  }

  recordFine(amount) {
    this.fines += amount;
    this.earnings -= amount;
  }
}
