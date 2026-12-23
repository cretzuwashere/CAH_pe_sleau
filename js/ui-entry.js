// Entry screen: the first thing a player does is fill in a blank.
import { h, cx } from './ui-dom.js';
import { t, getLang } from './i18n.js';
import { Btn, Candle, Segmented, FACES, cleanCode, goodCode } from './ui-parts.js';


export const LangSwitch = app => Segmented({ label: t('language'), value: getLang(), options: [['ro', 'Română', 'ro'], ['en', 'English', 'en']], onpick: app.setUiLang, cls: 'seg--bare' });

/** The oxblood card whose blank is the player's name. */
export function NameCard(app, onenter) {
  return h('div', { class: cx('prompt', 'prompt--name', app.nameMissing && 'is-wrong') },
    h('label', { class: 'prompt__text' },
      h('span', null, t('confessBefore'), ' '),
      h('input', {
        class: 'name-blank', id: 'name', type: 'text', maxlength: '18', autocomplete: 'nickname', spellcheck: 'false', enterkeyhint: 'go',
        placeholder: t('yourName'), 'aria-label': t('yourName'), value: app.player.name,
        style: { '--w': `${Math.max(9, app.player.name.length + 1)}ch` },
        oninput: e => { app.player.name = e.target.value.replace(/\s+/g, ' ').slice(0, 18); app.nameMissing = false; app.update(); },
        onkeydown: e => { if (e.key === 'Enter') onenter(); },
      }),
      h('span', null, ' ', t('confessAfter'))),
    app.nameMissing && h('p', { class: 'wrong', role: 'alert' }, t('nameNeeded')));
}
export const Faces = app => h('div', { class: 'faces', role: 'radiogroup', 'aria-label': t('pickAvatar') }, FACES.map(f => h('button', {
  type: 'button', class: cx('face', f === app.player.avatar && 'is-on'), role: 'radio', 'aria-checked': String(f === app.player.avatar), key: f, 'aria-label': f,
  onclick: () => { app.player.avatar = f; app.update(); } }, f)));

function named(app, go) {
  app.player.name = app.player.name.trim();
  if (!app.player.name) { app.nameMissing = true; app.update(); app.afterRender.push(() => document.getElementById('name')?.focus()); return; }
  go();
}

export function Entry(app) {
  const linked = goodCode(app.code) ? app.code : null;
  const enterCode = () => {
    if (!goodCode(app.codeDraft)) { app.codeBad = true; app.update(); document.getElementById('code')?.focus(); return; }
    named(app, () => app.connect(app.codeDraft));
  };
  const main = linked ? () => named(app, () => app.connect(linked)) : goodCode(app.codeDraft) ? enterCode : () => named(app, app.create);
  const last = !linked && app.last && Date.now() - app.last.at < 864e5 && app.player.name ? app.last.room : null;
  return [
    h('header', { class: 'entry__top' }, LangSwitch(app)),
    h('main', { class: 'entry' },
      h('div', { class: 'entry__title' }, Candle({ cls: 'candle--big' }), h('h1', { class: 'logo' }, 'Mea Culpa'), Candle({ cls: 'candle--short' }), h('p', { class: 'entry__tag' }, t('tagline'))),
      h('div', { class: 'entry__who' }, NameCard(app, main), Faces(app)),
      linked
        ? h('div', { class: 'entry__go', key: 'linked' },
            h('div', { class: 'choice choice--one' },
              h('p', { class: 'choice__q' }, t('invitedTo')),
              h('p', { class: 'choice__code' }, linked),
              Btn({ label: t('enterRoom', { code: linked }), kind: 'main', icon: 'door', onclick: main })),
            Btn({ label: t('otherRoom'), kind: 'quiet', onclick: () => { app.code = ''; history.replaceState(null, '', location.pathname + location.search); app.update(); } }))
        : h('div', { class: 'entry__go', key: 'home' },
            last && h('button', { type: 'button', class: 'choice choice--resume', key: 'last', onclick: () => named(app, () => app.connect(last)) },
              h('b', null, t('resumeRoom', { code: last })), h('span', null, t('resumeHint'))),
            h('button', { type: 'button', class: 'choice choice--create', key: 'create', onclick: () => named(app, app.create) },
              h('b', null, t('createRoom')), h('span', null, t('createHint'))),
            h('div', { class: 'choice choice--code', key: 'code' },
              h('label', { for: 'code' }, h('b', null, t('haveCode'))),
              h('div', { class: 'choice__row' },
                h('input', { id: 'code', class: 'code-in', type: 'text', maxlength: '9', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'ABCDE', 'aria-label': t('codeLabel'), value: app.codeDraft,
                  oninput: e => { const m = /#([A-Za-z0-9]{5})\s*$/.exec(e.target.value); app.codeDraft = cleanCode(m ? m[1] : e.target.value); app.codeBad = false; app.update(); },
                  onpaste: e => { const m = /#([A-Za-z0-9]{5})\s*$/.exec(e.clipboardData?.getData('text') || ''); if (m) { e.preventDefault(); app.codeDraft = cleanCode(m[1]); app.update(); } },
                  onkeydown: e => { if (e.key === 'Enter') enterCode(); } }),
                Btn({ label: t('enter'), kind: 'ink', onclick: enterCode })),
              app.codeBad && h('p', { class: 'wrong wrong--ink', role: 'alert' }, t('codeBad'))))),
    h('footer', { class: 'entry__foot' }, h('p', null, t('adults')),
      Btn({ label: t('howTo'), icon: 'help', kind: 'quiet', small: true, onclick: () => app.open('how') }),
      Btn({ label: t('myCards'), icon: 'pen', kind: 'quiet', small: true, onclick: () => app.open('mine') })),
  ];
}

export function Joining(app) {
  if (app.problem) {
    const missing = app.problem === 'roomNotFound';
    return h('main', { class: 'door' }, Candle({ cls: 'candle--out' }),
      h('h1', { class: 'door__t' }, missing ? t('roomNotFoundTitle', { code: app.room }) : app.errorText(app.problem)),
      missing && h('p', null, t('roomNotFoundText')),
      h('div', { class: 'row' }, Btn({ label: t('tryAgain'), kind: 'main', icon: 'refresh', onclick: () => app.connect(app.room) }), Btn({ label: t('back'), onclick: app.leave })));
  }
  return h('main', { class: 'door', 'aria-live': 'polite' }, Candle({ cls: 'candle--big' }),
    h('h1', { class: 'door__t' }, app.creating ? t('creating') : t('knocking', { code: app.room })), h('p', null, t('knockHint')),
    Btn({ label: t('cancel'), kind: 'quiet', onclick: app.stepBack }));
}
export const Gone = app => h('main', { class: 'door' }, Candle({ cls: 'candle--out' }),
  h('h1', { class: 'door__t' }, t(`e_${app.problem}`)), h('p', null, t(app.problem === 'openedElsewhere' ? 'elsewhereText' : 'kickedText', { code: app.room })),
  h('div', { class: 'row' }, Btn({ label: t('joinAgain'), kind: 'main', icon: 'door', onclick: () => app.connect(app.room) }), Btn({ label: t('back'), onclick: app.leave })));
