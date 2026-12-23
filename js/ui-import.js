// Import screen: a Google Sheets link, a file or pasted text; tick sheets, then sets; one box or several.
import { h, cx } from './ui-dom.js';
import { t } from './i18n.js';
import { Btn, Icon, Segmented } from './ui-parts.js';
import { PaperText, Prompt } from './ui-cards.js';
import { LIMITS, parseSheetUrl, listTabs, loadTab, parseAny, mergeSets, toPack } from './import.js';
import { shelfPut } from './ui-store.js';

const MAX_FILE = 5_000_000;
const fresh = () => ({ src: 'link', url: '', text: '', tabs: [], loose: [], error: null, name: '', merge: true, stage: null, run: 0 });
const state = app => (app.imp ||= fresh());
const size = s => s.black.length + s.white.length;
const wrap = (sets, from) => sets.map((set, i) => ({ id: `${from}-${i}`, set, on: !set.guess }));

const allSets = im => [...im.tabs.flatMap(x => (x.on && x.sets) || []), ...im.loose];
const ticked = im => allSets(im).filter(x => x.on);

function fail(app, e) { const im = state(app); im.error = app.errorText(e.key || (e instanceof TypeError ? 'offline' : 'generic')); im.stage = null; app.update(); }

async function readLink(app) {
  const im = state(app), ref = parseSheetUrl(im.url);
  Object.assign(im, { tabs: [], loose: [], error: null });
  if (!ref) return fail(app, { key: 'badUrl' });
  const run = ++im.run;
  im.stage = t('reading'); app.update();
  try {
    const tabs = await listTabs(ref.id);
    if (run !== im.run) return;
    im.sheet = ref.id; im.stage = null;
    im.tabs = tabs.map(x => ({ ...x, on: false, sets: null, state: 'idle' }));
    // One sheet, or a link that points at one: look inside straight away.
    const first = im.tabs.find(x => x.gid === ref.gid && ref.gid !== '0') || (im.tabs.length === 1 ? im.tabs[0] : null);
    app.update();
    if (first) await tickTabs(app, [first]);
  } catch (e) { if (run === im.run) fail(app, e); }
}

/** Tick sheets and read the ones not read yet, three at a time. */
async function tickTabs(app, tabs) {
  const im = state(app), run = im.run, todo = tabs.filter(x => !x.sets && x.state !== 'empty');
  tabs.forEach(x => { if (x.state !== 'empty') x.on = true; });
  todo.forEach(x => { x.state = 'loading'; });
  im.error = null;
  let done = 0;
  const step = () => { im.stage = todo.length > 1 ? t('readingOf', { a: done, b: todo.length }) : null; app.update(); };
  step();
  const queue = [...todo];
  await Promise.all([1, 2, 3].map(async () => {
    for (let x; (x = queue.shift());) {
      try { x.sets = wrap(await loadTab(im.sheet, x.gid, x.name), x.gid); x.state = 'ready'; } catch (e) {
        x.on = false;
        if (e.key === 'noCards') x.state = 'empty'; else { x.state = 'idle'; if (run === im.run) im.error = app.errorText(e.key || 'generic'); }
      }
      done++;
      if (run === im.run) step();
    }
  }));
  if (run === im.run) { im.stage = null; app.update(); }
}

function readText(app, text, filename = '') {
  const im = state(app);
  Object.assign(im, { tabs: [], loose: [], error: null, stage: null });
  try { im.loose = wrap(parseAny(text, filename || `${t('boxDefault')}.txt`), 'x'); } catch (e) { return fail(app, e); }
  // What the person brought on purpose is ticked, even when it does not look like a card table.
  if (im.loose.length === 1) im.loose[0].on = true;
  app.update();
}
async function readFile(app, file) {
  if (!file) return;
  if (file.size > MAX_FILE) return fail(app, { key: 'fileTooBig' });
  readText(app, await file.text(), file.name);
}

/** Sets above the size of one box are cut into numbered parts. */
function cut(set) {
  if (size(set) <= LIMITS.perPack) return [set];
  const all = [...set.black.map(c => ['black', c]), ...set.white.map(c => ['white', c])], n = Math.ceil(all.length / LIMITS.perPack), parts = [];
  // Deal the cards round, so that every part has prompts and answers.
  for (let i = 0; i < n; i++) { const mine = all.filter((_, k) => k % n === i); parts.push({ name: `${set.name} ${i + 1}`, black: mine.filter(c => c[0] === 'black').map(c => c[1]), white: mine.filter(c => c[0] === 'white').map(c => c[1]) }); }
  return parts;
}

async function finish(app, toRoom) {
  const im = state(app), sets = ticked(im).map(x => x.set), total = sets.reduce((n, s) => n + size(s), 0);
  im.error = null; im.stage = t('reading'); app.update();
  try {
    const one = sets.length > 1 && im.merge && total <= LIMITS.perPack;
    const packs = [];
    for (const s of one ? [mergeSets(sets, im.name || t('boxDefault'))] : sets.flatMap(cut)) {
      const p = await toPack(sets.length === 1 && im.name.trim() ? { ...s, name: im.name.trim().slice(0, 60) } : s);
      if (!packs.some(x => x.id === p.id)) packs.push(p);
    }
    if (toRoom) await app.addPacks(packs, { progress: (a, b) => { im.stage = t('sending', { a, b }); app.update(); } });
    else { for (const p of packs) await shelfPut(p); await app.loadShelf(); }
    app.imp = fresh();
    if (app.dialog?.kind === 'import') app.close();
    app.toast(t(toRoom ? 'importDone' : 'shelfDone'));
  } catch (e) { fail(app, e); }
}

const counts = s => `${t('nWhite', { n: s.white.length })} · ${t('nBlack', { n: s.black.length })}`;
const pickLang = (app, c) => (app.cardLang === 'ro' ? c[1] : c[0]) || c[0];

function SetRow(app, x) {
  const { set } = x, step = Math.max(1, Math.floor(set.white.length / 3)), whites = [0, 1, 2].map(i => set.white[i * step]).filter(Boolean), black = set.black[Math.floor(set.black.length / 2)];
  return h('div', { class: cx('set', x.on && 'is-on'), key: x.id },
    h('label', { class: 'set__h' }, h('input', { type: 'checkbox', checked: x.on, onchange: e => { x.on = e.target.checked; app.update(); } }), h('b', null, set.name), h('span', { class: 'set__n' }, counts(set))),
    set.guess && h('p', { class: 'set__note' }, t('guess')),
    set.skipped > 0 && h('p', { class: 'set__note' }, t('skippedN', { n: set.skipped })),
    h('div', { class: 'set__s' }, black && Prompt({ text: pickLang(app, black), pick: black[2], lang: app.cardLang, cls: 'prompt--tiny' }), whites.map((c, i) => h('div', { key: i, class: 'set__p' }, PaperText(pickLang(app, c), app.cardLang)))));
}

function TabRow(app, x) {
  const busy = x.state === 'loading', empty = x.state === 'empty';
  return h('li', { key: x.gid }, h('label', { class: cx('tab', x.on && 'is-on', empty && 'is-empty') },
    h('input', { type: 'checkbox', checked: x.on, disabled: empty || busy, onchange: e => { if (e.target.checked) tickTabs(app, [x]); else { x.on = false; app.update(); } } }),
    h('span', { class: 'tab__n' }, x.name),
    h('span', { class: 'tab__s' }, busy ? t('tabLoading') : empty ? t('tabEmpty') : x.sets ? t('nSets', { n: x.sets.length }) : '')));
}

export function Import(app) {
  const im = state(app), sets = allSets(im), chosen = ticked(im), b = chosen.reduce((n, x) => n + x.set.black.length, 0), w = chosen.reduce((n, x) => n + x.set.white.length, 0);
  const tooMany = b + w > LIMITS.perPack, open = im.tabs.filter(x => x.state !== 'empty'), room = app.st && app.canAdd();
  const pick = src => { im.src = src; im.error = null; app.update(); };
  return h('div', { class: 'imp' },
    h('p', { class: 'hint' }, t('importText')),
    Segmented({ label: t('importTitle'), value: im.src, options: [['link', t('srcLink')], ['file', t('srcFile')], ['paste', t('srcPaste')]], onpick: pick, cls: 'imp__src' }),
    im.src === 'link' && h('form', { class: 'imp__in', key: 'link', onsubmit: e => { e.preventDefault(); readLink(app); } },
      h('div', { class: 'imp__row' },
        h('input', { class: 'field', type: 'url', inputmode: 'url', id: 'sheet-url', placeholder: 'https://docs.google.com/spreadsheets/d/…', 'aria-label': t('srcLink'), value: im.url, oninput: e => { im.url = e.target.value; app.update(); } }),
        Btn({ label: t('linkGo'), icon: 'search', kind: 'main', disabled: !im.url.trim(), onclick: () => readLink(app) })),
      h('p', { class: 'hint' }, t('linkHint'))),
    im.src === 'file' && h('label', { class: cx('drop', im.over && 'is-over'), key: 'file', ondragover: e => { e.preventDefault(); if (!im.over) { im.over = true; app.update(); } }, ondragleave: () => { im.over = false; app.update(); }, ondrop: e => { e.preventDefault(); im.over = false; readFile(app, e.dataTransfer.files[0]); } },
      Icon('file'), h('b', null, t('filePick')), h('span', null, t('fileDrop')), h('small', null, t('fileHint')),
      h('input', { type: 'file', class: 'sr', accept: '.json,.csv,.tsv,.txt,text/plain,text/csv,application/json', onchange: e => { readFile(app, e.target.files[0]); e.target.value = ''; } })),
    im.src === 'paste' && h('div', { class: 'imp__in', key: 'paste' },
      h('textarea', { class: 'field field--big', rows: '6', placeholder: t('pastePlaceholder'), 'aria-label': t('srcPaste'), spellcheck: 'false', value: im.text, oninput: e => { im.text = e.target.value; app.update(); } }),
      h('p', { class: 'hint' }, t('pasteHint')),
      Btn({ label: t('pasteGo'), icon: 'search', kind: 'main', disabled: !im.text.trim(), onclick: () => readText(app, im.text) })),
    im.error && h('p', { class: 'wrong wrong--box', role: 'alert', key: 'err' }, im.error),
    im.stage && h('p', { class: 'stagebar', role: 'status', key: 'stage' }, h('span', { class: 'spin' }), im.stage),
    im.tabs.length > 0 && h('section', { class: 'imp__tabs', key: 'tabs' }, h('div', { class: 'imp__h' }, h('h3', null, t('tabsTitle')), h('p', { class: 'hint' }, t('tabsHint')),
      open.length > 1 && open.some(x => !x.on) && Btn({ label: t('tabsAll'), small: true, kind: 'quiet', disabled: !!im.stage, onclick: () => tickTabs(app, open) })), h('ul', { class: 'tabs' }, im.tabs.map(x => TabRow(app, x)))),
    sets.length > 0 && h('section', { class: 'imp__sets', key: 'sets' }, h('h3', null, t('setsTitle')), h('div', { class: 'sets' }, sets.map(x => SetRow(app, x)))),
    sets.length > 0 && h('footer', { class: 'imp__go', key: 'go' },
      h('p', { class: 'imp__sum' }, chosen.length ? `${t('nSets', { n: chosen.length })}: ${t('nWhite', { n: w })}, ${t('nBlack', { n: b })}` : t('nothingTicked')),
      chosen.length > 1 && h('div', { class: 'imp__pack' }, h('span', null, t('packing')), Segmented({ label: t('packing'), value: im.merge && !tooMany, options: [[true, t('oneBox'), null, tooMany], [false, t('manyBoxes')]], onpick: v => { im.merge = v; app.update(); } }), tooMany && h('small', { class: 'hint' }, t('mustSplit', { n: LIMITS.perPack }))),
      (chosen.length === 1 || (chosen.length > 1 && im.merge && !tooMany)) && h('label', { class: 'imp__name' }, h('span', null, t('boxName')), h('input', { class: 'field', type: 'text', maxlength: '40', value: im.name, placeholder: chosen.length === 1 ? chosen[0].set.name : t('boxDefault'), oninput: e => { im.name = e.target.value; app.update(); } })),
      h('div', { class: 'row' },
        room && Btn({ label: t('importGo'), icon: 'plus', kind: 'main', disabled: !chosen.length, busy: !!im.stage, onclick: () => finish(app, true), key: 'room' }),
        Btn({ label: t('importShelf'), icon: 'box', kind: room ? 'plain' : 'main', disabled: !chosen.length || !!im.stage, onclick: () => finish(app, false), key: 'shelf' })),
      app.st && !room && h('p', { class: 'hint' }, t('onlyOwnerAdds'))));
}
