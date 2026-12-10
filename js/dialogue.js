/**
 * dialogue.js - passengers: who they are, what they say, and how your replies
 * change their mood (which feeds into the end-of-ride rating and tip).
 *
 * The text lives in the LINES / REPLIES tables below, one per language family
 * ('en' covers en-GB + en-US, 'pt' covers pt-BR). This module is pure logic:
 * speech output and the chat UI are plugged in through callbacks, so it can be
 * unit-tested in Node.
 */
import { clamp, pick } from './util.js';

export const REPLY_STYLES = ['polite', 'chatty', 'quiet', 'rude'];
export const PERSONALITIES = ['chatty', 'hurry', 'quiet', 'tourist', 'grumpy', 'chilled'];

/** 'en-GB' | 'en-US' | 'pt-BR' -> 'en' | 'pt' */
export const langFamily = (lang) => (String(lang).toLowerCase().startsWith('pt') ? 'pt' : 'en');

const NAMES = {
  en: ['Alex', 'Priya', 'Tom', 'Sophie', 'James', 'Aisha', 'Liam', 'Emma', 'Oliver', 'Fatima', 'Chloe', 'Ravi', 'Hannah', 'Callum'],
  pt: ['Mariana', 'Lucas', 'Beatriz', 'Gabriel', 'Camila', 'Thiago', 'Larissa', 'Pedro', 'Juliana', 'Felipe', 'Fernanda', 'Bruno'],
};
const SKIN = ['#f5d0b0', '#e6b98f', '#c98f66', '#9b6a45', '#6f4a31', '#fbdcc4'];
const HAIR = ['#2b1b10', '#5a3a1c', '#b5792f', '#d8c070', '#8a8a8a', '#111111', '#7a2d2d'];
const SHIRT = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6', '#16a085', '#34495e', '#e84393'];

/** Make a randomised passenger. Safe to call without a DOM. */
export function createPassenger(lang = 'en-GB', rng = Math.random) {
  const fam = langFamily(lang);
  const personality = PERSONALITIES[Math.floor(rng() * PERSONALITIES.length)];
  const startMood = { chatty: 62, hurry: 48, quiet: 58, tourist: 66, grumpy: 42, chilled: 64 }[personality];
  return {
    name: NAMES[fam][Math.floor(rng() * NAMES[fam].length)],
    personality,
    skin: SKIN[Math.floor(rng() * SKIN.length)],
    hair: HAIR[Math.floor(rng() * HAIR.length)],
    shirt: SHIRT[Math.floor(rng() * SHIRT.length)],
    hairStyle: Math.floor(rng() * 3),
    voiceIndex: Math.floor(rng() * 3),
    pitch: 0.85 + rng() * 0.45,
    mood: startMood,
    startMood,
  };
}

/** How much each reply style moves each personality's mood. */
export const REPLY_EFFECT = {
  chatty:  { polite: 6, chatty: 10, quiet: -6, rude: -14 },
  hurry:   { polite: 4, chatty: -8, quiet: 6, rude: -14 },
  quiet:   { polite: 5, chatty: -8, quiet: 8, rude: -12 },
  tourist: { polite: 6, chatty: 10, quiet: -4, rude: -14 },
  grumpy:  { polite: 3, chatty: -6, quiet: 4, rude: -18 },
  chilled: { polite: 5, chatty: 4, quiet: 3, rude: -12 },
};

/** Mood changes for things that happen on the road. */
const EVENT_MOOD = {
  speeding: { hurry: 2, default: -4 },
  redlight: { hurry: -2, default: -7 },
  zebra: { default: -4 },
  collision: { default: -18 },
  bump: { default: -6 },
  cornering: { default: -5 },
  harshBrake: { default: -4 },
  smooth: { default: 1 },
};

// ------------------------------------------------------------------ text

/** Driver reply buttons: label + what the driver "says" (random pick). */
export const REPLIES = {
  en: {
    polite: { label: 'Polite', texts: ['Of course, no problem at all.', 'Certainly, happy to help.', 'Absolutely, my pleasure.'] },
    chatty: { label: 'Chatty', texts: ['Funny you say that - busy day today, I must say!', 'Oh, I could tell you a few stories about this city.', 'Good question! So, how is your day going?'] },
    quiet: { label: 'Quiet', texts: ['Mm-hm.', 'Okay.', 'Right.'] },
    rude: { label: 'Rude', texts: ["Whatever you say.", "I'm driving here, mate.", 'Do you mind? Eyes on the road, not on me.'] },
  },
  pt: {
    polite: { label: 'Educado', texts: ['Claro, sem problema nenhum.', 'Com certeza, é um prazer ajudar.', 'Pois não, pode deixar.'] },
    chatty: { label: 'Conversador', texts: ['Olha, hoje o dia está movimentado, hein!', 'Ah, eu teria muitas histórias dessa cidade para contar.', 'Boa pergunta! E o seu dia, como está?'] },
    quiet: { label: 'Quieto', texts: ['Hum-hum.', 'Tá.', 'Certo.'] },
    rude: { label: 'Grosso', texts: ['Tanto faz.', 'Estou dirigindo aqui, ok?', 'Você se importa? Olha para a frente.'] },
  },
};

/**
 * Passenger lines. `{place}`, `{road}`, `{dest}`, `{name}` are filled in at runtime;
 * `{cheers}` and `{mate}` adapt to en-GB vs en-US.
 */
const LINES = {
  en: {
    greet: {
      chatty: ['Hello there! Lovely to meet you, I am {name}. What a day!', 'Hi! Oh, nice cab. Have you been driving long?'],
      hurry: ["Hi. {dest}, please, and I'm in a real hurry.", 'Quick as you can, please - I am running late.'],
      quiet: ['Hello.', '...Hi. {dest}, please.'],
      tourist: ["Hello! I'm {name}, first time here. I am so excited to see everything!", 'Hi! Can you show me the sights on the way?'],
      grumpy: ["Finally. Let's go.", "Hmph. Hope you know where you're going."],
      chilled: ['Hey, no rush at all. Take it easy.', "Hi there, how's it going? {dest} when you're ready."],
    },
    ask: [
      { id: 'route', text: 'Could you take the main road, please? I prefer that route.', personalities: ['hurry', 'grumpy', 'chilled', 'chatty'] },
      { id: 'rush', text: "I'm in a rush, can you step on it a little?", personalities: ['hurry'] },
      { id: 'music', text: 'Can you turn the music down, please?', personalities: ['quiet', 'grumpy', 'chilled', 'chatty'] },
      { id: 'window', text: 'Is it okay if I open the window a bit?', personalities: ['chilled', 'tourist', 'chatty'] },
      { id: 'sights', text: 'Is there anything nice to see around here?', personalities: ['tourist'] },
      { id: 'chat', text: 'So, how is business today?', personalities: ['chatty', 'chilled', 'tourist'] },
    ],
    speeding: {
      hurry: ['Yes! Faster, please!', "That's what I'm talking about."],
      default: ['Whoa, slow down a little, please!', 'This is a bit fast for me, {mate}.', 'There is a speed limit, you know.'],
    },
    slow: {
      hurry: ["Come on, come on... we're barely moving.", 'This traffic is a nightmare, I will be late!'],
      default: ['Traffic is heavy today, huh?', 'No worries, we will get there.'],
    },
    landmark: {
      tourist: ['Wow, is that {place}? Amazing, I must take a photo!', 'Look, {place}! Can we slow down a bit?'],
      default: ['Oh, we are passing {place}.', 'I always like going by {place}.'],
    },
    chat: {
      chatty: ['I love this city, so much happening everywhere.', 'My cousin lives near here, you know.', 'Do you get many passengers like me?'],
      hurry: ['Let me just check my phone... still on time, barely.'],
      quiet: ['...'],
      tourist: ['Is the food good around here?', 'Everything looks so different from back home.'],
      grumpy: ["Don't these roads ever get fixed?", 'Everything costs a fortune nowadays.'],
      chilled: ['Nice weather for a drive.', 'Good music on the radio, I like it.'],
    },
    redlight: ['Hey, that light was red!', 'Careful! That was a red light.'],
    zebra: ['There were people on the crossing!', 'You should always stop for pedestrians.'],
    collision: ['What was that?! Are you okay?', 'That was a crash! Please be more careful.'],
    bump: ['Ouch - was that a bump?', 'Careful with the other cars, please.'],
    cornering: ['Whoa, easy on the corners!', 'I nearly spilled my drink!'],
    harshBrake: ['Ooh, a bit sudden there.', 'Gentler on the brakes, please.'],
    smooth: ['Nice and smooth, {cheers}.', 'You drive very well.'],
    reaction: {
      good: ['That is nice to hear.', 'Ha, good, I like you.', 'Lovely, {cheers}!'],
      neutral: ['Okay.', 'Mm.', 'Fair enough.'],
      bad: ["Well, that wasn't very nice.", 'Charming...', 'There is no need for that tone.'],
    },
    bye: {
      good: ['Thank you so much, that was great! Keep the change.', '{cheers}! Lovely ride, have a good one.'],
      ok: ['Thanks. Here we are.', 'Alright, {cheers}.'],
      bad: ["Well. That wasn't the best ride.", 'Hmph. I will be leaving a review.'],
    },
    noPrompt: ['Hello? Did you hear me?', 'Not much of a talker, are you?'],
  },
  pt: {
    greet: {
      chatty: ['Olá! Prazer, eu sou {name}. Que dia lindo, né?', 'Oi! Que táxi legal. Você dirige há muito tempo?'],
      hurry: ['Oi. {dest}, por favor, estou com muita pressa.', 'O mais rápido possível, por favor - estou atrasado.'],
      quiet: ['Olá.', '...Oi. {dest}, por favor.'],
      tourist: ['Olá! Sou {name}, primeira vez aqui. Estou muito animado para conhecer tudo!', 'Oi! Dá para me mostrar os pontos turísticos no caminho?'],
      grumpy: ['Finalmente. Vamos logo.', 'Hunf. Espero que você saiba o caminho.'],
      chilled: ['Oi, sem pressa nenhuma. Vai com calma.', 'E aí, tudo bem? {dest} quando você puder.'],
    },
    ask: [
      { id: 'route', text: 'Pode ir pela avenida principal, por favor? Prefiro esse caminho.', personalities: ['hurry', 'grumpy', 'chilled', 'chatty'] },
      { id: 'rush', text: 'Estou com pressa, dá para acelerar um pouquinho?', personalities: ['hurry'] },
      { id: 'music', text: 'Pode abaixar o som, por favor?', personalities: ['quiet', 'grumpy', 'chilled', 'chatty'] },
      { id: 'window', text: 'Posso abrir um pouco a janela?', personalities: ['chilled', 'tourist', 'chatty'] },
      { id: 'sights', text: 'Tem alguma coisa bonita para ver por aqui?', personalities: ['tourist'] },
      { id: 'chat', text: 'E então, como estão os negócios hoje?', personalities: ['chatty', 'chilled', 'tourist'] },
    ],
    speeding: {
      hurry: ['Isso! Mais rápido, por favor!', 'É isso aí, assim que eu gosto.'],
      default: ['Ei, devagar um pouco, por favor!', 'Está um pouco rápido demais para mim.', 'Existe um limite de velocidade, sabia?'],
    },
    slow: {
      hurry: ['Vamos, vamos... a gente quase não anda.', 'Esse trânsito é um pesadelo, vou me atrasar!'],
      default: ['O trânsito está pesado hoje, né?', 'Sem problemas, a gente chega lá.'],
    },
    landmark: {
      tourist: ['Uau, aquilo é {place}? Incrível, preciso tirar uma foto!', 'Olha, {place}! Dá para ir mais devagar?'],
      default: ['Ah, estamos passando por {place}.', 'Eu sempre gosto de passar por {place}.'],
    },
    chat: {
      chatty: ['Eu adoro esta cidade, tem muita coisa acontecendo.', 'Um primo meu mora aqui perto, sabia?', 'Você pega muitos passageiros como eu?'],
      hurry: ['Deixa eu ver o celular... ainda dá tempo, por pouco.'],
      quiet: ['...'],
      tourist: ['A comida por aqui é boa?', 'Tudo é tão diferente da minha terra.'],
      grumpy: ['Essas ruas nunca são consertadas?', 'Tudo está caríssimo hoje em dia.'],
      chilled: ['Tempo bom para passear.', 'Gostei da música do rádio.'],
    },
    redlight: ['Ei, o sinal estava vermelho!', 'Cuidado! Foi no sinal vermelho.'],
    zebra: ['Tinha gente na faixa de pedestres!', 'Sempre se deve parar para os pedestres.'],
    collision: ['O que foi isso?! Você está bem?', 'Foi uma batida! Mais cuidado, por favor.'],
    bump: ['Ai - foi uma batidinha?', 'Cuidado com os outros carros, por favor.'],
    cornering: ['Ei, mais calma nas curvas!', 'Quase derrubei meu café!'],
    harshBrake: ['Ui, um pouco brusco.', 'Mais suave nos freios, por favor.'],
    smooth: ['Tranquilo e suave, obrigado.', 'Você dirige muito bem.'],
    reaction: {
      good: ['Que bom ouvir isso.', 'Ha, gostei de você.', 'Legal, obrigado!'],
      neutral: ['Certo.', 'Hum.', 'Tudo bem.'],
      bad: ['Bom, isso não foi nada simpático.', 'Que simpatia...', 'Não precisa desse tom.'],
    },
    bye: {
      good: ['Muito obrigado, foi ótimo! Pode ficar com o troco.', 'Valeu! Corrida excelente, tenha um bom dia.'],
      ok: ['Obrigado. Chegamos.', 'Certo, até mais.'],
      bad: ['Bom. Não foi a melhor corrida.', 'Hunf. Vou deixar uma avaliação.'],
    },
    noPrompt: ['Alô? Você me ouviu?', 'Você não fala muito, né?'],
  },
};

/** Fill {tokens} and the en-GB / en-US variants. */
export function fillLine(text, lang, vars = {}) {
  const us = String(lang).toLowerCase() === 'en-us';
  const all = { cheers: us ? 'Thanks' : 'Cheers', mate: us ? 'buddy' : 'mate', ...vars };
  return text.replace(/\{(\w+)\}/g, (_, k) => (all[k] !== undefined ? all[k] : ''));
}

// ------------------------------------------------- voice-reply matching

const KEYWORDS = {
  en: {
    polite: ['please', 'sure', 'of course', 'certainly', 'absolutely', 'sorry', 'no problem', 'happy', 'pleasure', 'thank'],
    chatty: ['how about', 'by the way', 'tell you', 'busy', 'story', 'your day', 'funny', 'city', 'weather', 'love'],
    quiet: ['ok', 'okay', 'right', 'yes', 'mm', 'hmm', 'sure thing', 'fine'],
    rude: ['whatever', 'shut', 'mind', 'driving here', 'no way', 'stop talking', 'not my problem', 'idiot'],
  },
  pt: {
    polite: ['por favor', 'claro', 'com certeza', 'pois não', 'desculpe', 'sem problema', 'prazer', 'obrigado', 'obrigada'],
    chatty: ['aliás', 'a propósito', 'conta', 'história', 'seu dia', 'engraçado', 'cidade', 'tempo', 'adoro'],
    quiet: ['ok', 'tá', 'certo', 'sim', 'hum', 'tudo bem', 'beleza'],
    rude: ['tanto faz', 'cala', 'problema seu', 'não me importa', 'idiota', 'chato', 'dirigindo aqui'],
  },
};

/**
 * Map a speech-recognition transcript to the nearest preset reply style.
 * Scores keyword hits, then similarity to the preset texts, and falls back to
 * "quiet" for short utterances and "chatty" for long ones.
 */
export function matchReplyStyle(transcript, lang = 'en-GB') {
  const fam = langFamily(lang);
  const text = String(transcript || '').toLowerCase();
  const words = text.split(/[^\p{L}']+/u).filter(Boolean);
  if (!words.length) return 'quiet';
  const scores = {};
  for (const style of REPLY_STYLES) {
    let score = 0;
    for (const kw of KEYWORDS[fam][style]) if (text.includes(kw)) score += kw.includes(' ') ? 2 : 1;
    for (const t of REPLIES[fam][style].texts) {
      const tw = new Set(t.toLowerCase().split(/[^\p{L}']+/u).filter(Boolean));
      score += words.filter((w) => tw.has(w) && w.length > 3).length * 0.5;
    }
    scores[style] = score;
  }
  const best = REPLY_STYLES.reduce((a, b) => (scores[b] > scores[a] ? b : a), 'quiet');
  if (scores[best] > 0) return best;
  return words.length <= 2 ? 'quiet' : words.length >= 8 ? 'chatty' : 'polite';
}

// --------------------------------------------------------------- manager

const rand = (lo, hi, rng) => lo + rng() * (hi - lo);
const COMMENT_EVERY = {
  chatty: [14, 24], tourist: [16, 28], chilled: [25, 40], hurry: [22, 34], grumpy: [30, 45], quiet: [55, 80],
};

/**
 * Runs the conversation for one ride.
 *
 * @param {object} cbs
 * @param {(text:string, opts:object)=>void} cbs.say   speak via the voice engine (passenger channel)
 * @param {()=>string} cbs.getLang  current game language
 * @param {(entry:{who:string,text:string,style?:string})=>void} cbs.onLog  chat log line
 * @param {(mood:number)=>void} [cbs.onMood]
 * @param {(prompt:boolean)=>void} [cbs.onPrompt]  true while the passenger is waiting for a reply
 */
export class DialogueManager {
  constructor(cbs, rng = Math.random) {
    this.cbs = cbs;
    this.rng = rng;
    this.passenger = null;
    this.active = false;
    this.nextComment = 0;
    this.prompt = null; // { id, left }
    this.eventCooldown = 0;
    this.stuckFor = 0;
    this.spokenLandmarks = new Set();
    this.replyCount = { polite: 0, chatty: 0, quiet: 0, rude: 0 };
    this.destName = '';
  }

  get mood() {
    return this.passenger ? this.passenger.mood : 0;
  }

  _lang() {
    return this.cbs.getLang();
  }

  _text(bank, vars = {}) {
    return fillLine(pick(bank), this._lang(), { name: this.passenger.name, dest: this.destName, ...vars });
  }

  _speak(text, kind = 'comment') {
    this.cbs.onLog({ who: 'passenger', text, kind });
    this.cbs.say(text, { lang: this._lang(), passenger: this.passenger, kind });
  }

  _adjust(delta) {
    if (!this.passenger) return;
    this.passenger.mood = clamp(this.passenger.mood + delta, 0, 100);
    if (this.cbs.onMood) this.cbs.onMood(this.passenger.mood);
  }

  /** Passenger gets in: greeting, and sometimes a request. */
  startRide(passenger, { destName = '' } = {}) {
    this.passenger = passenger;
    this.destName = destName;
    this.active = true;
    this.stuckFor = 0;
    this.spokenLandmarks.clear();
    this.replyCount = { polite: 0, chatty: 0, quiet: 0, rude: 0 };
    const fam = langFamily(this._lang());
    const L = LINES[fam];
    this._speak(this._text(L.greet[passenger.personality]), 'greet');
    if (passenger.personality !== 'quiet' || this.rng() < 0.4) this._askSomething();
    const [lo, hi] = COMMENT_EVERY[passenger.personality];
    this.nextComment = rand(lo, hi, this.rng);
    if (this.cbs.onMood) this.cbs.onMood(passenger.mood);
  }

  _askSomething() {
    const L = LINES[langFamily(this._lang())];
    const options = L.ask.filter((a) => a.personalities.includes(this.passenger.personality));
    if (!options.length) return;
    const ask = pick(options);
    // Slight delay in game time so greeting and request do not collide: queue after greeting.
    this._speak(fillLine(ask.text, this._lang()), 'ask');
    this.prompt = { id: ask.id, left: 16 };
    if (this.cbs.onPrompt) this.cbs.onPrompt(true);
  }

  /**
   * Call every frame during the ride.
   * @param {number} dt seconds
   * @param {{speed:number, limit:number, landmark?:object|null, road?:string}} ctx
   */
  update(dt, ctx) {
    if (!this.active) return;
    this.eventCooldown = Math.max(0, this.eventCooldown - dt);
    if (ctx.speed < 0.8) this.stuckFor += dt;
    else this.stuckFor = 0;

    // mood drifts: hurried passengers hate waiting, everyone enjoys a smooth ride
    if (this.passenger.personality === 'hurry' && this.stuckFor > 8) this._adjust(-dt * 0.4);

    if (this.prompt) {
      this.prompt.left -= dt;
      if (this.prompt.left <= 0) {
        this.prompt = null;
        if (this.cbs.onPrompt) this.cbs.onPrompt(false);
        if (['chatty', 'tourist', 'grumpy'].includes(this.passenger.personality)) {
          this._adjust(-3);
          this._speak(this._text(LINES[langFamily(this._lang())].noPrompt), 'noPrompt');
        }
      }
    }

    this.nextComment -= dt;
    if (this.nextComment > 0 || this.prompt) return;
    const L = LINES[langFamily(this._lang())];
    const p = this.passenger.personality;
    const fast = ctx.speed > ctx.limit * 1.12;
    let line;
    if (fast && this.rng() < 0.75) {
      line = this._text(L.speeding[p] || L.speeding.default);
    } else if (this.stuckFor > 6) {
      line = this._text(L.slow[p] || L.slow.default);
    } else if (ctx.landmark && !this.spokenLandmarks.has(ctx.landmark.id) && (p === 'tourist' || this.rng() < 0.4)) {
      this.spokenLandmarks.add(ctx.landmark.id);
      line = this._text(L.landmark[p] || L.landmark.default, { place: ctx.landmark.name });
    } else if (this.rng() < 0.3) {
      this._askSomething();
      this._resetComment();
      return;
    } else {
      line = this._text(L.chat[p]);
    }
    if (line && line !== '...') this._speak(line, 'comment');
    this._resetComment();
  }

  _resetComment() {
    const [lo, hi] = COMMENT_EVERY[this.passenger.personality];
    this.nextComment = rand(lo, hi, this.rng);
  }

  /**
   * Something happened on the road ('redlight', 'collision', 'bump', 'zebra', 'cornering',
   * 'harshBrake', 'speeding', 'smooth'). Changes mood and sometimes triggers a remark.
   */
  event(type) {
    if (!this.active) return;
    const m = EVENT_MOOD[type];
    if (m) this._adjust(m[this.passenger.personality] ?? m.default);
    const L = LINES[langFamily(this._lang())];
    if (this.eventCooldown > 0 || !L[type] || Array.isArray(L[type]) === false) return;
    if (type === 'speeding') return; // handled by the periodic comments
    if (type === 'smooth' && this.rng() > 0.35) return; // only occasionally remark on smooth driving
    this.eventCooldown = 9;
    this._speak(this._text(L[type]), 'event');
  }

  /** The driver picks a reply (button, key 1-4 or voice). */
  reply(style) {
    if (!this.active || !REPLY_STYLES.includes(style)) return null;
    const fam = langFamily(this._lang());
    const text = pick(REPLIES[fam][style].texts);
    this.cbs.onLog({ who: 'driver', text, style });
    this.replyCount[style] += 1;
    const delta = REPLY_EFFECT[this.passenger.personality][style];
    this._adjust(delta);
    // a reply without being asked counts for a little less
    if (!this.prompt) this._adjust(-delta * 0.3);
    this.prompt = null;
    if (this.cbs.onPrompt) this.cbs.onPrompt(false);
    const mood = delta > 3 ? 'good' : delta < -3 ? 'bad' : 'neutral';
    this._speak(this._text(LINES[fam].reaction[mood]), 'reaction');
    this._resetComment();
    return { style, text, delta };
  }

  /** Ride finished: farewell line. Returns the final mood. */
  endRide() {
    if (!this.active) return this.mood;
    const L = LINES[langFamily(this._lang())];
    const m = this.passenger.mood;
    const bank = m >= 68 ? L.bye.good : m >= 45 ? L.bye.ok : L.bye.bad;
    this._speak(this._text(bank), 'bye');
    this.active = false;
    this.prompt = null;
    if (this.cbs.onPrompt) this.cbs.onPrompt(false);
    return m;
  }

  /** Abort without speaking (shift ended, ride cancelled). */
  abort() {
    this.active = false;
    this.prompt = null;
    if (this.cbs.onPrompt) this.cbs.onPrompt(false);
  }
}

