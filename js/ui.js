// Entry point: keeps the interface state, talks to the session, and draws the current screen.
import { h, render, cx } from './ui-dom.js';
import { t, setLang, getLang, browserLang, has, nameOf } from './i18n.js';
import { load, save, tabRoom, isMock } from './ui-store.js';
import { setSound, play } from './ui-sound.js';
import { PACKS, registerPack } from './cards/index.js';
import { LIMITS } from './import.js';
import { FACES, CODE_CHARS, cleanCode, goodCode } from './ui-parts.js';
import { canControl, isActive } from './engine.js';
import { Entry, Joining, Gone } from './ui-entry.js';
import { Lobby } from './ui-lobby.js';
import { Table, tableKey, syncHand } from './ui-table.js';
import { Over } from './ui-over.js';
import { Dialog } from './ui-dialogs.js';
import * as store from './ui-store.js';

// Webfonts are an extra: added from here so that a slow or blocked font server never holds up the page.
const fonts = document.createElement('link');
fonts.rel = 'stylesheet';
fonts.href = 'https://fonts.googleapis.com/css2?family=Alegreya:ital,wght@0,500;0,700;1,500&family=Alegreya+Sans:wght@400;500;700;800&family=Grenze:wght@600;700&family=Grenze+Gotisch:wght@700&display=swap';
document.head.append(fonts);

const { createSession } = await import(isMock ? './mock.js' : './net.js');

const randomFrom = (set, n) => { let out = ''; while (out.length < n) { const b = crypto.getRandomValues(new Uint8Array(1))[0]; if (b < 256 - (256 % set.length)) out += set[b % set.length]; } return out; };

const params = new URLSearchParams(location.search);
const saved = load('player') || {};
const uiLang = params.get('lang') || saved.lang || browserLang();

const app = {
  player: { pid: saved.pid || `p${randomFrom('abcdefghijklmnopqrstuvwxyz0123456789', 11)}`, name: saved.name || '', avatar: saved.avatar || FACES[Math.floor(Math.random() * FACES.length)] },
  cardLang: params.get('cards') || saved.cardLang || uiLang,
  sound: saved.sound !== false,
  screen: 'entry', session: null, st: null, room: null, link: { status: 'connecting', brokers: 0 }, problem: null,
  code: cleanCode(location.hash.slice(1)), codeDraft: '', last: load('last'),
  sel: [], swapping: false, swapSel: [], slots: [], focus: null, choice: null, handOpen: false,
  overlay: {}, dialog: null, toasts: [], busy: null, armed: null, samples: {}, shelf: [], myCards: load('cards', []),
  afterRender: [],
};
app.myId = () => app.player.pid;
app.me = () => app.st?.players[app.player.pid];
setLang(uiLang);
setSound(app.sound);

// ---------- persistence ----------
app.remember = () => save('player', { ...app.player, lang: getLang(), cardLang: app.cardLang, sound: app.sound });
app.setUiLang = l => { setLang(l); app.remember(); app.title(); app.update(); };
app.setCardLang = l => { app.cardLang = l; app.remember(); app.update(); };
app.setSound = v => { app.sound = v; setSound(v); app.remember(); app.update(); };
app.saveCards = list => { app.myCards = list; save('cards', list); app.update(); };
app.loadShelf = async () => { app.shelf = await store.shelfAll(); app.shelf.forEach(p => registerPack(p)); app.update(); };

// ---------- drawing ----------
let queued = false;
app.update = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
const root = document.getElementById('app'), overlayRoot = document.getElementById('overlay'), toastRoot = document.getElementById('toasts');
const SCREENS = { entry: Entry, joining: Joining, gone: Gone, lobby: Lobby, table: Table, over: Over };
function draw() {
  queued = false;
  let name = app.screen;
  if (name === 'room') name = app.st.phase === 'lobby' ? 'lobby' : app.st.phase === 'over' ? 'over' : 'table';
  document.body.dataset.screen = name;
  render(root, h('div', { class: cx('screen', `screen--${name}`), key: name }, SCREENS[name](app)));
  Dialog(app, overlayRoot);
  // Toasts sit in the top layer, above an open dialog.
  if (app.toasts.length && toastRoot.showPopover) { if (toastRoot.dataset.top !== String(app.dialog?.kind)) { toastRoot.dataset.top = String(app.dialog?.kind); if (toastRoot.matches(':popover-open')) toastRoot.hidePopover(); } if (!toastRoot.matches(':popover-open')) toastRoot.showPopover(); }
  render(toastRoot, app.toasts.map(x => h('p', { class: cx('toast', x.bad && 'toast--bad'), key: x.id }, x.text)));
  const run = app.afterRender; app.afterRender = [];
  run.forEach(f => f());
  tickClocks();
}

let toastId = 0;
app.toast = (text, bad = false) => {
  // One at a time, in the empty part of the top bar, so that it never covers a card. News does not push out an error.
  if (!bad && app.toasts.some(x => x.bad)) return;
  const id = ++toastId;
  app.toasts = [{ id, text, bad }];
  setTimeout(() => { app.toasts = app.toasts.filter(x => x.id !== id); app.update(); }, bad ? 5000 : 3200);
  app.update();
};
let opener = null;
app.open = (kind, data = {}) => { if (!app.dialog) opener = document.activeElement; app.dialog = { kind, ...data }; app.armed = null; app.update(); };
app.close = () => {
  const back = app.dialog?.from;
  app.dialog = back ? { kind: back } : null; app.armed = null;
  if (!back) app.afterRender.push(() => { if (opener?.isConnected) opener.focus({ preventScroll: true }); opener = null; });
  app.update();
};

// Countdowns change without a full redraw.
function tickClocks() {
  if (!app.session) return;
  for (const el of document.querySelectorAll('[data-deadline]')) {
    const left = Math.max(0, Number(el.dataset.deadline) - app.session.now());
    if (el.dataset.total) el.style.setProperty('--left', Math.min(1, left / (Number(el.dataset.total) * 1000)).toFixed(3));
    if (el.dataset.count) { const s = String(Math.ceil(left / 1000)); if (el.dataset.shown !== s) { el.dataset.shown = s; el.textContent = el.dataset.count === 'next' ? t('nextIn', { n: s }) : s; } }
    el.classList.toggle('is-late', left < 10000);
  }
}
setInterval(tickClocks, 250);

// ---------- rights ----------
app.canControl = () => !!app.me() && canControl(app.st, app.myId());
app.canAdd = () => !!app.me() && (app.settings().openCards !== false ? isActive(app.me()) : app.canControl());

// ---------- settings: shown at once, sent together ----------
let setTimer = 0;
app.settings = () => ({ ...app.st.settings, ...app.overlay });
app.set = patch => {
  Object.assign(app.overlay, patch);
  clearTimeout(setTimer);
  setTimer = setTimeout(() => { setTimer = 0; const sent = { ...app.overlay }; app.session?.act({ type: 'settings', patch: sent }); setTimeout(() => { for (const k in sent) if (app.overlay[k] === sent[k]) delete app.overlay[k]; app.update(); }, 5000); }, 220);
  app.update();
};

// ---------- actions with a visible "on its way" state ----------
app.act = (action, done) => {
  if (done) { clearTimeout(app.busy?.timer); app.busy = { type: action.type, done, timer: setTimeout(() => { app.busy = null; app.update(); }, 6000) }; }
  app.session.act(action);
  app.update();
};
app.isBusy = type => app.busy?.type === type;
const clearBusy = () => { clearTimeout(app.busy?.timer); app.busy = null; };

/** Share packs with the room and put them in the game. Keeps them on the shelf too when `keep` is set. */
app.addPacks = async (packs, { keep = true, progress } = {}) => {
  const have = new Set(app.st.settings.custom.map(c => c.id));
  const total = [...app.st.settings.custom.filter(c => !packs.some(p => p.id === c.id)).map(c => c.b + c.w), ...packs.map(p => p.black.length + p.white.length)].reduce((a, b) => a + b, 0);
  if (total > LIMITS.total) throw Object.assign(new Error('roomLimit'), { key: 'roomLimit' });
  let i = 0;
  for (const p of packs) {
    progress?.(++i, packs.length);
    registerPack(p);
    if (keep) await store.shelfPut(p);
    if (!have.has(p.id) || !app.st.settings.packs.includes(p.id)) await app.session.sharePack(p); // also sends addPack
  }
  if (keep) await app.loadShelf();
};

// ---------- room ----------
app.shareUrl = () => `${location.origin}${location.pathname}${isMock ? location.search : ''}#${app.room}`;
app.copyLink = async () => {
  const url = app.shareUrl();
  try { await navigator.clipboard.writeText(url); } catch {
    const box = h('textarea', { value: url }); const el = document.createElement('textarea'); el.value = box.props.value; document.body.append(el); el.select();
    try { document.execCommand('copy'); } finally { el.remove(); }
  }
  app.toast(t('copied'));
};

app.connect = (room, create = false) => {
  app.remember();
  app.session?.leave();
  Object.assign(app, { room, st: null, seated: false, problem: null, screen: 'joining', creating: create, overlay: {}, sel: [], swapping: false, swapSel: [], slots: [], focus: null, choice: null, dialog: null, link: { status: 'connecting', brokers: 0 } });
  clearBusy();
  const s = createSession({ room, ...app.player, create, settings: create ? { packs: PACKS.filter(p => !p.id.startsWith('x-')).map(p => p.id) } : undefined });
  app.session = s;
  const mine = f => x => { if (app.session === s) { f(x); app.update(); } };
  s.on('state', mine(onState));
  s.on('error', mine(onError));
  s.on('link', mine(l => { app.link = l; }));
  s.on('pack', mine(() => {}));
  history.replaceState(null, '', `${location.pathname}${location.search}#${room}`);
  app.update();
};
app.create = () => app.connect(randomFrom(CODE_CHARS, 5), true);
app.leave = () => {
  const s = app.session;
  app.session = null;
  tabRoom.set(null);
  s?.leave(); // says goodbye by itself
  Object.assign(app, { screen: 'entry', st: null, room: null, dialog: null, code: '', last: load('last') });
  history.replaceState(null, '', location.pathname + location.search);
  app.title(); app.update();
};
/** Back to the entry without giving up a seat: session.leave() would also delete the saved copy of the room. */
app.stepBack = () => {
  if (isMock) return app.leave();
  tabRoom.set(null);
  history.replaceState(null, '', location.pathname + location.search);
  location.reload();
};

// Not announced to the player who did it.
const QUIET = new Set(['paused', 'resumed', 'joined', 'swapped', 'settingsChanged', 'packAdded']);
let lastNotice;
function onState(st) {
  const old = app.st, me = st.players[app.player.pid];
  // A state without us comes before our join is applied, or after a takeover from an older copy; the session
  // joins again by itself. Being removed is announced as the error 'kicked'.
  if (!me) return;
  app.st = st;
  if (!app.seated) { app.seated = true; app.screen = 'room'; app.problem = null; lastNotice = st.notice?.at; tabRoom.set(st.room); }
  save('last', { room: st.room, at: Date.now() });
  if (app.busy?.done(st)) clearBusy();
  if (!setTimer) for (const k in app.overlay) if (JSON.stringify(app.overlay[k]) === JSON.stringify(st.settings[k])) delete app.overlay[k];

  const r = st.round, was = old?.round;
  const newRound = r?.n !== was?.n || r?.black !== was?.black || st.phase === 'lobby';
  if (newRound || st.phase !== old?.phase) {
    app.sel = []; app.choice = null; app.focus = null;
    if (newRound || (st.phase === 'judge' && !app.swapping)) app.handOpen = false; // an open hand would cover the answers
    if (st.phase === 'judge' && r.opened) app.focus = r.shuffled[r.opened - 1];
    if (st.phase === 'result' || st.phase === 'over') app.focus = r?.winner;
  } else if (st.phase === 'judge' && r.opened !== was.opened && r.opened) {
    app.focus = r.shuffled[r.opened - 1];
    play('flip');
    const at = app.focus;
    app.afterRender.push(() => document.querySelector(`[data-answer="${CSS.escape(at)}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }
  if (r?.judge !== was?.judge) app.sel = [];
  const mine = new Set(me.hand);
  app.sel = app.sel.filter(c => mine.has(c));
  app.swapSel = app.swapSel.filter(c => mine.has(c));
  if (app.swapping && (st.phase === 'lobby' || st.phase === 'over')) app.swapping = false;
  syncHand(app);

  if (old) {
    if (st.phase === 'submit' && newRound) play('deal');
    if (st.phase === 'result' && old.phase !== 'result') play('win');
    if (st.phase === 'over' && old.phase !== 'over') play('over');
    if (needsMe(st) && !needsMe(old)) play('turn');
  }
  if (st.notice && st.notice.at !== lastNotice) {
    lastNotice = st.notice.at;
    const key = `n_${st.notice.key}${st.notice.key === 'packAdded' && st.notice.args?.n === 1 ? 'One' : ''}`;
    if (has(key) && !(QUIET.has(st.notice.key) && st.notice.args?.name === me.name)) app.toast(t(key, { ...st.notice.args, pack: nameOf(st.notice.args?.pack) }));
  }
  app.title();
}
function onError(key) {
  if (key === 'kicked' || key === 'openedElsewhere') { Object.assign(app, { screen: 'gone', problem: key, dialog: null, session: null }); tabRoom.set(null); app.title(); return; }
  if (!app.seated && key !== 'offline') { app.problem = key; tabRoom.set(null); return; }
  clearBusy();
  if (key === 'stale') return; // the game moved on before the click arrived; nothing to explain
  app.overlay = {};
  app.toast(app.errorText(key), true);
}
app.errorText = (key, args = {}) => t(has(`e_${key}`) ? `e_${key}` : 'e_generic', { n: key === 'tooMany' ? LIMITS.perPack : LIMITS.total, ...args });

/** Is the table waiting for this player? */
function needsMe(st) {
  const id = app.player.pid, r = st.round, me = st.players[id];
  if (!r || !isActive(me)) return false;
  return (st.phase === 'submit' && r.players.includes(id) && !r.subs[id]) || (st.phase === 'judge' && r.judge === id);
}
// People sit in Discord, so the tab title says when it is their turn.
app.title = () => { document.title = app.st && app.screen === 'room' && needsMe(app.st) ? `● ${t('titleTurn')} · Mea Culpa` : 'Mea Culpa'; };

// ---------- global events ----------
addEventListener('keydown', ev => {
  if (app.dialog || ev.ctrlKey || ev.metaKey || ev.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName)) return;
  if (app.screen === 'room' && ['submit', 'judge', 'result'].includes(app.st.phase)) tableKey(app, ev);
});
let sizeTimer = 0;
addEventListener('resize', () => { clearTimeout(sizeTimer); sizeTimer = setTimeout(app.update, 80); });
addEventListener('hashchange', () => {
  const c = cleanCode(location.hash.slice(1));
  if (!c || c === app.room) return;
  if (app.screen === 'entry') { app.code = c; app.update(); } else { tabRoom.set(null); location.reload(); } // a reload keeps the seat in the old room
});
addEventListener('visibilitychange', () => { if (!document.hidden) app.update(); });

// ---------- start ----------
app.loadShelf();
if (isMock) window.app = app;
if (isMock && params.has('phase')) { app.player.name ||= 'Ana'; app.connect(app.code || 'KRX7M'); }
else if (goodCode(app.code) && app.player.name && tabRoom.get() === app.code) app.connect(app.code);
app.update();
document.fonts?.ready.then(app.update);
