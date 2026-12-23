import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// The real packs are other people's work in progress: these tests run on invented cards only.
registerHooks({
  resolve: (spec, ctx, next) => (ctx.parentURL?.endsWith('/js/cards/index.js')
    ? { url: 'data:text/javascript,export default {id:"none",black:[],white:[]}', shortCircuit: true } : next(spec, ctx)),
});
const mqtt = await import('../js/mqtt.js');
const { createSession, roomCodec, packState, unpackState, cleanPack, cutPack } = await import('../js/net.js');
const { apply, createRoom, activePids } = await import('../js/engine.js');

const rng = seed => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const flush = () => new Promise(setImmediate);

function registryWith(packs) {
  const all = new Map(packs.map(p => [p.id, p]));
  const find = c => { const p = all.get(c.slice(0, c.lastIndexOf(':'))), k = c.slice(c.lastIndexOf(':') + 1); return (k[0] === 'b' ? p?.black : p?.white)?.[+k.slice(1)]; };
  return {
    PACKS: packs, getPack: id => all.get(id), registerPack: p => { all.set(p.id, p); return p; },
    cardPick: c => find(c)?.[2] || 1, cardText: c => find(c)?.[0] ?? '…',
    packCards: ids => ({ b: ids.flatMap(id => (all.get(id)?.black ?? []).map((_, i) => `${id}:b${i}`)), w: ids.flatMap(id => (all.get(id)?.white ?? []).map((_, i) => `${id}:w${i}`)) }),
  };
}
const fakePack = (id, b, w, words = '') => ({
  id, icon: '🃏', name: { en: `Pack ${id}`, ro: `Pachet ${id}` }, desc: { en: 'Fake', ro: 'Fals' },
  black: Array.from({ length: b }, (_, i) => [`Q${i} ____ ${words}`, `I${i} ____ ${words}`, i % 5 === 4 ? 2 : 1]),
  white: Array.from({ length: w }, (_, i) => [`Answer ${i} ${words}.`, `Răspuns ${i} ${words}.`]),
});

// ---- MQTT ----

const hex = b => Buffer.from(b).toString('hex');
const cat = (...a) => new Uint8Array(Buffer.concat(a.map(x => Buffer.from(x))));

test('mqtt: packets have the bytes the standard asks for', () => {
  assert.equal(hex(mqtt.connectPacket('ab', 60)), '100e00044d5154540402003c00026162');
  assert.equal(hex(mqtt.subscribePacket(1, 't/é')), '8209000100047' + '42fc3a900');
  assert.equal(hex(mqtt.publishPacket('t', new Uint8Array([1, 2]))), '3005000174' + '0102');
  assert.equal(hex(mqtt.PING), 'c000');
});

test('mqtt: length field at every size boundary', () => {
  for (const n of [0, 1, 124, 125, 16380, 16381, 2097148, 2097149]) {
    const payload = new Uint8Array(n).fill(7), bytes = mqtt.publishPacket('t', payload);
    const [p, ...rest] = new mqtt.PacketReader().push(bytes);
    assert.equal(rest.length, 0);
    const m = mqtt.readPublish(p);
    assert.equal(m.topic, 't');
    assert.equal(m.payload.length, n);
  }
  assert.throws(() => new mqtt.PacketReader().push(new Uint8Array([0x30, 255, 255, 255, 255, 1])), /bad length/);
  assert.throws(() => new mqtt.PacketReader().push(new Uint8Array([0x30, 255, 255, 255, 127])), /too big/);
});

test('mqtt: packets split at any byte, merged, or fed one byte at a time', () => {
  const stream = cat(mqtt.publishPacket('subiect/ăîș', new Uint8Array(200).fill(1)), mqtt.PING, mqtt.publishPacket('b', new Uint8Array(0)));
  const read = chunks => { const r = new mqtt.PacketReader(); return chunks.flatMap(c => r.push(c)).map(p => [p.type, p.type === 3 ? mqtt.readPublish(p).topic : '', p.body.length]); };
  const whole = read([stream]);
  assert.deepEqual(whole.map(p => p[0]), [3, 12, 3]);
  assert.equal(whole[0][1], 'subiect/ăîș');
  for (let i = 0; i <= stream.length; i++) assert.deepEqual(read([stream.slice(0, i), stream.slice(i)]), whole);
  assert.deepEqual(read([...stream].map(b => new Uint8Array([b]))), whole);
  // A broker may still use QoS 1 framing: the packet id is not part of the payload.
  assert.deepEqual([...mqtt.readPublish({ flags: 2, body: new Uint8Array([0, 1, 116, 0, 9, 42]) }).payload], [42]);
});

test('mqtt: a link connects, survives refusals and silence, and backs off', async () => {
  const w = new World(1), log = [], sockets = [];
  class Sock {
    constructor(url, proto) { this.url = url; this.readyState = 0; this.bufferedAmount = 0; this.reader = new mqtt.PacketReader(); sockets.push(this); log.push([w.t, 'open', proto]); }
    send(b) { for (const p of this.reader.push(b)) { log.push([w.t, p.type]); this.answer?.(p); } }
    say(...bytes) { this.onmessage?.({ data: new Uint8Array(bytes).buffer }); }
    close() { this.readyState = 3; log.push([w.t, 'close']); }
  }
  const got = [], ups = [];
  const t = mqtt.createTransport({ urls: ['wss://x'], topic: 'me', timers: w.timers(), now: () => w.t, rand: () => 0.5, WebSocket: Sock, onMessage: (b, i) => got.push([hex(b), i]), onStatus: (i, up) => ups.push(up) });
  const greet = s => { s.readyState = 1; s.onopen(); s.say(0x20, 2, 0, 0); s.say(0x90, 3, 0, 1, 0); };
  sockets[0].readyState = 1;
  sockets[0].onopen();
  sockets[0].say(0x20, 2, 0, 5);                                   // refused
  assert.equal(t.count(), 0);
  await w.run(1000);
  assert.equal(sockets.length, 2);
  greet(sockets[1]);
  assert.deepEqual([t.count(), ups], [1, [true]]);
  sockets[1].say(...mqtt.publishPacket('me', [9]), ...mqtt.publishPacket('other', [8]));
  assert.deepEqual(got, [['09', 0]]);
  await w.run(26000);
  assert.ok(log.some(l => l[1] === 12), 'pings');
  await w.run(26000);                                              // the broker never answers
  assert.equal(ups.at(-1), false);
  assert.ok(sockets.length >= 3);
  const n = sockets.length;
  await w.run(10 * 60000);                                         // nobody home: about one try per 10 to 30 s
  assert.ok(sockets.length - n < 45 && sockets.length - n > 10, `${sockets.length - n} tries`);
  const last = sockets.length;
  while (sockets.length === last) await w.run(100);
  greet(sockets.at(-1));
  assert.equal(t.count(), 1);
  sockets.at(-1).say(0x30, 255, 255, 255, 255, 255);               // garbage closes the link
  assert.equal(t.count(), 0);
  t.close();
  const end = sockets.length;
  await w.run(60000);
  assert.equal(sockets.length, end);
});

// ---- encryption and state encoding ----

test('codec: round trip, other rooms are unreadable, tampering is noticed', async () => {
  const a = await roomCodec('ABCDE'), b = await roomCodec('ABCDF');
  assert.match(a.topic, /^mc1\/[0-9a-f]{32}$/);
  assert.notEqual(a.topic, b.topic);
  const big = { text: 'păcat ț🙂'.repeat(3000) };
  const bytes = await a.seal(big);
  assert.ok(bytes.length < 2000, 'compressed');
  assert.deepEqual(await a.open(bytes), big);
  assert.deepEqual(await a.open(await a.seal({ x: 1 })), { x: 1 });
  await assert.rejects(b.open(bytes));
  bytes[40] ^= 1;
  await assert.rejects(a.open(bytes));
  assert.notEqual(hex((await a.seal(1)).slice(0, 12)), hex((await a.seal(1)).slice(0, 12)));
  await assert.rejects(a.open(await a.seal('a'.repeat(5e6))), /too big/);
});

test('state encoding: same cards back, and small with 12000 cards in the piles', async () => {
  const cards = registryWith([fakePack('one', 100, 1100)]), ctx = { cards, rand: rng(3) };
  let s = createRoom({ room: 'ABCDE', pid: 'p0', name: 'Player 0', avatar: '🦊' }, ctx);
  const go = a => { const r = apply(s, a, ctx); assert.equal(r.error, null); s = r.state; };
  for (let i = 1; i < 15; i++) go({ type: 'join', pid: `p${i}`, name: `Player ${i}`, avatar: '🐸' });
  for (let i = 0; i < 4; i++) go({ type: 'addPack', pid: 'p1', meta: { id: `x-0123456789a${i}`, name: `Import ${i}`, b: 500, w: 2500 } });
  go({ type: 'start', pid: 'p0' });
  for (let i = 0; i < 400; i++) go({ type: 'swap', pid: `p${i % 15}`, cards: s.players[`p${i % 15}`].hand });
  const back = unpackState(JSON.parse(JSON.stringify(packState(s))));
  const norm = x => ({ ...x, draw: { b: x.draw.b.toSorted(), w: x.draw.w.toSorted() }, discard: { b: x.discard.b.toSorted(), w: x.discard.w.toSorted() } });
  assert.deepEqual(norm(back), norm(s));
  assert.equal(s.draw.w.length + s.discard.w.length, 11100 - 150);
  const codec = await roomCodec('ABCDE'), size = (await codec.seal({ st: packState(s) })).length, plain = (await codec.seal({ st: s })).length;
  assert.ok(size < 8000, `${size} bytes`);
  console.log(`# state with 13200 cards, 15 players: ${size} bytes on the wire (${plain} without the pile encoding)`);
});

test('packs from others: invalid ones are refused, pieces are identical everywhere', () => {
  const good = fakePack('x-good', 40, 900, 'some more words to make it long');
  assert.deepEqual(cleanPack(good), good);
  const bad = [null, 'x', {}, { ...good, id: 'work' }, { ...good, id: 'x-<img>' }, { ...good, black: [], white: [] }, { ...good, white: {} },
    { ...good, white: [['ok.', 'ok.'], [5]] }, { ...good, white: [['']] }, { ...good, white: [['a'.repeat(500)]] }, { ...good, white: Array(3001).fill(['a.', 'a.']) }];
  for (const p of bad) assert.equal(cleanPack(p), null);
  assert.deepEqual(cleanPack({ id: 'x-a', name: 'N', evil: 1, black: [['Q?', null, 9]], white: [['A.']] }),
    { id: 'x-a', icon: '', name: { en: 'N', ro: 'N' }, desc: { en: '', ro: '' }, black: [['Q?', 'Q?', 1]], white: [['A.', 'A.']] });
  const parts = cutPack(good);
  assert.ok(parts.length > 1);
  for (const p of parts) assert.ok(Buffer.byteLength(JSON.stringify(p)) <= 32 * 1024);
  assert.deepEqual(parts.flatMap(p => p.white), good.white);
});

// ---- a simulated world: virtual time, lossy brokers, people with laptops ----

class World {
  constructor(seed, net = {}) {
    Object.assign(this, { t: 1_700_000_000_000, rand: rng(seed), events: [], n: 0, loss: 0, dup: 0, delay: [20, 120], brokers: 3, people: {}, sides: null }, net);
    this.subs = Array.from({ length: this.brokers }, () => new Set());
    this.packs = [fakePack('one', 30, 300), fakePack('two', 20, 200)];
  }
  after(ms, fn, who) {
    const e = { at: this.t + ms, n: this.n++, fn, who };
    let i = this.events.length;
    while (i && (this.events[i - 1].at > e.at || (this.events[i - 1].at === e.at && this.events[i - 1].n > e.n))) i--;
    this.events.splice(i, 0, e);
    return e;
  }
  timers(who) { return { set: (fn, ms) => this.after(ms, fn, who), clear: e => { if (e) e.off = true; } }; }
  async run(ms) {
    const end = this.t + ms;
    await flush();
    while (this.events.length && this.events[0].at <= end) {
      const e = this.events.shift();
      if (e.off || e.who?.dead) continue;
      if (e.who?.asleep) { e.who.held.push(e); continue; }
      this.t = Math.max(this.t, e.at);
      e.fn();
      await flush();
    }
    this.t = end;
  }
  /** Run until fn() is true; fails after `max` ms. Returns the time it took. */
  async until(fn, max, what) {
    const start = this.t;
    while (!fn()) {
      assert.ok(this.t - start < max, `${what ?? fn} did not happen in ${max} ms: ${this.describe()}`);
      await this.run(100);
    }
    return this.t - start;
  }
  describe() {
    return Object.values(this.people).filter(p => !p.dead).map(p => { const s = p.s.state; return `${p.pid}[${p.link?.status} e${s?.epoch} v${s?.ver} auth ${s?.authority} ${s?.phase} n${s?.round?.n} online ${s && s.order.filter(q => s.players[q].online)}]`; }).join(' ');
  }
  carries(a, b, i) {
    return !a.cut && a.on.includes(i) && b.on.includes(i) && (!this.sides || this.sides(a.pid) === this.sides(b.pid));
  }

  /** A person opens the page. The same pid again is a reload or a second tab; disk and pack cache are kept. */
  open(pid, opts = {}, own = {}) {
    const old = this.people[pid];
    const disk = own.disk ?? old?.disk ?? new Map(), cache = old?.cache ?? new Map();
    const p = { pid, disk, cache, held: [], errors: [], states: [], packs: [], skew: old?.skew ?? Math.round((this.rand() - 0.5) * 40000), on: own.on ?? [0, 1, 2], sent: 0, page: {} };
    this.people[pid] = p;
    const net = this;
    p.cards = registryWith(own.cards ?? this.packs);
    p.s = createSession({ room: 'ABCDE', pid, name: pid.toUpperCase(), avatar: '🦊', ...opts }, {
      now: () => this.t + p.skew, rand: this.rand, timers: this.timers(p), cards: p.cards,
      storage: own.storage === undefined ? { get length() { return disk.size; }, key: i => [...disk.keys()][i], getItem: k => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, v), removeItem: k => disk.delete(k) } : own.storage,
      packs: { get: async id => cache.get(id), put: async pack => { cache.set(pack.id, pack); } },
      window: { addEventListener: (type, fn) => { p.page[type] = fn; }, removeEventListener() {} },
      codec: async room => ({
        topic: room,
        seal: async m => { const body = Buffer.from(JSON.stringify(m)), out = new Uint8Array(12 + body.length); for (let i = 0; i < 12; i++) out[i] = this.rand() * 256; out.set(body, 12); return out; },
        open: async b => JSON.parse(Buffer.from(b.slice(12)).toString()),
      }),
      transport({ onMessage, onStatus }) {
        const up = Array(net.brokers).fill(0), sub = { p, onMessage };
        const join = i => net.after(60 + net.rand() * 300, () => { if (sub.closed || !p.on.includes(i) || up[i]) return; up[i] = net.t + p.skew; net.subs[i].add(sub); onStatus(i, true); }, p);
        const drop = i => { if (up[i]) { up[i] = 0; net.subs[i].delete(sub); onStatus(i, false); } join(i); };
        for (let i = 0; i < net.brokers; i++) join(i);
        return {
          size: net.brokers, upAt: i => up[i], count: () => up.filter(Boolean).length,
          restart: i => { if (i === undefined) up.forEach((_, j) => drop(j)); else drop(i); },
          close() { sub.closed = true; for (const s of net.subs) s.delete(sub); },
          publish(bytes, wanted = () => true) {
            p.sent++;
            for (let i = 0; i < net.brokers; i++) {
              if (!up[i] || !wanted(i)) continue;
              for (const to of net.subs[i]) {
                for (let k = net.rand() < net.dup ? 2 : 1; k; k--) {
                  if (net.rand() < net.loss || !net.carries(p, to.p, i)) continue;
                  const [lo, hi] = net.delay;
                  net.after(lo + net.rand() * (hi - lo), () => { if (!to.closed && !to.p.cut && !to.p.dead && !to.p.asleep) to.onMessage(bytes.slice(), i); });
                }
              }
            }
          },
        };
      },
    });
    p.s.on('error', k => p.errors.push(k)).on('link', l => { p.link = l; }).on('pack', id => { p.packs.push(id); p.packAt = this.t; });
    p.s.on('state', s => { p.states.push([this.t, s]); if (p.states.length > 3000) p.states.shift(); });
    return p;
  }
  crash(p) { p.dead = true; for (const s of this.subs) for (const x of s) if (x.p === p) s.delete(x); }
  closePage(p) { p.page.pagehide?.(); this.crash(p); }
  sleep(p) { p.asleep = true; }
  wake(p) { p.asleep = false; for (const e of p.held.splice(0)) this.after(0, e.fn, p); }
  get here() { return Object.values(this.people).filter(p => !p.dead && !p.asleep); }
}

const key = p => { const { draw, discard, ...s } = p.s.state; return JSON.stringify([s, ...[draw.b, draw.w, discard.b, discard.w].map(x => x.toSorted())]); };
const same = people => people.every(p => p.s.state && key(p) === key(people[0]));
const bosses = w => w.here.filter(p => p.link?.isAuthority);
const online = p => p.s.state.order.filter(q => p.s.state.players[q].online);

/** Everybody plays by looking only at their own screen. */
function clicks(w, p) {
  const s = p.s.state, me = p.pid, r = s?.round;
  if (!r || !s.players[me] || s.players[me].paused) return;
  const mine = s.players[me].hand;
  if (s.phase === 'submit' && r.players.includes(me) && !r.subs[me]) p.s.act({ type: 'submit', cards: mine.slice(0, p.cards.cardPick(r.black)) });
  else if (s.phase === 'judge' && r.judge === me) p.s.act(r.opened < r.shuffled.length ? { type: 'open' } : { type: 'pick', target: r.shuffled[Math.floor(w.rand() * r.shuffled.length)] });
  else if (s.phase === 'result' && r.judge === me) p.s.act({ type: 'next' });
}
async function play(w, ms) {
  for (const end = w.t + ms; w.t < end;) {
    for (const p of w.here) if (w.rand() < 0.5) clicks(w, p);
    await w.run(400);
  }
}
async function playUntil(w, fn, max, what) {
  const start = w.t;
  while (!fn()) { assert.ok(w.t - start < max, `${what}: ${w.describe()}`); await play(w, 400); }
  return w.t - start;
}
async function gather(w, n, settings = {}) {
  const names = Array.from({ length: n }, (_, i) => `p${i + 1}`);
  w.open('p1', { create: true, settings: { winScore: 0, ...settings } });
  await w.run(600);
  for (const pid of names.slice(1)) w.open(pid);
  await w.until(() => w.here.every(p => p.s.state && online(p).length === n) && same(w.here), 15000, 'everybody at the table');
  return names.map(pid => w.people[pid]);
}
async function game(w, n, settings) {
  const people = await gather(w, n, settings);
  people[0].s.act({ type: 'start' });
  await w.until(() => people.every(p => p.s.state.phase === 'submit'), 5000, 'start');
  return people;
}
const calm = (w, people, max = 20000) => w.until(() => same(people) && bosses(w).length === 1 && people.every(p => p.link.status === 'online'), max, 'one identical state');
const round = p => p.s.state?.round?.n ?? 0;

test('create, join, play: everybody ends with the same state', async () => {
  const w = new World(1), people = await game(w, 5);
  assert.deepEqual(people.map(p => p.link), people.map((_, i) => ({ status: 'online', brokers: 3, isAuthority: i === 0 })));
  await playUntil(w, () => round(people[0]) > 5, 60000, 'five rounds');
  await w.run(3000);
  assert.ok(same(people));
  assert.deepEqual(people.flatMap(p => p.errors), []);
  assert.equal(people[0].s.state.epoch, 1, 'nobody took over without a reason');
});

test('actions show up fast, and idle players send little', async () => {
  const w = new World(2), people = await game(w, 6);
  const p = people.find(x => x.s.state.round.players.includes(x.pid) && x.pid !== 'p1');
  clicks(w, p);
  const ms = await w.until(() => people.every(x => x.s.state.round.subs[p.pid]), 2000);
  assert.ok(ms <= 500, `${ms} ms`);
  await w.run(5000);
  const before = people.map(x => x.sent);
  await w.run(60000);
  people.forEach((x, i) => assert.ok(x.sent - before[i] <= 35, `${x.sent - before[i]} messages a minute`));
});

test('judge, owner and an impatient double click press Next at the same instant: one round, no error', async () => {
  const w = new World(3), people = await game(w, 5);
  for (let i = 0; i < 5; i++) {
    await playUntil(w, () => people.every(p => p.s.state.phase === 'result'), 60000, 'result');
    const n = round(people[0]), judge = w.people[people[0].s.state.round.judge];
    for (const p of [judge, judge, people[0], people[0]]) p.s.act({ type: 'next' });
    await w.run(1500);
    assert.ok(people.every(p => round(p) === n + 1));
  }
  assert.deepEqual(people.flatMap(p => p.errors), []);
});

test('a bad network: a third of all messages lost, a fifth doubled, up to a second late', async () => {
  for (let seed = 1; seed <= 6; seed++) {
    const w = new World(seed, { loss: 0.33, dup: 0.2, delay: [10, 1000] }), people = await game(w, 5);
    await playUntil(w, () => people.every(p => round(p) > 6), 120000, 'rounds on a bad network');
    const picks = people[0].s.state.history.length, score = people[0].s.state.order.reduce((n, p) => n + people[0].s.state.players[p].score, 0);
    assert.equal(score, picks, 'every pick counted once');
    w.loss = 0;
    await w.run(3000);
    await calm(w, people);
  }
});

test('every action is applied exactly once, even with loss and a change of authority in between', async () => {
  for (let seed = 1; seed <= 8; seed++) {
    const w = new World(seed, { loss: 0.3, dup: 0.3, delay: [10, 600] }), people = await game(w, 4);
    const [, a, b] = people, hands = [];
    for (let i = 0; i < 12; i++) {
      if (i === 6) w.crash(people[0]);
      for (const p of [a, b]) p.s.act({ type: 'swap', cards: [p.s.state.players[p.pid].hand[i % 10]] });
      await w.run(1500);
      hands.push(a.s.state.players.p2.hand.length);
    }
    w.loss = 0;
    await w.run(12000);
    for (const p of [a, b]) {
      const { swaps } = b.s.state.players[p.pid];
      // A second click on a card that is already gone is refused, never applied twice.
      assert.equal(swaps + p.errors.filter(e => e === 'badCards').length, 12, `seed ${seed}: ${swaps} swaps, ${p.errors}`);
      assert.equal(b.s.state.players[p.pid].hand.length, 10);
    }
    assert.ok(hands.every(n => n === 10));
  }
});

for (const phase of ['lobby', 'submit', 'judge', 'result']) {
  test(`the authority crashes in ${phase}: somebody takes over and the game goes on`, async () => {
    const w = new World(7), people = await gather(w, 5), rest = people.slice(1);
    if (phase !== 'lobby') {
      people[0].s.act({ type: 'start' });
      await playUntil(w, () => people.every(p => p.s.state.phase === phase) && (phase !== 'submit' || round(people[0]) === 2), 60000, phase);
    }
    const n = round(people[1]);
    w.crash(people[0]);
    const ms = await w.until(() => rest.some(p => p.link.isAuthority), 12000, 'takeover');
    assert.ok(ms <= 9500, `${ms} ms`);
    await calm(w, rest);
    assert.equal(rest[0].s.state.epoch, 2, 'exactly one of them did');
    await w.run(6000);
    assert.equal(rest[0].s.state.players.p1.online, false);
    if (phase === 'lobby') { await w.until(() => rest.every(p => p.s.state.owner), 1000); rest[2].s.act({ type: 'start' }); }
    await playUntil(w, () => rest.every(p => round(p) > n + 1), 60000, 'next rounds');
  });
}

test('the authority closes the page: takeover within about a second, and a reload gets hand and score back', async () => {
  const w = new World(8), people = await game(w, 4);
  await playUntil(w, () => round(people[0]) === 4, 60000, 'rounds');
  await w.run(1000);
  const before = people[1].s.state.players.p1;
  w.closePage(people[0]);
  const ms = await w.until(() => bosses(w).length, 5000, 'takeover after a goodbye');
  assert.ok(ms <= 1500, `${ms} ms`);
  const again = w.open('p1');
  await w.until(() => again.link?.status === 'online', 3000, 'reload');
  await calm(w, w.here);
  assert.deepEqual([again.s.state.players.p1.score, again.s.state.players.p1.hand.length], [before.score, before.hand.length]);
  assert.ok(!people[1].states.some(([, s]) => s.players.p1?.online === false), 'a quick reload is not even noticed');
  assert.deepEqual(again.errors, []);
  await playUntil(w, () => round(again) > 6, 60000, 'the game goes on');
});

test('a player reloads quickly several times', async () => {
  const w = new World(9), people = await game(w, 4);
  let p = people[2];
  for (let i = 0; i < 5; i++) { w.closePage(p); p = w.open('p3'); await play(w, 900 + i * 700); }
  await w.run(5000);
  await calm(w, w.here);
  assert.equal(p.s.state.order.length, 4);
  assert.deepEqual(p.errors, []);
});

for (const [who, ms] of [[0, 5600], [0, 9000], [0, 90000], [2, 6000], [2, 90000]]) {
  test(`${who ? 'a player' : 'the authority'} sleeps for ${ms / 1000} s: nobody else is marked offline on waking up`, async () => {
    const w = new World(10 + who), people = await game(w, 5), p = people[who];
    await play(w, 3000);
    w.sleep(p);
    await play(w, ms);
    const at = w.t;
    w.wake(p);
    await play(w, 20000);
    await calm(w, people);
    for (const x of people) for (const [t, s] of x.states) if (t >= at) for (const q of s.order) if (q !== p.pid) assert.ok(s.players[q].online, `${x.pid} saw ${q} offline`);
    assert.ok(online(people[1]).includes(p.pid));
    await playUntil(w, () => people.every(x => round(x) > 3), 60000, 'rounds');
  });
}

test('everybody loses the connection at once: same table afterwards, nothing lost', async () => {
  const w = new World(12), people = await game(w, 5);
  await play(w, 9000);
  await w.run(2000);
  const n = round(people[0]), scores = p => p.s.state.order.map(q => p.s.state.players[q].score).join();
  const before = scores(people[0]);
  for (const p of people) p.cut = true;
  await w.run(25000);
  assert.ok(people.every(p => p.link.status !== 'online'));
  assert.ok(people.every(p => online(p).length === 5), 'a dead connection says nothing about the others');
  for (const p of people) p.cut = false;
  await calm(w, people);
  assert.equal(scores(people[0]), before);
  assert.ok(round(people[0]) >= n);
  await playUntil(w, () => people.every(p => round(p) > n + 1), 60000, 'rounds');
});

test('the authority sits alone on a dead connection, then comes back', async () => {
  const w = new World(13), people = await game(w, 5, { submitSecs: 30 }), [a, ...rest] = people;
  await play(w, 4000);
  a.cut = true;
  await play(w, 40000);
  assert.equal(online(a).length, 5, 'it does not declare everybody gone');
  assert.equal(a.link.status === 'online', false);
  assert.equal(bosses({ here: rest }).length, 1);
  const n = round(rest[0]);
  assert.ok(n > round(a) + 1, 'the others kept playing');
  a.cut = false;
  await calm(w, people);
  assert.ok(round(a) >= n);
  assert.equal(online(a).length, 5);
});

test('what the old authority did right before it was cut off is not lost', async () => {
  const w = new World(14), people = await game(w, 5), a = people[0];
  await w.until(() => same(people), 3000);
  a.cut = true;
  a.s.act({ type: 'rename', name: 'Zed', avatar: '🐷' });
  assert.equal(a.s.state.players.p1.name, 'Zed');
  await w.run(12000);
  assert.equal(people[1].s.state.players.p1.name, 'P1');
  a.cut = false;
  await calm(w, people);
  assert.equal(people[1].s.state.players.p1.name, 'Zed');
});

test('split brain: two halves play on their own, then one game remains', async () => {
  for (let seed = 1; seed <= 6; seed++) {
    const w = new World(20 + seed), people = await game(w, 8);
    const go = ms => (seed % 2 ? play(w, ms) : w.run(ms));          // idle halves end up with equal version numbers
    await go(5000);
    w.sides = pid => +pid.slice(1) % 2;
    await go(30000);
    assert.equal(bosses(w).length, 2);
    w.sides = null;
    await go(5000);
    await calm(w, people);
    await w.run(3000);
    assert.equal(online(people[0]).length, 8);
    const n = round(people[0]);
    await playUntil(w, () => people.every(p => round(p) > n + 1), 60000, 'one game');
  }
});

test('two authorities of the same epoch: the smaller id stays, whoever has more actions behind them', async () => {
  for (const busy of [0, 1]) {
    const w = new World(28), people = await game(w, 7), rest = people.slice(1);
    w.crash(people[0]);
    w.sides = pid => +pid.slice(1) % 2;
    await w.run(14000);
    const two = bosses(w).sort((a, b) => (a.pid < b.pid ? -1 : 1));
    assert.deepEqual(two.map(p => p.s.state.epoch), [2, 2]);
    for (let i = 0; i < 9; i++) { two[busy].s.act({ type: 'rename', name: `n${i}`, avatar: '🐷' }); await w.run(100); }
    w.sides = null;
    await calm(w, rest);
    assert.deepEqual([bosses(w)[0].pid, rest[0].s.state.epoch], [two[0].pid, 2]);
    await w.run(1000);
    assert.equal(rest[0].s.state.players[two[busy].pid].name, 'n8', 'the loser sends its own actions again');
  }
});

test('players without a common broker are bridged by the others, without a takeover war', async () => {
  const w = new World(30);
  w.open('p1', { create: true, settings: { winScore: 0 } }, { on: [0] });
  await w.run(1000);
  const b = w.open('p2', {}, { on: [1] });
  for (const pid of ['p3', 'p4']) w.open(pid);
  await w.until(() => w.here.every(p => p.s.state && online(p).length === 4), 30000, 'all four');
  await w.run(5000);
  w.people.p1.s.act({ type: 'start' });
  const epoch = w.people.p3.s.state.epoch;
  await playUntil(w, () => w.here.every(p => round(p) > 6), 200000, 'rounds over the bridge');
  assert.equal(b.s.state.epoch, epoch, 'the authority stays');
  assert.ok(online(b).length === 4);
  await w.run(4000);
  assert.ok(same(w.here));
});

test('one of three brokers is down, another loses everything: nobody notices', async () => {
  const w = new World(31), people = await gather(w, 4);
  for (const p of people) p.on = [2];
  people[0].s.act({ type: 'start' });
  await playUntil(w, () => people.every(p => round(p) > 4), 60000, 'rounds on one broker');
  assert.equal(people[0].s.state.epoch, 1);
});

test('clocks differ by many seconds: the countdown is still right, also after a takeover', async () => {
  const w = new World(32), people = await game(w, 5, { submitSecs: 60 }), a = people[0];
  const left = p => p.s.state.round.deadline - p.s.now();
  await w.run(5000);
  for (const p of people) assert.ok(Math.abs(left(p) - left(a)) < 200, `${left(p)} against ${left(a)}`);
  const before = left(people[1]), t = w.t;
  w.crash(a);
  await w.until(() => bosses(w).length, 12000);
  await w.run(3000);
  for (const p of people.slice(1)) assert.ok(Math.abs(left(p) - (before - (w.t - t))) < 400, `${left(p)}`);
});

test('nobody answers: roomNotFound once after about 6 s, and a late host still gets through', async () => {
  const w = new World(33), p = w.open('p5');
  await w.run(5500);
  assert.deepEqual(p.errors, []);
  await w.run(2000);
  assert.deepEqual(p.errors, ['roomNotFound']);
  assert.equal(p.s.state, null);
  w.open('p1', { create: true });
  await w.until(() => p.s.state && online(p).length === 2, 8000, 'late join');
  assert.deepEqual(p.errors, ['roomNotFound']);
});

test('no connection at all is not the same as an empty room', async () => {
  const w = new World(34), p = w.open('p5', {}, { on: [] });
  await w.run(20000);
  assert.deepEqual([p.errors, p.link.status], [[], 'offline']);
});

test('everybody closed the page; several come back at once and the newest copy wins', async () => {
  for (let seed = 1; seed <= 6; seed++) {
    const w = new World(40 + seed), people = await game(w, 5);
    await playUntil(w, () => round(people[0]) > 2, 60000, 'rounds');
    w.closePage(people[1]);                                         // leaves early, with an old copy
    await playUntil(w, () => round(people[0]) > 6, 60000, 'rounds');
    await w.run(2000);
    const n = round(people[0]), scores = people[0].s.state.order.map(p => people[0].s.state.players[p].score).join();
    for (const p of people) if (!p.dead) { w.closePage(p); await w.run(w.rand() * 3000); }
    await w.run(3600_000);
    const back = ['p2', 'p4', 'p3'].map(pid => w.open(pid));
    await w.until(() => back.every(p => p.link?.status === 'online') && same(back), 15000, 'resumed');
    await w.run(3000);
    assert.equal(bosses(w).length, 1);
    assert.equal(round(back[0]), n);
    assert.equal(back[0].s.state.order.map(p => back[0].s.state.players[p].score).join(), scores);
    assert.deepEqual(online(back[0]).sort(), ['p2', 'p3', 'p4']);
    await playUntil(w, () => back.every(p => round(p) > n + 1), 60000, 'the old game goes on');
  }
});

test('the first one back has an old copy; whoever brings a newer one before the game moves is believed', async () => {
  const w = new World(50), people = await game(w, 5);
  await playUntil(w, () => round(people[0]) > 2, 60000, 'rounds');
  w.closePage(people[1]);
  await playUntil(w, () => round(people[0]) > 6, 60000, 'rounds');
  await w.run(2000);
  const n = round(people[2]);
  for (const p of people) if (!p.dead) w.closePage(p);
  await w.run(60000);
  const early = w.open('p2');
  await w.until(() => early.link?.isAuthority, 10000, 'resume alone');
  assert.ok(round(early) < n);
  const late = w.open('p3');
  await w.until(() => late.s.state && same([early, late]) && round(early) === n, 8000, 'newer copy');
  assert.deepEqual(online(early).sort(), ['p2', 'p3']);
  assert.deepEqual([early.errors, late.errors], [[], []]);
});

test('a page that slept through the evening does not bring yesterday back', async () => {
  const w = new World(51), people = await game(w, 6);
  await playUntil(w, () => round(people[0]) > 2, 60000, 'rounds');
  // p1 goes first, with a copy from epoch 1; the others see two more authorities, up to epoch 3.
  w.closePage(people[0]);
  await playUntil(w, () => bosses(w)[0]?.s.state.epoch === 2, 60000, 'second authority');
  w.crash(bosses(w)[0]);
  await playUntil(w, () => bosses(w)[0]?.s.state.epoch === 3, 60000, 'third authority');
  const [sleeper, ...rest] = w.here;
  w.sleep(sleeper);
  for (const p of rest) w.closePage(p);
  await w.run(3600_000);
  const back = [w.open('p1'), w.open('n1'), w.open('n2')];
  await playUntil(w, () => back.every(p => round(p) > 9), 90000, 'tonight');
  assert.ok(back[0].s.state.epoch < sleeper.s.state.epoch);
  const n = round(back[0]);
  w.wake(sleeper);
  await play(w, 15000);
  await calm(w, w.here);
  assert.ok(round(back[0]) >= n && round(sleeper) >= n);
});

test('storage missing, throwing or full: the game does not care', async () => {
  const boom = () => { throw new Error('denied'); };
  const w = new World(52);
  w.open('p1', { create: true, settings: { winScore: 0 } }, { storage: null });
  await w.run(1000);
  w.open('p2', {}, { storage: { get length() { return boom(); }, key: boom, getItem: boom, setItem: boom, removeItem: boom } });
  let room = 0;
  const disk = new Map([['mc.room.OLD01', '{"at":1}'], ['other', 'x']]);
  w.open('p3', {}, { storage: { get length() { return disk.size; }, key: i => [...disk.keys()][i], getItem: k => disk.get(k) ?? null, removeItem: k => { disk.delete(k); room = 1; }, setItem: (k, v) => { if (!room) boom(); disk.set(k, v); } } });
  await w.until(() => w.here.every(p => p.s.state && online(p).length === 3), 10000, 'joined');
  w.people.p1.s.act({ type: 'start' });
  await playUntil(w, () => w.here.every(p => round(p) > 3), 60000, 'rounds');
  assert.deepEqual([...disk.keys()], ['other', 'mc.room.ABCDE'], 'old rooms make place for the current one');
});

test('leave, kick, full room, bad action', async () => {
  const w = new World(53), people = await game(w, 5, { maxPlayers: 5 });
  const late = w.open('p6');
  await w.until(() => late.errors.length, 6000);
  assert.deepEqual([late.errors, late.link.status], [['roomFull'], 'offline']);
  people[3].s.act({ type: 'skipRound' });
  people[3].s.act({ type: 'presence', target: 'p1', online: false });
  await w.run(1000);
  assert.deepEqual(people[3].errors, ['notAllowed', 'unknownAction']);
  people[0].s.act({ type: 'kick', target: 'p5' });
  await w.until(() => people[4].errors.length, 3000);
  assert.deepEqual([people[4].errors, people[4].link.status], [['kicked'], 'offline']);
  people[2].s.act({ type: 'leave' });                              // the same as leave()
  await w.until(() => !people[0].s.state.players.p3, 2000, 'left');
  assert.ok(!people[2].disk.has('mc.room.ABCDE'));
  people[0].s.leave();                                             // the authority hands the game over
  const ms = await w.until(() => (people[1].link.isAuthority || people[3].link.isAuthority) && !people[1].s.state.players.p1, 2000, 'hand over');
  assert.ok(ms <= 400, `${ms} ms`);
  assert.ok(['p2', 'p4'].includes(people[1].s.state.owner));
  const back = w.open('p3');
  await w.until(() => back.s.state?.players.p3, 5000, 'a new seat after leaving');
  assert.deepEqual(back.errors, []);
});

test('somebody joins right before the authority dies: they never see a table without themselves', async () => {
  for (let seed = 1; seed <= 6; seed++) {
    const w = new World(70 + seed), people = await game(w, 4), late = w.open('p9');
    await w.until(() => late.s.state?.players.p9, 5000);
    people[1].s.act({ type: 'rename', name: 'x', avatar: 'y' });
    // Only the newcomer got the last states: the others go on from a copy without them.
    for (const p of people.slice(1)) p.cut = true;
    for (let i = 0; i < 3; i++) { people[0].s.act({ type: 'rename', name: `n${i}`, avatar: 'y' }); await w.run(200); }
    w.crash(people[0]);
    for (const p of people.slice(1)) p.cut = false;
    await playUntil(w, () => round(late) > 3, 90000, 'rounds');
    const first = late.states.findIndex(([, s]) => s.players.p9);
    assert.ok(late.states.slice(first).every(([, s]) => s.players.p9));
    assert.deepEqual(late.errors, []);
  }
});

test('the authority is kicked: it hands over at once', async () => {
  const w = new World(54), people = await game(w, 5);
  people[0].s.act({ type: 'makeOwner', target: 'p2' });
  await w.run(500);
  people[1].s.act({ type: 'kick', target: 'p1' });
  await w.until(() => people[0].errors.includes('kicked') && people.slice(1).some(p => p.link.isAuthority), 2000, 'hand over');
  await calm(w, people.slice(1));
});

test('the same player in a second tab: the new tab takes the seat, the old one stops', async () => {
  for (const pid of ['p1', 'p3']) {
    const w = new World(55), people = await game(w, 4), old = w.people[pid];
    const tab = w.open(pid);
      await w.until(() => old.errors.length && tab.link?.status === 'online', 6000, 'second tab');
    assert.deepEqual(old.errors, ['openedElsewhere']);
    await calm(w, w.here);
    assert.equal(tab.s.state.order.length, 4);
    await playUntil(w, () => w.here.every(p => round(p) > 3), 60000, 'rounds');
    assert.deepEqual([tab.errors, people[1].errors], [[], []]);
  }
});

test('custom packs: shared in pieces on a bad network, served to latecomers after the owner of the pack left', async () => {
  const w = new World(60, { loss: 0.3, delay: [10, 500] }), people = await gather(w, 4);
  const big = fakePack('x-big', 100, 2800, 'with enough words to need several pieces, șțăîâ'), tiny = fakePack('x-tiny', 0, 1);
  const meta = await people[2].s.sharePack(big);
  assert.deepEqual([meta.id, meta.b, meta.w], ['x-big', 100, 2800]);
  await people[1].s.sharePack(tiny);
  await assert.rejects(people[1].s.sharePack({ ...tiny, id: 'work' }), e => e.key === 'badPack');
  await w.until(() => people.every(p => p.cards.getPack('x-big') && p.cards.getPack('x-tiny')), 60000, 'packs everywhere');
  assert.deepEqual(people[0].cards.getPack('x-big'), big);
  assert.ok(people.every(p => p.packs.filter(id => id === 'x-big').length === 1));
  assert.deepEqual(people[0].s.state.settings.custom.map(c => c.id).sort(), ['x-big', 'x-tiny']);
  w.closePage(people[2]);
  w.closePage(people[0]);
  people[1].s.act({ type: 'removePack', id: 'x-tiny' });
  const late = w.open('p9');
  await w.until(() => late.s.state?.players.p9, 12000, 'state first');
  await w.until(() => late.cards.getPack('x-big'), 60000, 'pack for a latecomer');
  assert.ok(late.packAt - late.states[0][0] > 1000, 'the state does not wait for the pack');
  assert.ok(late.packs.includes('x-big'));
  const asked = w.t;
  w.closePage(late);
  const again = w.open('p9');
  await w.until(() => again.cards.getPack('x-big'), 5000, 'from the cache');
  assert.ok(w.t - asked < 5000);
});

test('12000 custom cards in one room arrive in seconds and the game plays on meanwhile', async () => {
  const w = new World(61), people = await game(w, 5);
  for (let i = 0; i < 4; i++) people[i].s.sharePack(fakePack(`x-p${i}`, 200, 2800, `words of pack ${i} that are about as long as real ones`));
  const ms = await playUntil(w, () => people.every(p => [0, 1, 2, 3].every(i => p.cards.getPack(`x-p${i}`))), 60000, 'four packs');
  assert.ok(ms < 45000, `${ms} ms`);
  await playUntil(w, () => people.every(p => round(p) > 5), 60000, 'rounds');
  const s = people[0].s.state;
  assert.equal(s.draw.w.length + s.discard.w.length + s.order.reduce((n, p) => n + s.players[p].hand.length, 0) + Object.values(s.round.subs).flat().length, 11200 + 500);
  await people[4].s.sharePack(fakePack('x-more', 0, 1));
  await w.run(1000);
  assert.deepEqual(people[4].errors, ['tooManyCards']);
});

test('a hostile pack never gets in, and garbage messages are ignored', async () => {
  const w = new World(62), people = await game(w, 4), evil = people[3];
  // The meta is fine, the content is not what it promised.
  evil.cards.registerPack({ id: 'x-evil', icon: '', name: 'E', desc: '', black: [], white: [['ok.', 'ok.'], [{ html: 1 }]] });
  evil.s.act({ type: 'addPack', meta: { id: 'x-evil', name: 'E', b: 0, w: 2 } });
  const junk = [{}, { t: 'st', f: 'p4', st: {} }, { t: 'st', f: 'p4', st: { schema: 1, room: 'ABCDE' } }, { t: 'act', f: 'p4', s: 'z', e: 1, a: 'p1', v: 0, l: [[1, null], [2, { type: 'kick', target: '__proto__' }], [3, { type: 'swap', cards: 7 }]] },
    { t: 'pk', f: 'p4', id: 'x-evil', i: 0, n: 1e9 }, { t: 'pk', f: 'p4', id: 'x-evil', i: 0, n: 1, black: [], white: [[1]] }, { t: 'nope', f: 'p4' }, { t: 'pr', f: 'p4', id: 'one' }, { t: 'act', f: '__proto__', s: 'y', e: 1, a: 'p1', v: 0, l: [[1, { type: 'join', name: 'x' }]] }];
  const say = m => { const body = Buffer.from(JSON.stringify(m)), out = new Uint8Array(12 + body.length); for (let i = 0; i < 12; i++) out[i] = w.rand() * 256; out.set(body, 12); for (const s of w.subs[0]) if (s.p !== evil) s.onMessage(out, 0); };
  const quiet = console.error;
  console.error = () => {};
  for (const m of junk) { say(m); await w.run(300); }
  await play(w, 20000);
  console.error = quiet;
  assert.ok(people.slice(0, 3).every(p => !p.cards.getPack('x-evil')));
  assert.equal(Object.prototype.online, undefined);
  assert.equal(people[0].s.state.order.length, 4);
  assert.ok(round(people[0]) > 1, 'the game goes on with unreadable cards');
});

test('chaos: crashes, sleep, dead connections, pauses and newcomers, on a lossy network', async () => {
  for (let seed = 1; seed <= 25; seed++) {
    const w = new World(1000 + seed, { loss: 0.15, dup: 0.1, delay: [10, 400] });
    const names = (await game(w, 7, { submitSecs: seed % 2 ? 0 : 45, judgeSecs: seed % 2 ? 0 : 45 })).map(p => p.pid);
    for (let step = 0; step < 40; step++) {
      const p = w.people[names[Math.floor(w.rand() * names.length)]], x = w.rand();
      const out = Object.values(w.people).filter(q => q.dead || q.asleep || q.cut).length;
      if (p.dead) w.open(p.pid);
      else if (p.asleep) w.wake(p);
      else if (p.cut) p.cut = false;
      else if (out < 4) {
        if (x < 0.15) w.crash(p);
        else if (x < 0.35) w.closePage(p);
        else if (x < 0.5) w.sleep(p);
        else if (x < 0.7) p.cut = true;
        else if (x < 0.8) p.s.act({ type: 'pause' });
        else if (x < 0.85) p.s.act({ type: 'skipRound' });
        else if (names.length < 12) { names.push(`q${step}`); w.open(`q${step}`); }
      }
      await play(w, 500 + w.rand() * 9000);
    }
    for (const pid of names) {
      const p = w.people[pid];
      if (p.dead) w.open(pid);
      if (p.asleep) w.wake(p);
      p.cut = false;
    }
    await play(w, 15000);
    for (const p of w.here) p.s.act({ type: 'resume' });
    await playUntil(w, () => { const s = w.here[0].s.state; return s && activePids(s).length === names.length; }, 30000, `seed ${seed}: everybody back`);
    const n = Math.max(...w.here.map(round));
    await playUntil(w, () => w.here.every(p => round(p) > n + 1), 90000, `seed ${seed}: rounds after the chaos`);
    w.loss = 0;
    await w.run(3000);
    await calm(w, w.here);
    const { draw, discard, order, players, round: r } = w.here[0].s.state;
    const all = [...draw.w, ...discard.w, ...order.flatMap(p => players[p].hand), ...Object.values(r.subs).flat()];
    assert.deepEqual([all.length, new Set(all).size, order.length], [500, 500, names.length], `seed ${seed}: cards`);
    const kicked = w.here.flatMap(p => p.errors).filter(e => ['kicked', 'openedElsewhere', 'roomNotFound'].includes(e));
    assert.deepEqual(kicked, [], `seed ${seed}`);
  }
});
