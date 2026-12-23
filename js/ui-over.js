// Game over: the ranking and the confessions that won.
import { h, cx } from './ui-dom.js';
import { t, listNames } from './i18n.js';
import { Btn, Pane, Candle } from './ui-parts.js';
import { PromptById } from './ui-cards.js';

export const ranking = st => [...st.order].sort((a, b) => st.players[b].score - st.players[a].score || st.order.indexOf(a) - st.order.indexOf(b));
/** Winning combinations, newest first unless `best` puts the overall winners' ones first. */
export function Winners(app, { best = false } = {}) {
  const st = app.st, top = Math.max(0, ...st.order.map(p => st.players[p].score));
  const list = [...st.history].reverse();
  if (best) list.sort((a, b) => ((st.players[b.winner]?.score === top) - (st.players[a.winner]?.score === top)));
  if (!list.length) return h('p', { class: 'hint' }, t('historyEmpty'));
  return h('ol', { class: 'winners' }, list.map(x => {
    const w = st.players[x.winner];
    return h('li', { key: `${x.n}${x.black}` }, PromptById(x.black, app.cardLang, x.cards, { cls: 'prompt--mini', foot: h('p', { class: 'mini__by' }, w ? `${w.avatar} ${w.name}` : t('someoneLeft'), h('span', null, t('round', { n: x.n }))) }));
  }));
}

export function Over(app) {
  const st = app.st, rank = ranking(st), top = st.players[rank[0]]?.score ?? 0, first = rank.filter(p => st.players[p].score === top), ctl = app.canControl();
  // Podium order: second, first, third.
  const podium = [rank[1], rank[0], rank[2]].filter(Boolean);
  return [
    h('header', { class: 'bar' }, h('span', { class: 'bar__logo' }, 'Mea Culpa'), h('span', { class: 'bar__code bar__code--still' }, st.room), h('span', { class: 'bar__gap' }), Btn({ label: t('menu'), icon: 'menu', iconOnly: true, kind: 'quiet', onclick: () => app.open('menu') })),
    h('main', { class: 'over' },
      h('section', { class: 'over__rank' },
        h('p', { class: 'over__k' }, t(first.length > 1 ? 'overTie' : 'overTitle')),
        h('h1', { class: 'over__t' }, listNames(first.map(p => st.players[p].name))),
        h('div', { class: 'podium' }, podium.map(p => h('div', { key: p, class: cx('podium__s', `podium__s--${rank.indexOf(p) + 1}`) }, rank[0] === p && Candle(), Pane(st, p, { me: app.myId(), big: true })))),
        rank.length > 3 && h('ol', { class: 'ranks', start: '4' }, rank.slice(3).map((p, i) => h('li', { key: p, class: cx(p === app.myId() && 'is-me') }, h('span', { class: 'ranks__n' }, i + 4), h('span', { 'aria-hidden': 'true' }, st.players[p].avatar), h('b', null, st.players[p].name), h('span', { class: 'ranks__s' }, t('nSins', { n: st.players[p].score }))))),
        h('div', { class: 'over__go' }, ctl
          ? [Btn({ label: t('playAgain'), kind: 'main', cls: 'btn--big', icon: 'refresh', busy: app.isBusy('start'), onclick: () => app.act({ type: 'start' }, s => s.phase !== 'over') }), Btn({ label: t('changeBoxes'), icon: 'sliders', onclick: () => app.act({ type: 'backToLobby' }, s => s.phase !== 'over') })]
          : h('p', { class: 'hint' }, t('waitStart', { name: st.players[st.owner]?.name || '' })))),
      h('section', { class: 'over__best' }, h('h2', null, t('overBest')), Winners(app, { best: true }))),
  ];
}
