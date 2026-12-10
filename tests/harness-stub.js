/**
 * Browser test harness (no API key needed). Replaces config.js with a FAKE
 * `google.maps` (straight-line "roads"), a fake speechSynthesis / Audio / fetch,
 * then drives the real game code through a whole ride and records results.
 *
 *   node tests/run-browser-tests.mjs        (starts a server + headless Chrome)
 *
 * Query options: ?eleven=ok | ?eleven=fail   (exercise the ElevenLabs path)
 */
(function () {
  const q = new URLSearchParams(location.search);
  const eleven = q.get('eleven');
  window.TAXI_CONFIG = {
    GOOGLE_MAPS_API_KEY: 'TEST_KEY',
    DEFAULT_LANGUAGE: 'en-GB',
    ...(eleven ? {
      ELEVENLABS_API_KEY: 'sk_test_key',
      ELEVENLABS_MODEL: 'eleven_multilingual_v2',
      ELEVENLABS_GPS_VOICES: { 'pt-BR': 'GPS_PT', 'en-US': 'GPS_US', 'en-GB': 'GPS_GB' },
      ELEVENLABS_PASSENGER_VOICES: { 'pt-BR': 'PAX_PT', 'en-US': 'PAX_US', 'en-GB': ['PAX_GB1', 'PAX_GB2'] },
    } : {}),
  };
  const stub = (window.__stub = { routeCalls: [], failNext: null, detour: false, speech: [], overlap: 0, fetches: [], audioPlays: 0, errors: [] });

  // Headless Chrome's virtual-time mode barely fires requestAnimationFrame, so drive frames from timers.
  window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);

  window.addEventListener('error', (e) => stub.errors.push(String(e.message)));
  window.addEventListener('unhandledrejection', (e) => stub.errors.push('unhandled: ' + String(e.reason && e.reason.message || e.reason)));

  // ---------------------------------------------------------------- fake speech
  let current = null;
  const synth = {
    voices: [
      { name: 'Fake UK Voice', lang: 'en-GB', localService: true },
      { name: 'Fake UK Voice 2', lang: 'en-GB', localService: true },
      { name: 'Fake US Voice', lang: 'en-US', localService: true },
      { name: 'Fake BR Voice', lang: 'pt-BR', localService: true },
    ],
    getVoices() { return this.voices; },
    addEventListener() {},
    cancel() { current = null; },
    pause() {}, resume() {},
    speak(u) {
      if (current) stub.overlap++;
      current = u;
      stub.speech.push({ text: u.text, lang: u.lang, voice: u.voice && u.voice.name, pitch: u.pitch, pax: u.pitch !== 1, t: performance.now() });
      setTimeout(() => { if (current === u) { current = null; u.onend && u.onend(); } }, 300);
    },
  };
  // speechSynthesis is an accessor on window, so plain assignment would silently fail
  Object.defineProperty(window, 'speechSynthesis', { value: synth, configurable: true });
  Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: class { constructor(text) { this.text = text; } }, configurable: true, writable: true });

  // fake ElevenLabs transport
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opts) => {
    if (String(url).includes('api.elevenlabs.io')) {
      const body = JSON.parse(opts.body);
      const voiceId = String(url).split('/text-to-speech/')[1].split('?')[0];
      stub.fetches.push({ url: String(url), headers: opts.headers, body });
      const langOf = { GPS_PT: 'pt-BR', PAX_PT: 'pt-BR', GPS_US: 'en-US', PAX_US: 'en-US', GPS_GB: 'en-GB', PAX_GB1: 'en-GB', PAX_GB2: 'en-GB' };
      stub.speech.push({ text: body.text, lang: langOf[voiceId], voice: 'eleven:' + voiceId, pitch: null, pax: voiceId.startsWith('PAX') });
      if (eleven === 'fail') return new Response('nope', { status: 500 });
      return new Response(new Blob([new Uint8Array(64)], { type: 'audio/mpeg' }), { status: 200 });
    }
    return realFetch(url, opts);
  };
  window.Audio = class {
    constructor(url) { this.url = url; this.volume = 1; }
    play() { stub.audioPlays++; setTimeout(() => this.onended && this.onended(), 250); return Promise.resolve(); }
    pause() {}
  };

  // ---------------------------------------------------------------- fake google.maps
  const toLL = (p) => (typeof p.lat === 'function' ? { lat: p.lat(), lng: p.lng() } : { lat: p.lat, lng: p.lng });
  const mPerLat = 110574;
  function densify(a, b, stepM = 12) {
    const kLng = 111320 * Math.cos((a.lat * Math.PI) / 180);
    const dist = Math.hypot((b.lat - a.lat) * mPerLat, (b.lng - a.lng) * kLng);
    const n = Math.max(2, Math.ceil(dist / stepM));
    return Array.from({ length: n + 1 }, (_, i) => ({ lat: a.lat + ((b.lat - a.lat) * i) / n, lng: a.lng + ((b.lng - a.lng) * i) / n }));
  }
  function fakeRoute(origin, destination) {
    const a = toLL(origin);
    const b = toLL(destination);
    stub.routeCalls.push({ a, b });
    if (stub.failNext) { const code = stub.failNext; stub.failNext = null; throw Object.assign(new Error(code), { code }); }
    // L-shaped road: north/south first, then east/west (+ optional detour for long autopilot tests)
    const pts = [a];
    const waypoints = [];
    if (stub.detour) waypoints.push({ lat: a.lat + 0.08, lng: a.lng });
    waypoints.push({ lat: b.lat, lng: a.lng }, b);
    const legsPts = [];
    let from = a;
    for (const w of waypoints) { legsPts.push(densify(from, w)); from = w; }
    const steps = legsPts.map((p, i) => ({
      path: p.map((x) => ({ ...x })),
      startLocation: p[0],
      maneuver: i === 0 ? 'DEPART' : i % 2 ? 'TURN_RIGHT' : 'TURN_LEFT',
      instructions: i === 0 ? 'Head north on Euston Road' : `Turn right onto A${40 + i} toward Somewhere`,
    }));
    const path = [];
    for (const s of steps) for (const p of s.path) path.push(p);
    let dist = 0;
    for (let i = 1; i < path.length; i++) dist += Math.hypot((path[i].lat - path[i - 1].lat) * mPerLat, (path[i].lng - path[i - 1].lng) * 111320 * Math.cos((a.lat * Math.PI) / 180));
    return { routes: [{ path, legs: [{ steps }], distanceMeters: dist, durationMillis: (dist / 13) * 1000 }] };
  }
  class FakeMap {
    constructor(el, opts) { this._zoom = opts.zoom; this._center = opts.center; el.dataset.fakeMap = '1'; stub.map = this; }
    setCenter(c) { this._center = c; }
    getCenter() { return this._center; }
    setZoom(z) { this._zoom = z; }
    getZoom() { return this._zoom; }
    setOptions(o) { this.options = Object.assign(this.options || {}, o); stub.mapOptions = this.options; }
    setHeading() {}
  }
  class FakePolyline { constructor(o) { this.o = o; stub.polylines = (stub.polylines || 0) + 1; } setMap() {} }
  const libs = {
    maps: { Map: FakeMap },
    routes: { Route: { computeRoutes: async (req) => fakeRoute(req.origin, req.destination) }, DirectionsService: class { async route() { throw new Error('legacy not used'); } } },
  };
  window.google = { maps: { importLibrary: async (n) => libs[n], Polyline: FakePolyline, Map: FakeMap } };
})();
