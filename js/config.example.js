/**
 * London Taxi Sim - configuration template.
 *
 * 1. Copy this file to  js/config.js   (config.js is git-ignored)
 * 2. Paste your Google Maps API key below.
 *
 * This is a plain (non-module) script so it works when the game is served
 * from any static web server. Everything is optional except the key.
 */
window.TAXI_CONFIG = {
  // REQUIRED. Needs "Maps JavaScript API" + "Directions API" (or "Routes API") enabled.
  GOOGLE_MAPS_API_KEY: 'YOUR_API_KEY_HERE',

  // Optional Cloud-based map ID. Set one (e.g. 'DEMO_MAP_ID') to get a vector map,
  // which lets the map rotate with the car when ROTATE_MAP is true.
  MAP_ID: '',
  ROTATE_MAP: false,

  // Top speed of the taxi in mph (the "speed limit" used for ratings is 30 mph).
  MAX_SPEED_MPH: 60,

  // Heathrow is ~15 miles out, so rides there are long. Off by default.
  INCLUDE_HEATHROW: false,

  // Default navigation voice: 'en-GB', 'en-US' or 'pt-BR' (can be changed in-game).
  DEFAULT_LANGUAGE: 'en-GB',

  // Fetch the passenger's full trip route as soon as a request pops up (so the card shows a
  // real fare/ETA and undrivable trips are skipped). Set false to save routing API calls.
  PREFETCH_TRIP_ROUTE: true,

  // ---- Optional: ElevenLabs text-to-speech for the GPS and passenger voices ----------------
  // WARNING: a key in this file is visible to anyone who can open the page. Use it for local
  // play only. For anything public, put a tiny proxy in front of ElevenLabs instead.
  // Leave empty to use the browser's built-in voices.
  ELEVENLABS_API_KEY: '',
  ELEVENLABS_MODEL: 'eleven_multilingual_v2',
  // Voice IDs come from your ElevenLabs "Voices" library. Replace the placeholders.
  ELEVENLABS_GPS_VOICES: {
    'pt-BR': 'YOUR_PT_BR_GPS_VOICE_ID',
    'en-US': 'YOUR_EN_US_GPS_VOICE_ID',
    'en-GB': 'YOUR_EN_GB_GPS_VOICE_ID',
    // default: 'ANY_VOICE_ID',   // used for languages not listed above
  },
  // Passenger voices should differ from the GPS voice. A list gives variety (one is picked per passenger).
  ELEVENLABS_PASSENGER_VOICES: {
    'pt-BR': ['YOUR_PT_BR_PASSENGER_VOICE_ID'],
    'en-US': ['YOUR_EN_US_PASSENGER_VOICE_ID'],
    'en-GB': ['YOUR_EN_GB_PASSENGER_VOICE_ID_1', 'YOUR_EN_GB_PASSENGER_VOICE_ID_2'],
  },

  // Optional overrides for the fare rules (all GBP). See js/fares.js for defaults.
  FARE: {
    // baseFare: 2.5, perMile: 1.35, perMinute: 0.22, bookingFee: 1.5, minimumFare: 6
  },
};
