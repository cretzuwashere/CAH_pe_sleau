// A session is one player at the table. One client, the authority, applies the actions and broadcasts the state;
// the others hold a full copy, so any of them can take over. Everything here assumes that messages get lost,
// doubled and reordered, that people vanish at any moment, and that clocks jump when a laptop sleeps.
import { apply, createRoom, cleanMeta } from './engine.js';
import * as registry from './cards/index.js';
import { createTransport } from './mqtt.js';

export const BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];

const LOOP = 500, BEAT = 2000;
const SLEPT = 5000;             // the loop did not run for this long: the machine slept
const DEAF = 6500;              // none of our own messages came back for this long: our connection is dead
const SILENT = 7000;            // authority silent: take over
const RANK_STEP = 2500;         // ... each further seat waits this much longer, in case the first one is stuck too
const OFFLINE = 12000;
const BYE_GRACE = 4000;         // a closed page may be a reload
const RESEND = 1200, CAST_GAP = 120, KEEP_LOG = 30000;
const JOIN_WAIT = 6000, RESUME_WAIT = 3000, RIVAL_WAIT = 7000;
const ONCE = new Set(['submit', 'pick', 'next', 'skipBlack', 'skipRound', 'start']);
const CHUNK = 30000, CHUNK_GAP = 250, MAX_CHUNKS = 200, CARD_TEXT = 400;

// ---- encryption: topic and key both come from the room code ----

const utf8 = new TextEncoder();
const MAX_PLAIN = 4 * 1024 * 1024;

async function pump(data, stream, max = Infinity) {
  const out = [], reader = new Blob([data]).stream().pipeThrough(stream).getReader();
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) return new Uint8Array(await new Blob(out).arrayBuffer());
    if ((size += value.length) > max) { reader.cancel(); throw new Error('message too big'); }
    out.push(value);
  }
}

/** seal(object) -> bytes, open(bytes) -> object. The first 12 bytes are random and identify the message. */
export async function roomCodec(room) {
  const secret = await crypto.subtle.importKey('raw', utf8.encode(room), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: utf8.encode('mea-culpa/1'), iterations: 100000 }, secret, 384));
  const key = await crypto.subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {
    topic: `mc1/${[...bits.slice(32)].map(b => b.toString(16).padStart(2, '0')).join('')}`,
    async seal(message) {
      const raw = utf8.encode(JSON.stringify(message));
      const zip = raw.length > 200;
      const body = zip ? await pump(raw, new CompressionStream('deflate-raw')) : raw;
      const plain = new Uint8Array(1 + body.length);
      plain[0] = zip ? 1 : 0;
      plain.set(body, 1);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
      const out = new Uint8Array(12 + sealed.length);
      out.set(iv);
      out.set(sealed, 12);
      return out;
    },
    async open(bytes) {
      const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12)));
      const body = plain.subarray(1);
      return JSON.parse(new TextDecoder().decode(plain[0] ? await pump(body, new DecompressionStream('deflate-raw'), MAX_PLAIN) : body));
    },
  };
}

// ---- state on the wire ----

// The order of a pile means nothing (the engine draws at random), so a pile travels as one digit per card,
// 1 = draw, 2 = discard: about 2 KB for 12000 cards instead of 60 KB of ids.
export function packState({ draw, discard, ...st }) {
  const piles = {};
  for (const [digit, pile] of [['1', draw], ['2', discard]]) {
    for (const card of [...pile.b, ...pile.w]) {
      const at = card.lastIndexOf(':') + 2;
      (piles[card.slice(0, at)] ??= [])[Number(card.slice(at))] = digit;
    }
  }
  for (const k in piles) piles[k] = Array.from(piles[k], d => d ?? '0').join('');
  return { ...st, piles };
}

export function unpackState({ piles, ...st }) {
  const draw = { b: [], w: [] }, discard = { b: [], w: [] };
  for (const [prefix, digits] of Object.entries(piles)) {
    const kind = prefix.endsWith(':b') ? 'b' : 'w';
    for (let i = 0; i < digits.length; i++) {
      if (digits[i] === '1') draw[kind].push(prefix + i);
      else if (digits[i] === '2') discard[kind].push(prefix + i);
    }
  }
  return { ...st, draw, discard };
}

const head = st => ({ e: st.epoch, a: st.authority, v: st.ver });
/** One total order for everybody, so two authorities can never both survive. */
const better = (x, y) => (x.e !== y.e ? x.e > y.e : x.a !== y.a ? x.a < y.a : x.v > y.v);
const saneState = (st, room) => st?.schema === 1 && st.room === room && Array.isArray(st.order) && !!st.settings && !!st.piles
  && Number.isInteger(st.epoch) && Number.isInteger(st.ver) && st.order.every(p => st.players?.[p]?.hand);

// ---- custom packs ----

/** Packs arrive from other people: returns a clean copy, or null when anything about it is off. */
export function cleanPack(p) {
  const word = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const both = v => (v && typeof v === 'object' ? { en: word(v.en || v.ro, 200), ro: word(v.ro || v.en, 200) } : { en: word(v, 200), ro: word(v, 200) });
  const ok = s => typeof s === 'string' && s.length > 0 && s.length <= CARD_TEXT;
  const card = (c, black) => {
    if (!Array.isArray(c) || !ok(c[0])) return null;
    const ro = ok(c[1]) ? c[1] : c[0];
    return black ? [c[0], ro, c[2] === 2 ? 2 : 1] : [c[0], ro];
  };
  if (!p || !Array.isArray(p.black) || !Array.isArray(p.white)) return null;
  if (!cleanMeta({ id: p.id, b: p.black.length, w: p.white.length })) return null;
  const out = { id: p.id, icon: word(p.icon, 16), name: both(p.name), desc: both(p.desc), black: p.black.map(c => card(c, true)), white: p.white.map(c => card(c)) };
  return [...out.black, ...out.white].every(Boolean) ? out : null;
}

/** Same pack, same pieces on every machine, so pieces from different people fit together. */
export function cutPack({ icon, name, desc, black, white }) {
  const parts = [{ head: { icon, name, desc }, black: [], white: [] }];
  let size = 500;
  for (const [kind, list] of [['black', black], ['white', white]]) {
    for (const c of list) {
      const bytes = utf8.encode(JSON.stringify(c)).length + 1;
      if (size + bytes > CHUNK) { parts.push({ black: [], white: [] }); size = 100; }
      parts.at(-1)[kind].push(c);
      size += bytes;
    }
  }
  return parts;
}

function customIds(st) {
  const cards = [st.round?.black, ...Object.values(st.round?.subs ?? {}).flat(), ...st.order.flatMap(p => st.players[p].hand),
    ...st.history.flatMap(h => [h.black, ...h.cards])];
  return new Set([...st.settings.custom.map(c => c.id), ...cards.filter(c => c?.startsWith('x-')).map(c => c.slice(0, c.lastIndexOf(':')))]);
}

// ---- browser services, all replaceable in tests ----

/** Background tabs get their timers throttled, workers do not; players sit in Discord with this tab hidden. */
function workerTimers() {
  const plain = { set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id), dispose() {} };
  if (typeof Worker === 'undefined' || typeof document === 'undefined') return plain;
  try {
    const code = 'const t={};onmessage=({data:[i,ms]})=>{clearTimeout(t[i]);delete t[i];if(ms>=0)t[i]=setTimeout(()=>{delete t[i];postMessage(i)},ms)}';
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    const worker = new Worker(url), jobs = new Map();
    let last = 0, broken = false;
    const fire = id => { const job = jobs.get(id); if (jobs.delete(id)) job.fn(); };
    worker.onmessage = e => fire(e.data);
    worker.onerror = () => { broken = true; for (const [id, { ms }] of jobs) setTimeout(fire, ms, id); };
    return {
      set(fn, ms) {
        const id = ++last;
        jobs.set(id, { fn, ms });
        if (broken) setTimeout(fire, ms, id); else worker.postMessage([id, Math.max(0, ms)]);
        return id;
      },
      clear(id) { if (jobs.delete(id) && !broken) worker.postMessage([id, -1]); },
      dispose() { worker.terminate(); URL.revokeObjectURL(url); },
    };
  } catch { return plain; }
}

function browserStorage() {
  try { return globalThis.localStorage; } catch { return undefined; }
}

/** Last state per room. Storage may be missing, blocked or full: then a room just cannot be resumed from here. */
function roomStore(storage) {
  const PREFIX = 'mc.room.';
  const attempt = fn => { try { return fn(); } catch { return undefined; } };
  const oldest = () => Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter(k => k.startsWith(PREFIX))
    .map(k => [k, attempt(() => JSON.parse(storage.getItem(k)).at) ?? 0]).sort((a, b) => a[1] - b[1]).map(([k]) => k);
  return {
    load(room) {
      return attempt(() => {
        const saved = JSON.parse(storage.getItem(PREFIX + room));
        return saneState(saved?.st, room) ? { st: unpackState(saved.st), acks: saved.acks ?? {} } : undefined;
      });
    },
    save(room, data) {
      const write = () => { storage.setItem(PREFIX + room, JSON.stringify(data)); return true; };
      if (!attempt(write)) attempt(() => { for (const k of oldest()) if (k !== PREFIX + room) storage.removeItem(k); write(); });
    },
    forget: room => attempt(() => storage.removeItem(PREFIX + room)),
    prune: () => attempt(() => oldest().slice(0, -8).forEach(k => storage.removeItem(k))),
  };
}

/** Packs survive a reload in IndexedDB; without it they are asked for again, which is slower but works. */
function packDb() {
  let db;
  const open = () => db ??= new Promise(done => {
    const r = indexedDB.open('mea-culpa', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('packs', { keyPath: 'id' });
    r.onsuccess = () => done(r.result);
    r.onerror = r.onblocked = () => done(null);
  });
  const run = async (mode, fn) => {
    try {
      const d = await open();
      return d && await new Promise(done => {
        const r = fn(d.transaction('packs', mode).objectStore('packs'));
        r.onsuccess = () => done(r.result);
        r.onerror = () => done(null);
      });
    } catch { return null; }
  };
  return { get: id => run('readonly', s => s.get(id)), put: pack => run('readwrite', s => s.put(pack)) };
}

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), b => (b % 36).toString(36)).join('');
const messageId = bytes => String.fromCharCode(...bytes.subarray(0, 12));

// ---- the session ----

export function createSession({ room, pid: me, name, avatar, create = false, settings }, deps = {}) {
  room = String(room).trim().toUpperCase();
  const {
    now = () => Date.now(), rand = Math.random, cards = registry, timers = workerTimers(), codec: makeCodec = roomCodec,
    transport: makeTransport = o => createTransport({ urls: BROKERS, ...o }), storage = browserStorage(), packs: packStore = packDb(),
    window: win = globalThis.window,
  } = deps;
  const rooms = roomStore(storage);
  const sid = randomId(), born = now();
  const listeners = { state: [], error: [], link: [], pack: [] };
  const stats = { latency: [], stateBytes: 0, sent: 0, received: 0 };

  let st = null, acks = {};          // latest state, and per session id the number of its last applied action
  let mode = 'seek';                 // 'seek': looking for the game, no say in it. 'live': part of it
  let codec, transport, out = Promise.resolve();
  let closed = false, leaving = false, wasIn = false, told = false;
  let log = [], seq = 0, joinSeq = 0, resendAt = 0;
  const heard = new Map();           // pid -> header of the last message, plus `at`
  const seen = new Map();            // message id -> { via: brokers that delivered it, sent: time if it is ours }
  let lastLoop = born, beatAt = 0, castAt = 0, castTimer = 0, saveTimer = 0, askTimer = 0, goal = null;
  let lastEcho = 0, echoAt = [], healthy = false, everHealthy = false, lastUp = born, linkKey = '';
  let seekAt = 0, askAt = 0, rulesSince = 0, dirty = false, asks = 0;
  let direct = 0, authSeen = 0, offset = null;   // authority heard by us, by anybody, and its clock minus ours
  let deafUntil = 0, bridgeUntil = 0, bye = null;
  let resumedFrom = null;            // set while this room was resumed from an old copy and nobody has played yet
  let ownCopy = null;                // what we had when we last came (back) to the table
  const loading = new Map(), shared = new Set(), wire = new Map(), cuts = new Map(), queue = [];
  let pumpTimer = 0;

  const isAuth = () => mode === 'live' && st?.authority === me;
  const clock = () => now() + (isAuth() ? 0 : offset ?? 0);
  const emit = (event, x) => { for (const f of listeners[event]) try { f(x); } catch (e) { console.error(e); } };
  const pending = () => log.filter(e => e.n > (acks[sid] ?? 0));
  const isLive = (pid, t) => { const h = heard.get(pid); return !!h && !h.k && t - h.at < SLEPT; };

  // -- sending --

  function send(type, body) {
    if (!codec || closed) return;
    const t = now();
    const m = { t: type, f: me, s: sid, b: born, n: t, ...(st ? head(st) : { e: 0, a: '', v: 0 }), ...body };
    if (mode === 'seek') m.k = 1;
    if (t < deafUntil) m.q = 1;
    out = out.then(() => codec.seal(m)).then(bytes => {
      remember(messageId(bytes), { via: new Set(), sent: now() });
      stats.sent++;
      if (type === 'st') stats.stateBytes = bytes.length;
      transport.publish(bytes);
    }).catch(e => console.error(e));
  }

  function remember(id, entry) {
    seen.set(id, entry);
    if (seen.size > 4000) for (const k of seen.keys()) { seen.delete(k); if (seen.size <= 3000) break; }
  }

  const beat = () => { beatAt = now(); send('hb', { g: now() - direct }); };

  function broadcast() {
    if (castTimer || closed) return;
    castTimer = timers.set(() => {
      castTimer = 0;
      castAt = now();
      send('st', { st: packState(st), acks: { ...acks } });
    }, Math.max(0, castAt + CAST_GAP - now()));
  }

  function sendActs() {
    const l = pending().slice(0, 20).map(e => [e.n, e.a]);
    if (!l.length) return;
    resendAt = now() + RESEND;
    send('act', { l });
  }

  /** Ask whoever has the better state; a little later, because it is usually on its way already. */
  function askSoon(m) {
    if (!goal || better(m, goal)) goal = { e: m.e, a: m.a, v: m.v, f: m.f };
    askTimer ||= timers.set(() => {
      const g = goal;
      askTimer = 0;
      goal = null;
      if (closed || (mode === 'live' && !better(g, head(st)))) return;
      send('req', { to: isLive(g.a, now()) ? g.a : g.f });
    }, mode === 'seek' ? 50 : 250);
  }

  // -- receiving --

  async function receive(bytes, broker) {
    if (bytes.length < 13 || closed) return;
    const t = now(), id = messageId(bytes), known = seen.get(id);
    if (known) {
      known.via.add(broker);
      if (known.sent) echo(broker, t, t - known.sent);
      return;
    }
    const via = new Set([broker]);
    remember(id, { via });
    let m;
    try { m = await codec.open(bytes); } catch { return; }
    if (closed || typeof m?.f !== 'string') return;
    stats.received++;
    try { handle(m); } catch (e) { console.error(e); }
    // Somebody cannot hear the authority because they share no broker: pass everything on to the brokers it missed.
    if (now() < bridgeUntil) timers.set(() => !closed && transport.publish(bytes, i => !via.has(i)), 150 + rand() * 350);
  }

  /** Our own message came back: that broker works end to end. */
  function echo(broker, t, ms) {
    (stats.latency[broker] ??= []).push(ms);
    if (stats.latency[broker].length > 100) stats.latency[broker].shift();
    echoAt[broker] = lastEcho = t;
    if (!healthy) checkHealth(t);
  }

  function handle(m) {
    const t = now();
    if (m.f === me) {
      // The same player in a second tab: the newer one wins and takes the state along.
      if (m.s !== sid && (m.b > born || (m.b === born && m.s > sid))) stop('openedElsewhere');
      else if (m.s !== sid && m.t === 'st' && mode === 'seek') on.st(m, t);
      return;
    }
    heard.set(m.f, { at: t, e: m.e, a: m.a, v: m.v, f: m.f, k: m.k });
    if (m.q) bridgeUntil = t + 6000;
    if (!m.k && st && m.a === st.authority && m.e === st.epoch) {
      if (m.f === m.a) {
        direct = authSeen = t;
        const sample = m.n - t;       // too low by the travel time, so the highest one is the best
        offset = offset === null || Math.abs(sample - offset) > 3000 ? sample : Math.max(offset, sample);
      } else if (m.g >= 0) authSeen = Math.max(authSeen, t - m.g);
    }
    on[m.t]?.(m, t);
    if (closed || m.k || m.t === 'st') return;
    if (mode === 'seek') {
      if (st && m.a === me && !better(m, head(st))) claim(t);
      else askSoon(m);
    } else if (better(m, head(st))) askSoon(m);
  }

  const on = {
    st(m, t) {
      if (!saneState(m.st, room)) return;
      const h = head(m.st);
      if (m.k) {
        if (m.to !== me || !isAuth() || !olderCopyThan(h)) return;
        const epoch = Math.max(h.e, st.epoch);
        st = { ...unpackState(m.st), epoch };
        acks = m.acks ?? {};
        claim(t, h);
      } else if (mode === 'seek') {
        const ahead = st && h.e === st.epoch && h.a === st.authority && st.ver >= h.v;
        if (ahead) adopt(st, acks, t); else adopt(unpackState(m.st), m.acks ?? {}, t);
      } else if (better(h, head(st))) adopt(unpackState(m.st), m.acks ?? {}, t);
      else if (isAuth() && m.f === h.a && better(head(st), h)) broadcast();
    },
    req(m) {
      if (m.saved) {
        if (m.to === me && ownCopy) send('st', { to: m.f, k: 1, ...head(ownCopy.st), st: packState(ownCopy.st), acks: ownCopy.acks });
      } else if (isAuth()) {
        // Somebody comes back with a newer copy than the one this room was resumed from: use theirs.
        if (m.k && olderCopyThan(m)) send('req', { to: m.f, saved: 1 }); else broadcast();
      } else if (m.to === me && mode === 'live') broadcast();
    },
    act(m) { if (isAuth() && Array.isArray(m.l) && !better(m, head(st))) takeActs(m); },
    ack(m) {
      if (m.to !== sid || m.e !== st?.epoch || m.a !== st.authority) return;
      acks[sid] = Math.max(acks[sid] ?? 0, m.n);
      refused(m.errs);
    },
    bye(m, t) {
      heard.get(m.f).at = t - OFFLINE + BYE_GRACE;
      if (st && m.f === st.authority) direct = authSeen = Math.min(authSeen, t - SILENT + 500);
    },
    pr(m) {
      if (!cards.getPack(m.id) || !String(m.id).startsWith('x-')) return;
      const wait = isAuth() || shared.has(m.id) ? 0 : 400 + rand() * 1200;
      timers.set(() => { if (!closed && !(wait && now() - (wire.get(m.id) ?? 0) < 2000)) serve(m.id, m.miss); }, wait);
    },
    pk(m, t) {
      wire.set(m.id, t).set(`${m.id}:${m.i}`, t);
      const l = loading.get(m.id);
      if (!l || !(m.n > 0 && m.n <= MAX_CHUNKS && m.i >= 0 && m.i < m.n) || !Array.isArray(m.black) || !Array.isArray(m.white)) return;
      if (l.n !== m.n) Object.assign(l, { n: m.n, parts: [] });
      l.parts[m.i] = m;
      Object.assign(l, { askAt: t + 1500, tries: 0 });
      if (missing(l).length) return;
      const parts = l.parts;
      l.parts = [];
      if (!learn({ ...parts[0].head, id: m.id, black: parts.flatMap(p => p.black), white: parts.flatMap(p => p.white) })) l.tries = 6;
    },
  };

  // -- being the authority --

  /** Apply an action to our own copy. The caller commits. */
  function run(action) {
    let r;
    try { r = apply(st, { pid: me, ...action }, { now: now(), rand, cards }); } catch (e) { console.error(e); return 'badAction'; }
    if (r.state !== st) { st = r.state; dirty = true; }
    return r.error;
  }

  function commit() {
    if (!dirty) return;
    dirty = false;
    broadcast();
    changed();
  }

  function takeActs({ f, s, l }) {
    const errs = [];
    for (const [n, a] of l) {
      if (!(n > (acks[s] ?? 0))) continue;            // a resend of something already applied
      const error = !a || a.type === 'presence' || a.type === 'tick' ? 'unknownAction' : run({ ...a, pid: f });
      delete acks[s];                                 // re-inserting keeps the map sorted by last use
      acks[s] = n;
      if (error) errs.push([n, error]);
      else if (!['join', 'rename', 'pause', 'resume'].includes(a.type)) resumedFrom = null;
    }
    for (const k of Object.keys(acks).slice(0, -80)) delete acks[k];
    const silent = !dirty;
    commit();
    if (s === sid) refused(errs);
    else if (silent || errs.length) send('ack', { to: s, n: acks[s] ?? 0, errs });
  }

  /** Take over with the best state we have. `copy` is its header when that is an old copy nobody else vouched for. */
  function claim(t, copy = null) {
    const r = st.round;
    const epoch = Math.max(st.epoch, ...[...heard.values()].map(h => h.e || 0)) + 1;
    // The deadline was on the old authority's clock; people also need a moment to notice that things go on.
    const round = r?.deadline ? { ...r, deadline: t + Math.max(10000, r.deadline - t - (offset ?? 0)) } : r;
    offset = null;
    st = { ...st, epoch, authority: me, ver: st.ver + 1, round };
    mode = 'live';
    rulesSince = t;
    asks = 0;
    resumedFrom = copy;
    dirty = true;
    for (const p of st.order) if (p === me || (copy && !heard.has(p))) run({ type: 'presence', target: p, online: p === me });
    commit();
    flush();
  }

  const olderCopyThan = h => !!resumedFrom && (h.e !== resumedFrom.e ? h.e > resumedFrom.e : h.v > resumedFrom.v);

  function rule(t) {
    for (const p of st.order) {
      const h = heard.get(p), quiet = t - (h?.at ?? rulesSince), { online } = st.players[p];
      if (p === me ? !online : online ? quiet > OFFLINE : h && quiet < BYE_GRACE) run({ type: 'presence', target: p, online: !online });
    }
    run({ type: 'tick' });
    commit();
  }

  function handOff() {
    const t = now(), heir = st.order.find(p => p !== me && isLive(p, t));
    if (!heir) return;
    st = { ...st, epoch: st.epoch + 1, ver: st.ver + 1, authority: heir };
    send('st', { st: packState(st), acks });
  }

  // -- following --

  function adopt(next, nextAcks, t) {
    if (!st || mode === 'seek' || st.epoch !== next.epoch || st.authority !== next.authority) {
      direct = authSeen = t;
      if (next.authority !== me) offset = null;     // otherwise claim() still needs it
      resendAt = 0;
    }
    st = next;
    acks = { ...nextAcks };
    mode = 'live';
    asks = 0;
    resumedFrom = null;
    if (st.authority === me) return claim(t);
    changed();
    if (pending().length && t >= resendAt) sendActs();
  }

  function follow(t) {
    if (t - direct > SLEPT && t - authSeen < 2500) deafUntil = t + 60000;
    const quiet = t - authSeen;
    if (quiet < SILENT || t - lastEcho > 4500) return;
    const rank = st.order.filter(p => p !== st.authority && (p === me || isLive(p, t))).indexOf(me);
    if (rank < 0 || quiet < SILENT + rank * RANK_STEP) return;
    const best = [...heard.values()].filter(h => isLive(h.f, t)).reduce((a, h) => (better(h, a) ? h : a), head(st));
    if (better(best, head(st)) && asks++ < 3) askSoon(best);   // somebody saw more of the game than we did
    else claim(t);
  }

  function startSeek(t) {
    mode = 'seek';
    ownCopy = st && { st, acks };
    seekAt = t;
    askAt = 0;
    heard.clear();
  }

  function seek(t) {
    const waited = t - seekAt, others = [...heard.values()].filter(h => t - h.at < SLEPT);
    if (t >= askAt) { askAt = t + (told ? 5000 : 1000); send('req', {}); }
    if (others.some(h => !h.k)) return;                        // the game goes on without us, its state will come
    if (st) {
      const rival = others.some(h => (h.e - st.epoch || h.v - st.ver || (h.f < me ? 1 : -1)) > 0 && h.e);
      if (waited > (rival ? RIVAL_WAIT : RESUME_WAIT)) claim(t, head(st));
    } else if (waited > JOIN_WAIT && !told && !others.some(h => h.e)) {
      told = true;
      emit('error', 'roomNotFound');
    }
  }

  // -- own actions --

  function act(action) {
    if (action.type === 'leave') leave(); else push(action);
  }

  function push(action) {
    if (closed) return;
    const a = { ...action };
    if (st?.round) a.at ??= [st.round.n, st.round.black];
    // While nobody answers people click again: the later click replaces the waiting one.
    if (ONCE.has(a.type)) log = log.filter(e => e.n <= (acks[sid] ?? 0) || e.a.type !== a.type || String(e.a.at) !== String(a.at));
    log.push({ n: ++seq, a, t: now() });
    if (a.type === 'join') joinSeq = seq;
    flush();
  }

  function flush() {
    if (mode !== 'live') return;
    if (isAuth()) takeActs({ f: me, s: sid, l: pending().map(e => [e.n, e.a]) }); else sendActs();
  }

  function refused(errs) {
    for (const [n, key] of errs ?? []) {
      const e = log.find(x => x.n === n);
      if (!e) continue;
      log = log.filter(x => x !== e);
      if (e.a.type === 'join' && !st.players[me]) return stop(key);
      // "stale" is a harmless race; an old action is a replay after a takeover, nobody waits for its answer.
      if (key !== 'stale' && now() - e.t < 8000) emit('error', key);
    }
  }

  function changed() {
    saveTimer ||= timers.set(save, 800);
    const seated = !!st.players[me], kicked = !seated && wasIn && (acks[sid] ?? 0) >= joinSeq;
    // A takeover can undo a very recent join. The UI reads "a state without me" as "I was removed", so that
    // short gap is not shown; the join is sent again.
    if (!closed && (seated || kicked || !wasIn)) emit('state', st);
    if (closed || leaving) return;
    if (kicked) { rooms.forget(room); return stop('kicked'); }
    if (seated) wasIn = true;
    else if (!pending().some(e => e.a.type === 'join')) push({ type: 'join', name, avatar });
    const t = now();
    for (const id of customIds(st)) {
      if (cards.getPack(id) || loading.has(id)) continue;
      loading.set(id, { n: 0, parts: [], askAt: t + 100 + rand() * 200, tries: 0 });
      Promise.resolve(packStore.get(id)).then(p => { if (p && !closed) learn(p); }).catch(() => {});
      timers.set(() => !closed && loadPacks(now()), 320);
    }
  }

  function save() {
    timers.clear(saveTimer);
    saveTimer = 0;
    if (st && mode === 'live' && st.players[me] && !leaving) rooms.save(room, { at: now(), st: packState(st), acks });
  }

  // -- custom packs --

  const missing = l => Array.from({ length: l.n }, (_, i) => i).filter(i => !l.parts[i]);

  function learn(raw) {
    const pack = cleanPack(raw), meta = pack && st?.settings.custom.find(c => c.id === pack.id);
    if (!pack || (meta && (meta.b !== pack.black.length || meta.w !== pack.white.length))) return false;
    loading.delete(pack.id);
    if (!cards.getPack(pack.id)) cards.registerPack(pack);
    Promise.resolve(packStore.put(pack)).catch(() => {});
    emit('pack', pack.id);
    return true;
  }

  function loadPacks(t) {
    if (!loading.size || mode !== 'live') return;
    const wanted = customIds(st);
    for (const [id, l] of loading) {
      if (!wanted.has(id) || cards.getPack(id)) loading.delete(id);
      else if (t >= l.askAt) {
        l.askAt = t + Math.min(15000, 2500 * 1.5 ** l.tries++);
        send('pr', { id, miss: l.n ? missing(l) : null });
      }
    }
  }

  function serve(id, miss) {
    if (!cuts.has(id)) cuts.set(id, cutPack(cards.getPack(id)));
    const all = cuts.get(id).map((_, i) => i);
    for (const i of Array.isArray(miss) ? miss : all) if (all.includes(i) && !queue.some(q => q[0] === id && q[1] === i)) queue.push([id, i]);
    if (!pumpTimer) pumpChunks();
  }

  function pumpChunks() {
    pumpTimer = 0;
    while (queue.length && !closed) {
      const [id, i] = queue.shift(), key = `${id}:${i}`, parts = cuts.get(id);
      if (now() - (wire.get(key) ?? 0) < 2000) continue;       // everybody just got this one
      wire.set(key, now());
      send('pk', { id, i, n: parts.length, ...parts[i] });
      pumpTimer = timers.set(pumpChunks, CHUNK_GAP);
      return;
    }
  }

  // -- the loop --

  function checkHealth(t) {
    const ok = t - lastEcho < DEAF;
    if (ok && !healthy) {
      healthy = true;
      // Back from a dead connection or from sleep: the game may have moved on, so ask before speaking.
      if (mode === 'seek' || everHealthy) startSeek(t);
      everHealthy = true;
    } else if (!ok) healthy = false;
    for (let i = 0; i < transport.size; i++) {
      const up = transport.upAt(i);
      if (up && t - Math.max(up, echoAt[i] ?? 0) > 10000) { echoAt[i] = t; transport.restart(i); }
    }
  }

  function loop() {
    if (closed) return;
    try {
      const t = now(), gap = t - lastLoop;
      lastLoop = t;
      if (gap > SLEPT) {
        lastEcho = 0;
        healthy = false;
        if (gap > 20000) transport.restart();
        beat();
      }
      if (t - beatAt >= BEAT - LOOP / 2) beat();
      checkHealth(t);
      if (healthy) (mode === 'seek' ? seek : isAuth() ? rule : follow)(t);
      if (!closed && mode === 'live' && !isAuth() && t >= resendAt) sendActs();
      loadPacks(t);
      log = log.filter(e => e.n > (acks[sid] ?? 0) || t - e.t < KEEP_LOG);
      status();
    } catch (e) { console.error(e); }
    if (!closed) timers.set(loop, LOOP);
  }

  function status() {
    const t = now(), brokers = closed ? 0 : transport?.count() ?? 0;
    if (brokers) lastUp = t;
    const s = {
      status: closed || (!brokers && t - lastUp > 5000) ? 'offline' : brokers && healthy && mode === 'live' ? 'online' : 'connecting',
      brokers, isAuthority: !closed && isAuth(),
    };
    if (linkKey !== (linkKey = JSON.stringify(s))) emit('link', s);
  }

  // -- coming and going --

  const sealBye = async () => { bye = await codec.seal({ t: 'bye', f: me, s: sid, b: born, e: 0, a: '', v: 0, k: 1 }); };
  // Encryption is asynchronous and a closing page has no time for that, so the goodbye is sealed in advance.
  const onHide = () => { save(); if (bye && !closed) transport?.publish(bye); bye = null; };
  const onShow = e => { if (e.persisted && !closed) sealBye().catch(() => {}); };
  const onOnline = () => { for (let i = 0; i < (transport?.size ?? 0); i++) if (!transport.upAt(i)) transport.restart(i); };
  const pageEvents = [['pagehide', onHide], ['pageshow', onShow], ['online', onOnline]];

  function close() {
    if (closed) return;
    save();
    closed = true;
    timers.clear(castTimer);
    timers.clear(askTimer);
    timers.clear(pumpTimer);
    for (const [type, fn] of pageEvents) win?.removeEventListener?.(type, fn);
    out = out.then(() => { transport?.close(); timers.dispose?.(); });
  }

  /** The session ends by itself: kicked, refused, or opened in another tab. */
  function stop(key) {
    if (closed) return;
    if (isAuth()) { if (key === 'openedElsewhere') send('st', { st: packState(st), acks }); else handOff(); }
    close();
    emit('error', key);
    status();
  }

  async function leave() {
    if (closed || leaving) return;
    leaving = true;
    rooms.forget(room);
    if (st?.players[me] && mode === 'live') {
      if (isAuth()) { run({ type: 'leave' }); handOff(); } else {
        push({ type: 'leave' });
        const end = now() + 2500;
        await new Promise(done => {
          const wait = () => (closed || !pending().length || now() > end ? done() : timers.set(wait, 100));
          wait();
        });
      }
    }
    close();
  }

  async function sharePack(raw) {
    const pack = cleanPack(raw);
    if (!pack) throw Object.assign(new Error('badPack'), { key: 'badPack' });
    shared.add(pack.id);
    learn(pack);
    const meta = cleanMeta({ id: pack.id, name: pack.name, b: pack.black.length, w: pack.white.length });
    act({ type: 'addPack', meta });
    return meta;
  }

  // -- start --

  rooms.prune();
  const saved = rooms.load(room);
  if (saved?.st.players[me]) ({ st, acks } = saved);
  else if (create) {
    st = createRoom({ room, pid: me, name, avatar, settings }, { now: born, rand, cards });
    mode = 'live';
    wasIn = true;
  }
  if (mode === 'seek') push({ type: 'join', name, avatar });
  for (const [type, fn] of pageEvents) win?.addEventListener?.(type, fn);

  (async () => {
    await null;                                       // let the caller attach its listeners first
    if (mode === 'live') { rulesSince = now(); changed(); }
    status();
    codec = await makeCodec(room);
    if (closed) return;
    transport = makeTransport({
      topic: codec.topic, timers, now, rand, onMessage: receive,
      onStatus: (i, up) => { if (closed) return; if (up) beat(); status(); },
    });
    lastLoop = now();
    loop();
    await sealBye();
  })().catch(e => { console.error(e); emit('error', 'offline'); });

  const session = {
    on(event, fn) { listeners[event].push(fn); return session; },
    act, sharePack, leave, now: clock, stats,
    get state() { return mode === 'live' || wasIn ? st : null; },
  };
  return session;
}
