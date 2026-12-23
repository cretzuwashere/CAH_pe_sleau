// Registry of card packs. Card ids look like "parents:w17" (pack id, then b or w plus the index).
import everyday from './everyday.js';
import work from './work.js';
import romania from './romania.js';
import internet from './internet.js';
import dark from './dark.js';
import religion from './religion.js';
import parents from './parents.js';
import jewish from './jewish.js';
import dictators from './dictators.js';
import wizards from './wizards.js';

export const PACKS = [everyday, work, romania, internet, dark, religion, parents, jewish, dictators, wizards];
const byId = new Map(PACKS.map(p => [p.id, p]));

export function getPack(id) { return byId.get(id); }

export function registerPack(pack) {
  if (!pack.id.startsWith('x-')) throw new Error('custom pack ids start with x-');
  const i = PACKS.findIndex(p => p.id === pack.id);
  if (i >= 0) PACKS[i] = pack; else PACKS.push(pack);
  byId.set(pack.id, pack);
  return pack;
}

function find(cardId) {
  const at = cardId.lastIndexOf(':');
  const pack = byId.get(cardId.slice(0, at));
  const list = pack && (cardId[at + 1] === 'b' ? pack.black : pack.white);
  return list ? list[Number(cardId.slice(at + 2))] : undefined;
}

export function cardText(cardId, lang = 'en') {
  const c = find(cardId);
  return c ? (lang === 'ro' ? c[1] : c[0]) || c[0] : '…';
}

export function cardPick(cardId) { return find(cardId)?.[2] || 1; }

export function packCards(packIds) {
  const out = { b: [], w: [] };
  for (const id of packIds) {
    const p = byId.get(id);
    if (!p) continue;
    p.black.forEach((_, i) => out.b.push(`${id}:b${i}`));
    p.white.forEach((_, i) => out.w.push(`${id}:w${i}`));
  }
  return out;
}
