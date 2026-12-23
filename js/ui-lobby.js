// Lobby: the code, the people, the boxes of cards and the rules. Shelf and Rules are reused by the settings dialog.
import { h, cx } from './ui-dom.js';
import { t, nameOf, getLang } from './i18n.js';
import { Btn, SureBtn, Icon, Pane, Segmented, Stepper, isActiveCount } from './ui-parts.js';
import { PaperText } from './ui-cards.js';
import { PACKS, getPack } from './cards/index.js';
import { MIN_PLAYERS } from './engine.js';

const builtIn = () => PACKS.filter(p => !p.id.startsWith('x-'));
const sizeOf = (st, id) => { const c = st.settings.custom.find(x => x.id === id), p = getPack(id); return c ? [c.b, c.w] : p ? [p.black.length, p.white.length] : [0, 0]; };

/** Totals for the chosen boxes, and whether they are enough for the people here. */
export function totals(app) {
  const s = app.settings(), n = Math.max(MIN_PLAYERS, isActiveCount(app.st));
  const [b, w] = s.packs.reduce((a, id) => { const [x, y] = sizeOf(app.st, id); return [a[0] + x, a[1] + y]; }, [0, 0]);
  const need = n * (s.handSize + 2); // the engine refuses to start below this
  const problem = !s.packs.length ? t('noPacks') : !b ? t('noBlack') : w < need ? t('tooFew', { n, have: w, need }) : null;
  return { b, w, problem, tight: !problem && (w < n * (s.handSize + 10) || b < 20) ? t('tight') : null };
}

export function Totals(app) {
  const x = totals(app);
  return h('div', { class: 'totals' },
    h('p', { class: 'totals__n' }, h('b', { class: 'totals__w' }, t('nWhite', { n: x.w })), h('b', { class: 'totals__b' }, t('nBlack', { n: x.b }))),
    (x.problem || x.tight) && h('p', { class: cx('totals__warn', x.problem && 'is-bad'), role: 'status' }, x.problem || x.tight));
}

const sample = (app, id) => {
  const p = getPack(id);
  if (!p) return null;
  const list = p.white.length ? p.white : p.black;
  app.samples[id] ??= Math.floor(Math.random() * list.length);
  const c = list[app.samples[id] % list.length];
  return (app.cardLang === 'ro' ? c[1] : c[0]) || c[0];
};

const DYES = 6;
/** A tuck box with one card sticking out. */
function DeckBox(app, { id, name, desc, icon, b, w, on, onclick, disabled, dye, note, remove }) {
  const text = sample(app, id);
  return h('div', { class: cx('deck', `deck--${dye % DYES}`, on && 'is-on', disabled && 'is-fixed'), key: id },
    h('div', { class: 'deck__card' }, text ? PaperText(text, app.cardLang) : h('span', { class: 'paper' }, h('span', { class: 'paper__text' }, t('loadingPack'))),
      text && h('button', { type: 'button', class: 'deck__peek', 'aria-label': t('anotherSample'), title: t('anotherSample'), onclick: () => { app.samples[id]++; app.update(); } }, Icon('refresh'))),
    h('button', { type: 'button', class: 'deck__box', 'aria-pressed': String(!!on), disabled: !!disabled, onclick },
      h('span', { class: 'deck__win' }, icon),
      h('span', { class: 'deck__name' }, name),
      h('span', { class: 'deck__desc' }, desc),
      h('span', { class: 'deck__n' }, h('span', null, t('nWhite', { n: w })), h('span', null, t('nBlack', { n: b }))),
      h('span', { class: 'deck__seal', 'aria-hidden': 'true' }, on ? Icon('check') : null)),
    note && h('span', { class: 'deck__note' }, note),
    remove);
}

export function Shelf(app) {
  const st = app.st, s = app.settings(), ctl = app.canControl(), canAdd = app.canAdd();
  const toggle = id => app.set({ packs: s.packs.includes(id) ? s.packs.filter(x => x !== id) : [...s.packs, id] });
  const base = builtIn();
  const single = s.custom.filter(c => c.b + c.w === 1), boxes = s.custom.filter(c => c.b + c.w > 1);
  const inRoom = new Set(s.custom.map(c => c.id));
  const mine = app.shelf.filter(p => !inRoom.has(p.id));
  const allOn = base.every(p => s.packs.includes(p.id));
  return h('section', { class: 'shelf', 'aria-label': t('packsTitle') },
    h('div', { class: 'shelf__head' }, h('h2', null, t('packsTitle')),
      h('p', { class: 'hint' }, ctl ? t('packsHint') : t('packsRead', { name: st.players[st.owner]?.name || '' })),
      ctl && !allOn && Btn({ label: t('allPacks'), kind: 'quiet', small: true, onclick: () => app.set({ packs: [...new Set([...s.packs, ...base.map(p => p.id)])] }) })),
    h('div', { class: 'decks' },
      base.map((p, i) => DeckBox(app, { id: p.id, name: nameOf(p.name), desc: nameOf(p.desc), icon: p.icon, b: p.black.length, w: p.white.length, on: s.packs.includes(p.id), disabled: !ctl, onclick: () => toggle(p.id), dye: i })),
      boxes.map((c, i) => DeckBox(app, { id: c.id, name: nameOf(c.name), desc: '', icon: getPack(c.id)?.icon || '📦', b: c.b, w: c.w, on: s.packs.includes(c.id), disabled: !ctl, onclick: () => toggle(c.id), dye: i + 3,
        remove: ctl && SureBtn(app, `rm-${c.id}`, { label: t('boxRemove'), icon: 'x', iconOnly: true, kind: 'quiet', small: true, cls: 'deck__rm', onclick: () => app.act({ type: 'removePack', id: c.id }) }) })),
      single.length > 0 && DeckBox(app, { id: single.at(-1).id, name: t('handWritten'), desc: t('handWrittenDesc'), icon: '✒️', b: single.reduce((a, c) => a + c.b, 0), w: single.reduce((a, c) => a + c.w, 0), on: single.some(c => s.packs.includes(c.id)), disabled: !ctl, dye: 5,
        onclick: () => { const ids = single.map(c => c.id), on = ids.some(x => s.packs.includes(x)); app.set({ packs: on ? s.packs.filter(x => !ids.includes(x)) : [...s.packs, ...ids] }); } })),
    h('div', { class: 'shelf__own' },
      h('h3', null, t('shelfTitle')),
      h('div', { class: 'row' },
        Btn({ label: t('importTitle'), icon: 'box', onclick: () => app.open('import', { from: app.dialog?.kind }), disabled: !canAdd && !app.st }),
        Btn({ label: t('myCards'), icon: 'pen', onclick: () => app.open('mine', { from: app.dialog?.kind }), count: app.myCards.length || undefined })),
      !canAdd && h('p', { class: 'hint' }, t('onlyOwnerAdds')),
      mine.length > 0 && h('p', { class: 'hint' }, t('shelfHint')),
      mine.length > 0 && h('div', { class: 'decks' }, mine.map((p, i) => DeckBox(app, {
        id: p.id, name: nameOf(p.name), desc: '', icon: p.icon, b: p.black.length, w: p.white.length, on: false, disabled: !canAdd || app.adding === p.id, dye: i + 1, note: app.adding === p.id ? t('sending', { a: 1, b: 1 }) : t('onShelf'),
        onclick: async () => { app.adding = p.id; app.update(); try { await app.addPacks([p]); } catch (e) { app.toast(app.errorText(e.key), true); } app.adding = null; app.update(); },
        remove: SureBtn(app, `sh-${p.id}`, { label: t('shelfRemove'), icon: 'x', iconOnly: true, kind: 'quiet', small: true, cls: 'deck__rm', onclick: async () => { const { shelfRemove } = await import('./ui-store.js'); await shelfRemove(p.id); app.loadShelf(); } }),
      })))));
}

const row = (label, control, hint) => h('div', { class: 'rule', key: label }, h('div', { class: 'rule__l' }, h('span', null, label), hint && h('small', null, hint)), control);
const secsText = v => (v ? t('seconds', { n: v }) : t('noTimer'));
const STEPS = [0, 30, 45, 60, 90, 120, 180, 300];

export function Rules(app) {
  const s = app.settings(), ro = !app.canControl();
  const time = (key, label) => {
    const i = Math.max(0, STEPS.findIndex(x => x >= s[key]));
    return row(label, ro ? h('b', { class: 'rule__v' }, secsText(s[key])) : Stepper({ label, value: i, text: secsText(s[key]), min: 0, max: STEPS.length - 1, onpick: v => app.set({ [key]: STEPS[v] }) }));
  };
  const swapKind = s.swap < 0 ? -1 : s.swap === 0 ? 0 : 1;
  const swapOpts = [[-1, t('swapUnlimited')], [1, t('swapLimited')], [0, t('swapOff')]];
  return h('section', { class: cx('rules', ro && 'is-ro'), 'aria-label': t('rulesTitle') },
    h('h2', null, t('rulesTitle')),
    row(t('handSize'), ro ? h('b', { class: 'rule__v' }, s.handSize) : Stepper({ label: t('handSize'), value: s.handSize, min: 4, max: 15, onpick: v => app.set({ handSize: v }) })),
    row(t('winScore'), ro ? h('b', { class: 'rule__v' }, s.winScore || t('endless')) : Stepper({ label: t('winScore'), value: s.winScore, text: s.winScore || t('endless'), min: 0, max: 50, onpick: v => app.set({ winScore: v }) })),
    row(t('maxPlayers'), ro ? h('b', { class: 'rule__v' }, s.maxPlayers) : Stepper({ label: t('maxPlayers'), value: s.maxPlayers, min: 3, max: 50, onpick: v => app.set({ maxPlayers: v }) })),
    row(t('swapRule'), ro ? h('b', { class: 'rule__v' }, swapKind === 1 ? `${s.swap} · ${t('swapPerRound')}` : swapOpts.find(o => o[0] === swapKind)[1])
      : h('div', { class: 'rule__c' }, Segmented({ label: t('swapRule'), value: swapKind, options: swapOpts, onpick: v => app.set({ swap: v === 1 ? 3 : v }) }),
        swapKind === 1 && Stepper({ label: t('swapPerRound'), value: s.swap, text: `${s.swap}`, min: 1, max: 20, onpick: v => app.set({ swap: v }) }))),
    row(t('openCards'), ro ? h('b', { class: 'rule__v' }, s.openCards !== false ? t('on') : t('off')) : Segmented({ label: t('openCards'), value: s.openCards !== false, options: [[true, t('on')], [false, t('off')]], onpick: v => app.set({ openCards: v }) })),
    time('submitSecs', t('submitTimer')), time('judgeSecs', t('judgeTimer')));
}

export const CodePanes = code => h('div', { class: 'code', role: 'img', 'aria-label': `${t('roomCode')}: ${[...code].join(' ')}` }, [...code].map((c, i) => h('span', { class: 'code__p', key: i }, h('span', { class: 'code__g' }, c))));
export const Share = app => h('div', { class: 'row' },
  Btn({ label: t('copy'), icon: 'copy', kind: 'main', onclick: app.copyLink }),
  navigator.share && matchMedia('(pointer: coarse)').matches && Btn({ label: t('share'), icon: 'out', onclick: () => navigator.share({ title: 'Mea Culpa', url: app.shareUrl() }).catch(() => {}) }));

export function Lobby(app) {
  const st = app.st, ctl = app.canControl(), here = isActiveCount(st), x = totals(app), missing = MIN_PLAYERS - here;
  const people = h('section', { class: 'people', 'aria-label': t('playersTitle') },
    h('h2', null, t('playersTitle'), h('span', { class: 'count' }, ` ${st.order.length} / ${app.settings().maxPlayers}`)),
    h('div', { class: 'arcade arcade--lobby' }, st.order.map(p => Pane(st, p, { me: app.myId(), onclick: () => app.open('players', { who: p }) }))));
  return [
    h('header', { class: 'bar' }, h('span', { class: 'bar__logo' }, 'Mea Culpa'), h('span', { class: 'bar__gap' }), Btn({ label: t('menu'), icon: 'menu', iconOnly: true, kind: 'quiet', onclick: () => app.open('menu') })),
    h('main', { class: 'lobby' },
      h('div', { class: 'lobby__side' },
        h('section', { class: 'gather' }, h('h1', { class: 'gather__t' }, t('gather')), CodePanes(st.room), Share(app)),
        people, Rules(app)),
      Shelf(app)),
    h('footer', { class: 'lobby__go' }, Totals(app),
      h('div', { class: 'lobby__start' },
        missing > 0 ? h('p', { class: 'hint' }, t('needMore', { n: missing })) : !ctl && h('p', { class: 'hint' }, t('waitStart', { name: st.players[st.owner]?.name || '' })),
        ctl && Btn({ label: t('start'), kind: 'main', cls: 'btn--big', disabled: missing > 0 || !!x.problem, busy: app.isBusy('start'), onclick: () => app.act({ type: 'start' }, s => s.phase !== 'lobby') }))),
  ];
}
