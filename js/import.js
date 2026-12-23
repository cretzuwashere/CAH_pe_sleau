// Card import: Google Sheets links, CSV/TSV, JSON or plain lines. No DOM. Imported text stays in the browser.
export const LIMITS = { perPack: 3000, total: 12000, text: 300 };

const fail = key => Object.assign(new Error(key), { key });
const BASE = 'https://docs.google.com/spreadsheets/d/';

export function parseSheetUrl(url) {
  const m = /docs\.google\.com\/spreadsheets\/d\/([\w-]{20,})/.exec(url || '');
  if (!m) return null;
  const gid = /[?#&]gid=(\d+)/.exec(url);
  return { id: m[1], gid: gid ? gid[1] : null };
}

async function get(url) {
  let r;
  try { r = await fetch(url, { credentials: 'omit' }); } catch { throw fail('offline'); }
  // A private sheet answers with a sign-in page instead of an error status.
  if (!r.ok || /accounts\.google\.com/.test(r.url)) throw fail('sheetPrivate');
  return r.text();
}

export async function listTabs(sheetId) {
  const html = await get(`${BASE}${sheetId}/htmlview`);
  const tabs = [...html.matchAll(/items\.push\(\{name: "((?:[^"\\]|\\.)*)".*?gid: "(\d+)"/g)]
    .map(m => ({ gid: m[2], name: unescapeJs(m[1]) }));
  return tabs.length ? tabs : [{ gid: '0', name: 'Sheet 1' }];
}

const unescapeJs = s => s
  .replace(/\\x([0-9a-f]{2})|\\u([0-9a-f]{4})/gi, (_, a, b) => String.fromCharCode(parseInt(a || b, 16)))
  .replace(/\\(.)/g, '$1');

export async function loadTab(sheetId, gid, name = '') {
  return rowsToSets(parseCsv(await get(`${BASE}${sheetId}/export?format=csv&gid=${gid}`)), name);
}

export function parseCsv(text, sep = ',') {
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const clean = s => String(s ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, ' ')
  .replace(/_+/g, '____').replace(/\s+/g, ' ').trim();
const blanks = s => (s.match(/____/g) || []).length;
const KIND = { prompt: 'b', black: 'b', call: 'b', question: 'b', response: 'w', white: 'w', answer: 'w' };
const kindOf = s => KIND[clean(s).toLowerCase().replace(/ cards?$/, '')];
const newSet = name => ({ name: clean(name).slice(0, 60) || 'Import', black: [], white: [], skipped: 0 });

function add(set, kind, en, ro, pick) {
  en = clean(en); ro = clean(ro) || en;
  if (!en || en.length > LIMITS.text || ro.length > LIMITS.text) { if (en) set.skipped++; return; }
  if (kind === 'w') { set.white.push([en, ro]); return; }
  const n = Math.max(blanks(en), blanks(ro), Number(pick) || 0, 1);
  // Three blanks or more do not fit the table; draw-and-pick specials are left out too.
  if (n > 2) { set.skipped++; return; }
  set.black.push([en, ro, n]);
}

// Typed sheets: a kind in one column (Prompt/Response), the text in the next one, "Set" rows starting a new set.
function rowsToSets(rows, name) {
  const col = [0, 1, 2, 3].find(c => rows.filter(r => kindOf(r[c] || '')).length >= 2);
  // No kind column: probably notes, not cards. `guess` tells the UI not to tick it by default.
  if (col === undefined) return linesToSets(rows.map(r => r[0] || ''), name).map(s => ({ ...s, guess: true }));
  const sets = [];
  let set = null;
  for (const r of rows) {
    const label = clean(r[col]).toLowerCase(), text = r[col + 1];
    if (label === 'set') { sets.push(set = newSet(text)); continue; }
    const kind = kindOf(r[col] || '');
    if (!kind) continue;
    if (!set) sets.push(set = newSet(name));
    const special = /pick\s*(\d)/i.exec(r[col + 2] || '');
    add(set, kind, text, '', special?.[1]);
  }
  return finish(sets);
}

function linesToSets(lines, name) {
  const set = newSet(name);
  for (const raw of lines) {
    const [en, ro] = raw.split('|');
    if (clean(en)) add(set, /_/.test(en) || /\?\s*$/.test(en) ? 'b' : 'w', en, ro);
  }
  return finish([set]);
}

function jsonToSets(data, name) {
  return finish((Array.isArray(data) ? data : [data]).map(p => {
    const title = typeof p?.name === 'object' ? p.name?.en || p.name?.ro : p?.name;
    const set = newSet(title || name);
    for (const [kind, list] of [['b', p?.black], ['w', p?.white]])
      for (const c of Array.isArray(list) ? list : []) {
        if (typeof c === 'string') add(set, kind, c);
        else if (Array.isArray(c)) add(set, kind, c[0], c[1], c[2]);
        else if (c && typeof c === 'object') add(set, kind, c.text, '', c.pick);
      }
    return set;
  }));
}

export function parseAny(text, filename = '') {
  const name = filename.replace(/\.\w+$/, '');
  const t = text.replace(/^\ufeff/, '').trim();
  if (/^[[{]/.test(t)) {
    let data;
    try { data = JSON.parse(t); } catch { throw fail('noCards'); }
    return jsonToSets(data, name);
  }
  if (/\.tsv$/i.test(filename) || /^[^\n]*\t/.test(t)) return rowsToSets(parseCsv(t, '\t'), name);
  if (/\.csv$/i.test(filename) || /^"?(set|prompt|response|black|white)\w*"?,/im.test(t)) return rowsToSets(parseCsv(t), name);
  return linesToSets(t.split('\n'), name);
}

const key = s => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}_]+/gu, ' ').trim();

function dedupe(set) {
  for (const k of ['black', 'white']) {
    const seen = new Set();
    set[k] = set[k].filter(c => { const id = key(c[0]) || c[0]; return !seen.has(id) && seen.add(id); });
  }
  return set;
}

function finish(sets) {
  const out = sets.map(dedupe).filter(s => s.black.length + s.white.length);
  if (!out.length) throw fail('noCards');
  return out;
}

export function mergeSets(sets, name) {
  return dedupe({
    name: clean(name) || sets[0]?.name || 'Import',
    black: sets.flatMap(s => s.black), white: sets.flatMap(s => s.white),
    skipped: sets.reduce((n, s) => n + (s.skipped || 0), 0),
  });
}

export async function toPack(set) {
  const n = set.black.length + set.white.length;
  if (!n) throw fail('noCards');
  if (n > LIMITS.perPack) throw fail('tooMany');
  const body = new TextEncoder().encode(JSON.stringify([set.name, set.black, set.white]));
  const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', body))].slice(0, 6)
    .map(b => b.toString(16).padStart(2, '0')).join('');
  return {
    id: `x-${hash}`, icon: '🗂️', name: { en: set.name, ro: set.name },
    desc: { en: 'Imported cards', ro: 'Cărți importate' }, black: set.black, white: set.white,
  };
}
