# London Taxi Sim

A starter browser game: drive a taxi on **real streets** (Google Maps), accept ride requests, follow spoken GPS directions and earn fares in pounds. It is plain HTML5 + JavaScript (ES modules), with no build step and no dependencies.

Start in London, Ealing or another city on the menu; longer rides across the UK and to Europe are supported.

## Prerequisites

- A modern desktop browser (Chrome, Edge, Firefox or Safari).
- Python 3 or Node.js, to run a tiny local web server (opening `index.html` from `file://` will not work, because the game uses ES modules).
- A **Google Maps API key** (below). Optional: an **ElevenLabs** key for nicer voices.

## 1. Get a Google Maps API key

1. In the [Google Cloud Console](https://console.cloud.google.com/), create or pick a project and **enable billing** (Google Maps Platform needs a billing account, though there is a monthly free allowance; check current pricing).
2. Under *APIs & Services → Library*, enable:
   - **Maps JavaScript API** (required)
   - **Routes API** and/or **Directions API** (required for driving routes; the game tries the newer Routes library first and falls back to Directions)
   - **Roads API** (optional; not used yet, reserved for snapping ideas)
3. Under *APIs & Services → Credentials*, create an API key.
4. **Restrict the key**: *Application restrictions → Websites (HTTP referrers)* and add `http://localhost:8000/*` (and `http://127.0.0.1:8000/*` if you use that address). Under *API restrictions*, limit it to the APIs above.

Each ride calls the routing API a few times (pickup leg, trip route, and a prefetch when a request appears). Set `PREFETCH_TRIP_ROUTE: false` in `config.js` to reduce calls.

## 2. Create `js/config.js`

```bash
cp js/config.example.js js/config.js
```

Open `js/config.js` and paste your key into `GOOGLE_MAPS_API_KEY`. `js/config.js` is listed in `.gitignore`; never commit it. All other options in the file are commented and optional (map rotation, top speed, default GPS language, fare overrides, ElevenLabs).

If the key is missing, still the placeholder, or rejected by Google, the game shows an on-screen message that says what to fix.

## 3. Run it

```bash
python3 -m http.server 8000
# or
npx serve -l 8000
```

Open <http://localhost:8000/>, choose a start city and press **Start shift**.

## Voices

The game has two voice engines for the GPS and for passengers. Switch between them any time in **Settings**, or with **V**.

- **Browser** (default fallback): uses the built-in `speechSynthesis` voices. Works in Chrome, Edge, Safari and Firefox, but the available voices depend on your operating system. If you do not hear pt-BR or en-GB, install a voice for that language in your OS settings. Voices load asynchronously; the game waits for them and falls back to the default voice if none match.
- **ElevenLabs** (optional): set `ELEVENLABS_API_KEY` in `js/config.js`, plus voice IDs per language (`pt-BR`, `en-US`, `en-GB`) in `ELEVENLABS_GPS_VOICES` and `ELEVENLABS_PASSENGER_VOICES`. Pick voice IDs from your ElevenLabs voice library. The game calls `POST https://api.elevenlabs.io/v1/text-to-speech/{voice_id}` with the `eleven_multilingual_v2` model and caches generated audio, so repeated phrases do not use extra credits. With no key, no voice ID, a network error or an API error, it falls back to the browser voice automatically.

> **Security warning:** anything in `js/config.js` is sent to the browser, so **anyone who can open the page can read your ElevenLabs key** (and Google key). That is fine for playing locally. If you publish the game, do not ship the key: put a tiny server-side proxy in front of ElevenLabs (it holds the key, forwards `POST /tts` requests and enforces limits) and point the game at the proxy instead.

The GPS language can be changed mid-trip (**L**, the on-screen chips, or Settings); the next instruction is announced straight away in the new language, with either engine.

Optional **voice replies** use the browser's `SpeechRecognition` (Chrome and Edge; needs microphone permission and, in most browsers, an internet connection). Everything can be done with the keyboard if it is not available.

## Controls

| Key | Action |
|---|---|
| W / ↑ | Accelerate |
| S / ↓ | Brake |
| Space | Handbrake |
| H | Horn |
| Y or Enter / N | Accept / decline a ride request |
| 1 – 4 | Reply to the passenger |
| R | Voice reply (microphone, if enabled) |
| L | Cycle GPS language |
| V | Switch voice engine |
| M | Mute / unmute GPS voice |
| F | Autopilot fast-travel on long trips (cycles speeds) |
| + / − | Zoom the map |
| P / Esc | Pause menu |

Ride requests also have on-screen **Accept** and **Decline** buttons. The car follows the route automatically; you control speed. Keep left, obey the signs and lights, and follow the GPS.

## Settings

Open **Settings** from the main or pause menu. Choices are saved in your browser (`localStorage`) and include:

- Voice engine, GPS language, GPS and passenger voice on/off, voice replies on/off
- Master, effects, GPS and passenger volumes
- Units (automatic by country, mph or km/h)
- Cornering assist
- Time-of-day speed (frozen, real time, fast, very fast)
- Weather (off, auto, drizzle, rain, fog)
- Traffic density and graphics quality (lower these if the game runs slowly)

## Project structure

```
index.html            page shell, HUD, menus
css/style.css         styling
js/config.example.js  copy to js/config.js (git-ignored) and add your keys
js/main.js            boot, game states, key bindings, main loop
js/map.js             Google Maps loading, routing, error handling
js/route.js           route geometry, steps, speed limits, junction features
js/car.js             driving physics
js/environment.js     clock, daylight, weather
js/traffic.js         AI traffic, pedestrians, rules monitor
js/world.js           canvas rendering (world, lighting, weather, minimap)
js/fares.js           fares, requests, rating and acceptance logic
js/dialogue.js        passenger dialogue system
js/phrases.js         GPS phrase tables (one per language)
js/navigation.js      turn-by-turn announcements
js/voice.js           ElevenLabs + speechSynthesis engine and speech queue
js/audio.js           Web Audio sound effects
js/avatar.js          placeholder passenger avatars
js/settings.js        persisted settings
js/locations.js       real-world pickup/drop-off locations
js/ui.js              menus, HUD, panels
tests/                unit tests + headless-browser integration tests
TEAM.md               who works on what
```

## Testing

```bash
npm run check                       # node --check on every JS file
node tests/unit.mjs                 # unit tests (no browser)
node tests/run-browser-tests.mjs    # headless Chrome with a fake Google Maps (needs Chrome installed)
```

The browser tests use a stubbed `google.maps`, so they do not need a real key or network access.

## Ideas for next steps

- Detours and re-routing when the player leaves the route.
- Roads API snapping and real speed-limit data instead of the built-in estimate.
- More vehicles, garage upgrades, shift goals and a leaderboard.
- Persistent save of earnings and rating.
- Gamepad or touch controls.
- A small proxy server for ElevenLabs so the game can be published safely.

## Team

- **Daniel**: lead game developer
- **Rafael**: programming and API integrations
- **John**: QA testing

See [TEAM.md](TEAM.md) for roles and responsibilities.
