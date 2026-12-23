// Everything that opens over the table. One native <dialog> at a time.
import { h, cx, render } from './ui-dom.js';
import { t, getLang } from './i18n.js';
import { Btn, SureBtn, Icon, Segmented, statusOf, STATUS_TEXT } from './ui-parts.js';
import { NameCard, Faces } from './ui-entry.js';
import { Shelf, Rules, Totals, CodePanes, Share } from './ui-lobby.js';
import { Winners, ranking } from './ui-over.js';
import { Import } from './ui-import.js';
import { Mine, Quick } from './ui-mine.js';

function Menu(app) {
  const st = app.st, inGame = st && ['submit', 'judge', 'result'].includes(st.phase), ctl = st && app.canControl(), me = st && app.me();
  const go = (label, icon, onclick, key) => h('button', { type: 'button', class: 'menu__b', key: key || label, onclick }, Icon(icon), h('span', null, label));
  const act = a => () => { app.act(a); app.close(); };
  return h('div', { class: 'menu' },
    h('div', { class: 'menu__g' },
      inGame && (me.paused ? go(t('imBack'), 'play', act({ type: 'resume' }), 'pause') : go(t('takeBreak'), 'pause', act({ type: 'pause' }), 'pause')),
      go(t('invite'), 'invite', () => app.open('invite')),
      go(t('scores'), 'scores', () => app.open('players')),
      st.phase !== 'lobby' && go(t('history'), 'book', () => app.open('history')),
      st.phase !== 'lobby' && go(t('settings'), 'sliders', () => app.open('settings')),
      app.canAdd() && inGame && go(t('quickTitle'), 'pen', () => app.open('quick')),
      go(t('myCards'), 'box', () => app.open('mine')),
      go(t('editMe'), 'face', () => app.open('me')),
      go(t('howTo'), 'help', () => app.open('how'))),
    h('div', { class: 'menu__set' },
      h('div', { class: 'rule' }, h('span', { class: 'rule__l' }, t('cardLanguage')), Segmented({ label: t('cardLanguage'), value: app.cardLang, options: [['ro', 'Română', 'ro'], ['en', 'English', 'en']], onpick: app.setCardLang })),
      h('div', { class: 'rule' }, h('span', { class: 'rule__l' }, t('uiLanguage')), Segmented({ label: t('uiLanguage'), value: getLang(), options: [['ro', 'Română', 'ro'], ['en', 'English', 'en']], onpick: app.setUiLang })),
      h('div', { class: 'rule' }, h('span', { class: 'rule__l' }, t('sound')), Segmented({ label: t('sound'), value: app.sound, options: [[true, t('on')], [false, t('off')]], onpick: app.setSound }))),
    ctl && inGame && h('div', { class: 'menu__host' }, h('h3', null, t('hostTools')), h('div', { class: 'row' },
      st.phase === 'submit' && Btn({ label: t('skipBlack'), icon: 'refresh', small: true, onclick: act({ type: 'skipBlack' }), key: 'sb' }),
      SureBtn(app, 'skipRound', { label: t('skipRound'), icon: 'skip', small: true, onclick: act({ type: 'skipRound' }) }),
      SureBtn(app, 'toLobby', { label: t('toLobby'), icon: 'box', small: true, onclick: act({ type: 'backToLobby' }) }))),
    h('div', { class: 'row menu__end' }, SureBtn(app, 'leave', { label: t('leave'), icon: 'door', kind: 'quiet', onclick: app.leave })));
}

function Players(app, d) {
  const st = app.st, ctl = app.canControl();
  return h('ul', { class: 'people-list' }, ranking(st).map(p => {
    const x = st.players[p], s = statusOf(st, p), mine = p === app.myId();
    return h('li', { key: p, class: cx('person', d.who === p && 'is-who', mine && 'is-me') },
      h('span', { class: 'person__a', 'aria-hidden': 'true' }, x.avatar),
      h('span', { class: 'person__n' }, h('b', null, x.name, mine && ` (${t('you')})`), h('small', null, p === st.owner && h('i', { class: 'tag' }, t('stOwner')), t(STATUS_TEXT[s]))),
      st.phase !== 'lobby' && h('span', { class: 'person__s' }, t('nSins', { n: x.score })),
      h('span', { class: 'person__do' },
        mine && Btn({ label: t('editMe'), icon: 'pen', iconOnly: true, kind: 'quiet', small: true, onclick: () => app.open('me') }),
        ctl && p !== st.owner && SureBtn(app, `own-${p}`, { label: t('makeOwner'), icon: 'crown', iconOnly: true, kind: 'quiet', small: true, onclick: () => app.act({ type: 'makeOwner', target: p }) }),
        ctl && !mine && SureBtn(app, `kick-${p}`, { label: t('kick'), icon: 'x', iconOnly: true, kind: 'quiet', small: true, onclick: () => app.act({ type: 'kick', target: p }) })));
  }));
}

function Me(app) {
  const ok = () => { const name = app.player.name.trim(); if (!name) { app.nameMissing = true; return app.update(); } app.player.name = name; app.remember(); app.act({ type: 'rename', name, avatar: app.player.avatar }); app.close(); };
  return h('div', { class: 'stack' }, NameCard(app, ok), Faces(app), h('div', { class: 'row' }, Btn({ label: t('save'), kind: 'main', icon: 'check', onclick: ok })));
}

const How = () => h('div', { class: 'stack how' }, h('ol', null, ['how1', 'how2', 'how3', 'how4', 'how5'].map(k => h('li', { key: k }, t(k)))), matchMedia('(pointer: fine)').matches && h('p', { class: 'hint' }, t('keys')));
const Invite = app => h('div', { class: 'stack invite' }, h('p', null, t('inviteText')), CodePanes(app.room), h('p', { class: 'invite__url' }, app.shareUrl()), Share(app));
const Settings = app => h('div', { class: 'stack' }, h('p', { class: 'hint' }, app.canControl() ? t('settingsLive') : t('settingsRead', { name: app.st.players[app.st.owner]?.name || '' })), Totals(app), Shelf(app), Rules(app));

const KINDS = {
  menu: ['menu', Menu], players: ['scoresTitle', Players], history: ['history', app => Winners(app)], invite: ['inviteTitle', Invite], settings: ['settings', Settings],
  how: ['howTo', How], me: ['editMe', Me], import: ['importTitle', Import], mine: ['myCards', Mine], quick: ['quickTitle', Quick],
};
const NEEDS_ROOM = new Set(['menu', 'players', 'history', 'invite', 'settings', 'me', 'quick']);

export function Dialog(app, host) {
  const d = app.dialog;
  if (!d || (NEEDS_ROOM.has(d.kind) && !app.me())) return render(host);
  const [title, View] = KINDS[d.kind];
  render(host, h('dialog', {
    class: cx('dlg', `dlg--${d.kind}`), key: d.kind, 'aria-labelledby': 'dlg-t',
    mount: el => el.showModal(), oncancel: e => { e.preventDefault(); app.close(); },
    onmousedown: e => { if (e.target === e.currentTarget) app.close(); },
  }, h('div', { class: 'dlg__in' },
    h('header', { class: 'dlg__h' }, h('h2', { id: 'dlg-t', tabindex: '-1', autofocus: true }, t(title)), Btn({ label: t('close'), icon: 'x', iconOnly: true, kind: 'quiet', onclick: app.close })),
    h('div', { class: 'dlg__b' }, View(app, d)))));
}
