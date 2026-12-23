// Cards written by the player: the full editor and the quick "write a card" at the table.
import { h, cx } from './ui-dom.js';
import { t, getLang } from './i18n.js';
import { Btn, SureBtn, Icon, Segmented } from './ui-parts.js';
import { PaperText, Prompt } from './ui-cards.js';
import { PACKS, getPack, cardText, cardPick } from './cards/index.js';
import { parseAny, toPack, mergeSets } from './import.js';

const MAX = { w: 160, b: 240 };
const blanks = s => (s.match(/____/g) || []).length;
const tidy = s => s.normalize('NFC').replace(/[ŞşŢţ]/g, c => ({ Ş: 'Ș', ş: 'ș', Ţ: 'Ț', ţ: 'ț' })[c]).replace(/_{2,}/g, '____').replace(/\s+/g, ' ').trim();
const ended = s => (!s || /[.!?…"”»)]$/.test(s) ? s : `${s}.`);
const norm = s => s.toLowerCase().replace(/[^\p{L}\p{N}_]+/gu, ' ').trim();
const same = (a, b) => a.kind === b.kind && norm(a.en || a.ro) === norm(b.en || b.ro);
const blankDraft = kind => ({ kind, ro: '', en: '', id: null, error: null });
const langs = () => (getLang() === 'ro' ? ['ro', 'en'] : ['en', 'ro']);
const newId = () => crypto.randomUUID?.() || String(Math.random());

/** Check and clean what was typed. @returns {{card}|{error}} */
function check(d) {
  const ro = tidy(d.ro), en = tidy(d.en), any = [ro, en].filter(Boolean);
  if (!any.length) return { error: 'errEmpty' };
  if (d.kind === 'w') return any.some(blanks) ? { error: 'errAnswerBlank' } : { card: { kind: 'w', ro: ended(ro), en: ended(en) } };
  if (any.some(s => blanks(s) > 2)) return { error: 'errBlanks' };
  if (any.length === 2 && blanks(ro) !== blanks(en)) return { error: 'errSame' };
  return { card: { kind: 'b', ro, en } };
}
const toSet = (cards, name) => ({
  name, white: cards.filter(c => c.kind === 'w').map(c => [c.en || c.ro, c.ro || c.en]),
  black: cards.filter(c => c.kind === 'b').map(c => [c.en || c.ro, c.ro || c.en, Math.max(1, blanks(c.en || c.ro))]),
});

/** My cards that no custom box in this room contains yet. */
function notInRoom(app) {
  if (!app.st) return [];
  const have = new Set();
  for (const { id } of app.st.settings.custom) { const p = getPack(id); if (p && app.st.settings.packs.includes(id)) { p.white.forEach(c => have.add(`w${norm(c[0])}`)); p.black.forEach(c => have.add(`b${norm(c[0])}`)); } }
  return app.myCards.filter(c => !have.has(c.kind + norm(c.en || c.ro)));
}
async function addToRoom(app, cards, name) {
  const ed = app.ed;
  if (ed) ed.busy = true;
  app.update();
  try { await app.addPacks([await toPack(mergeSets([toSet(cards, name)], name))], { keep: false }); return true; } catch (e) { app.toast(app.errorText(e.key || 'generic'), true); return false; } finally { if (ed) ed.busy = false; app.update(); }
}

let promptFor = 0;
/** A prompt from the game to try an answer in: the one on the table, or any one-blank prompt. */
function stagePrompt(app, useTable) {
  const r = app.st?.round;
  if (useTable && r && promptFor === 0) return { text: cardText(r.black, app.cardLang), pick: cardPick(r.black) };
  const packs = PACKS.filter(p => !p.id.startsWith('x-')), all = packs.flatMap(p => p.black.filter(c => c[2] === 1 && c[0].includes('____')));
  const c = all[(promptFor * 37 + 11) % all.length];
  return { text: app.cardLang === 'ro' ? c[1] : c[0], pick: 1 };
}

function insertBlank(app, lang) {
  const el = document.getElementById(`ed-${lang}`), d = app.ed.draft, v = d[lang], a = el?.selectionStart ?? v.length, b = el?.selectionEnd ?? a;
  const left = v.slice(0, a), right = v.slice(b), text = `${left && !/\s$/.test(left) ? ' ' : ''}____`;
  d[lang] = left + text + (right && !/^[\s.,;:!?]/.test(right) ? ' ' : '') + right;
  d.error = null;
  app.update();
  app.afterRender.push(() => { const e = document.getElementById(`ed-${lang}`); e?.focus(); e?.setSelectionRange(a + text.length, a + text.length); });
}

function Editor(app) {
  const ed = app.ed, d = ed.draft, w = d.kind === 'w';
  const save = () => {
    const r = check(d);
    if (r.error) { d.error = r.error; return app.update(); }
    if (app.myCards.some(c => c.id !== d.id && same(c, r.card))) { d.error = 'errDup'; return app.update(); }
    app.saveCards(d.id ? app.myCards.map(c => (c.id === d.id ? { ...r.card, id: c.id } : c)) : [{ ...r.card, id: newId() }, ...app.myCards]);
    ed.draft = blankDraft(d.kind); promptFor++;
    app.afterRender.push(() => document.getElementById(`ed-${langs()[0]}`)?.focus());
  };
  const shown = (app.cardLang === 'ro' ? d.ro || d.en : d.en || d.ro).trim(), ghost = t(w ? 'phAnswer' : 'phPrompt'), text = shown ? (w ? ended(tidy(shown)) : tidy(shown)) : ghost, s = stagePrompt(app);
  return h('div', { class: 'ed' },
    h('form', { class: 'ed__form', onsubmit: e => { e.preventDefault(); save(); } },
      Segmented({ label: t('myCards'), value: d.kind, options: [['w', t('kindAnswer')], ['b', t('kindPrompt')]], onpick: k => { d.kind = k; d.error = null; app.update(); } }),
      langs().map((l, i) => h('div', { class: 'ed__f', key: l },
        h('label', { for: `ed-${l}` }, t(l === 'ro' ? 'inRo' : 'inEn'), i === 1 && h('small', null, t('oneIsEnough'))),
        h('textarea', { id: `ed-${l}`, class: 'field', rows: '2', lang: l, maxlength: String(MAX[d.kind]), value: d[l], placeholder: i ? '' : ghost,
          oninput: e => { d[l] = e.target.value; d.error = null; app.update(); }, onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } } }),
        !w && Btn({ label: t('insertBlank'), icon: 'plus', small: true, kind: 'quiet', onclick: () => insertBlank(app, l) }))),
      d.error && h('p', { class: 'wrong wrong--box', role: 'alert' }, t(d.error)),
      h('div', { class: 'row' }, Btn({ label: d.id ? t('saveCard') : t('addCard'), icon: 'check', kind: 'main', onclick: save }), d.id && Btn({ label: t('cancel'), kind: 'quiet', onclick: () => { ed.draft = blankDraft(d.kind); app.update(); } }))),
    h('div', { class: cx('ed__see', !shown && 'is-ghost') }, h('h3', null, t('preview')),
      w ? h('div', { class: 'ed__cards' }, h('div', { class: 'ed__paper' }, PaperText(text, app.cardLang)),
            h('div', { class: 'ed__in' }, Prompt({ text: s.text, pick: s.pick, lang: app.cardLang, answers: [text], cls: 'prompt--mini' }), Btn({ label: t('otherPrompt'), icon: 'refresh', kind: 'quiet', small: true, onclick: () => { promptFor++; app.update(); } })))
        : Prompt({ text, pick: Math.max(1, blanks(text)), lang: app.cardLang, cls: 'prompt--mini' })));
}

function download(app) {
  const s = toSet(app.myCards, t('cardsBy', { name: app.player.name || 'Mea Culpa' })), url = URL.createObjectURL(new Blob([JSON.stringify(s, null, 1)], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: 'mea-culpa-cards.json' });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
async function upload(app, file) {
  if (!file) return;
  try {
    const got = parseAny(await file.text(), file.name).flatMap(s => [...s.white.map(c => ({ kind: 'w', en: c[0], ro: c[1] })), ...s.black.map(c => ({ kind: 'b', en: c[0], ro: c[1] }))]);
    const have = new Set(app.myCards.map(c => c.kind + norm(c.en || c.ro))), add = got.filter(c => !have.has(c.kind + norm(c.en || c.ro)));
    app.saveCards([...add.map(c => ({ ...c, id: newId() })), ...app.myCards]);
    app.toast(t('importedN', { n: add.length }));
  } catch (e) { app.toast(app.errorText(e.key || 'generic'), true); }
}

export function Mine(app) {
  const ed = (app.ed ||= { draft: blankDraft('w'), find: '', busy: false }), find = norm(ed.find), cards = app.myCards, fresh = notInRoom(app);
  const list = find ? cards.filter(c => norm(`${c.en} ${c.ro}`).includes(find)) : cards;
  return h('div', { class: 'mine' },
    h('p', { class: 'hint' }, t('myCardsHint')),
    Editor(app),
    h('section', { class: 'mine__list' },
      h('div', { class: 'mine__h' },
        cards.length > 5 && h('label', { class: 'find' }, Icon('search'), h('input', { class: 'field', type: 'search', placeholder: t('search'), 'aria-label': t('search'), value: ed.find, oninput: e => { ed.find = e.target.value; app.update(); } })),
        h('span', { class: 'count' }, t('nCards', { n: cards.length })),
        h('span', { class: 'bar__gap' }),
        cards.length > 0 && Btn({ label: t('exportJson'), icon: 'out', small: true, kind: 'quiet', onclick: () => download(app) }),
        h('label', { class: 'btn btn--quiet btn--small' }, Icon('file'), h('span', { class: 'btn__t' }, t('importJson')), h('input', { type: 'file', class: 'sr', accept: '.json,.csv,.tsv,.txt', onchange: e => { upload(app, e.target.files[0]); e.target.value = ''; } }))),
      list.length ? h('ul', { class: 'mycards' }, list.slice(0, 200).map(c => {
        const text = (app.cardLang === 'ro' ? c.ro : c.en) || c.en || c.ro;
        return h('li', { key: c.id, class: cx('mycard', ed.draft.id === c.id && 'is-edit') },
          c.kind === 'w' ? h('div', { class: 'mycard__p' }, PaperText(text, app.cardLang)) : Prompt({ text, pick: Math.max(1, blanks(text)), lang: app.cardLang, cls: 'prompt--tiny' }),
          h('div', { class: 'mycard__do' },
            Btn({ label: t('editCard'), icon: 'pen', iconOnly: true, kind: 'quiet', small: true, onclick: () => { ed.draft = { ...c, error: null }; app.update(); app.afterRender.push(() => document.getElementById(`ed-${langs()[0]}`)?.focus()); } }),
            SureBtn(app, `del-${c.id}`, { label: t('deleteCard'), icon: 'x', iconOnly: true, kind: 'quiet', small: true, onclick: () => { if (ed.draft.id === c.id) ed.draft = blankDraft(c.kind); app.saveCards(app.myCards.filter(x => x.id !== c.id)); } })));
      })) : h('p', { class: 'hint' }, t(cards.length ? 'noneFound' : 'noneYet')),
      list.length > 200 && h('p', { class: 'hint' }, t('more', { n: list.length - 200 }))),
    app.st && cards.length > 0 && h('footer', { class: 'mine__go' }, app.canAdd()
      ? Btn({ label: fresh.length ? t('addToRoom', { n: fresh.length }) : t('allInRoom'), icon: fresh.length ? 'plus' : 'check', kind: 'main', disabled: !fresh.length, busy: ed.busy, onclick: async () => { if (await addToRoom(app, fresh, t('cardsBy', { name: app.player.name }))) app.toast(t('importDone')); } })
      : h('p', { class: 'hint' }, t('onlyOwnerAdds'))));
}

export function Quick(app) {
  const qk = (app.quick ||= { text: '', error: null, busy: false }), s = stagePrompt(app, true), shown = tidy(qk.text);
  const go = async () => {
    const r = check({ kind: 'w', ro: qk.text, en: '' });
    if (r.error) { qk.error = r.error; return app.update(); }
    if (qk.busy) return;
    qk.busy = true;
    const ok = await addToRoom(app, [r.card], app.player.name);
    qk.busy = false;
    if (!ok) return;
    if (!app.myCards.some(c => same(c, r.card))) app.saveCards([{ ...r.card, id: newId() }, ...app.myCards]);
    app.quick = null; promptFor = 0;
    if (app.dialog?.kind === 'quick') app.close();
    app.toast(t('quickDone'));
  };
  return h('form', { class: 'quick stack', onsubmit: e => { e.preventDefault(); go(); } },
    h('p', { class: 'hint' }, t('quickText')),
    Prompt({ text: s.text, pick: s.pick, lang: app.cardLang, answers: shown ? [ended(shown)] : [], nextSlot: 0, cls: 'prompt--mini' }),
    h('div', { class: 'quick__card' }, h('textarea', { class: 'quick__in', id: 'quick', rows: '3', maxlength: String(MAX.w), lang: app.cardLang, 'aria-label': t('quickLabel'), placeholder: t('phAnswer'), value: qk.text, autofocus: true,
      oninput: e => { qk.text = e.target.value.replace(/\n/g, ' '); qk.error = null; app.update(); }, onkeydown: e => { if (e.key === 'Enter') { e.preventDefault(); go(); } } })),
    qk.error && h('p', { class: 'wrong wrong--box', role: 'alert' }, t(qk.error)),
    h('div', { class: 'row' }, Btn({ label: t('quickGo'), icon: 'swap', kind: 'main', busy: qk.busy, disabled: !shown, onclick: go }), Btn({ label: t('otherPrompt'), icon: 'refresh', kind: 'quiet', onclick: () => { promptFor++; app.update(); } })));
}
