import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// The real packs are other people's work in progress: these tests run on invented cards only.
registerHooks({
  resolve: (spec, ctx, next) => (ctx.parentURL?.endsWith('/js/cards/index.js')
    ? { url: 'data:text/javascript,export default {id:"none",black:[],white:[]}', shortCircuit: true } : next(spec, ctx)),
});
const { apply, createRoom, isActive, activePids, canControl, cleanMeta, MIN_PLAYERS, RESULT_MS } = await import('../js/engine.js');

function fakeCards(spec) {
  const packs = Object.entries(spec).map(([id, [picks, w]]) => ({
    id, black: picks.map((n, i) => [`Q${i}`, `I${i}`, n]), white: Array.from({ length: w }, (_, i) => [`A${i}.`, `R${i}.`]),
  }));
  const getPack = id => packs.find(p => p.id === id);
  return {
    PACKS: packs, getPack,
    cardPick: c => getPack(c.slice(0, c.lastIndexOf(':')))?.black[+c.slice(c.lastIndexOf(':') + 2)]?.[2] || 1,
    packCards: ids => ({
      b: ids.flatMap(id => (getPack(id)?.black ?? []).map((_, i) => `${id}:b${i}`)),
      w: ids.flatMap(id => (getPack(id)?.white ?? []).map((_, i) => `${id}:w${i}`)),
    }),
  };
}
const ones = n => Array(n).fill(1);
const rng = seed => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const freeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(freeze); } return o; };

/** A table with helpers; `do` throws on an error, `fails` returns the error key. Every state is frozen, so a mutation throws. */
function table(n, { settings = {}, cards = fakeCards({ one: [ones(20), 120], two: [[2, 1, 2, 1], 60] }), seed = 1 } = {}) {
  const t = {
    now: 1_000_000, cards, rand: rng(seed), max: 0,
    get ctx() { return { now: t.now, rand: t.rand, cards }; },
    run(action) {
      const before = t.s, r = apply(t.s, action, t.ctx);
      t.s = freeze(r.state);
      if (r.state === before) return r.error;
      assert.equal(r.error, null);
      assert.equal(t.s.ver, before.ver + 1);
      return null;
    },
    do(pid, type, more) { const e = t.run({ pid, type, ...more }); assert.equal(e, null, `${pid} ${type}: ${e}`); return t.s; },
    fails(pid, type, more) { return t.run({ pid, type, ...more }); },
    off(target) { return t.do(t.s.authority, 'presence', { target, online: false }); },
    on(target) { return t.do(t.s.authority, 'presence', { target, online: true }); },
    tick(ms) { t.now += ms; return t.run({ type: 'tick', pid: t.s.authority }); },
    get r() { return t.s.round; },
    need: () => cards.cardPick(t.s.round.black),
    submit(pid) { return t.do(pid, 'submit', { cards: t.s.players[pid].hand.slice(0, t.need()) }); },
    submitAll() { for (const p of t.r.players) if (t.s.phase === 'submit' && !t.r.subs[p]) t.submit(p); return t.s; },
    openAll() { while (t.r.opened < t.r.shuffled.length) t.do(t.r.judge, 'open'); return t.s; },
    playRound() { t.submitAll(); t.openAll(); return t.do(t.r.judge, 'pick', { target: t.r.shuffled[0] }); },
  };
  t.s = freeze(createRoom({ room: 'ABCDE', pid: 'p1', name: 'P1', avatar: '🦊', settings: { packs: ['one'], ...settings } }, t.ctx));
  for (let i = 2; i <= n; i++) t.do(`p${i}`, 'join', { name: `P${i}`, avatar: '🐸' });
  return t;
}
const started = (n, o) => { const t = table(n, o); t.do('p1', 'start'); return t; };
const noRepeat = list => new Set(list).size === list.length;

/** Everything that must hold after any action, whatever happened before. */
function check(t, biggestHand = t.s.settings.handSize) {
  const { s, cards } = t, r = s.round;
  assert.deepEqual([...s.order].sort(), Object.keys(s.players).sort());
  assert.ok(noRepeat(s.order));
  if (s.order.length) assert.ok(s.players[s.owner], 'owner exists');
  const playing = ['submit', 'judge', 'result'].includes(s.phase);
  const held = [...s.draw.b, ...s.draw.w, ...s.discard.b, ...s.discard.w, ...s.order.flatMap(p => s.players[p].hand),
    ...(r ? [r.black, ...Object.values(r.subs).flat()] : [])];
  assert.ok(noRepeat(held), 'a card is in two places');
  if (s.phase === 'lobby') { assert.equal(held.length, 0); return; }
  const custom = s.settings.custom.filter(c => s.settings.packs.includes(c.id)), real = cards.packCards(s.settings.packs.filter(p => !p.startsWith('x-')));
  const all = [...real.b, ...real.w, ...custom.flatMap(c => [...Array(c.b).keys()].map(i => `${c.id}:b${i}`).concat([...Array(c.w).keys()].map(i => `${c.id}:w${i}`)))];
  const have = new Set(held);
  if (playing) for (const c of all) assert.ok(have.has(c), `${c} is lost`);
  const allowed = new Set(all);
  for (const c of [...s.draw.b, ...s.draw.w, ...s.discard.b, ...s.discard.w]) assert.ok(allowed.has(c) || !playing, `${c} of a removed pack is in a pile`);
  if (!playing) return;
  const answers = Object.keys(r.subs), dry = !s.draw.w.length && !s.discard.w.length;
  assert.ok(answers.every(p => s.players[p]));
  // (when the judge leaves during the result, the neighbour only keeps the place in the rotation)
  if (s.phase !== 'result') assert.ok(!r.subs[r.judge]);
  assert.ok(answers.every(p => r.players.includes(p)));
  for (const p of activePids(s)) {
    const size = s.players[p].hand.length + (r.subs[p]?.length ?? 0);
    assert.ok(size <= biggestHand && (size >= s.settings.handSize || dry), `hand of ${size}`);
  }
  if (s.phase !== 'result' && activePids(s).length) assert.ok(isActive(s.players[r.judge]), 'judge is present');
  if (s.phase === 'submit') {
    assert.equal(r.shuffled.length, 0);
    assert.ok(r.players.length < 2 || !r.players.every(p => r.subs[p]), 'all answered but the phase did not move');
    for (const p of r.players) assert.ok(r.subs[p] || isActive(s.players[p]), 'waiting for somebody who is away');
    for (const p of activePids(s)) assert.ok(p === r.judge || r.players.includes(p) || dry, 'an active player is left out');
  } else {
    assert.deepEqual([...r.shuffled].sort(), answers.sort());
    assert.ok(r.opened >= 0 && r.opened <= r.shuffled.length);
    if (s.phase === 'judge') assert.ok(answers.length >= 2);
  }
}

test('createRoom and the lobby', () => {
  const t = table(2);
  assert.equal(t.s.phase, 'lobby');
  assert.deepEqual(t.s.order, ['p1', 'p2']);
  assert.equal(t.fails('p1', 'start'), 'needPlayers');
  t.do('p3', 'join', { name: '  Three\n ', avatar: '🐷' });
  assert.equal(t.s.players.p3.name, 'Three');
  assert.equal(t.fails('p2', 'start'), 'notAllowed');
  assert.equal(t.fails('zz', 'start'), 'notInRoom');
  assert.equal(t.fails('p1', 'constructor'), 'unknownAction');
  t.do('p1', 'start');
  assert.equal(t.s.phase, 'submit');
  check(t);
});

test('default settings use every built-in pack; bad settings are clamped or ignored', () => {
  const cards = fakeCards({ one: [ones(3), 90], two: [ones(3), 9], 'x-old': [ones(1), 1] });
  const s = createRoom({ room: 'ABCDE', pid: 'a', name: '', avatar: '', settings: { handSize: 99, winScore: 'x', swap: -7, packs: 'one' } }, { cards });
  assert.deepEqual(s.settings, { packs: ['one', 'two'], custom: [], handSize: 20, winScore: 8, maxPlayers: 15, swap: -1, submitSecs: 0, judgeSecs: 0, openCards: true });
  assert.equal(s.players.a.name, 'Player');
});

test('a full round: answers, reveal, pick, score, automatic next round', () => {
  const t = started(4);
  const judge = t.r.judge, others = t.r.players;
  assert.equal(others.length, 3);
  assert.equal(t.fails(judge, 'submit', { cards: [t.s.players[judge].hand[0]] }), 'notYourTurn');
  assert.equal(t.fails(others[0], 'submit', { cards: ['one:w999'] }), 'badCards');
  assert.equal(t.fails(others[0], 'submit', { cards: t.s.players[others[0]].hand.slice(0, 2) }), 'wrongCount');
  t.submit(others[0]);
  assert.equal(t.fails(others[0], 'submit', { cards: t.s.players[others[0]].hand.slice(0, 1) }), 'alreadySubmitted');
  const { ver } = t.s;
  assert.equal(t.fails(others[0], 'submit', { cards: t.r.subs[others[0]] }), null, 'a double click is no error');
  assert.equal(t.s.ver, ver);
  t.do(others[0], 'unsubmit');
  assert.equal(t.s.players[others[0]].hand.length, 10);
  t.submitAll();
  assert.equal(t.s.phase, 'judge');
  assert.equal(t.fails(others[0], 'unsubmit'), 'wrongPhase');
  assert.equal(t.fails(judge, 'pick', { target: others[0] }), 'notAllOpen');
  assert.equal(t.fails(others[0], 'open'), 'notYourTurn');
  t.openAll();
  assert.equal(t.fails(judge, 'open'), 'stale');
  assert.equal(t.fails(judge, 'pick', { target: judge }), 'stale');
  const { black } = t.r, won = t.r.subs[others[1]];
  t.do(judge, 'pick', { target: others[1] });
  assert.equal(t.s.phase, 'result');
  assert.equal(t.s.players[others[1]].score, 1);
  assert.deepEqual(t.s.history, [{ n: 1, black, cards: won, winner: others[1], judge }]);
  assert.equal(t.r.deadline, t.now + RESULT_MS);
  t.tick(RESULT_MS - 1);
  assert.equal(t.s.phase, 'result');
  t.tick(1);
  assert.equal(t.s.phase, 'submit');
  assert.equal(t.r.n, 2);
  assert.equal(t.r.judge, t.s.order[(t.s.order.indexOf(judge) + 1) % 4]);
  check(t);
});

test('two-blank prompts take two cards, in order', () => {
  const t = started(3, { settings: { packs: ['two'] } });
  while (t.need() !== 2) t.do('p1', 'skipBlack');
  const p = t.r.players[0], pair = t.s.players[p].hand.slice(3, 5).reverse();
  t.do(p, 'submit', { cards: pair });
  assert.deepEqual(t.r.subs[p], pair);
  assert.equal(t.fails(t.r.players[1], 'submit', { cards: t.s.players[t.r.players[1]].hand.slice(0, 1) }), 'wrongCount');
});

test('the game ends at winScore, and can be played again or reopened in the lobby', () => {
  const t = started(3, { settings: { winScore: 1 } });
  t.playRound();
  assert.equal(t.fails(t.r.players[0] === 'p1' ? t.r.players[1] : t.r.players[0], 'next'), 'notAllowed');
  t.do(t.r.judge, 'next');
  assert.equal(t.s.phase, 'over');
  assert.ok(t.r.winner);
  t.do('p1', 'start');
  assert.equal(t.s.phase, 'submit');
  assert.deepEqual(t.s.order.map(p => t.s.players[p].score), [0, 0, 0]);
  check(t);
  t.do('p1', 'backToLobby');
  assert.equal(t.s.round, null);
  check(t);
});

test('winScore 0 never ends', () => {
  const t = started(3, { settings: { winScore: 0 } });
  for (let i = 0; i < 40; i++) { t.playRound(); t.do('p1', 'next'); check(t); }
  assert.equal(t.r.n, 41);
  assert.equal(t.s.history.length, 30);
});

test('joining: at once while answers are collected, otherwise from the next round', () => {
  const t = started(3);
  t.do('p4', 'join', { name: 'P4', avatar: '🐔' });
  assert.ok(t.r.players.includes('p4'));
  assert.equal(t.s.players.p4.hand.length, 10);
  t.submitAll();
  t.do('p5', 'join', { name: 'P5', avatar: '🐔' });
  assert.ok(!t.r.players.includes('p5'));
  t.openAll();
  t.do(t.r.judge, 'pick', { target: t.r.shuffled[0] });
  t.do('p1', 'next');
  assert.ok(t.r.players.includes('p5') || t.r.judge === 'p5');
  check(t);
});

test('rejoining keeps hand and score and ends a pause', () => {
  const t = started(4);
  t.playRound();
  const w = t.r.winner, hand = t.s.players[w].hand;
  t.do(w, 'pause');
  t.off(w);
  t.do(w, 'join', { name: 'New name', avatar: '🐍' });
  const p = t.s.players[w];
  assert.deepEqual([p.score, p.online, p.paused, p.name], [1, true, false, 'New name']);
  assert.deepEqual(p.hand, hand);
});

test('the room is full only when that many people are really there', () => {
  const t = table(3, { settings: { maxPlayers: 3 } });
  assert.equal(t.fails('p4', 'join', { name: 'x' }), 'roomFull');
  t.off('p3');
  t.do('p4', 'join', { name: 'x' });
  t.do('p3', 'join', { name: 'back' });
  t.do('p1', 'settings', { patch: { maxPlayers: 50 } });
  for (let i = 5; i <= 50; i++) t.do(`p${i}`, 'join', { name: 'x' });
  assert.equal(t.fails('p51', 'join', { name: 'x' }), 'roomFull');
});

test('pause and offline never block: no answer means left out, an answer still counts', () => {
  const t = started(5);
  const [a, b, c, d] = t.r.players;
  t.submit(a); t.submit(b);
  t.do(a, 'pause');
  assert.ok(t.r.players.includes(a));
  t.do(c, 'pause');
  assert.deepEqual(t.r.players, [a, b, d]);
  t.off(d);
  assert.equal(t.s.phase, 'judge');
  assert.deepEqual([...t.r.shuffled].sort(), [a, b].sort());
  t.openAll();
  t.do(t.r.judge, 'pick', { target: a });
  assert.equal(t.s.players[a].score, 1);
  assert.equal(t.fails(t.r.judge, 'next'), 'needPlayers');
  t.tick(60000);
  assert.equal(t.s.phase, 'result', 'stays put with two people');
  t.do(a, 'resume');
  t.tick(1000);
  assert.equal(t.s.phase, 'submit', 'and resumes by itself');
  check(t);
});

test('fewer than three active: the round waits and a returning player completes it', () => {
  const t = started(3);
  const [a, b] = t.r.players;
  t.submit(a);
  t.off(b);
  assert.equal(t.s.phase, 'submit');
  t.on(b);
  assert.ok(t.r.players.includes(b));
  t.submit(b);
  assert.equal(t.s.phase, 'judge');
});

test('an action from somebody marked offline brings them back first', () => {
  const t = started(4);
  const a = t.r.players[0];
  t.off(a);
  assert.ok(!t.r.players.includes(a));
  t.submit(a);
  assert.ok(t.s.players[a].online && t.r.subs[a]);
});

test('judge leaves while answers are collected: the next one takes over and gets the answer back', () => {
  const t = started(4);
  const judge = t.r.judge, i = t.s.order.indexOf(judge), next = t.s.order[(i + 1) % 4];
  t.submit(next);
  t.do(judge, 'pause');
  assert.equal(t.r.judge, next);
  assert.equal(t.s.players[next].hand.length, 10);
  assert.ok(!t.r.subs[next] && !t.r.players.includes(next));
  assert.equal(t.s.notice.key, 'judgeChanged');
  t.do(judge, 'resume');
  assert.equal(t.r.judge, next, 'the role does not jump back');
  assert.ok(t.r.players.includes(judge));
  check(t);
});

test('judge leaves during the reveal: somebody without an answer takes over', () => {
  const t = started(4);
  const old = t.r.judge;
  t.submitAll();
  t.do('late', 'join', { name: 'Late' });
  t.do(old, 'open');
  t.off(old);
  assert.equal(t.r.judge, 'late');
  assert.equal(t.r.shuffled.length, 3);
  assert.equal(t.r.opened, 1);
  check(t);
});

test('judge leaves during the reveal and everybody answered: one answer is withdrawn', () => {
  const t = started(5);
  const old = t.r.judge, next = t.s.order[(t.s.order.indexOf(old) + 1) % 5];
  t.submitAll();
  t.openAll();
  t.do(old, 'leave');
  assert.equal(t.r.judge, next);
  assert.equal(t.r.shuffled.length, 3);
  assert.equal(t.r.opened, 3);
  assert.ok(!t.r.subs[next]);
  check(t);
});

test('fewer than two answers left: same prompt again, cards back in hands', () => {
  const t = started(3);
  const old = t.r.judge, black = t.r.black;
  t.submitAll();
  t.off(old);
  assert.equal(t.s.phase, 'submit');
  assert.equal(t.r.black, black);
  assert.equal(t.s.notice.key, 'roundRestarted');
  for (const p of activePids(t.s)) assert.equal(t.s.players[p].hand.length, 10);
  t.on(old);
  t.submitAll();
  assert.equal(t.s.phase, 'judge');
  check(t);
});

test('leaving for good: hand and answer go to the discard, rotation and owner move on', () => {
  const t = started(5);
  t.submitAll();
  const gone = t.r.shuffled[0], hand = t.s.players[gone].hand;
  t.do(gone, 'leave');
  assert.ok(!t.s.players[gone] && !t.r.subs[gone] && !t.r.shuffled.includes(gone));
  for (const c of hand) assert.ok(t.s.discard.w.includes(c));
  t.openAll();
  t.do(t.r.judge, 'pick', { target: t.r.shuffled[0] });
  const judge = t.r.judge, next = t.s.order[(t.s.order.indexOf(judge) + 1) % 4];
  t.do(judge, 'leave');
  t.tick(RESULT_MS);
  assert.equal(t.r.judge, next, 'the seat after the leaver is next');
  t.do(t.s.owner, 'leave');
  assert.ok(t.s.players[t.s.owner]);
  check(t);
});

test('the winner leaves during the result', () => {
  const t = started(4);
  t.playRound();
  t.do(t.r.winner, 'leave');
  assert.equal(t.r.winner, null);
  t.tick(RESULT_MS);
  assert.equal(t.s.phase, 'submit');
  check(t);
});

test('everybody leaves, somebody new sits down and owns the room', () => {
  const t = started(3);
  for (const p of ['p1', 'p2', 'p3']) t.do(p, 'leave');
  assert.deepEqual(t.s.order, []);
  t.do('p9', 'join', { name: 'Nine' });
  assert.equal(t.s.owner, 'p9');
  t.do('p8', 'join', { name: 'Eight' });
  t.do('p7', 'join', { name: 'Seven' });
  check(t);
  t.submitAll();
  assert.equal(t.s.phase, 'judge');
});

test('swap: free cards for everybody except after answering, limits, judge at any time', () => {
  const t = started(4);
  const [a] = t.r.players, judge = t.r.judge;
  const before = t.s.players[a].hand;
  t.do(a, 'swap', { cards: before });
  assert.equal(t.s.players[a].hand.length, 10);
  assert.ok(!t.s.players[a].hand.some(c => before.includes(c)), 'no rejected card comes straight back');
  const kept = t.s.players[a].hand;
  t.do(a, 'swap', { cards: [kept[4]] });
  assert.deepEqual(t.s.players[a].hand.filter((_, i) => i !== 4), kept.filter((_, i) => i !== 4), 'the others keep their place');
  assert.equal(t.s.players[a].swaps, 11);
  t.do(judge, 'swap', { cards: t.s.players[judge].hand.slice(0, 2) });
  assert.equal(t.fails(a, 'swap', { cards: [] }), 'badCards');
  assert.equal(t.fails(a, 'swap', { cards: [kept[0], kept[0]] }), 'badCards');
  t.submit(a);
  assert.equal(t.fails(a, 'swap', { cards: [t.s.players[a].hand[0]] }), 'alreadySubmitted');
  t.submitAll();
  t.do(a, 'swap', { cards: [t.s.players[a].hand[0]] });
  assert.equal(t.s.players[a].hand.length, 9);
  t.do('p1', 'settings', { patch: { swap: 12 } });
  assert.equal(t.fails(a, 'swap', { cards: [t.s.players[a].hand[0]] }), 'noSwaps');
  t.do('p1', 'settings', { patch: { swap: 0 } });
  assert.equal(t.fails(judge, 'swap', { cards: [t.s.players[judge].hand[0]] }), 'noSwaps');
  check(t);
});

test('swapping with an almost empty deck still fills the hand', () => {
  const t = started(3, { cards: fakeCards({ one: [ones(2), 36] }) });
  const a = t.r.players[0];
  assert.equal(t.s.draw.w.length, 6);
  t.do(a, 'swap', { cards: t.s.players[a].hand });
  assert.equal(t.s.players[a].hand.length, 10);
  check(t);
  for (let i = 0; i < 12; i++) { t.playRound(); t.do('p1', 'next'); if (t.s.phase === 'over') t.do('p1', 'start'); check(t); }
});

test('when the deck is empty, cards of absent players go back into play', () => {
  const t = started(5, { cards: fakeCards({ one: [ones(3), 60] }) });
  const gone = t.r.players[0];
  t.off(gone);
  for (let i = 0; i < 6; i++) t.do(`n${i}`, 'join', { name: 'New' });
  assert.equal(t.s.players[gone].hand.length, 0);
  t.submitAll();
  t.openAll();
  t.do(t.r.judge, 'pick', { target: t.r.shuffled[0] });
  t.do('p1', 'next');
  assert.equal(t.s.phase, 'submit');
  check(t);
});

test('submit timer: absent answers are skipped when two exist, otherwise the clock restarts', () => {
  const t = started(5, { settings: { submitSecs: 60 } });
  const [a, b] = t.r.players;
  assert.equal(t.r.deadline, t.now + 60000);
  t.submit(a);
  t.tick(60000);
  assert.equal(t.s.phase, 'submit');
  assert.equal(t.r.deadline, t.now + 60000);
  t.submit(b);
  assert.equal(t.tick(59999), null);
  assert.equal(t.s.phase, 'submit');
  t.tick(1);
  assert.equal(t.s.phase, 'judge');
  assert.deepEqual([...t.r.players].sort(), [a, b].sort());
});

test('judge timer: a reveal restarts it, silence ends in a random winner', () => {
  const t = started(4, { settings: { judgeSecs: 30 } });
  t.submitAll();
  t.tick(20000);
  t.do(t.r.judge, 'open');
  assert.equal(t.r.deadline, t.now + 30000);
  t.tick(30000);
  assert.equal(t.s.phase, 'result');
  assert.equal(t.r.opened, 3);
  assert.equal(t.s.players[t.r.winner].score, 1);
});

test('controllers: owner, or anybody active while the owner is away', () => {
  const t = started(4);
  assert.equal(t.fails('p2', 'skipRound'), 'notAllowed');
  t.do('p1', 'pause');
  assert.ok(canControl(t.s, 'p2'));
  assert.ok(canControl(t.s, 'p1'), 'the owner keeps the right while paused');
  t.do('p2', 'skipRound');
  assert.equal(t.r.n, 2);
  t.do('p2', 'makeOwner', { target: 'p3' });
  assert.equal(t.fails('p2', 'kick', { target: 'p1' }), 'notAllowed');
  t.do('p3', 'kick', { target: 'p1' });
  assert.ok(!t.s.players.p1);
  assert.equal(t.fails('p3', 'kick', { target: 'p1' }), 'stale');
  assert.equal(t.fails('p2', 'presence', { target: 'p3', online: false }), 'notAllowed');
  check(t);
});

test('skipBlack and skipRound return the answers', () => {
  const t = started(4);
  const a = t.r.players[0], black = t.r.black;
  t.submit(a);
  t.do('p1', 'skipBlack');
  assert.notEqual(t.r.black, black);
  assert.equal(t.r.n, 1);
  assert.equal(t.s.players[a].hand.length, 10);
  t.submit(a);
  t.do('p1', 'skipRound');
  assert.equal(t.r.n, 2);
  check(t);
});

test('two people click the same thing at once: the second click does nothing', () => {
  const t = started(4);
  t.playRound();
  const at = [t.r.n, t.r.black];
  t.do(t.r.judge, 'next', { at });
  assert.equal(t.fails('p1', 'next', { at }), 'stale');
  assert.equal(t.fails('p1', 'skipRound', { at }), 'stale');
  const at2 = [t.r.n, t.r.black];
  t.do('p1', 'skipBlack', { at: at2 });
  assert.equal(t.fails('p1', 'skipBlack', { at: at2 }), 'stale');
  assert.equal(t.fails('p1', 'start'), 'stale');
  assert.equal(t.r.n, 2);
});

test('packs and hand size change during a game', () => {
  const t = started(4);
  t.do('p1', 'settings', { patch: { packs: ['one', 'two', 'nope'] } });
  assert.deepEqual(t.s.settings.packs, ['one', 'two']);
  assert.ok(t.s.draw.w.includes('two:w5'));
  t.do('p2', 'swap', { cards: t.s.players.p2.hand });
  check(t);
  t.do('p1', 'settings', { patch: { packs: ['two'] } });
  assert.ok(![...t.s.draw.w, ...t.s.discard.w].some(c => c.startsWith('one:')));
  check(t);
  t.do('p1', 'settings', { patch: { packs: ['one', 'two'], handSize: 12 } });
  assert.equal(t.s.players.p2.hand.length, 12);
  check(t);
  t.do('p1', 'settings', { patch: { handSize: 7 } });
  assert.equal(t.s.players.p2.hand.length, 12, 'nothing is taken away');
  t.do('p2', 'swap', { cards: t.s.players.p2.hand.slice(0, 6) });
  assert.equal(t.s.players.p2.hand.length, 7);
  check(t, 12);
  assert.equal(t.fails('p1', 'settings', { patch: { packs: [] } }), 'notEnoughCards');
  assert.equal(t.fails('p1', 'settings', { patch: { handSize: 7 } }), null, 'no change');
});

test('custom packs: anybody may add one, only controllers remove it, the text is not needed', () => {
  const t = started(4);
  const meta = { id: 'x-abc', hash: 'h', name: { en: 'Ours', ro: 'Ale noastre' }, b: 2, w: 30 };
  t.do('p2', 'addPack', { meta });
  assert.deepEqual(t.s.settings.custom, [meta]);
  assert.ok(t.s.draw.w.includes('x-abc:w29') && t.s.draw.b.includes('x-abc:b1'));
  check(t);
  const { ver } = t.s;
  assert.equal(t.fails('p3', 'addPack', { meta }), null);
  assert.equal(t.s.ver, ver, 'the same id twice is a no-op');
  assert.equal(t.fails('p2', 'removePack', { id: 'x-abc' }), 'notAllowed');
  t.do('p1', 'settings', { patch: { packs: ['one'] } });
  assert.equal(t.fails('p2', 'addPack', { meta }), null);
  assert.ok(!t.s.settings.packs.includes('x-abc'), 'a pack the owner switched off stays off');
  t.do('p1', 'addPack', { meta });
  assert.ok(t.s.settings.packs.includes('x-abc'));
  t.do('p1', 'removePack', { id: 'x-abc' });
  assert.deepEqual(t.s.settings.custom, []);
  check(t);
  t.do('p1', 'settings', { patch: { openCards: false } });
  assert.equal(t.fails('p2', 'addPack', { meta }), 'notAllowed');
  t.do('p1', 'addPack', { meta });
  t.do('p4', 'pause');
  t.do('p1', 'settings', { patch: { openCards: true } });
  assert.equal(t.fails('p4', 'addPack', { meta: { ...meta, id: 'x-p' } }), 'notAllowed');
  check(t);
});

test('custom packs: bad or oversized ones are refused', () => {
  const t = table(3);
  const add = m => t.fails('p1', 'addPack', { meta: m });
  for (const m of [null, {}, { id: 'one', b: 0, w: 5 }, { id: 'x-<b>', b: 0, w: 5 }, { id: 'x-a', b: 0, w: 0 }, { id: 'x-a', b: 1, w: 3000 },
    { id: 'x-a', b: -1, w: 5 }, { id: 'x-a', b: 1.5, w: 5 }, { id: 'x-a', b: '1', w: 5 }, { id: 'x-a:b0', b: 1, w: 5 }]) assert.equal(add(m), 'badPack', JSON.stringify(m));
  for (let i = 0; i < 4; i++) t.do('p1', 'addPack', { meta: { id: `x-${i}`, name: 'Big', b: 500, w: 2500 } });
  assert.equal(add({ id: 'x-more', name: '', b: 0, w: 1 }), 'tooManyCards');
  assert.deepEqual(cleanMeta({ id: 'x-q', name: 'a'.repeat(99), b: 0, w: 1, evil: 1 }), { id: 'x-q', hash: 'q', name: 'a'.repeat(60), b: 0, w: 1 });
  t.do('p1', 'settings', { patch: { packs: ['x-0', 'x-1', 'x-2', 'x-3'] } });
  t.do('p1', 'start');
  assert.equal(t.s.draw.w.length, 10000 - 30);
  check(t);
});

test('a prompt from a custom pack the authority has not loaded yet accepts one or two answers', () => {
  const t = started(4);
  t.do('p1', 'addPack', { meta: { id: 'x-far', name: '', b: 5, w: 200 } });
  t.do('p1', 'settings', { patch: { packs: ['x-far'] } });
  while (!t.r.black.startsWith('x-far')) t.do('p1', 'skipBlack');
  const [a, b] = t.r.players;
  assert.equal(t.fails(a, 'submit', { cards: t.s.players[a].hand.slice(0, 3) }), 'wrongCount');
  t.do(a, 'submit', { cards: t.s.players[a].hand.slice(0, 2) });
  assert.equal(t.fails(b, 'submit', { cards: t.s.players[b].hand.slice(0, 1) }), 'wrongCount');
  check(t);
});

test('not enough cards to start', () => {
  assert.equal(table(4, { cards: fakeCards({ one: [ones(5), 40] }) }).fails('p1', 'start'), 'notEnoughCards');
  assert.equal(table(4, { cards: fakeCards({ one: [[], 400] }) }).fails('p1', 'start'), 'notEnoughCards');
});

// ---- long random games ----

const pickOne = (a, rand) => a[Math.floor(rand() * a.length)];
const some = (a, n, rand) => [...a].sort(() => rand() - 0.5).slice(0, n);

function randomAction(t, ids, packs) {
  const { s, rand } = t, r = s.round, pid = pickOne(ids, rand), target = pickOne(ids, rand);
  const hand = s.players[pid]?.hand ?? [];
  const x = rand();
  if (x < 0.30 && s.phase === 'submit') {
    const p = pickOne(r.players, rand);
    return p && { type: 'submit', pid: p, cards: some(s.players[p].hand, t.need(), rand) };
  }
  if (x < 0.50 && s.phase === 'judge') {
    return r.opened < r.shuffled.length ? { type: 'open', pid: r.judge } : { type: 'pick', pid: r.judge, target: pickOne(r.shuffled, rand) };
  }
  const makers = [
    () => ({ type: 'join', pid, name: pid, avatar: '🐸' }), () => ({ type: 'join', pid, name: pid, avatar: '🐸' }),
    () => ({ type: 'leave', pid }), () => ({ type: 'pause', pid }), () => ({ type: 'resume', pid }), () => ({ type: 'resume', pid }),
    () => ({ type: 'rename', pid, name: 'n' }),
    () => ({ type: 'presence', pid: s.authority, target, online: false }), () => ({ type: 'presence', pid: s.authority, target, online: true }),
    () => ({ type: 'presence', pid: s.authority, target, online: true }),
    () => ({ type: 'swap', pid, cards: some(hand, 1 + Math.floor(rand() * 10), rand) }), () => ({ type: 'swap', pid, cards: some(hand, 2, rand) }),
    () => ({ type: 'unsubmit', pid }), () => ({ type: 'submit', pid, cards: some(hand, 1, rand) }), () => ({ type: 'open', pid }),
    () => ({ type: 'pick', pid, target }), () => ({ type: 'next', pid }), () => ({ type: 'skipBlack', pid }),
    () => ({ type: 'skipRound', pid }), () => ({ type: 'makeOwner', pid, target }),
    () => (rand() < 0.3 ? { type: 'kick', pid, target } : null), () => (rand() < 0.1 ? { type: 'backToLobby', pid } : null),
    () => ({ type: 'start', pid }), () => ({ type: 'settings', pid, patch: { packs: some(packs, 1 + Math.floor(rand() * packs.length), rand) } }),
    () => ({ type: 'settings', pid, patch: { handSize: 5 + Math.floor(rand() * 8), swap: pickOne([-1, -1, 0, 5], rand), winScore: pickOne([0, 3, 8], rand) } }),
    () => ({ type: 'addPack', pid, meta: { id: `x-${Math.floor(rand() * 4)}`, name: 'c', b: 3, w: 25 } }),
    () => ({ type: 'removePack', pid, id: `x-${Math.floor(rand() * 4)}` }),
  ];
  return pickOne(makers, rand)();
}

/** Everybody who is there simply plays; the game must reach another round (or its end) quickly. */
function mustProgress(t, onlyTicks) {
  if (!['submit', 'judge', 'result'].includes(t.s.phase) || activePids(t.s).length < MIN_PLAYERS) return false;
  const n = t.r.n;
  for (let i = 0; i < 400; i++) {
    if (t.s.phase === 'over' || t.r.n > n) return true;
    const waiting = t.r.players.filter(p => !t.r.subs[p]);
    if (t.s.phase === 'submit' && !(onlyTicks && Object.keys(t.r.subs).length >= 2)) {
      assert.ok(waiting.length, 'nobody can move');
      t.submit(waiting[0]);
    } else if (!onlyTicks && t.s.phase === 'judge') t.do(t.r.judge, ...(t.r.opened < t.r.shuffled.length ? ['open'] : ['pick', { target: t.r.shuffled[0] }]));
    else t.tick(5000);
    check(t, t.max);
  }
  assert.fail(`stuck in ${t.s.phase}`);
}

test('random simulations: 3 to 30 players, no card lost or doubled, never stuck', () => {
  const seen = { rounds: 0, progressed: 0, actions: new Set() };
  for (let seed = 1; seed <= 40; seed++) {
    const size = 3 + (seed * 7) % 28;
    const cards = fakeCards({ one: [ones(12), 420], two: [[2, 1, 2, 2, 1], 90], tiny: [ones(2), 8] });
    const t = table(3, { cards, seed, settings: { packs: ['one', 'two'], maxPlayers: 50, submitSecs: seed % 3 ? 0 : 40, judgeSecs: seed % 3 ? 0 : 40 } });
    const ids = Array.from({ length: size }, (_, i) => `p${i + 1}`);
    for (const p of ids.slice(3)) t.do(p, 'join', { name: p });
    t.do('p1', 'start');
    t.max = t.s.settings.handSize;
    for (let i = 0; i < 1000; i++) {
      const a = t.rand() < 0.1 ? null : randomAction(t, ids, ['one', 'two', 'tiny', ...t.s.settings.custom.map(c => c.id)]);
      const before = t.s;
      if (a) t.run(a); else t.tick(Math.floor(t.rand() * 9000));
      if (a && t.s !== before) seen.actions.add(a.type);
      if (!t.s.round) t.max = t.s.settings.handSize;
      t.max = Math.max(t.max, t.s.settings.handSize);
      check(t, t.max);
      if (i % 50 === 49 && mustProgress(t, seed % 3 === 0 && t.rand() < 0.5)) seen.progressed++;
    }
    seen.rounds += t.r?.n ?? 0;
  }
  assert.equal(seen.actions.size, 21, [...seen.actions].join());
  assert.ok(seen.progressed > 300, `only ${seen.progressed} checks of progress`);
});
