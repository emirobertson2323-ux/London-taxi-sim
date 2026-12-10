/**
 * locations.js - real places the game can use as pickups and destinations,
 * plus helpers for choosing them and for working out which country a point is in.
 *
 * Each location: { id, name, city, country: 'GB'|'FR'|'PT', lat, lng, demand, airport? }
 *   demand 1..3 nudges surge pricing up (busy places).
 */
import { haversine } from './util.js';

const L = (id, name, city, country, lat, lng, demand = 1, extra = {}) => ({
  id, name, city, country, lat, lng, demand, ...extra,
});

export const LOCATIONS = [
  // ---- London ----------------------------------------------------------
  L('lon-kings-cross', "King's Cross Station", 'London', 'GB', 51.5309, -0.1233, 3),
  L('lon-camden', 'Camden Market', 'London', 'GB', 51.5415, -0.1466, 2),
  L('lon-tower-bridge', 'Tower Bridge', 'London', 'GB', 51.5055, -0.0754, 2),
  L('lon-shoreditch', 'Shoreditch High Street', 'London', 'GB', 51.5246, -0.078, 2),
  L('lon-canary-wharf', 'Canary Wharf', 'London', 'GB', 51.5054, -0.0235, 3),
  L('lon-notting-hill', 'Notting Hill Gate', 'London', 'GB', 51.5094, -0.1967, 2),
  L('lon-portobello', 'Portobello Road Market', 'London', 'GB', 51.5154, -0.2051, 1),
  L('lon-buckingham', 'Buckingham Palace', 'London', 'GB', 51.5014, -0.1419, 2),
  L('lon-westminster', 'Houses of Parliament', 'London', 'GB', 51.5007, -0.1246, 2),
  L('lon-london-eye', 'London Eye', 'London', 'GB', 51.5033, -0.1195, 2),
  L('lon-trafalgar', 'Trafalgar Square', 'London', 'GB', 51.508, -0.1281, 3),
  L('lon-piccadilly', 'Piccadilly Circus', 'London', 'GB', 51.51, -0.1347, 3),
  L('lon-oxford-circus', 'Oxford Circus', 'London', 'GB', 51.5152, -0.1419, 3),
  L('lon-paddington', 'Paddington Station', 'London', 'GB', 51.5154, -0.1755, 2),
  L('lon-victoria', 'Victoria Station', 'London', 'GB', 51.4952, -0.1441, 2),
  L('lon-waterloo', 'Waterloo Station', 'London', 'GB', 51.5031, -0.1132, 2),
  L('lon-london-bridge', 'London Bridge Station', 'London', 'GB', 51.5052, -0.0864, 2),
  L('lon-liverpool-st', 'Liverpool Street Station', 'London', 'GB', 51.5178, -0.0823, 2),
  L('lon-borough', 'Borough Market', 'London', 'GB', 51.5055, -0.091, 1),
  L('lon-covent-garden', 'Covent Garden', 'London', 'GB', 51.5129, -0.1243, 2),
  L('lon-st-pauls', "St Paul's Cathedral", 'London', 'GB', 51.5138, -0.0984, 1),
  L('lon-tate-modern', 'Tate Modern', 'London', 'GB', 51.5076, -0.0994, 1),
  L('lon-hyde-park-corner', 'Hyde Park Corner', 'London', 'GB', 51.5027, -0.1527, 1),
  L('lon-harrods', 'Harrods, Knightsbridge', 'London', 'GB', 51.4994, -0.1632, 2),
  L('lon-natural-history', 'Natural History Museum', 'London', 'GB', 51.4967, -0.1764, 1),
  L('lon-kensington-palace', 'Kensington Palace', 'London', 'GB', 51.5058, -0.1878, 1),
  L('lon-brick-lane', 'Brick Lane', 'London', 'GB', 51.5215, -0.0715, 1),
  L('lon-greenwich', 'Cutty Sark, Greenwich', 'London', 'GB', 51.4827, -0.0096, 1),
  L('lon-o2', 'The O2 Arena', 'London', 'GB', 51.503, 0.0032, 2),
  L('lon-battersea', 'Battersea Power Station', 'London', 'GB', 51.4818, -0.1445, 1),
  L('lon-brixton', 'Brixton Market', 'London', 'GB', 51.4613, -0.1146, 1),
  L('lon-clapham', 'Clapham Junction', 'London', 'GB', 51.4642, -0.1703, 1),
  L('lon-angel', 'Angel, Islington', 'London', 'GB', 51.5322, -0.1058, 1),
  L('lon-baker-street', 'Baker Street', 'London', 'GB', 51.5226, -0.1571, 1),
  L('lon-hampstead', 'Hampstead Village', 'London', 'GB', 51.556, -0.178, 1),
  L('lon-stratford', 'Queen Elizabeth Olympic Park', 'London', 'GB', 51.543, -0.0166, 1),
  L('lon-elephant', 'Elephant & Castle', 'London', 'GB', 51.4946, -0.1002, 1),
  L('lon-wembley', 'Wembley Stadium', 'London', 'GB', 51.556, -0.2796, 2),
  L('lon-heathrow', 'Heathrow Terminal 5', 'London', 'GB', 51.4723, -0.4885, 3, { airport: true }),
  // ---- Ealing (west London) -------------------------------------------
  L('eal-broadway', 'Ealing Broadway Station', 'Ealing', 'GB', 51.5152, -0.3018, 2),
  L('eal-walpole', 'Walpole Park, Ealing', 'Ealing', 'GB', 51.5085, -0.305, 1),
  L('eal-common', 'Ealing Common', 'Ealing', 'GB', 51.5106, -0.2882, 1),
  // ---- Elsewhere in England / Wales ------------------------------------
  L('man-piccadilly', 'Manchester Piccadilly', 'Manchester', 'GB', 53.4774, -2.2309, 3),
  L('man-old-trafford', 'Old Trafford', 'Manchester', 'GB', 53.4631, -2.2913, 2),
  L('man-market-st', 'Market Street, Manchester', 'Manchester', 'GB', 53.4839, -2.2386, 2),
  L('man-etihad', 'Etihad Stadium', 'Manchester', 'GB', 53.4831, -2.2004, 2),
  L('bir-new-street', 'Birmingham New Street', 'Birmingham', 'GB', 52.4778, -1.8984, 2),
  L('bir-bullring', 'The Bullring', 'Birmingham', 'GB', 52.4773, -1.8946, 2),
  L('oxf-carfax', 'Carfax Tower, Oxford', 'Oxford', 'GB', 51.752, -1.2578, 1),
  L('cam-kings', "King's College, Cambridge", 'Cambridge', 'GB', 52.2043, 0.1165, 1),
  L('bri-pier', 'Brighton Palace Pier', 'Brighton', 'GB', 50.8165, -0.1368, 1),
  L('bst-temple-meads', 'Bristol Temple Meads', 'Bristol', 'GB', 51.4493, -2.5815, 2),
  // ---- Scotland --------------------------------------------------------
  L('edi-waverley', 'Edinburgh Waverley', 'Edinburgh', 'GB', 55.9521, -3.1896, 3),
  L('edi-castle', 'Edinburgh Castle', 'Edinburgh', 'GB', 55.9486, -3.1999, 2),
  L('edi-holyrood', 'Palace of Holyroodhouse', 'Edinburgh', 'GB', 55.9526, -3.1722, 1),
  L('edi-royal-mile', 'St Giles, Royal Mile', 'Edinburgh', 'GB', 55.9494, -3.1909, 2),
  L('gla-central', 'Glasgow Central', 'Glasgow', 'GB', 55.859, -4.2584, 3),
  L('gla-george-sq', 'George Square', 'Glasgow', 'GB', 55.8611, -4.2501, 2),
  L('gla-kelvingrove', 'Kelvingrove Art Gallery', 'Glasgow', 'GB', 55.8688, -4.2905, 1),
  L('gla-cathedral', 'Glasgow Cathedral', 'Glasgow', 'GB', 55.862, -4.2347, 1),
  // ---- France ----------------------------------------------------------
  L('par-gare-du-nord', 'Gare du Nord', 'Paris', 'FR', 48.8809, 2.3553, 3),
  L('par-eiffel', 'Eiffel Tower', 'Paris', 'FR', 48.8584, 2.2945, 3),
  L('par-louvre', 'Louvre Museum', 'Paris', 'FR', 48.8606, 2.3376, 2),
  L('par-sacre-coeur', 'Sacré-Cœur, Montmartre', 'Paris', 'FR', 48.8867, 2.3431, 2),
  L('par-arc', 'Arc de Triomphe', 'Paris', 'FR', 48.8738, 2.295, 2),
  L('par-notre-dame', 'Notre-Dame', 'Paris', 'FR', 48.853, 2.3499, 2),
  L('par-gare-de-lyon', 'Gare de Lyon', 'Paris', 'FR', 48.8443, 2.3744, 2),
  L('lyo-part-dieu', 'Lyon Part-Dieu', 'Lyon', 'FR', 45.7606, 4.859, 3),
  L('lyo-bellecour', 'Place Bellecour', 'Lyon', 'FR', 45.7578, 4.832, 2),
  L('lyo-vieux', 'Vieux Lyon', 'Lyon', 'FR', 45.7603, 4.8271, 1),
  L('lyo-fourviere', 'Basilique de Fourvière', 'Lyon', 'FR', 45.7622, 4.8226, 1),
  L('lyo-tete-or', "Parc de la Tête d'Or", 'Lyon', 'FR', 45.779, 4.8553, 1),
  // ---- Portugal --------------------------------------------------------
  L('lis-rossio', 'Rossio, Lisbon', 'Lisbon', 'PT', 38.7139, -9.1394, 3),
  L('lis-belem', 'Torre de Belém', 'Lisbon', 'PT', 38.6916, -9.216, 2),
  L('lis-alfama', 'Alfama (Sé de Lisboa)', 'Lisbon', 'PT', 38.7101, -9.133, 2),
  L('lis-comercio', 'Praça do Comércio', 'Lisbon', 'PT', 38.7075, -9.1364, 2),
  L('lis-oceanario', 'Parque das Nações', 'Lisbon', 'PT', 38.7634, -9.0937, 1),
  L('opo-ribeira', 'Ribeira, Porto', 'Porto', 'PT', 41.1406, -8.6139, 3),
  L('opo-sao-bento', 'São Bento Station', 'Porto', 'PT', 41.1456, -8.6105, 2),
  L('opo-lello', 'Livraria Lello', 'Porto', 'PT', 41.1468, -8.6149, 2),
  L('opo-luis-bridge', 'Dom Luís I Bridge', 'Porto', 'PT', 41.1397, -8.6094, 2),
  L('opo-casa-musica', 'Casa da Música', 'Porto', 'PT', 41.1588, -8.6307, 1),
];

/** Cities, with a centre point (used for "urban" speed limits and the start-city menu). */
export const CITIES = [
  { id: 'London', name: 'London', country: 'GB', lat: 51.5074, lng: -0.1278 },
  { id: 'Ealing', name: 'Ealing', country: 'GB', lat: 51.5126, lng: -0.3046 },
  { id: 'Manchester', name: 'Manchester', country: 'GB', lat: 53.4808, lng: -2.2426 },
  { id: 'Birmingham', name: 'Birmingham', country: 'GB', lat: 52.4862, lng: -1.8904 },
  { id: 'Oxford', name: 'Oxford', country: 'GB', lat: 51.752, lng: -1.2578 },
  { id: 'Cambridge', name: 'Cambridge', country: 'GB', lat: 52.2053, lng: 0.1218 },
  { id: 'Brighton', name: 'Brighton', country: 'GB', lat: 50.8225, lng: -0.1372 },
  { id: 'Bristol', name: 'Bristol', country: 'GB', lat: 51.4545, lng: -2.5879 },
  { id: 'Edinburgh', name: 'Edinburgh', country: 'GB', lat: 55.9533, lng: -3.1883 },
  { id: 'Glasgow', name: 'Glasgow', country: 'GB', lat: 55.8642, lng: -4.2518 },
  { id: 'Paris', name: 'Paris', country: 'FR', lat: 48.8566, lng: 2.3522 },
  { id: 'Lyon', name: 'Lyon', country: 'FR', lat: 45.764, lng: 4.8357 },
  { id: 'Lisbon', name: 'Lisbon', country: 'PT', lat: 38.7223, lng: -9.1393 },
  { id: 'Porto', name: 'Porto', country: 'PT', lat: 41.1579, lng: -8.6291 },
];

/**
 * Rough country lookup from coordinates. Good enough to pick the driving side
 * and speed-limit table; it is NOT a geocoder.
 * @returns {'GB'|'FR'|'PT'}
 */
export function countryAt(p) {
  if (p.lat < 43 && p.lng < -6.1 && p.lat > 36.8) return 'PT';
  const inGbBox = p.lat >= 49.8 && p.lat <= 60.9 && p.lng >= -8.7 && p.lng <= 1.8;
  const calaisSide = p.lat < 51.3 && p.lng > 1.62; // Kent coast vs Calais
  return inGbBox && !calaisSide ? 'GB' : 'FR';
}

/** Which side of the road traffic keeps to: +1 = left (UK), -1 = right. */
export const driveSideFor = (country) => (country === 'GB' ? 1 : -1);

/** Nearest city centre to a point, with the distance in metres. */
export function nearestCity(p) {
  let best = null;
  for (const c of CITIES) {
    const d = haversine(p, c);
    if (!best || d < best.distance) best = { city: c, distance: d };
  }
  return best;
}

/** Locations within `radiusM` of a point, nearest first. */
export function locationsNear(p, radiusM, { includeAirports = false } = {}) {
  return LOCATIONS.filter((l) => includeAirports || !l.airport)
    .map((l) => ({ loc: l, d: haversine(p, l) }))
    .filter((x) => x.d <= radiusM)
    .sort((a, b) => a.d - b.d);
}

/** City names that have at least one location (for the start menu). */
export const START_CITIES = CITIES.filter((c) => LOCATIONS.some((l) => l.city === c.id));

/**
 * Pick a pickup for a car at `pos`: a real location within ~9 km (weighted by
 * demand). Falls back to the nearest location when the car is somewhere remote.
 */
export function pickPickup(pos, { includeAirports = false, rng = Math.random } = {}) {
  let near = locationsNear(pos, 9000, { includeAirports }).filter((x) => x.d > 120);
  if (!near.length) {
    near = locationsNear(pos, 1e7, { includeAirports }).slice(0, 4);
  }
  const total = near.reduce((s, x) => s + x.loc.demand, 0);
  let r = rng() * total;
  for (const x of near) {
    r -= x.loc.demand;
    if (r <= 0) return x.loc;
  }
  return near[near.length - 1].loc;
}

/**
 * Pick a destination for a ride starting at `pickup`.
 * Mix: mostly local, some regional UK, some long-haul UK, some international.
 * @returns {{loc: object, category: 'local'|'regional'|'long'|'international'}}
 */
export function pickDestination(pickup, { includeAirports = false, rng = Math.random, force = null } = {}) {
  const pool = LOCATIONS.filter((l) => l.id !== pickup.id && (includeAirports || !l.airport));
  const dist = (l) => haversine(pickup, l);
  const sets = {
    local: pool.filter((l) => l.city === pickup.city && dist(l) > 900),
    regional: pool.filter((l) => l.city !== pickup.city && l.country === pickup.country && dist(l) < 350000),
    long: pool.filter((l) => l.country === pickup.country && dist(l) >= 350000),
    international: pool.filter((l) => l.country !== pickup.country),
  };
  // London trips can also reach Ealing etc. as "local" (west London suburb).
  if (pickup.city === 'London' || pickup.city === 'Ealing') {
    sets.local.push(...pool.filter((l) => (l.city === 'London' || l.city === 'Ealing') && l.city !== pickup.city));
  }
  const roll = rng();
  let order = roll < 0.6 ? 'local' : roll < 0.78 ? 'regional' : roll < 0.88 ? 'long' : 'international';
  if (force && sets[force]) order = force;
  const fallback = ['local', 'regional', 'long', 'international'];
  const category = [order, ...fallback].find((c) => sets[c].length > 0);
  const list = sets[category];
  return { loc: list[Math.floor(rng() * list.length)], category };
}

/** The named location closest to a point (used for "passing X" comments). */
export function nearestLocation(p, maxM = 200) {
  let best = null;
  for (const l of LOCATIONS) {
    const d = haversine(p, l);
    if (d <= maxM && (!best || d < best.d)) best = { loc: l, d };
  }
  return best ? best.loc : null;
}
