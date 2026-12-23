// Plays a few rounds over the real public brokers: node tools/live-smoke.mjs [players=5]
// Random room, one action about every half second, stops by itself after about a minute.
import * as cards from '../js/cards/index.js';
import { apply, createRoom } from '../js/engine.js';
import { createTransport } from '../js/mqtt.js';
import { BROKERS, createSession, packState, roomCodec } from '../js/net.js';

const N = Math.min(6, Math.max(4, Number(process.argv[2]) || 5));
const CODE = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const room = Array.from({ length: 5 }, () => CODE[Math.floor(Math.random() * CODE.length)]).join('');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const median = a => a.toSorted((x, y) => x - y)[a.length >> 1];
const start = Date.now(), log = (...a) => console.log(`${((Date.now() - start) / 1000).toFixed(1).padStart(5)} s `, ...a);

function open(pid, opts = {}) {
  const own = new Map(cards.PACKS.map(p => [p.id, p])), p = { pid, errors: [], packs: [], alive: true };
  const timers = { set: (fn, ms) => setTimeout(() => p.alive && fn(), ms), clear: clearTimeout };
  p.s = createSession({ room, pid, name: `Test ${pid}`, avatar: '🤖', ...opts }, {
    timers, storage: null, packs: { get: async () => null, put: async () => {} },
    cards: { ...cards, getPack: id => own.get(id), registerPack: x => own.set(x.id, x) },     // one registry per player, as in real life
    transport: o => (p.net = createTransport({ urls: BROKERS, ...o })),
  });
  p.s.on('link', l => { p.link = l; }).on('error', e => p.errors.push(e)).on('pack', id => p.packs.push(id));
  p.crash = () => { p.alive = false; p.net.close(); };
  return p;
}
async function until(what, fn, max = 20000) {
  const t = Date.now();
  while (!fn()) {
    if (Date.now() - t > max) throw new Error(`timeout: ${what}`);
    await sleep(10);
  }
  return Date.now() - t;
}

let people = [open('p1', { create: true, settings: { winScore: 0 } })];
const st = () => people[0].s.state;
log(`room ${room}, ${N} players, connecting`);
await until('first broker', () => people[0].link?.status === 'online');
log(`first player online after ${Date.now() - start} ms`);
for (let i = 2; i <= N; i++) people.push(open(`p${i}`));
log(`everybody at the table after ${await until('join', () => people.every(p => p.s.state?.order.length === N))} ms`);
await sleep(3000);
log('brokers connected per player:', people.map(p => p.link.brokers).join(' '));

const reaction = [];
/** One action, and the time until every player sees its effect. */
async function act(p, action, seen) {
  p.s.act(action);
  reaction.push(await until(action.type, () => people.every(q => seen(q.s.state))));
  await sleep(300);
}
async function playRound() {
  const n = st().round.n, by = pid => people.find(p => p.pid === pid);
  for (const pid of st().round.players) {
    const p = by(pid);
    await act(p, { type: 'submit', cards: p.s.state.players[pid].hand.slice(0, cards.cardPick(st().round.black)) }, s => s.round.subs[pid]);
  }
  await until('judge phase', () => people.every(p => p.s.state.phase === 'judge'));
  const judge = by(st().round.judge), total = st().round.shuffled.length;
  for (let i = 1; i <= total; i++) await act(judge, { type: 'open' }, s => s.round.opened >= i);
  await act(judge, { type: 'pick', target: st().round.shuffled[0] }, s => s.round.winner);
  await act(judge, { type: 'next' }, s => s.round.n === n + 1);
}

people[0].s.act({ type: 'start' });
await until('start', () => people.every(p => p.s.state.phase === 'submit'));
for (let i = 0; i < 3; i++) await playRound();
log(`3 rounds played; click to everybody's screen: median ${median(reaction)} ms, worst ${Math.max(...reaction)} ms (${reaction.length} actions)`);
BROKERS.forEach((url, i) => {
  const all = people.flatMap(p => p.s.stats.latency[i] ?? []);
  log(`  ${new URL(url).hostname}: ${all.length ? `there and back median ${median(all)} ms, worst ${Math.max(...all)} ms, ${all.length} samples` : 'no answer'}`);
});

const words = 'invented words that make the card about as long as a real one';
const pack = { id: 'x-smoke', name: 'Smoke', white: Array.from({ length: 1500 }, (_, i) => [`Answer ${i}, ${words}.`, `Răspuns ${i}, ${words}.`]), black: [] };
await people[1].s.sharePack(pack);
log(`custom pack of 1500 cards at everybody after ${await until('pack', () => people.every(p => p.packs.includes('x-smoke')), 60000)} ms`);

const boss = people.find(p => p.link.isAuthority), rounds = st().round.n;
boss.crash();
people = people.filter(p => p !== boss);
const taken = await until('takeover', () => people.some(p => p.link.isAuthority));
await until('takeover seen by all', () => people.every(p => p.s.state.epoch === people[0].s.state.epoch && p.s.state.epoch > 1));
log(`authority dropped without a word: new one after ${taken} ms`);
await until('lost player marked offline', () => people.every(p => !p.s.state.players[boss.pid].online));
await playRound();
log(`round ${rounds} finished after the takeover`);

const again = people.find(p => p.link.isAuthority);
const t = Date.now();
again.s.leave();
people = people.filter(p => p !== again);
await until('hand over', () => people.some(p => p.link.isAuthority));
log(`authority left politely: new one after ${Date.now() - t} ms`);

await sleep(3000);
const same = new Set(people.map(p => JSON.stringify(packState(p.s.state))));
log(`states at the end: ${same.size === 1 ? 'identical' : 'DIFFERENT'}; errors: ${people.flatMap(p => p.errors).join() || 'none'}`);
log('messages sent per player:', people.map(p => p.s.stats.sent).join(' '), '| last state message:', Math.max(...people.map(p => p.s.stats.stateBytes)), 'bytes');

// Size of the state with a full table, measured on the real encoder.
const codec = await roomCodec(room);
let big = createRoom({ room, pid: 'player00', name: 'Player 0', avatar: '🦊' });
const go = a => { const r = apply(big, a); if (r.error) throw new Error(r.error); big = r.state; };
for (let i = 1; i < 15; i++) go({ type: 'join', pid: `player${String(i).padStart(2, '0')}`, name: `Player ${i}`, avatar: '🐸' });
go({ type: 'start', pid: 'player00' });
for (let i = 0; i < 60; i++) { const pid = big.order[i % 15]; go({ type: 'swap', pid, cards: big.players[pid].hand.slice(0, 7) }); }
const size = async x => (await codec.seal({ st: x })).length, count = big.draw.w.length + big.discard.w.length + 150;
log(`15 players, ${count} answers and ${big.draw.b.length + big.discard.b.length + 1} prompts: state message ${await size(packState(big))} bytes (${await size(big)} with plain ids)`);

for (const p of people) p.s.leave();
await sleep(3000);
process.exit(same.size === 1 ? 0 : 1);
