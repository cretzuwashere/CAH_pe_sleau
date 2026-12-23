// The table: prompt in the middle, people as windows above, my hand below, and one place that always says what to do.
import { h, cx, animate, flyOut } from './ui-dom.js';
import { t, listNames } from './i18n.js';
import { Btn, Icon, Pane, Candle, Segmented, isActiveCount } from './ui-parts.js';
import { Paper, PromptById, cardPick, cardText } from './ui-cards.js';
import { MIN_PLAYERS, RESULT_MS, isActive } from './engine.js';
import { play } from './ui-sound.js';

// ---------- facts about the moment ----------
function facts(app) {
  const st = app.st, r = st.round, id = app.myId(), me = app.me();
  const active = isActive(me), pick = cardPick(r.black);
  return {
    st, r, id, me, pick, active, hold: isActiveCount(st) < MIN_PLAYERS,
    judging: r.judge === id, sent: r.subs[id], canPlay: st.phase === 'submit' && active && r.players.includes(id) && !r.subs[id],
    allOpen: r.opened >= r.shuffled.length,
    canSwap: active && st.settings.swap !== 0 && !(st.phase === 'submit' && r.subs[id]) && me.hand.length > 0,
    swapsLeft: st.settings.swap < 0 ? Infinity : st.settings.swap - me.swaps,
    canNext: st.phase === 'result' && active && (r.judge === id || app.canControl()),
  };
}

/** Cards keep their place in the hand: a new card fills the gap of the one that left. */
export function syncHand(app) {
  const me = app.me(), hand = me.hand, have = new Set(hand), out = new Set(app.st.round?.subs[me.id] || []);
  const fresh = hand.filter(c => !app.slots.includes(c));
  const slots = [];
  for (const c of app.slots) { if (have.has(c) || out.has(c)) slots.push(c); else if (fresh.length) slots.push(fresh.shift()); }
  app.slots = [...slots, ...fresh];
}

// ---------- what the player can do ----------
const send = app => { const cards = [...app.sel], id = app.myId(); play('send'); app.act({ type: 'submit', cards }, s => !!s.round?.subs[id] || s.phase !== 'submit'); };
const undo = app => { const id = app.myId(); app.act({ type: 'unsubmit' }, s => !s.round?.subs[id]); };
const open = app => { const n = app.st.round.opened; app.act({ type: 'open' }, s => s.phase !== 'judge' || s.round.opened > n); };
const crown = app => { app.act({ type: 'pick', target: app.choice }, s => s.phase !== 'judge'); };
const next = app => { const n = app.st.round.n; app.act({ type: 'next' }, s => s.phase !== 'result' || s.round.n !== n); };
const startSwap = app => { app.swapping = true; app.swapSel = []; app.handOpen = true; app.update(); };
const stopSwap = app => { app.swapping = false; app.swapSel = []; app.handOpen = app.st.phase === 'submit'; app.update(); };
function discard(app) {
  const cards = [...app.swapSel];
  if (!cards.length) return;
  play('discard');
  app.act({ type: 'swap', cards }, s => !cards.some(c => s.players[app.myId()]?.hand.includes(c)));
  stopSwap(app);
}

function tapCard(app, c) {
  const f = facts(app);
  if (app.swapping) {
    if (app.swapSel.includes(c)) app.swapSel = app.swapSel.filter(x => x !== c);
    else if (app.swapSel.length < f.swapsLeft) app.swapSel = [...app.swapSel, c];
    else return app.toast(t('swapsLeft', { n: Math.max(0, f.swapsLeft) }));
  } else if (f.canPlay) {
    if (app.sel.includes(c)) app.sel = app.sel.filter(x => x !== c);
    else app.sel = app.sel.length < f.pick ? [...app.sel, c] : [...app.sel.slice(0, -1), c];
  } else return;
  play('tap');
  app.update();
}
function tapAnswer(app, p) {
  const f = facts(app), i = f.r.shuffled.indexOf(p);
  if (i >= f.r.opened) { if (f.judging && f.st.phase === 'judge' && i === f.r.opened) open(app); return; }
  app.focus = p;
  if (f.judging && f.allOpen && f.st.phase === 'judge') app.choice = p;
  play('tap');
  app.update();
}

export function tableKey(app, ev) {
  const f = facts(app), st = f.st, k = ev.key, digit = /^[0-9]$/.test(k) ? (Number(k) + 9) % 10 : -1;
  if (ev.repeat) return;
  const onButton = ev.target.closest?.('button') && !ev.target.closest('.slip, .answer');
  if (digit >= 0) {
    if (st.phase !== 'submit' && !app.swapping) { const p = f.r.shuffled[digit]; if (p) tapAnswer(app, p); }
    else { const c = hand(app)[digit]; if (c) tapCard(app, c); }
  } else if (k === 'Escape') {
    if (app.swapping) stopSwap(app); else if (app.sel.length) { app.sel = []; app.update(); } else return;
  } else if (/^s$/i.test(k)) { if (app.swapping) stopSwap(app); else if (f.canSwap && f.swapsLeft > 0) startSwap(app); } else if (k === 'Enter' && !onButton) {
    const main = document.querySelector('.now .btn--main:not(:disabled)');
    if (!main) return;
    main.click();
  } else return;
  ev.preventDefault();
}

// ---------- the line that says what is going on ----------
function situation(app, f) {
  const { st, r, me, pick } = f, name = p => st.players[p]?.name || '…';
  if (me.paused) return { title: t('youPaused'), sub: t('youPausedSub'), buttons: [Btn({ label: t('imBack'), icon: 'play', kind: 'main', busy: app.isBusy('resume'), onclick: () => app.act({ type: 'resume' }, s => !s.players[me.id]?.paused), key: 'back' })] };
  if (app.swapping) {
    const n = app.swapSel.length;
    return { tone: 'swap', title: t('swapMode'), sub: Number.isFinite(f.swapsLeft) ? `${t('swapPick')} (${t('swapsLeft', { n: Math.max(0, f.swapsLeft) })})` : t('swapPick'), buttons: [
      Btn({ label: n ? t('discardN', { n }) : t('swapCards'), icon: 'swap', kind: 'main', disabled: !n, onclick: () => discard(app), key: 'drop' }),
    ] };
  }
  if (f.hold && st.phase !== 'result') return { title: t('onHold'), sub: t('onHoldSub'), buttons: [Btn({ label: t('invite'), icon: 'invite', kind: 'main', onclick: () => app.open('invite'), key: 'inv' })] };

  if (st.phase === 'submit') {
    const late = r.players.filter(p => !r.subs[p]), names = listNames(late.map(name));
    const wait = late.length ? t(late.length === 1 ? 'waitingForOne' : 'waitingFor', { names }) : '';
    if (f.judging) return { title: t('youJudge'), sub: t('youJudgeSub'), wait, heap: true };
    if (f.sent) return { title: t('sent'), wait, heap: true, buttons: [Btn({ label: t('undo'), icon: 'undo', busy: app.isBusy('unsubmit'), onclick: () => undo(app), key: 'undo' })] };
    if (!f.canPlay) return { title: t('joinsNext'), sub: t('joinsNextSub'), heap: true };
    const n = app.sel.length;
    return { tone: 'turn', title: n >= pick ? t('readySend') : pick === 1 ? t('pickOne') : n ? t('pickSecond') : t('pickTwo'), sub: n ? '' : t('pickOneSub'), heap: true,
      buttons: [Btn({ label: t('sendAnswer'), icon: 'send', kind: 'main', disabled: n !== pick, busy: app.isBusy('submit'), onclick: () => send(app), key: 'send' })] };
  }
  if (st.phase === 'judge') {
    const progress = t('openedOf', { a: r.opened, b: r.shuffled.length });
    if (f.judging && !f.allOpen) return { tone: 'turn', title: t('youJudge'), sub: t('openSub'), wait: progress, buttons: [Btn({ label: r.opened ? t('openNext') : t('openFirst'), kind: 'main', busy: app.isBusy('open'), onclick: () => open(app), key: 'open' })] };
    if (f.judging) return { tone: 'turn', title: t('chooseWinner'), sub: t('chooseWinnerSub'), buttons: [Btn({ label: t('crown'), icon: 'check', kind: 'main', disabled: !app.choice, busy: app.isBusy('pick'), onclick: () => crown(app), key: 'crown' })] };
    const late = r.subs[f.id] ? null : t('joinsNext');
    return f.allOpen ? { title: t('judgeThinks', { name: name(r.judge) }), sub: t('judgeThinksSub'), wait: late } : { title: t('judgeOpens', { name: name(r.judge) }), sub: progress, wait: late };
  }
  const won = r.winner && st.players[r.winner];
  return { tone: 'win', title: !won ? t('nobodyWins') : r.winner === f.id ? t('youWin') : t('wins', { name: won.name }), next: true,
    buttons: [f.canNext && Btn({ label: t('nextRound'), icon: 'skip', kind: 'main', busy: app.isBusy('next'), onclick: () => next(app), key: 'next' })] };
}

function Now(app, f) {
  const s = situation(app, f), { st, r } = f;
  const secs = st.phase === 'submit' ? st.settings.submitSecs : st.phase === 'judge' ? st.settings.judgeSecs : 0;
  return h('section', { class: cx('now', s.tone && `now--${s.tone}`) },
    secs > 0 && r.deadline > 0 && h('div', { class: 'clock' }, Candle({ deadline: r.deadline, total: secs }), h('b', { class: 'clock__n', 'data-deadline': r.deadline, 'data-count': 'plain', key: r.deadline })),
    h('div', { class: 'now__say' }, h('h2', { class: 'now__t', 'aria-live': 'polite' }, s.title), s.sub && h('p', { class: 'now__s' }, s.sub), s.wait && h('p', { class: 'now__w' }, s.wait),
      s.next && r.deadline > 0 && h('p', { class: 'now__s', 'data-deadline': r.deadline, 'data-count': 'next', key: `d${r.deadline}` }, '')),
    s.heap && Heap(f),
    s.buttons && h('div', { class: 'now__b' }, s.buttons));
}

/** One small card per expected answer: a glass back when it is on the table, an outline while it is missing. */
function Heap({ st, r }) {
  const done = r.players.filter(p => r.subs[p]), all = r.players.length;
  if (!all || st.phase !== 'submit') return null;
  return h('div', { class: 'heap', role: 'img', 'aria-label': t('answeredOf', { a: done.length, b: all }), style: { '--n': all } },
    h('span', { class: 'heap__row' }, r.players.map((p, i) => h('i', { class: cx('heap__c', i < done.length && 'is-in'), key: i }))),
    h('span', { class: 'heap__t' }, t('answeredOf', { a: done.length, b: all })));
}

// ---------- answers on the table ----------
function Answers(app, f) {
  const { st, r } = f, result = st.phase === 'result';
  return h('div', { class: cx('answers', r.shuffled.length > 12 && 'answers--many', r.shuffled.length < 7 && 'answers--few'), key: 'answers' }, r.shuffled.map((p, i) => {
    const isOpen = result || i < r.opened, subs = r.subs[p] || [], who = st.players[p], nextUp = !isOpen && i === r.opened && f.judging;
    return h('div', { class: cx('answer-box', result && r.winner === p && 'is-winner'), key: p, 'data-answer': p },
      h('button', {
        type: 'button', class: cx('answer', isOpen && 'is-open', app.focus === p && isOpen && 'is-focus', app.choice === p && 'is-choice', nextUp && 'is-next', p === f.id && 'is-mine'),
        onclick: () => tapAnswer(app, p), 'aria-label': isOpen ? null : t('closedAnswer', { n: i + 1 }), 'aria-pressed': isOpen ? String((app.choice || app.focus) === p) : null, tabindex: isOpen || nextUp ? null : '-1',
      },
        h('span', { class: 'answer__in' },
          h('span', { class: 'answer__back', 'aria-hidden': 'true' }),
          h('span', { class: 'answer__front' }, isOpen && subs.map((c, k) => h('span', { class: 'answer__slip', key: c }, subs.length > 1 && h('i', { class: 'answer__k' }, k + 1), Paper(c, app.cardLang))))),
        i < 10 && h('kbd', { class: 'answer__key', 'aria-hidden': 'true' }, (i + 1) % 10),
        p === f.id && h('span', { class: 'answer__mine' }, t('yours'))),
      result && who && h('span', { class: 'answer__who' }, h('span', { 'aria-hidden': 'true' }, who.avatar), ' ', who.name));
  }));
}

// ---------- my hand ----------
const hand = app => { const have = new Set(app.me().hand); return app.slots.filter(c => have.has(c)); };
const rem = () => parseFloat(getComputedStyle(document.documentElement).fontSize);
/** Fan when every card can show its whole text, otherwise overlapping strips in columns. */
function handLayout(n) {
  const w = innerWidth, r = rem(), step = (w - 3 * r - 9.8 * r) / Math.max(1, n - 1);
  return w >= 900 && innerHeight >= 560 && step >= 6.5 * r ? { fan: true } : { fan: false, cols: Math.max(1, Math.min(4, Math.floor((w - r) / (18.5 * r)))) };
}
let dealt = 0, dealFrame = 0;
function dealIn(el) {
  if (dealFrame !== document.timeline.currentTime) { dealFrame = document.timeline.currentTime; dealt = 0; }
  const from = document.querySelector('.pile--draw')?.getBoundingClientRect(), to = el.getBoundingClientRect();
  const dx = from?.width ? from.left + from.width / 2 - to.left - to.width / 2 : 0, dy = from?.width ? from.top + from.height / 2 - to.top - to.height / 2 : innerHeight - to.top + 40;
  animate(el, [{ translate: `${dx}px ${dy}px`, rotate: '-14deg', scale: 0.6, opacity: 0 }, { opacity: 1, offset: 0.25 }, { translate: '0 0', rotate: '0deg', scale: 1 }], { duration: 460, delay: 55 * dealt++ });
}

function Hand(app, f) {
  const cards = hand(app), n = cards.length, L = handLayout(n), mid = (n - 1) / 2, playable = f.canPlay || app.swapping;
  const shut = f.st.phase !== 'submit' && !app.handOpen && !app.swapping;
  const leave = el => { const c = el.dataset.card; flyOut(el, app.st.round?.subs[app.myId()]?.includes(c) ? document.querySelector('.prompt') : document.querySelector('.pile--discard'), { dy: innerHeight }); };
  return h('section', { class: cx('hand', L.fan ? 'hand--fan' : 'hand--strips', shut && 'is-shut', app.swapping && 'is-swapping', playable && 'is-live'), 'aria-label': t('myHand') },
    h('div', { class: 'hand__bar' },
      f.st.phase === 'submit' || app.swapping ? h('h2', { class: 'hand__t' }, t('myHand'))
        : Btn({ label: shut ? t('showHand') : t('hideHand'), icon: shut ? 'up' : 'down', kind: 'quiet', small: true, onclick: () => { app.handOpen = shut; if (!shut) { app.swapping = false; app.swapSel = []; } app.update(); }, key: 'toggle' }),
      !app.swapping && f.canSwap && Btn({ label: f.swapsLeft <= 0 ? t('swapNone') : f.st.phase !== 'submit' && innerWidth < 600 ? t('swapShort') : t('swapCards'), icon: 'swap', small: true, cls: 'hand__swap', disabled: f.swapsLeft <= 0, onclick: () => startSwap(app), key: 'swap' }),
      app.swapping && f.swapsLeft >= n && app.swapSel.length < n && Btn({ label: t('swapAll'), small: true, onclick: () => { app.swapSel = [...cards]; app.update(); }, key: 'all' }),
      app.swapping && Btn({ label: t('cancel'), icon: 'x', small: true, kind: 'quiet', onclick: () => stopSwap(app), key: 'no' }),
      !app.swapping && app.canAdd() && Btn({ label: t('quickTitle'), icon: 'pen', iconOnly: f.st.phase !== 'submit' && innerWidth < 600, kind: 'quiet', small: true, onclick: () => app.open('quick'), key: 'pen' })),
    !shut && h('div', { class: 'hand__cards', key: L.fan ? 'fan' : 'strips', style: { '--n': Math.max(2, n), '--cols': L.cols || 1 } },
      n ? cards.map((c, i) => {
        const order = app.sel.indexOf(c), out = app.swapping && app.swapSel.includes(c), spread = Math.min(1.5, 13 / n);
        return h('button', {
          type: 'button', key: c, 'data-card': c, 'data-flip': '', mount: dealIn, leave, onclick: () => tapCard(app, c), 'aria-pressed': playable ? String(order >= 0 || out) : null, 'aria-disabled': playable ? null : 'true',
          class: cx('slip', order >= 0 && !app.swapping && 'is-picked', out && 'is-out'),
          style: { '--i': i, '--r': L.fan ? `${((i - mid) * spread).toFixed(2)}deg` : `${[0.25, -0.3, 0.15, -0.15][i % 4]}deg`, '--y': L.fan ? `${((i - mid) ** 2 * 0.045 * Math.min(1, 10 / n)).toFixed(2)}rem` : '0rem' },
        }, Paper(c, app.cardLang), i < 10 && h('kbd', { class: 'slip__key', 'aria-hidden': 'true' }, (i + 1) % 10),
          order >= 0 && f.pick > 1 && !app.swapping && h('b', { class: 'slip__ord', key: 'o' }, order + 1), out && h('span', { class: 'slip__x', key: 'x' }, Icon('swap')));
      }) : h('p', { class: 'hint' }, t('emptyHand'))));
}

// ---------- screen ----------
function Bar(app, f) {
  const { st, me } = f, target = st.settings.winScore;
  return h('header', { class: 'bar' },
    h('span', { class: 'bar__logo' }, 'Mea Culpa'),
    h('button', { type: 'button', class: 'bar__code', onclick: () => app.open('invite'), title: t('invite'), 'aria-label': `${t('invite')}, ${st.room}` }, h('span', { class: cx('dot', `dot--${app.link.status}`), title: t({ online: 'linkOnline', connecting: 'linkConnecting', offline: 'linkOffline' }[app.link.status] || 'linkConnecting') }), st.room),
    h('span', { class: 'bar__round' }, t('round', { n: st.round.n }), h('small', null, target ? t('toWin', { n: target }) : t('endless'))),
    h('span', { class: 'bar__gap' }),
    Segmented({ label: t('cardLanguage'), value: app.cardLang, options: [['ro', 'RO', 'ro'], ['en', 'EN', 'en']], onpick: app.setCardLang, cls: 'seg--bare bar__lang' }),
    Btn({ label: t('historyShort'), icon: 'book', kind: 'quiet', cls: 'bar__wide', small: true, onclick: () => app.open('history'), key: 'h' }),
    Btn({ label: t('scores'), icon: 'scores', kind: 'quiet', cls: 'bar__wide', small: true, onclick: () => app.open('players'), key: 's' }),
    !me.paused && Btn({ label: t('takeBreak'), icon: 'pause', kind: 'quiet', cls: 'bar__short', small: true, busy: app.isBusy('pause'), onclick: () => app.act({ type: 'pause' }, s => s.players[me.id]?.paused), key: 'p' }),
    Btn({ label: t('menu'), icon: 'menu', iconOnly: true, kind: 'quiet', onclick: () => app.open('menu'), key: 'm' }));
}

const Pile = (cls, n, label) => h('div', { class: cx('pile', cls, !n && 'is-empty'), 'aria-label': `${label}: ${n}`, role: 'img', style: { '--h': Math.min(5, Math.ceil(n / 60)) } }, h('span', { class: 'pile__c' }), h('span', { class: 'pile__l' }, label, h('b', null, n)));

let railJudge = null;
function Rail(app, f) {
  const { st, r } = f, n = st.order.length;
  // On a phone the row scrolls; bring the Priest into view when the role moves.
  if (railJudge !== r.judge) { railJudge = r.judge; app.afterRender.push(() => { const box = document.querySelector('.arcade'), el = box?.querySelector('.is-judge'); if (el && box.scrollWidth > box.clientWidth) box.scrollTo({ left: el.offsetLeft - box.clientWidth / 3, behavior: 'smooth' }); }); }
  return h('nav', { class: cx('arcade', n > 16 && 'arcade--many'), 'aria-label': t('playersTitle'), style: { '--n': n } },
    st.order.map(p => Pane(st, p, { me: f.id, onclick: () => app.open('players', { who: p }) })));
}

export function Table(app) {
  const f = facts(app), { st, r } = f, submit = st.phase === 'submit', result = st.phase === 'result';
  const shown = submit ? (f.sent || app.sel) : r.subs[app.focus] || [];
  const won = result && r.winner && st.players[r.winner], showsWinner = won && app.focus === r.winner;
  return h('div', { class: cx('table', `table--${st.phase}`), key: 'table' },
    Bar(app, f), Rail(app, f),
    app.link.status === 'offline' && h('p', { class: 'lost', role: 'status', key: 'lost' }, Icon('offline'), t('linkLost')),
    h('main', { class: 'stage' },
      submit && h('div', { class: 'piles', key: 'piles' }, Pile('pile--draw', st.draw.w.length, t('drawPile')), Pile('pile--discard', st.discard.w.length, t('discardPile'))),
      h('div', { class: cx('focal', result && 'focal--win'), key: 'focal', 'data-flip': '' },
        result && h('span', { class: 'rose', 'aria-hidden': 'true', key: `rose${r.n}`, mount: el => animate(el, [{ scale: 0.2, opacity: 0, rotate: '-60deg' }, { scale: 1, opacity: 1, rotate: '0deg' }], { duration: 900 }) }),
        PromptById(r.black, app.cardLang, shown, {
          key: `${r.n}${r.black}`, cls: showsWinner && 'is-crowned', nextSlot: f.canPlay ? app.sel.length : -1,
          mount: el => animate(el, [{ translate: '0 -120%', rotate: '9deg', opacity: 0 }, { translate: '0 0', rotate: '0deg', opacity: 1 }], { duration: 520 }),
          foot: showsWinner && h('p', { class: 'prompt__by', key: 'by', mount: el => animate(el, [{ scale: 2.2, opacity: 0, rotate: '-18deg' }, { scale: 1, opacity: 1, rotate: '-3deg' }], { duration: 420, delay: 350 }) }, h('span', { 'aria-hidden': 'true' }, won.avatar), h('b', null, won.name), h('span', { class: 'prompt__plus' }, t('plusOne'))),
        })),
      Now(app, f),
      !submit && Answers(app, f)),
    Hand(app, f));
}
