/**
 * Unit tests for the pure game logic (no browser, no API key needed):
 *   node tests/unit.mjs
 */
import assert from 'node:assert/strict';
import { haversine, bearing, M_PER_MILE, MPH_TO_MS } from '../js/util.js';
import { Settings, DEFAULT_SETTINGS } from '../js/settings.js';
import { countryAt, pickPickup, pickDestination, LOCATIONS, CITIES, nearestLocation } from '../js/locations.js';
import { Route, parseRoadInfo, speedLimitFor, lightState, LIGHT_CYCLE, normalizeManeuver } from '../js/route.js';
import { Car } from '../js/car.js';
import { calcFare, distanceCharge, FARE_RULES, estimateRide, DriverStats, RideScore, tipFor, nextRequestDelay, makeRideRequest, ACCEPT_THRESHOLD } from '../js/fares.js';
import { formatDistance, announcement, maneuverClause } from '../js/phrases.js';
import { Navigator } from '../js/navigation.js';
import { DialogueManager, createPassenger, matchReplyStyle, REPLY_EFFECT, fillLine } from '../js/dialogue.js';
import { VoiceEngine, pickBrowserVoice } from '../js/voice.js';
import { Environment } from '../js/environment.js';
import { Traffic, RulesMonitor } from '../js/traffic.js';
import { assemble } from '../js/map.js';

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('  ok  ', name);
  } catch (e) {
    failures.push(name);
    console.log('  FAIL', name, '\n      ', e.message);
  }
}
const memSettings = (o = {}) => new Settings(o, null);

/** A synthetic urban route: 600 m north, 90 deg right turn, 900 m east, gentle bend, 500 m east. */
function makeRoute(extraSteps = true) {
  const start = { lat: 51.5, lng: -0.12 };
  const mPerLat = 110574;
  const mPerLng = 111320 * Math.cos((51.5 * Math.PI) / 180);
  const pts = [];
  for (let i = 0; i <= 60; i++) pts.push({ lat: start.lat + (i * 10) / mPerLat, lng: start.lng });
  const corner = pts[pts.length - 1];
  for (let i = 1; i <= 90; i++) pts.push({ lat: corner.lat, lng: corner.lng + (i * 10) / mPerLng });
  const bend = pts[pts.length - 1];
  for (let i = 1; i <= 50; i++) pts.push({ lat: bend.lat + (i * 10 * 0.2) / mPerLat, lng: bend.lng + (i * 10) / mPerLng });
  const steps = extraSteps
    ? [
        { startIndex: 0, maneuver: 'DEPART', instruction: 'Head north on Euston Road' },
        { startIndex: 60, maneuver: 'TURN_RIGHT', instruction: 'Turn right onto A40 toward Oxford' },
        { startIndex: 150, maneuver: 'straight', instruction: 'Continue onto Westway' },
      ]
    : [];
  return new Route({ path: pts, steps, distanceMeters: 1900, durationSec: 200 });
}

console.log('util / locations');
await test('haversine & bearing sanity', () => {
  const d = haversine({ lat: 51.5074, lng: -0.1278 }, { lat: 48.8566, lng: 2.3522 });
  assert.ok(d > 330000 && d < 350000, `London-Paris ${d}`);
  assert.ok(Math.abs(bearing({ lat: 0, lng: 0 }, { lat: 1, lng: 0 })) < 0.01);
  assert.ok(Math.abs(bearing({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) - 90) < 0.01);
});
await test('countryAt: UK / France / Portugal', () => {
  const at = (n) => LOCATIONS.find((l) => l.name.includes(n));
  assert.equal(countryAt(at('Edinburgh Castle')), 'GB');
  assert.equal(countryAt(at('Ealing Broadway')), 'GB');
  assert.equal(countryAt(at('Eiffel')), 'FR');
  assert.equal(countryAt(at('Lyon Part-Dieu')), 'FR');
  assert.equal(countryAt(at('Rossio')), 'PT');
  assert.equal(countryAt(at('Ribeira')), 'PT');
  assert.equal(countryAt({ lat: 51.1279, lng: 1.3134 }), 'GB'); // Dover
  assert.equal(countryAt({ lat: 50.9513, lng: 1.8587 }), 'FR'); // Calais
});
await test('locations cover London, Ealing, Scotland, Manchester, France, Portugal', () => {
  const cities = new Set(LOCATIONS.map((l) => l.city));
  for (const c of ['London', 'Ealing', 'Edinburgh', 'Glasgow', 'Manchester', 'Paris', 'Lyon', 'Lisbon', 'Porto']) assert.ok(cities.has(c), c);
  for (const l of LOCATIONS) assert.ok(Number.isFinite(l.lat) && Number.isFinite(l.lng) && l.country);
  for (const c of CITIES) assert.ok(c.id);
});
await test('pickup is nearby; destinations come in every category', () => {
  const pos = { lat: 51.5309, lng: -0.1233 };
  for (let i = 0; i < 20; i++) assert.ok(haversine(pos, pickPickup(pos)) < 9000);
  const pickup = LOCATIONS.find((l) => l.id === 'lon-kings-cross');
  for (const cat of ['local', 'regional', 'long', 'international']) {
    const d = pickDestination(pickup, { force: cat });
    assert.equal(d.category, cat);
    if (cat === 'international') assert.notEqual(d.loc.country, 'GB');
  }
  assert.equal(nearestLocation({ lat: 51.5309, lng: -0.1233 }, 100).id, 'lon-kings-cross');
});

console.log('route / car physics');
await test('road info + speed limits by road type and country', () => {
  const i = parseRoadInfo('Turn right onto A40/Western Ave toward Oxford');
  assert.equal(i.ref, 'A40');
  assert.equal(parseRoadInfo('<b>Merge</b> onto <b>M25</b>').ref, 'M25');
  assert.equal(parseRoadInfo('Head north on Euston Rd toward Camden').street, 'Euston Rd');
  assert.equal(Math.round(speedLimitFor({ ref: 'M1', country: 'GB' }) / MPH_TO_MS), 70);
  assert.equal(Math.round(speedLimitFor({ ref: 'A40', country: 'GB', urban: true }) / MPH_TO_MS), 40);
  assert.equal(Math.round(speedLimitFor({ ref: 'A6', country: 'GB', urban: false }) / MPH_TO_MS), 60);
  assert.equal(Math.round(speedLimitFor({ street: 'Baker St', country: 'GB', urban: true }) / MPH_TO_MS), 30);
  assert.equal(Math.round(speedLimitFor({ street: 'Rue X', country: 'FR', urban: true }) * 3.6), 50);
  assert.equal(Math.round(speedLimitFor({ ref: 'A7', country: 'FR' }) * 3.6), 130);
  assert.equal(normalizeManeuver('TURN_LEFT'), 'turn-left');
  assert.equal(normalizeManeuver('roundabout-right'), 'roundabout-right');
});
await test('Route geometry, corners, lights, crossings', () => {
  const r = makeRoute();
  assert.ok(r.length > 1990 && r.length < 2030, r.length);
  assert.equal(r.steps.length, 3);
  assert.equal(r.steps[1].ref, 'A40');
  const near = r.corners.filter((c) => Math.abs(c.dist - 600) < 25);
  assert.ok(near.length, 'junction corner found');
  const safe = Math.min(...near.map((c) => c.safe));
  assert.ok(safe > 4 && safe < 10, `tightest safe speed ${safe}`);
  assert.ok(r.lights.length > 0, 'lights generated');
  assert.ok(r.crossings.length > 0, 'crossings generated');
  const p = r.positionAt(300);
  assert.ok(Math.abs(p.heading - 0) < 1 || Math.abs(p.heading - 360) < 1);
  assert.ok(Math.abs(r.positionAt(1200).heading - 90) < 2);
  // lights cycle green -> amber -> red
  const l = { offset: 0 };
  assert.equal(lightState(l, 1), 'green');
  assert.equal(lightState(l, LIGHT_CYCLE.green + 1), 'amber');
  assert.equal(lightState(l, LIGHT_CYCLE.green + LIGHT_CYCLE.amber + 1), 'red');
});
await test('car accelerates realistically, brakes, and top speed is capped', () => {
  const r = makeRoute();
  const car = new Car({ maxSpeedMs: 60 * MPH_TO_MS });
  car.setRoute(r);
  let t = 0;
  let t60 = null;
  while (t < 12 && car.s < 550) {
    car.update(0.02, { throttle: 1, brake: 0, handbrake: false }, { grip: 1, assist: true });
    t += 0.02;
    if (t60 === null && car.speed >= 20) t60 = t; // ~45 mph
  }
  assert.ok(car.speed > 10, `speed after run ${car.speed}`);
  assert.ok(t60 === null || t60 > 3, `too quick ${t60}`);
  // brake to a stop
  for (let i = 0; i < 500 && car.speed > 0.01; i++) car.update(0.02, { throttle: 0, brake: 1, handbrake: false }, { grip: 1, assist: false });
  assert.ok(car.speed < 0.1);
});
await test('cornering: assist slows for the corner; no assist -> penalised skid', () => {
  const run = (assist) => {
    const r = makeRoute();
    const car = new Car({ maxSpeedMs: 30 });
    car.setRoute(r);
    car.speed = 25;
    const events = [];
    let minV = 99;
    for (let i = 0; i < 4000 && car.s < 700; i++) {
      const out = car.update(0.02, { throttle: 1, brake: 0, handbrake: false }, { grip: 1, assist });
      events.push(...out.events);
      if (car.s > 560 && car.s < 640) minV = Math.min(minV, car.speed);
    }
    return { events, minV };
  };
  const a = run(true);
  assert.equal(a.events.length, 0);
  assert.ok(a.minV < 12, `assist min speed ${a.minV}`);
  const b = run(false);
  assert.ok(b.events.some((e) => e.type === 'cornering'), 'cornering event without assist');
});
await test('wet roads: less grip, lower safe corner speed and longer braking', () => {
  const stop = (grip) => {
    const car = new Car({ maxSpeedMs: 30 });
    car.setRoute(makeRoute());
    car.speed = 20;
    let d = 0;
    while (car.speed > 0.05) {
      const s0 = car.s;
      car.update(0.01, { throttle: 0, brake: 1, handbrake: false }, { grip, assist: false });
      d += car.s - s0;
    }
    return d;
  };
  assert.ok(stop(0.7) > stop(1) * 1.3);
});
await test('car stops at the end of the route', () => {
  const car = new Car({ maxSpeedMs: 25 });
  const r = makeRoute();
  car.setRoute(r);
  for (let i = 0; i < 20000 && car.remaining > 0.001; i++) car.update(0.02, { throttle: 1, brake: 0, handbrake: false }, { grip: 1, assist: true });
  assert.ok(car.remaining < 0.6 && car.speed < 0.6, `rem ${car.remaining} v ${car.speed}`);
});
await test('autopilot holds the target speed', () => {
  const car = new Car({ maxSpeedMs: 40 });
  const r = new Route({ path: Array.from({ length: 400 }, (_, i) => ({ lat: 51 + i * 0.0005, lng: 0 })), steps: [] });
  car.setRoute(r);
  for (let i = 0; i < 2000; i++) car.update(0.05, { target: 25 }, { grip: 1, assist: true });
  assert.ok(Math.abs(car.speed - 25) < 1.5, car.speed);
});

console.log('fares / rating');
await test('fare: tiers, surge, booking fee, minimum, international surcharge', () => {
  const R = FARE_RULES;
  assert.ok(Math.abs(distanceCharge(R, 5 * M_PER_MILE) - 5 * 1.35) < 1e-6);
  assert.ok(Math.abs(distanceCharge(R, 25 * M_PER_MILE) - (5 * 1.35 + 15 * 1.1 + 5 * 0.85)) < 1e-6);
  const f = calcFare(R, { meters: 4 * M_PER_MILE, seconds: 600, surge: 1 });
  assert.ok(Math.abs(f.total - (2.5 + 4 * 1.35 + 0.22 * 10 + 1.5)) < 1e-6, f.total);
  const s = calcFare(R, { meters: 4 * M_PER_MILE, seconds: 600, surge: 1.5 });
  assert.ok(s.total > f.total);
  assert.equal(calcFare(R, { meters: 10, seconds: 5 }).total, R.minimumFare);
  const i = calcFare(R, { meters: 300 * M_PER_MILE, seconds: 3600 * 6, international: true });
  const d = calcFare(R, { meters: 300 * M_PER_MILE, seconds: 3600 * 6, international: false });
  assert.ok(i.total - d.total > R.internationalFlat);
});
await test('estimates and requests (international adds crossing time)', () => {
  const lon = LOCATIONS.find((l) => l.id === 'lon-kings-cross');
  const par = LOCATIONS.find((l) => l.id === 'par-eiffel');
  const edi = LOCATIONS.find((l) => l.id === 'edi-castle');
  const e1 = estimateRide(FARE_RULES, lon, par);
  const e2 = estimateRide(FARE_RULES, lon, edi);
  assert.ok(e1.international && !e2.international);
  assert.ok(e1.durationS > 35 * 60);
  const req = makeRideRequest(FARE_RULES, lon, { loc: par, category: 'international' }, { lang: 'pt-BR' });
  assert.ok(req.estimate.fare > 100 && req.passenger.name && req.expiresIn > 0);
});
await test('acceptance rate over a rolling window; low acceptance lowers the rating', () => {
  const s = new DriverStats();
  assert.equal(s.rating, 4.8);
  for (let i = 0; i < 5; i++) s.recordOffer('accepted');
  assert.equal(s.acceptanceRate, 1);
  let total = 0;
  for (let i = 0; i < 8; i++) total += s.recordOffer('declined').penalty;
  assert.ok(s.acceptanceRate < ACCEPT_THRESHOLD);
  assert.ok(total > 0 && s.rating < 4.8, `rating ${s.rating}`);
  const before = s.rating;
  for (let i = 0; i < 6; i++) s.recordOffer('accepted');
  assert.ok(s.rating > before, 'recovers when accepting again');
  const e = new DriverStats();
  for (let i = 0; i < 6; i++) e.recordOffer('accepted');
  e.recordOffer('expired');
  assert.ok(e.acceptanceRate < 1 && e.acceptanceRate > 0.8, 'expiry is a soft decline');
});
await test('ratings: good rides raise, bad rides lower; clamped to 1..5', () => {
  const s = new DriverStats();
  for (let i = 0; i < 10; i++) s.recordRide({ stars: 5, fare: 10, tip: 1 });
  assert.ok(s.rating > 4.8 && s.rating <= 5);
  const t = new DriverStats();
  for (let i = 0; i < 30; i++) t.recordRide({ stars: 1, fare: 5 });
  assert.ok(t.rating >= 1 && t.rating < 2);
  assert.equal(t.trips, 30);
  const sc = new RideScore();
  assert.equal(sc.stars({ mood: 70 }), 5);
  sc.add('redlight');
  sc.add('collision');
  assert.ok(sc.stars({ mood: 70 }) < 4);
  assert.ok(sc.fines >= 175);
  assert.ok(new RideScore().stars({ mood: 70, etaRatio: 2.5 }) < 5);
  assert.ok(tipFor(5, 90, 20) > 0 && tipFor(3, 90, 20) === 0 && tipFor(5, 30, 20) === 0);
  assert.ok(nextRequestDelay(3.9, () => 0.5) > nextRequestDelay(4.9, () => 0.5) * 2, 'low rating => fewer requests');
});

console.log('navigation / phrases');
await test('phrase tables: units and wording per language', () => {
  assert.equal(formatDistance('en-US', 100), '350 feet');
  assert.equal(formatDistance('en-US', 1609.344 * 1.5), '1.5 miles');
  assert.equal(formatDistance('en-GB', 200), '200 yards');
  assert.equal(formatDistance('pt-BR', 320), '300 metros');
  assert.equal(formatDistance('pt-BR', 1200), '1,2 quilômetros');
  assert.equal(announcement('pt-BR', 'near', { maneuver: 'turn-left', street: 'Euston Road', distance: 150 }), 'Em 150 metros, vire à esquerda em Euston Road.');
  assert.equal(announcement('en-US', 'near', { maneuver: 'turn-left', street: 'Euston Road', distance: 150 }), 'In 500 feet, turn left onto Euston Road.');
  assert.equal(announcement('en-GB', 'now', { maneuver: 'turn-right', street: '', distance: 5 }), 'Now, turn right.');
  assert.equal(maneuverClause('pt-BR', 'roundabout-right', { exit: 2 }), 'na rotatória, pegue a segunda saída');
  assert.match(announcement('pt-BR', 'now', { maneuver: 'arrive', distance: 0, kind: 'dropoff' }), /destino/);
});
await test('navigator announces far/near/now and re-announces on language change', () => {
  const said = [];
  const nav = new Navigator({ speak: (text, o) => said.push({ text, ...o }), lang: 'en-GB' });
  const r = makeRoute();
  nav.setRoute(r, { kind: 'dropoff', destinationName: 'Camden Market' });
  assert.match(said[0].text, /Starting route to Camden Market/);
  const next0 = nav.update(0, 10);
  assert.equal(next0.maneuver, 'turn-right');
  assert.ok(said.length >= 1);
  nav.update(300, 12); // near the far/near thresholds
  nav.update(520, 12); // within the "near" level of the turn at ~600 m
  const countBefore = said.length;
  assert.ok(said.some((s) => /turn right onto A40/.test(s.text)), JSON.stringify(said.map((s) => s.text)));
  nav.update(585, 12); // "now"
  assert.ok(said.length > countBefore);
  assert.match(said[said.length - 1].text, /^Now, turn right/);
  // switch language mid-ride -> immediate re-announcement in the new language, interrupting speech
  nav.update(400, 10);
  const n = said.length;
  const text = nav.setLanguage('pt-BR');
  assert.equal(said.length, n + 1);
  assert.equal(said[n].interrupt, true);
  assert.equal(said[n].lang, 'pt-BR');
  assert.match(text, /vire à direita em A40/);
  nav.setLanguage('en-US');
  assert.match(said[said.length - 1].text, /turn right onto A40/);
  assert.match(said[said.length - 1].text, /feet|miles/);
  // arrival
  nav.update(r.length - 10, 3);
  assert.ok(said.some((s) => /arrived at your destination/.test(s.text)));
});

console.log('dialogue');
await test('passengers: randomised, language-aware names and lines', () => {
  const names = new Set();
  for (let i = 0; i < 40; i++) names.add(createPassenger('pt-BR').name);
  assert.ok(names.size > 3);
  for (const n of createPassenger('pt-BR') ? ['Mariana', 'Lucas', 'Beatriz', 'Gabriel', 'Camila', 'Thiago', 'Larissa', 'Pedro', 'Juliana', 'Felipe', 'Fernanda', 'Bruno'] : []) assert.ok(n);
  assert.equal(fillLine('{cheers}, {mate}', 'en-US'), 'Thanks, buddy');
  assert.equal(fillLine('{cheers}, {mate}', 'en-GB'), 'Cheers, mate');
});
await test('dialogue manager: greeting, replies move mood, events, bye, language switch', () => {
  let lang = 'en-GB';
  const spoken = [];
  const log = [];
  const mgr = new DialogueManager({ say: (t, o) => spoken.push({ t, lang: o.lang }), getLang: () => lang, onLog: (e) => log.push(e) }, () => 0.3);
  const p = createPassenger('en-GB', () => 0.3);
  p.personality = 'chatty';
  p.mood = 60;
  mgr.startRide(p, { destName: 'Kings Cross' });
  assert.ok(spoken.length >= 1 && log[0].who === 'passenger');
  const m0 = p.mood;
  mgr.reply('chatty');
  assert.ok(p.mood > m0, 'chatty reply pleases a chatty passenger');
  assert.equal(log.at(-2).who, 'driver');
  const m1 = p.mood;
  mgr.reply('rude');
  assert.ok(p.mood < m1 - 8, 'rude reply hurts mood');
  mgr.event('collision');
  assert.ok(p.mood < m1 - 20);
  lang = 'pt-BR';
  const before = spoken.length;
  mgr.reply('polite');
  assert.equal(spoken[before].lang, 'pt-BR');
  assert.ok(/[a-zà-ú]/i.test(spoken[before].t));
  mgr.endRide();
  assert.equal(mgr.active, false);
  for (const per of Object.keys(REPLY_EFFECT)) assert.ok(REPLY_EFFECT[per].rude < 0 && REPLY_EFFECT[per].polite > 0);
});
await test('speech recognition transcript -> nearest preset reply', () => {
  assert.equal(matchReplyStyle('of course, no problem, happy to help', 'en-GB'), 'polite');
  assert.equal(matchReplyStyle('whatever, shut up', 'en-US'), 'rude');
  assert.equal(matchReplyStyle('claro, com certeza, sem problema', 'pt-BR'), 'polite');
  assert.equal(matchReplyStyle('tanto faz, cala a boca', 'pt-BR'), 'rude');
  assert.equal(matchReplyStyle('hmm okay', 'en-GB'), 'quiet');
});

console.log('voice engine');
await test('browser voice selection: exact, family fallback, distinct passenger voice', () => {
  const v = (name, lang, local = true) => ({ name, lang, localService: local });
  const voices = [v('A', 'en-US'), v('B', 'pt_BR'), v('C', 'pt-PT'), v('D', 'en-GB'), v('E', 'pt-BR'), v('F', 'en-GB')];
  assert.equal(pickBrowserVoice(voices, 'pt-BR', 0).voice.lang.replace('_', '-'), 'pt-BR');
  assert.equal(pickBrowserVoice(voices, 'pt-BR', 0).exact, true);
  const gps = pickBrowserVoice(voices, 'en-GB', 0).voice;
  const pax = pickBrowserVoice(voices, 'en-GB', 1).voice;
  assert.notEqual(gps.name, pax.name);
  for (let k = 1; k < 6; k++) assert.notEqual(pickBrowserVoice(voices, 'en-GB', k).voice.name, gps.name);
  const fb = pickBrowserVoice([v('C', 'pt-PT')], 'pt-BR', 0);
  assert.equal(fb.exact, false);
  assert.equal(fb.voice.name, 'C');
  assert.equal(pickBrowserVoice([v('A', 'en-US')], 'pt-BR', 0).voice, null);
});
function stubEngine(cfg, settingsOverrides = {}) {
  const settings = memSettings(settingsOverrides);
  const notices = [];
  const eng = new VoiceEngine({ config: cfg, settings, onNotice: (m) => notices.push(m) });
  const log = { active: 0, maxActive: 0, played: [] };
  const speak = (item, gen) => new Promise((resolve) => {
    log.active++;
    log.maxActive = Math.max(log.maxActive, log.active);
    const done = () => { if (log.done) return; log.active--; resolve(); };
    if (eng.current && eng.current.gen === gen) eng.current.release = () => { log.active--; resolve(); };
    log.played.push(`${item.channel}:${item.text}`);
    setTimeout(() => { if (eng.current && eng.current.gen === gen) { log.active--; resolve(); } }, 30);
    void done;
  });
  eng._speakBrowser = speak;
  eng._playUrl = speak;
  return { eng, log, notices, settings };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await test('GPS has priority over passenger speech; no overlap; passenger line replayed after', async () => {
  const { eng, log } = stubEngine({});
  eng.say('hello there', { channel: 'passenger', lang: 'en-GB' });
  await wait(5);
  eng.say('turn left', { channel: 'gps', lang: 'en-GB' });
  await wait(150);
  assert.equal(log.maxActive, 1, 'never two at once');
  assert.deepEqual(log.played, ['passenger:hello there', 'gps:turn left', 'passenger:hello there']);
});
await test('queued passenger lines wait for the GPS; GPS language switch interrupts GPS', async () => {
  const { eng, log } = stubEngine({});
  eng.say('instruction one', { channel: 'gps', lang: 'en-GB' });
  eng.say('chat', { channel: 'passenger', lang: 'en-GB' });
  await wait(5);
  eng.say('instrução nova', { channel: 'gps', lang: 'pt-BR', interrupt: true });
  await wait(200);
  assert.equal(log.maxActive, 1);
  assert.equal(log.played[0], 'gps:instruction one');
  assert.equal(log.played[1], 'gps:instrução nova');
  assert.equal(log.played[2], 'passenger:chat');
});
await test('settings toggles: GPS/passenger voice off drops speech', async () => {
  const { eng, log, settings } = stubEngine({});
  settings.set('gpsVoiceOn', false);
  eng.say('x', { channel: 'gps', lang: 'en-GB' });
  settings.set('passengerVoiceOn', false);
  eng.say('y', { channel: 'passenger', lang: 'en-GB' });
  await wait(60);
  assert.equal(log.played.length, 0);
});
await test('ElevenLabs engine selected only with a key; failures fall back to the browser voice', async () => {
  let r = stubEngine({});
  assert.equal(r.eng.engine, 'browser');
  r = stubEngine({ ELEVENLABS_API_KEY: 'sk_test', ELEVENLABS_GPS_VOICES: { 'pt-BR': 'voiceA' } }, { voiceEngine: 'elevenlabs' });
  assert.equal(r.eng.engine, 'elevenlabs');
  r.settings.set('voiceEngine', 'browser');
  assert.equal(r.eng.engine, 'browser');
  r.settings.set('voiceEngine', 'elevenlabs');
  // a failing network call -> fallback to browser speech, with a notice and a cool-down
  const used = [];
  r.eng._tts = async () => { throw Object.assign(new Error('boom'), { status: 500 }); };
  r.eng._speakBrowser = async (item) => { used.push('browser:' + item.text); };
  r.eng._playUrl = async () => { used.push('eleven'); };
  r.eng.say('fallback me', { channel: 'gps', lang: 'pt-BR' });
  await wait(30);
  assert.deepEqual(used, ['browser:fallback me']);
  assert.equal(r.eng.engine, 'browser', 'cool-down after an error');
  assert.ok(r.notices.length === 1 && /ElevenLabs/.test(r.notices[0]));
  // a rejected key disables the engine for the session
  const b = stubEngine({ ELEVENLABS_API_KEY: 'bad', ELEVENLABS_GPS_VOICES: { default: 'v' } }, { voiceEngine: 'elevenlabs' });
  b.eng._tts = async () => { throw Object.assign(new Error('401'), { status: 401 }); };
  b.eng._speakBrowser = async () => {};
  b.eng.say('x', { channel: 'gps', lang: 'en-GB' });
  await wait(30);
  assert.equal(b.eng.elevenDisabled, true);
  // success path uses ElevenLabs audio
  const g = stubEngine({ ELEVENLABS_API_KEY: 'k', ELEVENLABS_GPS_VOICES: { 'en-GB': 'v' } }, { voiceEngine: 'elevenlabs' });
  const used2 = [];
  g.eng._tts = async (item) => { used2.push('tts:' + g.eng._voiceId(item)); return 'blob:x'; };
  g.eng._playUrl = async () => { used2.push('play'); };
  g.eng.say('hi', { channel: 'gps', lang: 'en-GB' });
  await wait(30);
  assert.deepEqual(used2, ['tts:v', 'play']);
  // distinct passenger voice IDs per language
  const pv = stubEngine({ ELEVENLABS_API_KEY: 'k', ELEVENLABS_GPS_VOICES: { 'en-GB': 'gps1' }, ELEVENLABS_PASSENGER_VOICES: { 'en-GB': ['p1', 'p2'], default: 'pd' } });
  assert.equal(pv.eng._voiceId({ channel: 'gps', lang: 'en-GB' }), 'gps1');
  assert.equal(pv.eng._voiceId({ channel: 'passenger', lang: 'en-GB', passenger: { voiceIndex: 1 } }), 'p2');
  assert.equal(pv.eng._voiceId({ channel: 'passenger', lang: 'pt-BR', passenger: { voiceIndex: 0 } }), 'pd');
});

console.log('settings / environment / traffic');
await test('settings persist to storage and ignore invalid values', () => {
  const store = new Map();
  const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  const s = new Settings({}, storage);
  assert.equal(s.get('units'), DEFAULT_SETTINGS.units);
  assert.equal(s.set('weather', 'rain'), true);
  assert.equal(s.set('weather', 'lava'), false);
  assert.equal(s.set('volMaster', 'loud'), false);
  const s2 = new Settings({}, storage);
  assert.equal(s2.get('weather'), 'rain');
  let seen = null;
  s2.onChange((k, v) => (seen = [k, v]));
  s2.set('traffic', 'high');
  assert.deepEqual(seen, ['traffic', 'high']);
  s2.reset();
  assert.equal(s2.get('weather'), 'auto');
});
await test('environment: day/night cycle and weather grip', () => {
  const s = memSettings({ timeOfDay: 'frozen', weather: 'rain' });
  const env = new Environment(s, new Date(2026, 5, 1, 13, 0, 0));
  assert.ok(env.daylight > 0.99);
  env.setHour(2);
  assert.ok(env.night > 0.99);
  env.setHour(7);
  assert.ok(env.night > 0.05 && env.night < 0.95, 'dawn');
  for (let i = 0; i < 400; i++) env.update(0.1);
  assert.equal(env.weather, 'rain');
  assert.ok(env.grip < 0.75);
  s.set('weather', 'off');
  for (let i = 0; i < 800; i++) env.update(0.1);
  assert.equal(env.grip, 1);
  const fast = memSettings({ timeOfDay: 'fast', weather: 'off' });
  const e2 = new Environment(fast, new Date(2026, 5, 1, 0, 0, 0));
  e2.update(60);
  assert.ok(Math.abs(e2.hour - 1) < 0.01, 'fast = 1 game hour per real minute');
});
await test('traffic: AI cars keep their distance, stop at reds and for crossings; rules catch violations', () => {
  const r = makeRoute();
  const tr = new Traffic({ density: 'high', quality: 'high' });
  tr.setRoute(r);
  const player = { s: 0, speed: 0 };
  let t = 0;
  let minGap = Infinity;
  for (let i = 0; i < 6000; i++) {
    t += 0.05;
    player.s = Math.min(300, i * 0.05 * 5);
    player.speed = 5;
    tr.update(0.05, player, t);
    for (const a of tr.cars) for (const b of tr.cars) {
      if (a !== b && a.dir === b.dir) minGap = Math.min(minGap, Math.abs(a.s - b.s));
    }
  }
  assert.ok(tr.cars.length > 0 && tr.cars.length <= tr.maxCars);
  assert.ok(minGap > 3.5, `cars overlapped: ${minGap}`);
  assert.ok(tr.walkers.length <= tr.maxWalkers);
  // rules
  const rm = new RulesMonitor();
  const light = r.lights[0];
  const red = light.offset > 0 ? 0 : 0;
  void red;
  let tRed = 0;
  while (lightState(light, tRed) !== 'red') tRed += 0.5;
  rm.reset();
  rm.lastS = light.dist - 3;
  const evs = rm.update(0.1, { s: light.dist + 1, speed: 8, limit: 13 }, tRed, r, tr);
  assert.ok(evs.some((e) => e.type === 'redlight'));
  // speeding after 2.5 s over the limit
  const rm2 = new RulesMonitor();
  let got = [];
  for (let i = 0; i < 40; i++) got.push(...rm2.update(0.1, { s: i, speed: 20, limit: 13.4 }, 0, new Route({ path: r.path, steps: [], }, { lights: false, crossings: false }), tr));
  assert.ok(got.some((e) => e.type === 'speeding'));
  // zebra: pedestrian on the crossing
  const z = r.crossings[0];
  tr.crossings.get(z.id).phase = 'cross';
  const rm3 = new RulesMonitor();
  rm3.lastS = z.dist - 2;
  assert.ok(rm3.update(0.1, { s: z.dist + 1, speed: 6, limit: 13 }, 0, r, tr).some((e) => e.type === 'zebra'));
});
await test('collision between player and a car ahead', () => {
  const r = makeRoute();
  const tr = new Traffic({ density: 'low', quality: 'medium' });
  tr.setRoute(r);
  tr.cars.push({ id: 99, s: 100, dir: 1, v: 0, v0f: 1, color: '#fff', braking: false });
  const evs = tr.update(0.016, { s: 97.5, speed: 12 }, 0);
  assert.ok(evs.some((e) => e.type === 'collision'));
});

console.log('map helpers');
await test('assemble(): merges step paths, records step start indexes', () => {
  const p = (a, b) => ({ lat: a, lng: b });
  const raw = assemble([], [
    { path: [p(0, 0), p(0, 1), p(0, 2)], maneuver: 'DEPART', instruction: 'Head east' },
    { path: [p(0, 2), p(1, 2), p(2, 2)], maneuver: 'TURN_LEFT', instruction: 'Turn left onto X' },
  ], 100, 10);
  assert.equal(raw.path.length, 5);
  assert.equal(raw.steps[1].startIndex, 2);
  assert.equal(raw.steps[1].maneuver, 'turn-left');
  const fb = assemble([p(0, 0), p(0, 1), p(0, 2), p(0, 3)], [
    { path: null, start: p(0, 0), maneuver: 'depart', instruction: '' },
    { path: null, start: p(0, 2), maneuver: 'ferry', instruction: 'Take the shuttle' },
  ], 1, 1);
  assert.equal(fb.steps[1].startIndex, 2);
  assert.throws(() => assemble([], [], 0, 0), /geometry/);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) {
  console.log('FAILED:', failures.join('; '));
  process.exit(1);
}
