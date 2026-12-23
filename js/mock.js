// Development stand-in for js/net.js: the same session API on the real engine and cards, with fake players and no network.
// index.html?mock=1&phase=lobby|submit|judge|result|over  plus, all optional:
//   players=7  role=judge|player  me=submitted|paused|waiting|solo|kicked  pick=1|2  open=3  hand=10  win=8  secs=60  long=1 (longest cards)
//   link=offline|connecting  still=1 (bots do nothing)  pace=1600  lag=90  swap=-1|0|n  owner=bot  closed=1 (only the owner adds cards)  join=slow|missing
import * as cards from './cards/index.js';
import { apply, createRoom, activePids } from './engine.js';

const q = new URLSearchParams(location.search);
const num = (k, d) => (q.has(k) ? Number(q.get(k)) : d);
const NAMES = ['Ana', 'Mihai', 'Ioana', 'Dragoș', 'Bogdan-Alexandru', 'Țuțu', 'Ștefania', 'Vlad', 'Cristi', 'Raluca', 'Gheorghiță', 'Oana', 'Sorin', 'Teo', 'Luminița', 'Radu', 'Irina', 'Paul', 'Denisa', 'Horia', 'Maria', 'Costel', 'Zoe', 'Emil', 'Aurora', 'Nelu', 'Diana', 'Toma', 'Lia', 'Victor', 'Adi', 'Mara', 'Sandu', 'Eva', 'Florin'];
const FACES = ['🦊', '🐸', '👹', '🦉', '🐷', '🧛', '🐙', '🤡', '🐺', '👽', '🐔', '🧟', '🦝', '🐍', '👻', '🦇', '🐻', '🦄', '🐧', '🤖'];

export function createSession({ room, pid, name, avatar, settings }) {
  // Deterministic randomness, so that screenshots can be compared.
  let seed = num('seed', 7);
  const rand = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const on = { state: [], error: [], link: [], pack: [] };
  const emit = (ev, x) => on[ev].forEach(f => f(x));
  let S = null, timer = 0, dead = false;

  /** Apply without telling anyone; returns the error key. */
  const run = (type, who = pid, extra = {}) => { const r = apply(S, { type, pid: who, ...extra }, { now: Date.now(), rand, cards }); S = r.state; return r.error; };
  const push = () => { if (!dead) { session.state = S; emit('state', S); } };
  const answer = p => run('submit', p, { cards: S.players[p].hand.slice(0, cards.cardPick(S.round.black)) });
  const trade = (list, i, pile, card) => { const j = pile.indexOf(card); if (j >= 0) [list[i], pile[j]] = [pile[j], list[i]]; };

  function bots() {
    if (dead || !S || q.has('still')) return;
    const r = S.round, before = S;
    if (S.phase === 'submit') { const p = r.players.find(x => x !== pid && !r.subs[x]); if (p) answer(p); }
    else if (S.phase === 'judge' && r.judge !== pid) { if (r.opened < r.shuffled.length) run('open', r.judge); else run('pick', r.judge, { target: r.shuffled[Math.floor(rand() * r.shuffled.length)] }); }
    run('tick');
    if (S !== before) push();
  }

  /** Put the table into any state; from the console: mock.jump('judge', { role: 'judge', open: 2 }). */
  function jump(phase, o = {}) {
    const get = (k, d) => o[k] ?? q.get(k) ?? d;
    const count = Number(get('players', phase === 'lobby' ? 5 : 7)), me = get('me', ''), seat = Math.min(2, count - 1);
    const id = i => (i === seat ? pid : `b${i}`), judge = get('role', 'player') === 'judge' ? pid : id(seat ? 0 : 1);
    S = createRoom({ room, pid: id(0), name: seat ? NAMES[0] : name, avatar: seat ? FACES[0] : avatar, settings: { handSize: num('hand', 10), winScore: num('win', 8), swap: num('swap', -1), maxPlayers: Math.max(15, count), submitSecs: num('secs', 0), judgeSecs: num('secs', 0), openCards: !q.has('closed'), ...settings } }, { now: Date.now(), rand, cards });
    for (let i = 1; i < count; i++) run('join', id(i), i === seat ? { name, avatar } : { name: NAMES[i % NAMES.length], avatar: FACES[i % FACES.length] });
    S.owner = q.get('owner') === 'bot' ? 'b1' : pid;
    S.authority = pid;
    S.notice = null;
    if (phase === 'lobby') return push();
    run('start', S.owner);

    const r = S.round, want = Number(get('pick', 0)), long = ids => ids.sort((a, b) => cards.cardText(b, 'ro').length - cards.cardText(a, 'ro').length);
    if (want || q.has('long')) { const pool = S.draw.b.filter(c => !want || cards.cardPick(c) === want); const c = q.has('long') ? long(pool)[0] : pool[0]; if (c) { S.draw.b.push(r.black); S.draw.b.splice(S.draw.b.indexOf(c), 1); r.black = c; } }
    if (q.has('long')) for (const p of S.order) long([...S.draw.w]).slice(0, S.players[p].hand.length).forEach((c, i) => trade(S.players[p].hand, i, S.draw.w, c));
    r.judge = judge; r.n = 6;
    S.order.forEach((p, i) => { S.players[p].score = Math.min([3, 5, 2, 0, 4, 1, 6, 2, 1, 0, 3, 7, 2][i % 13], (S.settings.winScore || 99) - 1); });
    for (let i = 0; i < 5; i++) { const b = S.draw.b.pop(); S.history.push({ n: i + 1, black: b, cards: S.draw.w.splice(0, cards.cardPick(b)), winner: S.order[(i * 3 + 1) % count], judge: S.order[i % count] }); }
    if (count > 5) { run('presence', pid, { target: 'b4', online: false }); run('pause', 'b5'); }
    if (me === 'solo') S.order.filter(p => p !== pid && p !== 'b0').forEach(p => run('presence', pid, { target: p, online: false }));
    if (me === 'paused') run('pause');
    run('rename', pid, { name, avatar });

    const others = S.round.players.filter(p => p !== pid);
    if (phase === 'submit') {
      others.slice(0, Math.ceil(others.length / 2)).forEach(answer);
      if (me === 'submitted') answer(pid);
    } else {
      if (me === 'waiting') run('pause');
      S.round.players.slice().forEach(answer);
      if (me === 'waiting') run('resume');
      const total = S.round.shuffled.length, open = Math.min(total, Number(get('open', phase === 'judge' ? Math.ceil(total / 2) : total)));
      for (let i = 0; i < open; i++) run('open', S.round.judge);
      if (phase !== 'judge') {
        const w = S.round.shuffled[1];
        if (phase === 'over') S.players[w].score = (S.settings.winScore || 9) - 1;
        run('pick', S.round.judge, { target: w });
        if (phase === 'over') run('next', S.round.judge);
      }
    }
    S.notice = null;
    push();
  }

  const session = {
    state: null,
    on(ev, f) { on[ev].push(f); return session; },
    now: () => Date.now(),
    act({ type, ...rest }) {
      setTimeout(() => { if (dead || !S) return; const err = run(type, pid, rest); if (err) emit('error', err); else push(); }, num('lag', 90));
    },
    async sharePack(pack) { await new Promise(r => setTimeout(r, num('lag', 90) * 4)); cards.registerPack(pack); emit('pack', pack.id); session.act({ type: 'addPack', meta: { id: pack.id, name: pack.name, b: pack.black.length, w: pack.white.length } }); },
    leave() { dead = true; clearInterval(timer); },
    jump, bots, run, push,
  };

  setTimeout(() => {
    if (dead) return;
    if (q.get('join') === 'slow') return emit('link', { status: 'connecting', brokers: 0, isAuthority: false });
    if (q.get('join') === 'missing') return setTimeout(() => emit('error', 'roomNotFound'), 900);
    jump(q.get('phase') || 'lobby');
    if (q.get('me') === 'kicked') { /* seated for a moment, then removed */ jump('submit', { me: '' }); run('kick', pid, { target: pid }); setTimeout(() => { push(); emit('error', 'kicked'); }, 200); }
    emit('link', { status: q.get('link') || 'online', brokers: q.has('link') ? 0 : 3, isAuthority: true });
    timer = setInterval(bots, num('pace', 1600));
  }, 60);

  window.mock = session;
  return session;
}
