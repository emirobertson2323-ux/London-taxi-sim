/**
 * main.js - boots the game and runs the main loop.
 *
 * Flow: load config -> load Google Maps -> main menu -> "Start shift" ->
 *   waiting -> ride offer -> (accept) -> routing -> drive to pickup -> boarding ->
 *   routing -> drive to destination (meter running, passenger chatting) -> fare + rating -> waiting ...
 *
 * Module map:
 *   map.js (Google Maps + routing)   route.js (road geometry, limits, lights)   car.js (physics)
 *   traffic.js (AI + rules)          environment.js (clock, weather)             world.js (canvas drawing)
 *   fares.js (pricing, rating)       dialogue.js (passengers)                    navigation.js + phrases.js (GPS)
 *   voice.js (ElevenLabs/browser)    audio.js (sound effects)                    ui.js (DOM) settings.js (prefs)
 */
import { Settings } from './settings.js';
import { UI } from './ui.js';
import { loadGoogleMaps, MapController, onMapsAuthFailure } from './map.js';
import { Route } from './route.js';
import { Car } from './car.js';
import { Traffic, RulesMonitor, upcomingLight } from './traffic.js';
import { Environment } from './environment.js';
import { WorldRenderer, LANE_OFFSET } from './world.js';
import { GameAudio } from './audio.js';
import { VoiceEngine } from './voice.js';
import { Navigator } from './navigation.js';
import { NAV_LANG_CODES, NAV_LANGS } from './phrases.js';
import { DialogueManager, matchReplyStyle, REPLY_STYLES } from './dialogue.js';
import {
  mergeRules, makeRideRequest, calcFare, nextRequestDelay, RideScore, tipFor, DriverStats, ACCEPT_THRESHOLD,
} from './fares.js';
import { LOCATIONS, pickPickup, pickDestination, countryAt, driveSideFor, nearestLocation } from './locations.js';
import { haversine, MS_TO_MPH, M_PER_MILE, formatGBP, formatClock, clamp } from './util.js';

const cfg = window.TAXI_CONFIG || null;
const FAST_STEPS = [1, 5, 15, 40]; // autopilot time multipliers
const OFFER_SECONDS = 25;
const LONG_TRIP_M = 30 * M_PER_MILE;
const WEATHER_ICON = { clear: '☀️', drizzle: '🌦', rain: '🌧', fog: '🌫' };

/** Everything mutable about the running game lives here (also exposed as window.__taxi for QA). */
const G = {
  state: 'boot', // boot | menu | playing | paused
  phase: 'idle', // waiting | offer | routing | toPickup | boarding | onTrip
  t: 0, // real seconds since shift start (drives traffic-light phases)
  waitTimer: 0,
  offer: null,
  ride: null,
  fastIdx: 0,
  zoom: 18,
  zoomShift: 0,
  country: 'GB',
  driveSign: 1,
  lateral: 0,
  pedalBrake: 0,
  hudTimer: 0,
  miniTimer: 0,
  landmarkTimer: 0,
  lastRating: 4.8,
  routeErrors: 0,
  speedCooldown: {},
};

let settings; let ui; let mapCtl; let renderer; let audio; let voice; let nav; let dialogue;
let car; let traffic; let rules; let env; let stats; let fareRules;
const keys = new Set();

// ============================================================ boot

async function boot() {
  settings = new Settings(initialOverrides());
  ui = new UI(settings);
  window.__taxi = { G, settings };

  if (!cfg) {
    ui.showError({
      title: 'Google Maps API key missing',
      message: 'The config file js/config.js was not found, so the map cannot load.',
      steps: [
        'Copy <code>js/config.example.js</code> to <code>js/config.js</code>.',
        'Open <code>js/config.js</code> and paste your Google Maps API key into <code>GOOGLE_MAPS_API_KEY</code>.',
        'Make sure the Maps JavaScript API and the Directions API (or Routes API) are enabled for that key.',
        'Reload this page. See the README for details.',
      ],
    });
    return;
  }
  const key = cfg.GOOGLE_MAPS_API_KEY;
  if (!key || /YOUR_API_KEY|^\s*$/i.test(key)) {
    ui.showError({
      title: 'Google Maps API key not set',
      message: 'js/config.js exists, but GOOGLE_MAPS_API_KEY is empty or still the placeholder.',
      steps: [
        'Open <code>js/config.js</code> and paste your Google Maps API key.',
        'Enable the Maps JavaScript API and the Directions API (or Routes API) for the key, and allow <code>localhost</code> as an HTTP referrer.',
        'Reload this page.',
      ],
    });
    return;
  }

  onMapsAuthFailure(() =>
    ui.showError({
      title: 'Google rejected the API key',
      message: 'The Maps JavaScript API refused this key (invalid key, API not enabled, billing off, or referrer not allowed).',
      steps: [
        'Check the key in <code>js/config.js</code> for typos.',
        'In Google Cloud Console enable <b>Maps JavaScript API</b> and <b>Directions API</b> (or Routes API) and make sure billing is active.',
        'If the key is restricted by HTTP referrer, add <code>http://localhost:8000/*</code> (or your port).',
        'Open the browser console for the exact Google error code, then reload.',
      ],
    }));

  ui.setLoading('Loading Google Maps…');
  try {
    await loadGoogleMaps(key);
    mapCtl = new MapController(document.getElementById('map'), { mapId: cfg.MAP_ID });
    await mapCtl.init();
  } catch (e) {
    ui.showError({
      title: 'Could not load Google Maps',
      message: String((e && e.message) || e),
      steps: ['Check your internet connection and any ad/script blockers.', 'Check the API key in <code>js/config.js</code>.', 'Reload this page.'],
    });
    return;
  }

  setupSystems();
  await voice.init();
  ui.setVoiceNote(voice.hasKey ? 'ElevenLabs key found.' : 'No ElevenLabs key in config.js - the browser voice is used.');
  ui.setLoading(null);
  ui.showScreen('main');
  ui.setMenuReady(true, voice.synth ? '' : 'This browser has no speech synthesis: GPS will be silent (text still shows).');
  G.state = 'menu';
}

function initialOverrides() {
  const o = {};
  if (cfg && NAV_LANG_CODES.includes(cfg.DEFAULT_LANGUAGE)) o.gpsLang = cfg.DEFAULT_LANGUAGE;
  if (cfg && cfg.ELEVENLABS_API_KEY && !/^YOUR_/.test(cfg.ELEVENLABS_API_KEY)) o.voiceEngine = 'elevenlabs';
  else o.voiceEngine = 'browser';
  return o;
}

function setupSystems() {
  fareRules = mergeRules(cfg.FARE || {});
  renderer = new WorldRenderer({
    world: document.getElementById('world-canvas'),
    fx: document.getElementById('fx-canvas'),
    mini: document.getElementById('minimap'),
  });
  renderer.setQuality(settings.get('quality'));
  audio = new GameAudio(settings);
  voice = new VoiceEngine({ config: cfg, settings, onNotice: (m, k) => ui.toast(m, k || 'warn') });
  car = new Car({ maxSpeedMs: (cfg.MAX_SPEED_MPH || 60) / MS_TO_MPH });
  traffic = new Traffic({ density: settings.get('traffic'), quality: settings.get('quality') });
  rules = new RulesMonitor();
  env = new Environment(settings);
  stats = new DriverStats();

  nav = new Navigator({
    lang: settings.get('gpsLang'),
    speak: (text, o) => voice.say(text, { channel: 'gps', lang: o.lang, interrupt: !!o.interrupt }),
  });
  dialogue = new DialogueManager({
    say: (text, o) => voice.say(text, { channel: 'passenger', lang: o.lang, passenger: o.passenger }),
    getLang: () => settings.get('gpsLang'),
    onLog: (entry) => ui.addChat(entry),
    onMood: () => G.ride && ui.setMood(G.ride.request.passenger),
    onPrompt: (on) => ui.setPrompt(on),
  });

  settings.onChange(onSettingChanged);
  bindUi();
  bindKeys();
  window.addEventListener('resize', () => renderer.resize());
  document.addEventListener('visibilitychange', () => document.hidden && G.state === 'playing' && pauseGame());
  setupMic();
  Object.assign(window.__taxi, { car, traffic, env, stats, nav, voice, dialogue, mapCtl, renderer });
}

function onSettingChanged(key, value) {
  switch (key) {
    case 'gpsLang': nav.setLanguage(value); break; // re-announces the next instruction at once
    case 'quality': renderer.setQuality(value); traffic.quality = value; break;
    case 'traffic': traffic.density = value; break;
    case 'volMaster': case 'volSfx': audio.applyVolume(); voice.refreshVolume(); break;
    case 'volGps': case 'volPassenger': voice.refreshVolume(); break;
    case 'gpsVoiceOn': if (!value) voice.stop('gps'); break;
    case 'passengerVoiceOn': if (!value) voice.stop('passenger'); break;
    case 'voiceReply': setupMic(); break;
    default:
  }
}

// ============================================================ UI + input wiring

function bindUi() {
  ui.on('start', startShift);
  ui.on('resume', resumeGame);
  ui.on('pause', pauseGame);
  ui.on('quit', endShift);
  ui.on('accept', acceptOffer);
  ui.on('decline', () => declineOffer('declined'));
  ui.on('reply', (style) => dialogue.reply(style));
  ui.on('lang', (code) => settings.set('gpsLang', code));
  ui.on('toggleEngine', toggleEngine);
  ui.on('toggleMute', toggleMute);
  ui.on('fast', cycleFast);
  ui.on('mic', toggleMic);
  ui.on('retry', () => location.reload());
  ui.on('dismiss', () => { if (G.state === 'paused') ui.showScreen('pause'); else ui.hideScreens(); });
  ui.on('resetSettings', () => settings.reset(initialOverrides()));
}

function bindKeys() {
  const drive = new Set(['KeyW', 'KeyS', 'ArrowUp', 'ArrowDown', 'Space']);
  window.addEventListener('keydown', (e) => {
    if (e.target && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.code !== 'Escape') return;
    if (drive.has(e.code)) e.preventDefault();
    if (e.repeat) { keys.add(e.code); return; }
    keys.add(e.code);
    if (G.state === 'boot') return;
    if (G.state === 'menu') {
      if (e.code === 'Escape' && ui.current && ui.current !== 'main') ui.showScreen('main');
      return;
    }
    switch (e.code) {
      case 'Escape': case 'KeyP':
        if (G.state === 'paused') {
          if (ui.current === 'pause') resumeGame();
          else ui.showScreen('pause');
        } else pauseGame();
        return;
      default:
    }
    if (G.state !== 'playing') return;
    switch (e.code) {
      case 'KeyH': audio.horn(); break;
      case 'KeyY': case 'Enter': if (G.phase === 'offer') acceptOffer(); break;
      case 'KeyN': if (G.phase === 'offer') declineOffer('declined'); break;
      case 'Digit1': case 'Numpad1': dialogue.reply(REPLY_STYLES[0]); break;
      case 'Digit2': case 'Numpad2': dialogue.reply(REPLY_STYLES[1]); break;
      case 'Digit3': case 'Numpad3': dialogue.reply(REPLY_STYLES[2]); break;
      case 'Digit4': case 'Numpad4': dialogue.reply(REPLY_STYLES[3]); break;
      case 'KeyL': {
        const i = NAV_LANG_CODES.indexOf(settings.get('gpsLang'));
        settings.set('gpsLang', NAV_LANG_CODES[(i + 1) % NAV_LANG_CODES.length]);
        break;
      }
      case 'KeyV': toggleEngine(); break;
      case 'KeyM': toggleMute(); break;
      case 'KeyF': cycleFast(); break;
      case 'KeyR': toggleMic(); break;
      case 'Equal': case 'NumpadAdd': G.zoom = clamp(G.zoom + 1, 16, 20); break;
      case 'Minus': case 'NumpadSubtract': G.zoom = clamp(G.zoom - 1, 16, 20); break;
      default:
    }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());
}

function toggleEngine() {
  const next = settings.get('voiceEngine') === 'elevenlabs' ? 'browser' : 'elevenlabs';
  settings.set('voiceEngine', next);
  if (next === 'elevenlabs' && !voice.hasKey) ui.toast('No ElevenLabs key set in js/config.js - using the browser voice.', 'warn');
  else ui.toast(`Voice engine: ${next === 'elevenlabs' ? 'ElevenLabs' : 'Browser'}`);
}

function toggleMute() {
  settings.set('gpsVoiceOn', !settings.get('gpsVoiceOn'));
  ui.toast(settings.get('gpsVoiceOn') ? 'GPS voice on' : 'GPS voice muted');
}

// ------------------------------------------------ voice replies (SpeechRecognition)

let recognition = null;
function micSupported() {
  return !!(window.SpeechRecognition || window.webkitSpeechRecognition);
}
function setupMic() {
  ui.setMicAvailable(settings.get('voiceReply') && micSupported() && !!G.ride && dialogue.active,
    settings.get('voiceReply') && !micSupported() ? 'Speech recognition is not supported in this browser.' : '');
}
function toggleMic() {
  if (!settings.get('voiceReply')) return ui.toast('Enable "Voice replies" in Settings first.', 'warn');
  if (!micSupported()) return ui.toast('This browser has no speech recognition - use the buttons or keys 1-4.', 'warn');
  if (!dialogue.active) return;
  if (recognition) { recognition.abort(); return; }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  recognition = new SR();
  recognition.lang = settings.get('gpsLang');
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  ui.setMicAvailable(true, '🎙 Listening…');
  recognition.onresult = (e) => {
    const text = e.results[0][0].transcript;
    const style = matchReplyStyle(text, settings.get('gpsLang'));
    ui.toast(`Heard "${text}" - sending the "${style}" reply`);
    dialogue.reply(style);
  };
  recognition.onerror = (e) => ui.setMicAvailable(true, `Mic: ${e.error}`);
  recognition.onend = () => { recognition = null; setupMic(); };
  try { recognition.start(); } catch (e) { recognition = null; }
}

// ============================================================ shift lifecycle

function startShift() {
  audio.init();
  const cityId = ui.startCity || 'London';
  const spot = LOCATIONS.find((l) => l.city === cityId) || LOCATIONS[0];
  car.place({ lat: spot.lat, lng: spot.lng }, 0);
  car.distanceTravelled = 0;
  stats = new DriverStats();
  env = new Environment(settings);
  traffic.clear();
  rules.reset();
  Object.assign(window.__taxi, { stats, env });
  G.t = 0; G.fastIdx = 0; G.ride = null; G.offer = null; G.zoom = 18; G.lateral = 0; G.lastRating = stats.rating;
  G.country = countryAt(car.pos);
  mapCtl.clearRoute();
  mapCtl.setView(car.pos, G.zoom);
  ui.hideScreens();
  ui.showHud(true);
  ui.hideOffer(); ui.hideDialogue(); ui.hideSummary();
  G.state = 'playing';
  setPhase('waiting', 2.5);
  ui.toast(`Shift started in ${cityId}. Drive safe!`);
  if (!G.running) {
    G.running = true;
    G.last = performance.now();
    requestAnimationFrame(frame);
  }
}

function endShift() {
  if (G.ride) abortRide();
  voice.stop();
  audio.silenceEngine();
  traffic.clear();
  mapCtl.clearRoute();
  ui.hideOffer(); ui.hideDialogue(); ui.hideSummary(); ui.showHud(false);
  const msg = `Shift over: ${formatGBP(stats.earnings)} earned in ${stats.trips} trip${stats.trips === 1 ? '' : 's'}, rating ${stats.rating.toFixed(2)}.`;
  G.state = 'menu';
  G.phase = 'idle';
  audio.setPaused(false);
  ui.showScreen('main');
  ui.setMenuReady(true, msg);
}

function pauseGame() {
  if (G.state !== 'playing') return;
  G.state = 'paused';
  voice.pause();
  audio.setPaused(true);
  ui.showScreen('pause');
}
function resumeGame() {
  if (G.state !== 'paused') return;
  G.state = 'playing';
  G.last = performance.now();
  ui.hideScreens();
  voice.resume();
  audio.setPaused(false);
}

function setPhase(phase, waitSeconds = 0) {
  G.phase = phase;
  if (phase === 'waiting') G.waitTimer = waitSeconds;
}

// ============================================================ ride requests

const fmt = () => {
  const useKm = unitsAreKm();
  return {
    money: formatGBP,
    dist: (m) => (useKm ? `${(m / 1000).toFixed(1)} km` : `${(m / M_PER_MILE).toFixed(1)} mi`),
    time: (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`),
  };
};

function unitsAreKm() {
  const u = settings.get('units');
  return u === 'kmh' || (u === 'auto' && G.country !== 'GB');
}

function makeOffer() {
  const includeAirports = !!cfg.INCLUDE_HEATHROW;
  const pickup = pickPickup(car.pos, { includeAirports });
  const dest = pickDestination(pickup, { includeAirports });
  const req = makeRideRequest(fareRules, pickup, dest, { rating: stats.rating, lang: settings.get('gpsLang'), expiresIn: OFFER_SECONDS });
  const f = fmt();
  G.offer = { req, left: OFFER_SECONDS, tripRaw: null, tripPromise: null, cancelled: false };
  const away = haversine(car.pos, pickup);
  ui.showOffer(req, { ...f, away: `📍 ${f.dist(away)} to pickup` });
  G.offer.fmt = { ...f, away: `📍 ${f.dist(away)} to pickup` };
  audio.requestPing();
  setPhase('offer');
  if (cfg.PREFETCH_TRIP_ROUTE !== false) prefetchTrip(G.offer);
}

/** Ask Directions for the real pickup -> destination route so the card shows exact figures. */
function prefetchTrip(offer) {
  const { pickup, destination } = offer.req;
  offer.tripPromise = mapCtl.getRoute({ lat: pickup.lat, lng: pickup.lng }, { lat: destination.lat, lng: destination.lng })
    .then((raw) => {
      offer.tripRaw = raw;
      if (G.offer !== offer || offer.cancelled) return;
      const req = offer.req;
      const intl = pickup.country !== destination.country;
      const fare = calcFare(fareRules, { meters: raw.distanceMeters, seconds: raw.durationSec, surge: req.surge, international: intl });
      req.estimate = { distanceM: raw.distanceMeters, durationS: raw.durationSec, fare: fare.total, international: intl, exact: true };
      ui.updateOffer(req, offer.fmt);
      G.routeErrors = 0;
      return raw;
    })
    .catch((e) => {
      offer.tripError = e;
      if (G.offer !== offer || offer.cancelled) return;
      handleRouteError(e, 'offer');
    });
}

/** Route problems: not drivable -> polite auto-decline (no rating penalty); API problems -> error screen. */
function handleRouteError(e, where) {
  const code = e && e.code;
  if (code === 'ZERO_RESULTS') {
    ui.toast("That trip isn't drivable by road (no route found) - request cancelled, no penalty.", 'warn');
  } else if (code === 'DENIED') {
    ui.showError({
      title: 'Routing is not available for this API key',
      message: 'Google refused the route request. The Directions API (or Routes API) is probably not enabled for your key.',
      steps: [
        'In Google Cloud Console enable <b>Directions API</b> and/or <b>Routes API</b> for the project that owns the key.',
        'If the key is restricted to specific APIs, add those APIs to its allowed list.',
        'Reload this page.',
      ],
      dismissable: true,
    });
    G.state = 'paused';
  } else if (code === 'LIMIT') {
    ui.toast('Google routing quota reached - try again in a moment.', 'warn');
  } else {
    ui.toast(`Routing failed (${(e && e.message) || 'unknown error'}) - request cancelled.`, 'warn');
  }
  G.routeErrors++;
  if (where === 'offer') {
    cancelOffer();
    setPhase('waiting', 3 + Math.random() * 3);
  } else if (G.ride) {
    abortRide();
    setPhase('waiting', 3);
  }
}

function cancelOffer() {
  if (G.offer) G.offer.cancelled = true;
  G.offer = null;
  ui.hideOffer();
}

function declineOffer(kind) {
  if (G.phase !== 'offer' || !G.offer) return;
  const res = stats.recordOffer(kind);
  cancelOffer();
  audio.decline();
  if (kind === 'expired') ui.toast('Request expired - counted as a soft decline.', 'warn');
  reportAcceptance(res.penalty);
  setPhase('waiting', nextRequestDelay(stats.rating));
}

function reportAcceptance(penalty) {
  const pct = Math.round(stats.acceptanceRate * 100);
  if (penalty > 0) ui.toast(`Acceptance rate ${pct}% (below ${Math.round(ACCEPT_THRESHOLD * 100)}%): rating −${penalty.toFixed(2)}`, 'bad');
  checkRatingDrop();
}

function checkRatingDrop() {
  const r = stats.rating;
  if (r < 4.5 && G.lastRating >= 4.5) ui.toast('Your rating is low: you will now get fewer ride requests.', 'bad');
  if (r >= 4.5 && G.lastRating < 4.5) ui.toast('Rating recovered - requests are coming back.', 'good');
  G.lastRating = r;
}

function acceptOffer() {
  if (G.phase !== 'offer' || !G.offer) return;
  const offer = G.offer;
  stats.recordOffer('accepted');
  ui.hideOffer();
  G.offer = null;
  G.ride = {
    request: offer.req,
    tripRaw: offer.tripRaw,
    tripPromise: offer.tripPromise,
    score: new RideScore(),
    pickupRoute: null,
    tripRoute: null,
    pickupSim: 0,
    tripSim: 0,
    meterMeters: 0,
    smoothFor: 0,
    stage: 'pickup',
  };
  setPhase('routing');
  const { pickup } = offer.req;
  mapCtl.getRoute(car.pos, { lat: pickup.lat, lng: pickup.lng })
    .then((raw) => {
      if (!G.ride) return;
      G.ride.pickupRoute = new Route(raw);
      beginLeg(G.ride.pickupRoute, raw, 'pickup');
    })
    .catch((e) => handleRouteError(e, 'ride'));
}

/** Start driving a route (pickup leg or trip leg). */
function beginLeg(route, raw, kind) {
  const ride = G.ride;
  car.setRoute(route);
  nav.setRoute(route, { kind, destinationName: kind === 'pickup' ? ride.request.pickup.name : ride.request.destination.name });
  mapCtl.drawRoute(raw.path);
  traffic.setRoute(route);
  rules.reset();
  G.fastIdx = 0;
  setPhase(kind === 'pickup' ? 'toPickup' : 'onTrip');
  if (kind === 'pickup' && route.length < 15) arriveAtPickup(); // already there
}

function arriveAtPickup() {
  const ride = G.ride;
  G.phase = 'boarding';
  G.boardTimer = 2.6;
  audio.pickupChime();
  ui.toast(`${ride.request.passenger.name} is getting in…`, 'good');
}

function startTrip() {
  const ride = G.ride;
  setPhase('routing');
  const { destination } = ride.request;
  const reuse = ride.tripRaw && haversine(ride.tripRaw.path[0], car.pos) < 180;
  const p = reuse ? Promise.resolve(ride.tripRaw)
    : mapCtl.getRoute(car.pos, { lat: destination.lat, lng: destination.lng });
  p.then((raw) => {
    if (!G.ride) return;
    ride.tripRoute = new Route(raw);
    ride.tripRaw = raw;
    beginLeg(ride.tripRoute, raw, 'dropoff');
    ride.stage = 'trip';
    ui.showDialogue(ride.request.passenger); // open (and clear) the chat first, then let them speak
    dialogue.startRide(ride.request.passenger, { destName: destination.name });
    setupMic();
  }).catch((e) => handleRouteError(e, 'ride'));
}

function finishTrip() {
  const ride = G.ride;
  const req = ride.request;
  const route = ride.tripRoute;
  const intl = req.pickup.country !== req.destination.country;
  const fare = calcFare(fareRules, { meters: ride.meterMeters, seconds: ride.tripSim, surge: req.surge, international: intl });
  const mood = dialogue.endRide();
  const etaRatio = ride.tripSim / Math.max(45, route.durationSec);
  const pickupRatio = ride.pickupSim / Math.max(45, ride.pickupEta || 45);
  const stars = ride.score.stars({ mood, etaRatio, pickupRatio });
  const long = ride.meterMeters >= LONG_TRIP_M;
  const tip = tipFor(stars, mood, fare.total, { long });
  const before = stats.rating;
  stats.recordRide({ stars, fare: fare.total, tip, long });
  audio.kaChing();
  const f = fmt();
  const lines = [
    ['Fare', formatGBP(fare.total)],
    ['Tip', formatGBP(tip)],
    ['Distance', f.dist(ride.meterMeters)],
    ['Time', formatClock(ride.tripSim)],
  ];
  if (ride.score.fines) lines.push(['Fines', `−${formatGBP(ride.score.fines)}`]);
  lines.push(['Rating', `${before.toFixed(2)} → ${stats.rating.toFixed(2)}`]);
  ui.showSummary({ title: stars >= 4.5 ? 'Great ride!' : stars >= 3.5 ? 'Ride complete' : 'Rough ride', stars, lines });
  const notes = [];
  if (etaRatio <= 1.15) notes.push('on time');
  if (ride.score.count('collision') + ride.score.count('redlight') === 0) notes.push('safe driving');
  if (long) notes.push('long trip bonus');
  ui.toast(`${stars.toFixed(1)}★ from ${req.passenger.name}${notes.length ? ' - ' + notes.join(', ') : ''}`, stars >= 4 ? 'good' : 'bad');
  checkRatingDrop();
  ui.hideDialogue();
  mapCtl.clearRoute();
  traffic.clear();
  car.place(car.pos, car.heading);
  nav.clear();
  G.ride = null;
  G.fastIdx = 0;
  setPhase('waiting', nextRequestDelay(stats.rating));
  setupMic();
}

function abortRide() {
  dialogue.abort();
  ui.hideDialogue();
  mapCtl.clearRoute();
  traffic.clear();
  car.place(car.pos, car.heading);
  nav.clear();
  voice.stop();
  G.ride = null;
  G.fastIdx = 0;
}

// ============================================================ penalties

/**
 * Apply a rule break: fine + ride-rating deduction + feedback.
 * @param {'speeding'|'redlight'|'zebra'|'collision'|'cornering'|'harshBrake'} type
 */
function penalise(type, level = 0, text = '') {
  const cd = G.speedCooldown;
  if (cd[type] > G.t) return;
  cd[type] = G.t + (type === 'harshBrake' ? 6 : type === 'cornering' ? 4 : 1);
  const score = G.ride ? G.ride.score : new RideScore();
  const { fine } = score.add(type, level);
  if (fine) stats.recordFine(fine);
  const label = {
    speeding: 'Speeding', redlight: 'Ran a red light', zebra: 'Failed to give way at a crossing',
    collision: level ? 'Bumped another car' : 'Collision', cornering: 'Cornering too fast', harshBrake: 'Harsh braking',
  }[type];
  ui.ruleBanner(`${text || label}${fine ? ` · fine ${formatGBP(fine)}` : ''}`);
  if (fine) audio.fine();
  if (dialogue.active) dialogue.event(type === 'collision' && level ? 'bump' : type);
}

// ============================================================ main loop

function frame(now) {
  requestAnimationFrame(frame);
  if (G.state === 'boot' || G.state === 'menu') return;
  const dt = Math.min(0.05, (now - G.last) / 1000);
  G.last = now;
  if (G.state !== 'playing') return;
  update(dt);
  render(dt);
}

function update(dt) {
  G.t += dt;
  env.update(dt);

  // ---- phase machine
  if (G.phase === 'waiting') {
    G.waitTimer -= dt;
    if (G.waitTimer <= 0) makeOffer();
  } else if (G.phase === 'offer' && G.offer) {
    G.offer.left -= dt;
    ui.setOfferTimer(G.offer.left, OFFER_SECONDS);
    if (G.offer.left <= 0) declineOffer('expired');
  } else if (G.phase === 'boarding') {
    G.boardTimer -= dt;
    if (G.boardTimer <= 0) startTrip();
  }

  // ---- country / driving side
  G.countryTimer = (G.countryTimer || 0) - dt;
  if (G.countryTimer <= 0) {
    G.countryTimer = 0.5;
    const c = countryAt(car.pos);
    if (c !== G.country) {
      G.country = c;
      G.driveSign = driveSideFor(c);
      ui.toast(c === 'GB' ? 'Driving on the left' : 'Driving on the right', 'warn');
    }
  }
  const lateralTarget = G.driveSign * LANE_OFFSET;
  G.lateral += (lateralTarget - G.lateral) * Math.min(1, dt * 0.8);

  // ---- driving
  const route = car.route;
  const driving = route && (G.phase === 'toPickup' || G.phase === 'onTrip');
  const fastMult = driving ? FAST_STEPS[G.fastIdx] : 1;
  const simDt = dt * fastMult;
  const input = readInput(dt);
  const prevSpeed = car.speed;
  if (driving || car.speed > 0) {
    const n = Math.max(1, Math.ceil(simDt / 0.1));
    const sub = simDt / n;
    for (let i = 0; i < n; i++) {
      const ctl = fastMult > 1 ? { target: Math.min(route.limitAt(car.s) * 0.97, car.maxSpeed), throttle: 0, brake: 0 } : input;
      const out = car.update(sub, ctl, { grip: env.grip, assist: settings.get('corneringAssist') });
      if (fastMult === 1) {
        for (const ev of out.events) {
          if (ev.type === 'cornering') { penalise('cornering', ev.severity - 1); audio.skid(); }
        }
      }
    }
  }

  // ---- ride accounting
  if (G.ride && driving) {
    if (G.phase === 'toPickup') G.ride.pickupSim += simDt;
    else {
      G.ride.tripSim += simDt;
      G.ride.meterMeters += car.speed * simDt;
    }
    if (G.phase === 'toPickup' && G.ride.pickupEta === undefined) G.ride.pickupEta = route.durationSec;
  }

  // ---- autopilot hand-back near the end of the route
  if (G.fastIdx > 0 && (!driving || car.remaining < 700)) {
    G.fastIdx = 0;
    if (driving) ui.toast('Autopilot off - you have control for the final stretch.');
  }

  // ---- traffic, rules, navigation, dialogue (skipped while fast-forwarding)
  if (driving) {
    const limit = route.limitAt(car.s);
    if (fastMult === 1) {
      if (settings.get('traffic') !== 'off') {
        for (const ev of traffic.update(dt, { s: car.s, speed: car.speed }, G.t)) {
          if (ev.type === 'collision') { car.impact(ev.car.v * 0.4); audio.crash(true); penalise('collision', 0); }
          else { car.impact(Math.min(car.speed, ev.car.v)); audio.crash(false); penalise('collision', 1); }
        }
        const hard = prevSpeed > 6 && (prevSpeed - car.speed) / dt > 6.5;
        if (hard && !nearObstacle()) penalise('harshBrake');
      }
      for (const ev of rules.update(dt, { s: car.s, speed: car.speed, limit }, G.t, route, traffic)) {
        if (ev.type === 'speeding') penalise('speeding', ev.level, `Speeding (${speedText(car.speed)} in a ${speedText(limit)} zone)`);
        else penalise(ev.type);
      }
    }
    nav.update(car.s, car.speed);
    if (G.ride && G.phase === 'onTrip' && dialogue.active) {
      G.landmarkTimer -= dt;
      if (G.landmarkTimer <= 0) {
        G.landmarkTimer = 1.5;
        G.landmark = nearestLocation(car.pos, 130);
      }
      dialogue.update(dt, { speed: car.speed, limit, landmark: G.landmark, road: route.stepAt(car.s).street });
      G.ride.smoothFor += dt;
      if (G.ride.smoothFor > 45) { G.ride.smoothFor = 0; dialogue.event('smooth'); }
    }
    // arrival
    if (car.remaining < 0.6 && car.speed < 0.6) {
      if (G.phase === 'toPickup') arriveAtPickup();
      else if (G.phase === 'onTrip') finishTrip();
    }
  }

  // ---- sound
  audio.updateEngine(car.speed / car.maxSpeed, driving ? input.throttle : 0);
  audio.updateWeather(dt, env.weather, env.intensity);
}

function nearObstacle() {
  return traffic.cars.some((c) => c.dir === 1 && c.s > car.s && c.s - car.s < 22);
}

function readInput(dt) {
  const up = keys.has('KeyW') || keys.has('ArrowUp');
  const down = keys.has('KeyS') || keys.has('ArrowDown');
  const target = down ? 1 : 0;
  // brake pedal ramps up so a quick tap is gentle (full braking takes ~0.3 s)
  G.pedalBrake += (target - G.pedalBrake) * Math.min(1, dt * (target ? 6 : 14));
  return { throttle: up ? 1 : 0, brake: G.pedalBrake, handbrake: keys.has('Space') };
}

function cycleFast() {
  if (!car.route || !(G.phase === 'toPickup' || G.phase === 'onTrip')) return;
  if (car.remaining < 3000 && G.fastIdx === 0) return ui.toast('Autopilot is for long stretches (3+ km remaining).', 'warn');
  G.fastIdx = (G.fastIdx + 1) % FAST_STEPS.length;
  ui.toast(G.fastIdx ? `Autopilot ×${FAST_STEPS[G.fastIdx]} (traffic and rules paused)` : 'Autopilot off');
}

// ============================================================ rendering

const speedText = (ms) => `${unitsAreKm() ? Math.round(ms * 3.6) : Math.round(ms * MS_TO_MPH)}`;

function limitSign(ms) {
  if (unitsAreKm()) return String(Math.round((ms * 3.6) / 10) * 10);
  return String(Math.round((ms * MS_TO_MPH) / 5) * 5);
}

function render(dt) {
  const route = car.route;
  const onRoute = !!route && (G.phase === 'toPickup' || G.phase === 'onTrip');
  const fast = onRoute && G.fastIdx > 0;
  // camera: zoom out a notch at speed, further during autopilot
  const wantShift = fast ? 3 : car.speed > 22 ? 1 : car.speed < 17 ? 0 : G.zoomShift;
  G.zoomShift = wantShift;
  const zoom = clamp(G.zoom - G.zoomShift, 13, 20);
  const rotate = !!(cfg && cfg.ROTATE_MAP && cfg.MAP_ID); // rotation needs a vector map (MAP_ID)
  mapCtl.setNight(env.night > 0.55);
  mapCtl.setView(car.pos, zoom, rotate ? car.heading : null);
  const actualZoom = (mapCtl.map && mapCtl.map.getZoom && mapCtl.map.getZoom()) || zoom;
  renderer.setCamera(car.pos, actualZoom, rotate ? car.heading : 0);

  const scene = buildScene(route, onRoute, fast);
  renderer.drawWorld(scene);
  renderer.drawFx(scene, dt);

  G.miniTimer -= dt;
  if (G.miniTimer <= 0) { G.miniTimer = 0.1; renderer.drawMini(scene); }
  G.hudTimer -= dt;
  if (G.hudTimer <= 0) { G.hudTimer = 0.1; updateHud(route, onRoute); }
}

function buildScene(route, onRoute, fast) {
  const pins = [];
  if (G.ride) {
    const r = G.ride.request;
    if (G.phase === 'toPickup' || G.phase === 'routing' || G.phase === 'boarding') pins.push({ kind: 'pickup', pos: r.pickup, label: r.pickup.name });
    if (G.phase === 'onTrip') pins.push({ kind: 'dest', pos: r.destination, label: r.destination.name });
  }
  const lightsOn = env.night > 0.3 || (env.weather !== 'clear' && env.intensity > 0.5);
  return {
    route: onRoute ? route : null,
    s: car.s,
    t: G.t,
    car: { pos: car.pos, heading: car.heading, speed: car.speed, braking: car.braking, skid: car.skidding, lateral: G.lateral },
    cars: traffic.cars,
    walkers: traffic.walkers,
    crossingStates: traffic.crossings,
    showTraffic: onRoute && !fast && settings.get('traffic') !== 'off',
    driveSign: G.driveSign,
    pins,
    night: env.night,
    lightsOn,
    weather: env.weather,
    weatherIntensity: env.intensity,
    visibility: env.visibility,
  };
}

function updateHud(route, onRoute) {
  const f = fmt();
  const limitMs = onRoute ? route.limitAt(car.s) : 13.4;
  const spd = unitsAreKm() ? car.speed * 3.6 : car.speed * MS_TO_MPH;
  const ride = G.ride;
  let status = 'Waiting for a ride request…';
  if (G.phase === 'offer') status = 'New ride request!';
  else if (G.phase === 'routing') status = 'Planning route…';
  else if (G.phase === 'toPickup') status = `Pick up ${ride.request.passenger.name} at ${ride.request.pickup.name}`;
  else if (G.phase === 'boarding') status = 'Passenger boarding…';
  else if (G.phase === 'onTrip') status = `Taking ${ride.request.passenger.name} to ${ride.request.destination.name}`;

  const meter = { show: false };
  if (ride && G.phase === 'onTrip') {
    const req = ride.request;
    const intl = req.pickup.country !== req.destination.country;
    const fare = calcFare(fareRules, { meters: ride.meterMeters, seconds: ride.tripSim, surge: req.surge, international: intl });
    Object.assign(meter, {
      show: true,
      fare: formatGBP(fare.total),
      dist: f.dist(ride.meterMeters),
      time: formatClock(ride.tripSim),
      surge: req.surge > 1 ? `×${req.surge.toFixed(1)}` : '',
      dest: `→ ${req.destination.name}`,
    });
  }

  const light = onRoute && G.fastIdx === 0 ? upcomingLight(route, car.s, G.t) : null;
  const next = onRoute ? nav.next(car.s) : null;
  const canFast = onRoute && (car.remaining > 3000 || G.fastIdx > 0);
  const step = onRoute ? route.stepAt(car.s) : null;
  const engine = voice.engine === 'elevenlabs' ? '🗣 ElevenLabs' : '🗣 Browser';

  ui.updateHud({
    status,
    where: step ? (step.street || step.ref || '') : '',
    clock: env.clockString(),
    weatherIcon: (env.night > 0.55 ? '🌙 ' : '') + (WEATHER_ICON[env.weather] || ''),
    earnings: formatGBP(stats.earnings),
    rating: `${stats.rating.toFixed(2)} ★`,
    accept: `${Math.round(stats.acceptanceRate * 100)}%`,
    trips: stats.trips,
    speed: Math.round(spd),
    unit: unitsAreKm() ? 'km/h' : 'mph',
    throttle: car.speed / car.maxSpeed,
    limit: limitSign(limitMs),
    over: onRoute && car.speed > limitMs + Math.max(2.2, limitMs * 0.1),
    meter,
    fast: { show: canFast, label: G.fastIdx ? `⏩ Autopilot ×${FAST_STEPS[G.fastIdx]}` : '⏩ Autopilot off' },
    light: light ? { state: light.state, text: `${Math.round(light.distance)} m` } : null,
    nav: next ? { icon: next.icon, text: next.text, sub: `in ${next.distanceText}` } : null,
    engineLabel: engine,
    muteLabel: settings.get('gpsVoiceOn') ? `🔊 ${NAV_LANGS[settings.get('gpsLang')].short}` : '🔇 GPS',
  });
}

// ============================================================ go

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
