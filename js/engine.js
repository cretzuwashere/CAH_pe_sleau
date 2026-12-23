// Game rules as a pure reducer: apply(state, action, ctx) never mutates its input,
// and returns the very same state object when nothing changed.
import * as registry from './cards/index.js';

export const MIN_PLAYERS = 3;
export const RESULT_MS = 12000;
export const PACK_LIMITS = { perPack: 3000, total: 12000, packs: 300 };
const HISTORY = 30;

const DEFAULTS = { handSize: 10, winScore: 8, maxPlayers: 15, swap: -1, submitSecs: 0, judgeSecs: 0 };
const RANGE = { handSize: [3, 20], winScore: [0, 99], maxPlayers: [3, 50], swap: [-1, 50], submitSecs: [0, 900], judgeSecs: [0, 900] };
// Clicks that only make sense for the round they were made in; net.js stamps them with `at: [round.n, round.black]`.
const ROUND_BOUND = new Set(['submit', 'unsubmit', 'open', 'pick', 'next', 'skipBlack', 'skipRound']);

export const isActive = p => !!p && p.online && !p.paused;
export const activePids = s => s.order.filter(p => isActive(s.players[p]));
export const canControl = (s, pid) =>
  pid === s.owner ? !!s.players[pid] : !isActive(s.players[s.owner]) && isActive(s.players[pid]);

const packOf = card => card.slice(0, card.lastIndexOf(':'));
const inGame = s => s.phase === 'submit' || s.phase === 'judge' || s.phase === 'result';
const text = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function context(ctx) {
  const now = typeof ctx.now === 'function' ? ctx.now() : ctx.now ?? Date.now();
  return { now, rand: ctx.rand ?? Math.random, cards: ctx.cards ?? registry };
}

export function createRoom({ room, pid, name, avatar, settings }, ctx = {}) {
  const x = context(ctx);
  const s = {
    schema: 1, room, epoch: 1, ver: 0, authority: pid, owner: pid,
    settings: { packs: x.cards.PACKS.filter(p => !p.id.startsWith('x-')).map(p => p.id), custom: [], ...DEFAULTS, openCards: true },
    phase: 'lobby', players: {}, order: [], round: null, history: [],
    draw: { b: [], w: [] }, discard: { b: [], w: [] }, notice: null,
  };
  Object.assign(s.settings, cleanPatch(settings, s.settings, x));
  seat(s, pid, name, avatar);
  return s;
}

export function apply(state, action, ctx = {}) {
  const x = context(ctx);
  const { type, pid, at } = action;
  const same = error => ({ state, error });
  if (!Object.hasOwn(handlers, type)) return same('unknownAction');
  if (type === 'tick' && !(inGame(state) && state.round.deadline && x.now >= state.round.deadline)) return same(null);
  // Ids come from other people's machines: "__proto__" and friends must not reach the player table.
  if (typeof pid !== 'string' || pid in {}) return same('notInRoom');
  if (action.target !== undefined && !Object.hasOwn(state.players, action.target)) return same('stale');
  const known = state.players[pid];
  if (!known && !['join', 'presence', 'tick'].includes(type)) return same('notInRoom');
  if (at && ROUND_BOUND.has(type) && (state.round?.n !== at[0] || state.round?.black !== at[1])) return same('stale');

  const s = clone(state);
  // An action proves that its sender is here, whatever the heartbeat bookkeeping says.
  const awake = known && !known.online && !['presence', 'tick', 'leave'].includes(type);
  if (awake) { s.players[pid].online = true; settle(s, x); }
  const result = handlers[type](s, action, x);
  if (typeof result === 'string') return same(result);
  if (result === null && !awake) return same(null);
  settle(s, x);
  s.ver = state.ver + 1;
  return { state: s, error: null };
}

// The piles can hold 12000 ids; strings need no deep copy.
function clone({ draw, discard, ...rest }) {
  const copy = p => ({ b: p.b.slice(), w: p.w.slice() });
  return { ...structuredClone(rest), draw: copy(draw), discard: copy(discard) };
}

// Handlers change the draft in place. They return an error key, null for "nothing changed", or undefined.
const handlers = {
  join(s, { pid, name, avatar }, x) {
    const p = s.players[pid];
    if (p) {
      p.online = true; p.paused = false;
      p.name = text(name, 24) || p.name;
      p.avatar = text(avatar, 16) || p.avatar;
      return say(s, x, 'online', { name: p.name });
    }
    if (s.order.filter(q => s.players[q].online).length >= s.settings.maxPlayers) return 'roomFull';
    seat(s, pid, name, avatar);
    if (!s.players[s.owner]) s.owner = pid;
    say(s, x, 'joined', { name: s.players[pid].name });
  },
  leave(s, { pid }, x) { remove(s, pid, x, 'left'); },
  pause(s, { pid }, x) {
    const p = s.players[pid];
    if (p.paused) return null;
    p.paused = true;
    say(s, x, 'paused', { name: p.name });
  },
  resume(s, { pid }, x) {
    const p = s.players[pid];
    if (!p.paused) return null;
    p.paused = false;
    say(s, x, 'resumed', { name: p.name });
  },
  rename(s, { pid, name, avatar }) {
    const p = s.players[pid];
    p.name = text(name, 24) || p.name;
    p.avatar = text(avatar, 16) || p.avatar;
  },
  presence(s, { pid, target, online }, x) {
    const p = s.players[target];
    if (pid !== s.authority) return 'notAllowed';
    if (!p || p.online === !!online) return null;
    p.online = !!online;
    say(s, x, online ? 'online' : 'offline', { name: p.name });
  },

  settings(s, { pid, patch }, x) {
    if (!canControl(s, pid)) return 'notAllowed';
    const next = { ...s.settings, ...cleanPatch(patch, s.settings, x) };
    if (JSON.stringify(next) === JSON.stringify(s.settings)) return null;
    const samePacks = next.packs.join() === s.settings.packs.join();
    s.settings = next;
    if (inGame(s)) {
      if (!enoughCards(s, x)) return 'notEnoughCards';
      if (!samePacks) syncPiles(s, x);
    }
    say(s, x, 'settingsChanged', { name: s.players[pid].name });
  },
  addPack(s, { pid, meta }, x) {
    if (!(s.settings.openCards ? isActive(s.players[pid]) : canControl(s, pid))) return 'notAllowed';
    const m = cleanMeta(meta), { packs, custom } = s.settings;
    if (!m) return 'badPack';
    if (custom.some(c => c.id === m.id)) {
      // Known pack: a no-op, except that a controller can switch it back on this way.
      if (packs.includes(m.id) || !canControl(s, pid)) return null;
    } else {
      const total = custom.reduce((n, c) => n + c.b + c.w, m.b + m.w);
      if (total > PACK_LIMITS.total || custom.length >= PACK_LIMITS.packs) return 'tooManyCards';
      custom.push(m);
    }
    packs.push(m.id);
    if (inGame(s)) syncPiles(s, x);
    say(s, x, 'packAdded', { name: s.players[pid].name, pack: m.name, n: m.b + m.w });
  },
  removePack(s, { pid, id }, x) {
    if (!canControl(s, pid)) return 'notAllowed';
    const { packs, custom } = s.settings, gone = custom.find(c => c.id === id);
    if (!gone && !packs.includes(id)) return null;
    s.settings.packs = packs.filter(p => p !== id);
    s.settings.custom = custom.filter(c => c.id !== id);
    if (inGame(s)) {
      if (!enoughCards(s, x)) return 'notEnoughCards';
      syncPiles(s, x);
    }
    say(s, x, 'packRemoved', { name: s.players[pid].name, pack: gone?.name ?? id });
  },

  start(s, { pid }, x) {
    if (!canControl(s, pid)) return 'notAllowed';
    if (inGame(s)) return 'stale';
    if (activePids(s).length < MIN_PLAYERS) return 'needPlayers';
    if (!enoughCards(s, x)) return 'notEnoughCards';
    clearTable(s);
    s.draw = allCards(s, x);
    return newRound(s, x);
  },
  backToLobby(s, { pid }) {
    if (!canControl(s, pid)) return 'notAllowed';
    if (s.phase === 'lobby') return 'stale';
    clearTable(s);
    s.phase = 'lobby';
  },
  kick(s, { pid, target }, x) {
    if (!canControl(s, pid)) return 'notAllowed';
    if (!s.players[target]) return 'stale';
    remove(s, target, x, 'kicked');
  },
  makeOwner(s, { pid, target }, x) {
    if (!canControl(s, pid)) return 'notAllowed';
    if (!s.players[target]) return 'stale';
    if (s.owner === target) return null;
    s.owner = target;
    say(s, x, 'ownerChanged', { name: s.players[target].name });
  },
  skipBlack(s, { pid }, x) {
    if (!canControl(s, pid)) return 'notAllowed';
    if (s.phase !== 'submit') return 'wrongPhase';
    toDiscard(s, 'b', [s.round.black]);
    s.round.black = drawCard(s, 'b', x);
    if (!s.round.black) return 'notEnoughCards';
    reopen(s, x);
    say(s, x, 'blackSkipped', { name: s.players[pid].name });
  },
  skipRound(s, { pid }, x) {
    if (!canControl(s, pid)) return 'notAllowed';
    if (!inGame(s)) return 'wrongPhase';
    if (s.phase === 'result') return advance(s, x);
    if (activePids(s).length < MIN_PLAYERS) return 'needPlayers';
    reopen(s, x);
    say(s, x, 'roundSkipped', { name: s.players[pid].name });
    return newRound(s, x);
  },

  submit(s, { pid, cards }, x) {
    const r = s.round, p = s.players[pid];
    if (s.phase !== 'submit') return 'wrongPhase';
    if (r.judge === pid || !r.players.includes(pid)) return 'notYourTurn';
    if (r.subs[pid]) return String(r.subs[pid]) === String(cards) ? null : 'alreadySubmitted';   // null: a double click
    if (!holds(p, cards)) return 'badCards';
    if (!pickFits(r, cards.length, x)) return 'wrongCount';
    p.hand = p.hand.filter(c => !cards.includes(c));
    r.subs[pid] = [...cards];
  },
  unsubmit(s, { pid }) {
    if (s.phase !== 'submit') return 'wrongPhase';
    if (!s.round.subs[pid]) return 'stale';
    withdraw(s, pid);
  },
  swap(s, { pid, cards }, x) {
    const p = s.players[pid], r = s.round, limit = s.settings.swap;
    if (!inGame(s)) return 'wrongPhase';
    if (s.phase === 'submit' && r.subs[pid]) return 'alreadySubmitted';
    if (!holds(p, cards)) return 'badCards';
    if (limit >= 0 && p.swaps + cards.length > limit) return 'noSwaps';
    // A hand that is too big (hand size was lowered) shrinks here instead of being cut without asking.
    const want = Math.min(cards.length, Math.max(0, handTarget(s, pid) - (p.hand.length - cards.length)));
    const fresh = [];
    const draw = () => { for (let c; fresh.length < want && (c = drawCard(s, 'w', x));) fresh.push(c); };
    // Replacements come out before the rejected cards go in, so nobody gets the same cards straight back.
    draw();
    toDiscard(s, 'w', cards);
    draw();
    p.hand = p.hand.map(c => (cards.includes(c) ? fresh.shift() : c)).filter(Boolean);
    p.swaps += cards.length;
    say(s, x, 'swapped', { name: p.name, n: cards.length });
  },
  open(s, { pid }, x) {
    const r = s.round;
    if (s.phase !== 'judge') return 'wrongPhase';
    if (r.judge !== pid) return 'notYourTurn';
    if (r.opened >= r.shuffled.length) return 'stale';
    r.opened++;
    r.deadline = judgeDeadline(s, x);
  },
  pick(s, { pid, target }, x) {
    const r = s.round;
    if (s.phase !== 'judge') return 'wrongPhase';
    if (r.judge !== pid) return 'notYourTurn';
    if (r.opened < r.shuffled.length) return 'notAllOpen';
    if (!r.subs[target]) return 'stale';
    award(s, target, x);
  },
  next(s, { pid }, x) {
    if (s.phase !== 'result') return 'stale';
    if (pid !== s.round.judge && !canControl(s, pid)) return 'notAllowed';
    return advance(s, x);
  },

  // Runs only when a deadline has passed (see apply).
  tick(s, _, x) {
    const r = s.round, answers = Object.keys(r.subs).length;
    if (s.phase === 'result') return advance(s, x) ? null : undefined;
    if (!isActive(s.players[r.judge])) return null;
    if (s.phase === 'judge') {
      r.opened = r.shuffled.length;
      award(s, r.shuffled[Math.floor(x.rand() * r.shuffled.length)], x);
      say(s, x, 'randomWinner', { name: s.players[r.winner].name });
    } else if (answers >= 2) {
      toJudge(s, x);
      say(s, x, 'timeUp');
    } else r.deadline = submitDeadline(s, x);
  },
};

// ---- the table repairs itself after every action ----

function settle(s, x) {
  if (!inGame(s)) return;
  const r = s.round;
  if (s.phase !== 'result' && !isActive(s.players[r.judge])) replaceJudge(s, x);
  if (s.phase === 'judge' && r.shuffled.length < 2) {
    reopen(s, x);
    say(s, x, 'roundRestarted');
  }
  for (const pid of activePids(s)) {
    const p = s.players[pid], want = handTarget(s, pid);
    for (let c; p.hand.length < want && (c = drawCard(s, 'w', x));) p.hand.push(c);
  }
  if (s.phase !== 'submit') return;
  // The length check matters only when the deck has run dry: somebody who cannot answer must not be waited for.
  const pick = x.cards.getPack(packOf(r.black)) ? x.cards.cardPick(r.black) : 1;
  r.players = s.order.filter(p => p !== r.judge && (r.subs[p] || (isActive(s.players[p]) && s.players[p].hand.length >= pick)));
  if (r.players.length >= 2 && r.players.every(p => r.subs[p]) && isActive(s.players[r.judge])) toJudge(s, x);
}

function replaceJudge(s, x) {
  const r = s.round;
  const next = nextActive(s, r.judge, p => s.phase === 'submit' || !r.subs[p]) ?? nextActive(s, r.judge);
  if (!next) return;
  withdraw(s, next);
  r.judge = next;
  if (s.phase === 'judge') r.deadline = judgeDeadline(s, x);
  say(s, x, 'judgeChanged', { name: s.players[next].name });
}

function nextActive(s, from, ok = () => true) {
  const i = s.order.indexOf(from);
  const rest = [...s.order.slice(i + 1), ...s.order.slice(0, Math.max(i, 0))];
  return rest.find(p => isActive(s.players[p]) && ok(p));
}

function newRound(s, x) {
  const old = s.round;
  if (old) {
    toDiscard(s, 'w', Object.values(old.subs).flat());
    toDiscard(s, 'b', [old.black]);
  }
  const here = activePids(s);
  const judge = old ? nextActive(s, old.judge) : here[Math.floor(x.rand() * here.length)];
  const black = drawCard(s, 'b', x);
  if (!judge || !black) return 'notEnoughCards';
  s.phase = 'submit';
  s.round = { n: (old?.n ?? 0) + 1, judge, black, players: [], subs: {}, shuffled: [], opened: 0, winner: null, deadline: submitDeadline(s, x) };
  for (const p of s.order) s.players[p].swaps = 0;
}

function advance(s, x) {
  if (s.settings.winScore && s.order.some(p => s.players[p].score >= s.settings.winScore)) {
    s.phase = 'over';
    s.round.deadline = 0;
    return;
  }
  return activePids(s).length < MIN_PLAYERS ? 'needPlayers' : newRound(s, x);
}

/** Back to collecting answers for the round's question, with every answer returned to its hand. */
function reopen(s, x) {
  for (const p of Object.keys(s.round.subs)) withdraw(s, p);
  s.phase = 'submit';
  s.round.opened = 0;
  s.round.deadline = submitDeadline(s, x);
}

function toJudge(s, x) {
  const r = s.round;
  r.players = s.order.filter(p => r.subs[p]);
  r.shuffled = shuffle([...r.players], x.rand);
  r.opened = 0;
  s.phase = 'judge';
  r.deadline = judgeDeadline(s, x);
}

function award(s, pid, x) {
  const r = s.round, p = s.players[pid];
  p.score++;
  r.winner = pid;
  r.deadline = x.now + RESULT_MS;
  s.phase = 'result';
  s.history = [...s.history, { n: r.n, black: r.black, cards: [...r.subs[pid]], winner: pid, judge: r.judge }].slice(-HISTORY);
}

const submitDeadline = (s, x) => (s.settings.submitSecs ? x.now + s.settings.submitSecs * 1000 : 0);
const judgeDeadline = (s, x) => (s.settings.judgeSecs ? x.now + s.settings.judgeSecs * 1000 : 0);

function withdraw(s, pid) {
  const r = s.round, cards = r.subs[pid];
  if (!cards) return;
  s.players[pid].hand.push(...cards);
  delete r.subs[pid];
  const i = r.shuffled.indexOf(pid);
  if (i < 0) return;
  r.shuffled.splice(i, 1);
  if (i < r.opened) r.opened--;
}

function seat(s, pid, name, avatar) {
  s.players[pid] = {
    id: pid, name: text(name, 24) || 'Player', avatar: text(avatar, 16) || '🙂',
    score: 0, hand: [], paused: false, online: true, swaps: 0,
  };
  s.order.push(pid);
}

function remove(s, pid, x, notice) {
  const r = s.round, p = s.players[pid], i = s.order.indexOf(pid);
  say(s, x, notice, { name: p.name });
  if (r) {
    withdraw(s, pid);
    r.players = r.players.filter(q => q !== pid);
    if (r.winner === pid) r.winner = null;
    p.online = false;
    if (r.judge === pid && (s.phase === 'submit' || s.phase === 'judge')) replaceJudge(s, x);
  }
  toDiscard(s, 'w', p.hand);
  s.order.splice(i, 1);
  delete s.players[pid];
  // Nobody took the role over: keep the leaver's place in the rotation through the neighbour before them.
  if (r?.judge === pid) {
    r.judge = s.order.at(i - 1) ?? null;
    if (s.phase !== 'result') withdraw(s, r.judge);
  }
  if (s.owner === pid) s.owner = activePids(s)[0] ?? s.order[0] ?? null;
}

function clearTable(s) {
  for (const p of s.order) Object.assign(s.players[p], { hand: [], score: 0, swaps: 0 });
  s.round = null;
  s.history = [];
  s.draw = { b: [], w: [] };
  s.discard = { b: [], w: [] };
}

// ---- cards ----

function shuffle(a, rand) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// The pile is an unordered set and the draw is what is random: a peek at the state does not show the next card,
// and net.js can send a pile as one digit per card.
function drawCard(s, kind, x) {
  if (!s.draw[kind].length && s.discard[kind].length) {
    s.draw[kind] = s.discard[kind];
    s.discard[kind] = [];
    say(s, x, 'reshuffled');
  }
  if (!s.draw[kind].length && kind === 'w') {
    for (const p of Object.values(s.players)) if (!p.online) { toDraw(s, p.hand); p.hand = []; }
  }
  const pile = s.draw[kind];
  return pile.splice(Math.floor(x.rand() * pile.length), 1)[0];
}

const enabled = (s, card) => s.settings.packs.includes(packOf(card));
// Cards of a pack that was removed leave the game when they leave a hand.
function toDiscard(s, kind, cards) { s.discard[kind].push(...cards.filter(c => enabled(s, c))); }
function toDraw(s, cards) { s.draw.w.push(...cards.filter(c => enabled(s, c))); }

function allCards(s, x) {
  const custom = new Map(s.settings.custom.map(c => [c.id, c]));
  const out = { b: [], w: [] };
  for (const id of s.settings.packs) {
    const c = custom.get(id);
    const ids = c
      ? { b: Array.from({ length: c.b }, (_, i) => `${id}:b${i}`), w: Array.from({ length: c.w }, (_, i) => `${id}:w${i}`) }
      : x.cards.packCards([id]);
    out.b.push(...ids.b);
    out.w.push(...ids.w);
  }
  return out;
}

/** After a change of packs: removed ones leave the piles, cards that are nowhere yet go into the draw pile. */
function syncPiles(s, x) {
  const all = allCards(s, x);
  const out = new Set([s.round.black, ...Object.values(s.round.subs).flat(), ...Object.values(s.players).flatMap(p => p.hand)]);
  for (const k of ['b', 'w']) {
    s.draw[k] = s.draw[k].filter(c => enabled(s, c));
    s.discard[k] = s.discard[k].filter(c => enabled(s, c));
    const have = new Set([...s.draw[k], ...s.discard[k]]);
    s.draw[k].push(...all[k].filter(c => !have.has(c) && !out.has(c)));
  }
}

function enoughCards(s, x) {
  const { b, w } = allCards(s, x);
  return b.length > 0 && w.length >= Math.max(MIN_PLAYERS, activePids(s).length) * (s.settings.handSize + 2);
}

const handTarget = (s, pid) => s.settings.handSize - (s.round.subs[pid]?.length ?? 0);
const holds = (p, cards) => Array.isArray(cards) && cards.length > 0 && new Set(cards).size === cards.length && cards.every(c => p.hand.includes(c));

function pickFits(r, n, x) {
  if (x.cards.getPack(packOf(r.black))) return n === x.cards.cardPick(r.black);
  // The authority may still be loading this custom pack: follow the answers already on the table.
  const other = Object.values(r.subs)[0];
  return other ? n === other.length : n <= 2;
}

// ---- untrusted input ----

function cleanPatch(patch, settings, x) {
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(RANGE)) {
    if (Number.isFinite(patch?.[k])) out[k] = Math.min(hi, Math.max(lo, Math.round(patch[k])));
  }
  if (typeof patch?.openCards === 'boolean') out.openCards = patch.openCards;
  if (Array.isArray(patch?.packs)) {
    const ok = id => (String(id).startsWith('x-') ? settings.custom.some(c => c.id === id) : x.cards.getPack(id));
    out.packs = [...new Set(patch.packs)].filter(ok);
  }
  return out;
}

export function cleanMeta(m) {
  const count = n => (Number.isInteger(n) && n >= 0 ? n : NaN);
  const b = count(m?.b), w = count(m?.w);
  if (!/^x-[\w-]{1,40}$/.test(m?.id) || !(b + w >= 1 && b + w <= PACK_LIMITS.perPack)) return null;
  const name = m.name && typeof m.name === 'object'
    ? { en: text(m.name.en || m.name.ro, 60), ro: text(m.name.ro || m.name.en, 60) } : text(m.name, 60);
  return { id: m.id, hash: text(m.hash, 64) || m.id.slice(2), name, b, w };
}

function say(s, x, key, args = {}) {
  s.notice = { key, args, at: Math.max(x.now, (s.notice?.at ?? 0) + 1) };
}
