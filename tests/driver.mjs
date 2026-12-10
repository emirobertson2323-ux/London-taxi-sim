/**
 * Drives the real game in the browser harness (see harness-stub.js) and writes a JSON
 * report to #result. Imported by harness.html after main.js has loaded.
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail: String(detail) });
const $ = (id) => document.getElementById(id);
const key = (code, type = 'keydown') => window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
const press = async (code, ms = 30) => { key(code); await sleep(ms); key(code, 'keyup'); };
async function until(fn, timeout = 20000, step = 50) {
  const t0 = performance.now();
  while (performance.now() - t0 < timeout) {
    try { const v = fn(); if (v) return v; } catch (e) { /* keep polling */ }
    await sleep(step);
  }
  return false;
}

async function run() {
  const T = window.__taxi;
  const S = window.__stub;
  const eleven = new URLSearchParams(location.search).get('eleven');
  check('menu reached (map + systems booted with fake Google)', await until(() => window.__taxi && window.__taxi.G.state === 'menu', 15000), window.__taxi && window.__taxi.G.state);
  if (!window.__taxi || window.__taxi.G.state !== 'menu') return results;
  const G = window.__taxi.G;
  const { settings } = window.__taxi;
  check('start button enabled', !$('menu-start').disabled);
  $('menu-settings').click();
  check('settings screen opens', !$('screen-settings').hidden && $('settings-body').children.length > 10);
  check('keybinds table rendered', $('keys-table').rows.length >= 10);
  settings.set('weather', 'rain');
  check('settings persisted to localStorage', JSON.parse(localStorage.getItem('londonTaxiSim.settings.v1')).weather === 'rain');
  $('settings-close').click();
  settings.set('weather', 'off');
  settings.set('timeOfDay', 'frozen');
  settings.set('traffic', 'high');
  $('menu-howto').click();
  check('how-to screen opens', !$('screen-howto').hidden);
  $('howto-close').click();
  $('menu-credits').click();
  check('credits lists the team', /Daniel/.test($('screen-credits').textContent) && /Rafael/.test($('screen-credits').textContent) && /John/.test($('screen-credits').textContent));
  $('credits-close').click();

  $('menu-start').click();
  check('shift starts, HUD visible', G.state === 'playing' && !$('hud').hidden);

  // ---- offer: pop-up card, soft decline by expiry, hard decline by key
  check('ride request card appears', await until(() => G.phase === 'offer', 8000));
  check('offer card shows fare, distance, ETA, timer', /£\d/.test($('offer-fare').textContent) && /mi|km/.test($('offer-dist').textContent) && /min|h/.test($('offer-eta').textContent) && /\d+s/.test($('offer-timer').textContent), $('offer-fare').textContent + ' ' + $('offer-dist').textContent);
  check('offer prefetches the exact route', await until(() => G.offer && G.offer.req.estimate.exact, 4000), $('offer-exact').textContent);
  const left0 = G.offer.left;
  await sleep(600);
  check('countdown runs', G.offer.left < left0);
  G.offer.left = 0.05;
  check('expiry counts as soft decline', await until(() => window.__taxi.stats.offers.includes('expired'), 3000));
  check('next request arrives', await until(() => G.phase === 'offer', 25000));
  await press('KeyN');
  check('N declines (keyboard shortcut)', window.__taxi.stats.offers.includes('declined') && G.phase === 'waiting');

  // ---- ZERO_RESULTS: the exact-route prefetch fails -> polite auto-decline, no penalty
  S.failNext = 'ZERO_RESULTS';
  const offersBefore = window.__taxi.stats.offers.length;
  const ratingBefore = window.__taxi.stats.rating;
  check('request whose route is not drivable (prefetch fails)', await until(() => S.failNext === null, 25000));
  check('not-drivable request is auto-cancelled', await until(() => G.phase === 'waiting' && !G.offer, 4000), `phase=${G.phase} offer=${!!G.offer} calls=${S.routeCalls.length}`);
  check('player is told the route is not drivable', [...$('toasts').children].some((t) => /isn't drivable/.test(t.textContent)), [...$('toasts').children].map((t) => t.textContent).join(' | '));
  check('auto-decline is NOT counted against acceptance or rating', window.__taxi.stats.offers.length === offersBefore && window.__taxi.stats.rating === ratingBefore, `${window.__taxi.stats.offers.length} vs ${offersBefore}`);
  G.waitTimer = 0.1;

  // ---- accept a ride, with a detour so autopilot is available
  S.detour = true;
  check('request to accept', await until(() => G.phase === 'offer', 25000));
  await press('KeyY');
  check('Y accepts', await until(() => G.phase === 'routing' || G.phase === 'toPickup', 3000));
  check('route to pickup ready', await until(() => G.phase === 'toPickup', 5000));
  await sleep(300);
  check('navigation banner shows', !$('nav-banner').hidden && $('nav-text').textContent.length > 3, $('nav-text').textContent);
  check('Google polyline drawn', S.polylines >= 2);
  check('GPS spoke start phrase (en-GB)', S.speech.some((s) => /Starting route to/.test(s.text) && s.lang === 'en-GB'), JSON.stringify(S.speech.slice(0, 3)));

  // drive: hold W for a while, check physics and HUD
  key('KeyW');
  await sleep(2500);
  check('car accelerates', window.__taxi.car.speed > 5, window.__taxi.car.speed);
  check('speedometer + limit sign show', Number($('speed-num').textContent) > 5 && /^\d+$/.test($('limit-sign').textContent), $('speed-num').textContent + '/' + $('limit-sign').textContent);
  check('camera follows the car', Math.abs(S.map._center.lat - window.__taxi.car.pos.lat) < 1e-6);
  check('traffic/AI spawned on route', await until(() => window.__taxi.traffic.cars.length > 0, 8000), window.__taxi.traffic.cars.length);

  // autopilot
  if (window.__taxi.car.remaining > 3000) {
    await press('KeyF');
    await sleep(300);
    check('autopilot engages (F)', G.fastIdx === 1 && /Autopilot ×5/.test($('btn-fast').textContent), $('btn-fast').textContent);
    const s0 = window.__taxi.car.s;
    await sleep(1000);
    check('autopilot moves faster than real time', window.__taxi.car.s - s0 > 30, window.__taxi.car.s - s0);
    await press('KeyF'); await press('KeyF'); await press('KeyF');
    check('autopilot cycles back off', G.fastIdx === 0);
  } else check('autopilot available on long routes', false, window.__taxi.car.remaining);

  // GPS language switching mid-ride
  const nBefore = S.speech.length;
  await press('KeyL'); // en-GB -> en-US
  await sleep(50);
  const us = S.speech.slice(nBefore);
  check('language switch (L) re-announces immediately in en-US', us.length >= 1 && us[0].lang === 'en-US' && /American English/.test(us[0].text) && /feet|miles/.test(us[0].text), JSON.stringify(us));
  const n2 = S.speech.length;
  await press('KeyL'); // -> pt-BR
  await sleep(50);
  const br = S.speech.slice(n2);
  check('switch to pt-BR speaks Portuguese with the pt-BR voice', br.length >= 1 && br[0].lang === 'pt-BR' && /Voz de navegação/.test(br[0].text) && /metros|quilômetros/.test(br[0].text) && (br[0].voice === 'Fake BR Voice' || br[0].voice === 'eleven:GPS_PT'), JSON.stringify(br));
  check('HUD language chip updates', document.querySelector('.lang-btn[data-lang="pt-BR"]').classList.contains('active'));
  await press('KeyL'); // -> en-GB
  settings.set('gpsLang', 'en-GB');
  key('KeyW', 'keyup');

  // skip to pickup
  window.__taxi.car.s = window.__taxi.car.route.length - 40;
  window.__taxi.car.speed = 6;
  key('KeyW'); // keep driving up to the kerb
  check('arrives at pickup -> boarding', await until(() => G.phase === 'boarding' || G.phase === 'routing' || G.phase === 'onTrip', 12000));
  key('KeyW', 'keyup');
  check('trip starts with meter + dialogue', await until(() => G.phase === 'onTrip' && !$('dialogue').hidden && !$('meter').hidden, 12000));
  await sleep(1500);
  check('passenger greets (chat log + voice)', $('dlg-log').children.length >= 1 && S.speech.some((s) => s.pax), $('dlg-log').textContent.slice(0, 80) + ' / ' + S.speech.length);
  check('avatar canvas has pixels', (() => { const c = $('dlg-avatar'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; return d.some((v, i) => i % 4 === 3 && v > 0); })());
  check('reply buttons exist (4)', $('dlg-replies').children.length === 4);
  const moodBefore = G.ride.request.passenger.mood;
  await press('Digit1');
  check('reply key 1 adds a driver chat line + changes mood', [...$('dlg-log').children].some((c) => c.classList.contains('driver')) && G.ride.request.passenger.mood !== moodBefore);
  await sleep(1500);
  check('passenger and GPS speech never overlapped', S.overlap === 0, S.overlap);
  check('passenger voice differs from GPS voice', (() => { const pax = S.speech.find((s) => s.pax); const gps = S.speech.find((s) => /Starting route/.test(s.text)); return pax && gps && pax.voice !== gps.voice; })(), JSON.stringify(S.speech.map((s) => [s.voice, s.pitch])));

  // pause menu
  await press('KeyP');
  check('P opens the pause menu', G.state === 'paused' && !$('screen-pause').hidden);
  $('pause-settings').click();
  check('settings reachable from pause', !$('screen-settings').hidden);
  await press('Escape');
  $('settings-close').click();
  $('pause-resume').click();
  check('resume works', G.state === 'playing' && $('screen-pause').hidden);

  // night + rain rendering path (no exceptions)
  window.__taxi.env.setHour(23);
  settings.set('weather', 'rain');
  settings.set('quality', 'high');
  await sleep(1500);
  check('night + rain overlay renders', window.__taxi.env.night > 0.9 && S.mapOptions && S.mapOptions.styles && S.mapOptions.styles.length > 5, 'dark map style applied');
  check('rain sound/grip active', window.__taxi.env.grip < 1 && window.__taxi.env.weather === 'rain', window.__taxi.env.grip);
  const fx = $('fx-canvas').getContext('2d').getImageData(0, 0, 40, 40).data;
  check('fx canvas painted', fx.some((v) => v > 0));
  settings.set('weather', 'fog');
  settings.set('quality', 'low');
  await sleep(800);
  settings.set('weather', 'off');
  settings.set('quality', 'medium');
  window.__taxi.env.setHour(12);

  // finish the trip
  const stats = window.__taxi.stats;
  window.__taxi.car.s = window.__taxi.car.route.length - 30;
  window.__taxi.car.speed = 5;
  key('KeyW');
  check('trip completes -> fare, summary, earnings', await until(() => stats.trips === 1, 15000), stats.trips);
  key('KeyW', 'keyup');
  check('summary card shown with stars', !$('summary').hidden && /★/.test($('summary').textContent), $('summary').textContent.slice(0, 80));
  check('fare + tip earned (fines may reduce the total), rating in 1..5', stats.earnings + stats.fines > 0 && stats.rating >= 1 && stats.rating <= 5, `${stats.earnings} / ${stats.rating}`);
  check('HUD stats updated', /£/.test($('stat-earnings').textContent) && /★/.test($('stat-rating').textContent) && /%/.test($('stat-accept').textContent));
  check('farewell spoken', S.speech.length > 4);
  S.detour = false;

  if (eleven) {
    check('ElevenLabs API called with key + voice id + model', S.fetches.length > 0 && S.fetches.every((f) => f.url.includes('/v1/text-to-speech/') && f.headers['xi-api-key'] === 'sk_test_key' && f.body.model_id === 'eleven_multilingual_v2'), JSON.stringify(S.fetches[0]));
    if (eleven === 'ok') check('GPS and passenger use different voice ids', new Set(S.fetches.map((f) => f.url.split('/text-to-speech/')[1].split('?')[0])).size >= 2, S.fetches.map((f) => f.url.split('/text-to-speech/')[1].split('?')[0]).join(','));
    if (eleven === 'ok') check('audio played from ElevenLabs result', S.audioPlays > 0, S.audioPlays);
    if (eleven === 'fail') check('falls back to the browser voice when ElevenLabs errors', S.speech.length > 0 && S.audioPlays === 0 && window.__taxi.voice.engine === 'browser');
  }

  // end shift
  await press('KeyP');
  $('pause-quit').click();
  check('end shift returns to the main menu', G.state === 'menu' && !$('screen-main').hidden && /Shift over/.test($('menu-note').textContent), $('menu-note').textContent);
  check('no uncaught errors during the run', S.errors.length === 0, S.errors.join(' | '));
  return results;
}

run().then(
  (r) => finish(r),
  (e) => finish([...results, { name: 'driver crashed', ok: false, detail: String(e && e.stack || e) }]),
);
function finish(r) {
  const failed = r.filter((x) => !x.ok);
  const pre = document.createElement('pre');
  pre.id = 'result';
  pre.textContent = JSON.stringify({ total: r.length, failed: failed.length, results: r }, null, 1);
  document.body.appendChild(pre);
  document.title = failed.length ? 'FAIL' : 'PASS';
}
