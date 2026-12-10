/**
 * phrases.js - our own turn-by-turn phrase tables (we do NOT rely on Google's
 * instruction language). Each language has its own wording, distance units and
 * ordinals, so switching voice mid-ride changes everything consistently.
 *
 * Supported: pt-BR (Brazilian Portuguese), en-US (American English), en-GB (British English).
 */
import { M_PER_MILE } from './util.js';

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

export const NAV_LANGS = {
  'en-GB': { label: 'English (UK)', short: 'EN-GB', flag: '🇬🇧', name: 'British English' },
  'en-US': { label: 'English (US)', short: 'EN-US', flag: '🇺🇸', name: 'American English' },
  'pt-BR': { label: 'Português (Brasil)', short: 'PT-BR', flag: '🇧🇷', name: 'português do Brasil' },
};
export const NAV_LANG_CODES = Object.keys(NAV_LANGS);

const EN_ORD = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
const PT_ORD = ['', 'primeira', 'segunda', 'terceira', 'quarta', 'quinta', 'sexta', 'sétima', 'oitava', 'nona', 'décima'];

const EN = {
  'turn-left': 'turn left', 'turn-right': 'turn right',
  'turn-slight-left': 'bear left', 'turn-slight-right': 'bear right',
  'turn-sharp-left': 'make a sharp left', 'turn-sharp-right': 'make a sharp right',
  'uturn-left': 'make a U-turn', 'uturn-right': 'make a U-turn',
  'keep-left': 'keep left', 'keep-right': 'keep right',
  'fork-left': 'take the left fork', 'fork-right': 'take the right fork',
  'ramp-left': 'take the slip road on the left', 'ramp-right': 'take the slip road on the right',
  merge: 'merge', straight: 'continue straight', depart: 'start driving',
  ferry: 'board the ferry', 'ferry-train': 'board the shuttle train',
};
const PT = {
  'turn-left': 'vire à esquerda', 'turn-right': 'vire à direita',
  'turn-slight-left': 'mantenha-se levemente à esquerda', 'turn-slight-right': 'mantenha-se levemente à direita',
  'turn-sharp-left': 'faça uma curva fechada à esquerda', 'turn-sharp-right': 'faça uma curva fechada à direita',
  'uturn-left': 'faça o retorno', 'uturn-right': 'faça o retorno',
  'keep-left': 'mantenha-se à esquerda', 'keep-right': 'mantenha-se à direita',
  'fork-left': 'pegue a bifurcação da esquerda', 'fork-right': 'pegue a bifurcação da direita',
  'ramp-left': 'pegue a saída à esquerda', 'ramp-right': 'pegue a saída à direita',
  merge: 'entre na pista', straight: 'siga em frente', depart: 'comece a dirigir',
  ferry: 'embarque na balsa', 'ferry-train': 'embarque no trem-shuttle',
};

/** Language tables. `roundabout(exit)` builds the roundabout clause. */
const TABLES = {
  'en-GB': {
    m: EN,
    onto: (s) => ` onto ${s}`,
    roundabout: (n) => (n ? `at the roundabout, take the ${EN_ORD[Math.min(n, 10)] || n + 'th'} exit` : 'at the roundabout, take the exit'),
    inDist: (d) => `In ${d}, `,
    now: 'Now, ',
    start: (dest) => `Starting route to ${dest}.`,
    arrivePickup: 'You have arrived at the pickup point. Your passenger is waiting.',
    arriveDest: 'You have arrived at your destination.',
    arriveSoon: (d) => `In ${d}, you will arrive at your destination.`,
    arriveSoonPickup: (d) => `In ${d}, you will reach the pickup point.`,
    langSet: (name) => `Navigation voice: ${name}.`,
    continue: (d, s) => `Continue for ${d}${s ? ` on ${s}` : ''}.`,
  },
  'en-US': {
    m: { ...EN, 'ramp-left': 'take the ramp on the left', 'ramp-right': 'take the ramp on the right', 'turn-slight-left': 'take a slight left', 'turn-slight-right': 'take a slight right', 'keep-left': 'stay left', 'keep-right': 'stay right', merge: 'merge', 'ferry-train': 'board the train shuttle' },
    onto: (s) => ` onto ${s}`,
    roundabout: (n) => (n ? `at the traffic circle, take the ${EN_ORD[Math.min(n, 10)] || n + 'th'} exit` : 'at the traffic circle, take the exit'),
    inDist: (d) => `In ${d}, `,
    now: 'Now, ',
    start: (dest) => `Starting route to ${dest}.`,
    arrivePickup: 'You have arrived at the pickup location. Your passenger is waiting.',
    arriveDest: 'You have arrived at your destination.',
    arriveSoon: (d) => `In ${d}, you will arrive at your destination.`,
    arriveSoonPickup: (d) => `In ${d}, you will reach the pickup location.`,
    langSet: (name) => `Navigation voice: ${name}.`,
    continue: (d, s) => `Continue for ${d}${s ? ` on ${s}` : ''}.`,
  },
  'pt-BR': {
    m: PT,
    onto: (s) => ` em ${s}`,
    roundabout: (n) => (n ? `na rotatória, pegue a ${PT_ORD[Math.min(n, 10)] || n + 'ª'} saída` : 'na rotatória, pegue a saída'),
    inDist: (d) => `Em ${d}, `,
    now: 'Agora, ',
    start: (dest) => `Iniciando a rota para ${dest}.`,
    arrivePickup: 'Você chegou ao ponto de embarque. O passageiro está esperando.',
    arriveDest: 'Você chegou ao seu destino.',
    arriveSoon: (d) => `Em ${d}, você chegará ao seu destino.`,
    arriveSoonPickup: (d) => `Em ${d}, você chegará ao ponto de embarque.`,
    langSet: (name) => `Voz de navegação: ${name}.`,
    continue: (d, s) => `Siga por ${d}${s ? ` em ${s}` : ''}.`,
  },
};

export const tableFor = (lang) => TABLES[lang] || TABLES['en-GB'];

/** Spoken distance in the language's customary units. */
export function formatDistance(lang, meters) {
  const m = Math.max(0, meters);
  if (lang === 'pt-BR') {
    if (m < 1000) return `${Math.max(50, Math.round(m / 50) * 50)} metros`;
    const km = Math.round((m / 1000) * 10) / 10;
    return `${String(km).replace('.', ',')} ${km === 1 ? 'quilômetro' : 'quilômetros'}`;
  }
  if (lang === 'en-US') {
    if (m < 250) return `${Math.max(50, Math.round((m * 3.28084) / 50) * 50)} feet`;
    const mi = Math.round((m / M_PER_MILE) * 10) / 10;
    return `${mi} ${mi === 1 ? 'mile' : 'miles'}`;
  }
  // en-GB: yards for short distances, miles otherwise
  if (m < 400) return `${Math.max(50, Math.round((m * 1.09361) / 50) * 50)} yards`;
  const mi = Math.round((m / M_PER_MILE) * 10) / 10;
  return `${mi} ${mi === 1 ? 'mile' : 'miles'}`;
}

/** Just the instruction clause, e.g. "turn left onto Euston Road". */
export function maneuverClause(lang, maneuver, { street = '', exit = null } = {}) {
  const t = tableFor(lang);
  if (maneuver && maneuver.startsWith('roundabout')) {
    return t.roundabout(exit) + (street ? t.onto(street) : '');
  }
  const base = t.m[maneuver] || t.m.straight;
  const wantsStreet = street && !['depart'].includes(maneuver);
  return base + (wantsStreet ? t.onto(street) : '');
}

/**
 * A complete spoken announcement.
 * @param {'far'|'near'|'now'} level
 */
export function announcement(lang, level, { maneuver, street, exit, distance, kind = 'dropoff' }) {
  const t = tableFor(lang);
  if (maneuver === 'arrive') {
    if (level === 'now') return kind === 'pickup' ? t.arrivePickup : t.arriveDest;
    return kind === 'pickup' ? t.arriveSoonPickup(formatDistance(lang, distance)) : t.arriveSoon(formatDistance(lang, distance));
  }
  const clause = maneuverClause(lang, maneuver, { street, exit });
  if (level === 'now') return `${t.now}${clause}.`;
  return `${t.inDist(formatDistance(lang, distance))}${clause}.`;
}

/** Short banner text for the HUD (not spoken): "Turn left onto X". */
export function bannerText(lang, maneuver, opts) {
  if (maneuver === 'arrive') return cap(tableFor(lang).arriveDest.replace('.', ''));
  return cap(maneuverClause(lang, maneuver, opts));
}

/** Arrow glyph for the HUD banner. */
export function maneuverIcon(maneuver) {
  if (!maneuver) return '⬆';
  if (maneuver === 'arrive') return '⚑';
  if (maneuver.startsWith('roundabout')) return '⟳';
  if (maneuver.startsWith('uturn')) return '⮌';
  if (maneuver.includes('sharp-left')) return '↰';
  if (maneuver.includes('sharp-right')) return '↱';
  if (maneuver.includes('slight-left') || maneuver.includes('keep-left') || maneuver.includes('fork-left') || maneuver.includes('ramp-left')) return '↖';
  if (maneuver.includes('slight-right') || maneuver.includes('keep-right') || maneuver.includes('fork-right') || maneuver.includes('ramp-right')) return '↗';
  if (maneuver.includes('left')) return '←';
  if (maneuver.includes('right')) return '→';
  if (maneuver.includes('ferry')) return '⛴';
  return '⬆';
}
