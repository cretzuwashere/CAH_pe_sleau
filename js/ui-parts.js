// Small shared pieces: icons, buttons, the candle, player panes.
import { h, cx } from './ui-dom.js';
import { t } from './i18n.js';

const ICONS = {
  menu: 'M4 7h16M4 12h16M4 17h16', pause: 'M8.5 5v14M15.5 5v14', play: 'M7 4.5v15l12-7.5z', scores: 'M5 20V11M12 20V4M19 20v-6',
  book: 'M12 6.5C10 5 7 4.5 4 4.5v13c3 0 6 .5 8 2 2-1.5 5-2 8-2v-13c-3 0-6 .5-8 2zM12 6.5v13',
  invite: 'M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3.5 20c0-4 3-6 6.5-6 1.2 0 2.3.2 3.2.7M18 13v7M14.5 16.5h7',
  sliders: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.7v4.6M9 14.7v4.6', swap: 'M4 8h13l-3.5-3.5M20 16H7l3.5 3.5', check: 'M5 12.5l4.5 4.5L19 7',
  x: 'M6 6l12 12M18 6L6 18', copy: 'M9 9h10v11H9zM5 15V4h10', refresh: 'M19 12a7 7 0 1 1-2-4.9M19 3.5V8h-4.5',
  sound: 'M4 10v4h3.5L12 18V6L7.5 10zM15.5 9.5c1 1.5 1 3.5 0 5M18 7.5c2 2.7 2 6.3 0 9', mute: 'M4 10v4h3.5L12 18V6L7.5 10zM16 10l4 4M20 10l-4 4',
  door: 'M13 4H6v16h7M10 12h10M16.5 8.5L20 12l-3.5 3.5', cross: 'M12 3.5v17M6.5 9h11', offline: 'M4 4l16 16M7.5 9A5 5 0 0 0 8 18h9.5M10.5 6.2A6 6 0 0 1 18 11.5a3.6 3.6 0 0 1 2.3 5.2',
  plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', up: 'M6 14.5l6-6 6 6', down: 'M6 9.5l6 6 6-6', skip: 'M6 5v14l9-7zM18 5v14', undo: 'M9 6l-4.5 4.5L9 15M5 10.5h9a4.8 4.8 0 0 1 0 9.5h-3',
  help: 'M9 9a3 3 0 1 1 4.5 2.6c-1 .6-1.5 1.2-1.5 2.4M12 17.6v.3', crown: 'M4 17.500L3 7.500l5 4L12 5l4 6.500 5-4-1 10zM5 20.500h14', face: 'M12 3.500c5 0 7.500 3 7.500 7.500 0 5.500-3.500 9.500-7.500 9.500S4.500 16.500 4.500 11c0-4.500 2.500-7.500 7.500-7.500zM9 10.500v.5M15 10.500v.5M9 15c1.800 1.400 4.200 1.400 6 0',
  hourglass: 'M7 4h10M7 20h10M8 4c0 5 8 6 8 16M16 4c0 5-8 6-8 16', file: 'M6 4h8l4 4v12H6zM14 4v4h4', send: 'M12 19V5M6 11l6-6 6 6',
  pen: 'M5 19l1-4L16.5 4.5l3 3L9 18zM14 7l3 3', box: 'M4 9l2-4h12l2 4v11H4zM4 9h16M10 12.5h4', link: 'M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.300l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.700l1-1', out: 'M12 4v11M7.5 8.500L12 4l4.5 4.500M5 15v5h14v-5', search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM15.3 15.300L20 20',
};
export const Icon = name => h('svg', { class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true', key: `i-${name}` }, h('path', { d: ICONS[name] }));

/** Buttons: kind is 'main', 'plain' or 'quiet'. */
export function Btn({ label, icon, onclick, kind = 'plain', disabled, busy, cls, key, title, pressed, small, iconOnly, id, count }) {
  return h('button', {
    type: 'button', id, key, class: cx('btn', `btn--${kind}`, small && 'btn--small', iconOnly && 'btn--icon', busy && 'is-busy', cls), onclick: disabled || busy ? null : onclick,
    disabled: !!disabled, 'aria-busy': busy ? 'true' : null, 'aria-pressed': pressed === undefined ? null : String(!!pressed), title: title || (iconOnly ? label : null), 'aria-label': iconOnly ? label : null,
  }, icon && Icon(icon), !iconOnly && h('span', { class: 'btn__t' }, label), count !== undefined && h('span', { class: 'btn__n' }, count));
}

/** A destructive button that asks once more, in place. */
export function SureBtn(app, id, opts) {
  const armed = app.armed === id;
  return Btn({ ...opts, key: opts.key ?? id, cls: cx(opts.cls, armed && 'is-armed'), label: armed ? (opts.iconOnly ? `${opts.label}?` : t('sure')) : opts.label, iconOnly: opts.iconOnly && !armed,
    onclick: () => {
      clearTimeout(app.armTimer);
      if (armed) { app.armed = null; opts.onclick(); } else { app.armed = id; app.armTimer = setTimeout(() => { app.armed = null; app.update(); }, 3500); }
      app.update();
    } });
}

/** Candle; as a timer it burns down (see tickClocks in ui.js). */
export const Candle = ({ deadline, total, cls } = {}) => h('div', { class: cx('candle', deadline && 'candle--timer', cls), key: deadline ? `c${deadline}` : `candle${cls || ''}`, 'data-deadline': deadline || null, 'data-total': total || null, 'aria-hidden': 'true' },
  h('span', { class: 'candle__flame' }), h('span', { class: 'candle__wax' }));

export function Segmented({ label, value, options, onpick, disabled, cls, key }) {
  return h('div', { class: cx('seg', cls), role: 'group', 'aria-label': label, key },
    options.map(([v, text, lang, off]) => h('button', { type: 'button', key: String(v), class: cx('seg__b', v === value && 'is-on'), 'aria-pressed': String(v === value), disabled: !!(disabled || off), lang, onclick: () => v !== value && onpick(v) }, text)));
}

export function Stepper({ label, value, text, min, max, step = 1, onpick, disabled }) {
  return h('div', { class: 'stepper', role: 'group', 'aria-label': label },
    Btn({ label: t('less'), icon: 'minus', iconOnly: true, kind: 'quiet', disabled: disabled || value <= min, onclick: () => onpick(Math.max(min, value - step)), key: 'm' }),
    h('output', { class: 'stepper__v' }, text ?? value),
    Btn({ label: t('moreOf'), icon: 'plus', iconOnly: true, kind: 'quiet', disabled: disabled || value >= max, onclick: () => onpick(Math.min(max, value + step)), key: 'p' }));
}

/** What a player is doing right now: one word for class names, icons and labels. */
export function statusOf(st, pid) {
  const p = st.players[pid], r = st.round;
  if (!p) return 'idle';
  if (!p.online) return 'offline';
  if (p.paused) return 'paused';
  if (!r || st.phase === 'lobby' || st.phase === 'over') return 'idle';
  if (st.phase === 'result' && r.winner === pid) return 'winner';
  if (r.judge === pid) return 'judge';
  if (r.subs[pid]) return st.phase === 'submit' ? 'answered' : 'idle';
  if (st.phase === 'submit') return r.players.includes(pid) ? 'thinking' : 'waiting';
  return r.players.includes(pid) ? 'idle' : 'waiting';
}
export const STATUS_TEXT = { judge: 'stJudge', answered: 'stAnswered', thinking: 'stThinking', paused: 'stPaused', offline: 'stOffline', waiting: 'stWaiting', idle: 'stIdle', winner: 'stWinner' };
export const STATUS_ICON = { judge: 'cross', answered: 'check', paused: 'pause', offline: 'offline', winner: 'check', waiting: 'hourglass' };

/** One lancet window per player: dark while thinking, lit when the answer is in. */
export function Pane(st, pid, { me, onclick, key, big } = {}) {
  const p = st.players[pid], s = statusOf(st, pid);
  return h(onclick ? 'button' : 'div', {
    type: onclick ? 'button' : null, key: key ?? pid, class: cx('pane', `is-${s}`, pid === me && 'is-me', big && 'pane--big'), onclick, 'data-pid': pid,
    'aria-label': onclick ? `${p.name}${pid === me ? ` (${t('you')})` : ''}, ${t('nSins', { n: p.score })}, ${t(STATUS_TEXT[s])}` : null,
  },
    h('span', { class: 'pane__win' }, h('span', { class: 'pane__glass' }, h('span', { class: 'pane__face' }, p.avatar))),
    STATUS_ICON[s] && h('span', { class: 'pane__state', key: s }, Icon(STATUS_ICON[s])),
    st.phase !== 'lobby' && h('span', { class: 'pane__score', key: `s${p.score}` }, p.score),
    h('span', { class: 'pane__name' }, p.name));
}

export const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const FACES = ['😈', '🦊', '🐸', '👹', '🦉', '🐷', '🧛', '🐙', '🤡', '🐺', '👽', '🐔', '🧟', '🦝', '🐍', '👻', '🦇', '🐻', '🦄', '🐧', '🤖', '😇', '🧙', '💀'];
export const cleanCode = s => (s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
export const goodCode = s => s.length === 5 && [...s].every(c => CODE_CHARS.includes(c));
export const isActiveCount = st => st.order.filter(p => st.players[p].online && !st.players[p].paused).length;
