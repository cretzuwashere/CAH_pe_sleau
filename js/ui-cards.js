// The two physical card types: oxblood prompts and paper answers. Everything here takes plain text.
import { h, cx } from './ui-dom.js';
import { cardText, cardPick } from './cards/index.js';
import { t } from './i18n.js';

/** Long words get soft hyphens at syllable borders (after a vowel, or between two consonants), so narrow cards never cut a word at random. */
const V = 'aeiouyăâîAEIOUYĂÂÎ', C = 'bcdfghjklmnpqrsștțvwxz';
const OPEN = new RegExp(`([${V}])(?=[${C}][${V}])`, 'g'), CLOSED = new RegExp(`([${V}][${C}])(?=[bcdfgjkmnpqsștțvwxz][${V}])`, 'g');
const softWord = w => {
  const cut = (m, x, at) => (at + m.length > 1 && w.length - at - m.length > 1 ? `${m}\u00AD` : m);
  return w.replace(CLOSED, cut).split('\u00AD').map((part, i, all) => part.replace(OPEN, (m, x, at) => ((i || at) && (i < all.length - 1 || part.length - at > 2) ? `${m}\u00AD` : m))).join('\u00AD');
};
// "m-am", "într-un": a line never breaks inside a short hyphenated pair (word joiner after the hyphen).
const PAIR = /-(?=\p{L}{1,3}(?!\p{L}))|(?<=(?<!\p{L})\p{L}{1,3})-(?=\p{L})/gu;
export const soft = s => s.replace(PAIR, '-\u2060').replace(/\p{L}{10,}/gu, softWord);

/** Only a single final period goes; letter case and all other punctuation stay as written. */
export const asFill = s => (/[^.]\.$/.test(s) ? s.slice(0, -1) : s);

/** Prompt text cut at its blanks. Answers without a blank of their own get a line below the text. */
export function segments(text, answers = [], pick = 1) {
  const parts = text.split('____'), out = [];
  parts.forEach((p, i) => {
    if (p) out.push({ text: p });
    if (i < parts.length - 1) out.push({ slot: i, fill: answers[i] ? asFill(answers[i]) : null });
  });
  for (let i = parts.length - 1; i < pick; i++) out.push({ slot: i, own: true, fill: answers[i] || null });
  return out;
}

const sizeOf = n => (n < 45 ? 's' : n < 90 ? 'm' : n < 150 ? 'l' : n < 230 ? 'xl' : 'xxl');

/** The oxblood card. Answers appear as strips of paper pasted into the sentence, so a capital looks intended. */
export function Prompt({ text, answers = [], pick = 1, lang, nextSlot = -1, key, cls, foot, mount }) {
  const segs = segments(text, answers, pick);
  const n = segs.reduce((a, s) => a + (s.text || s.fill || '______').length, 0);
  return h('article', { class: cx('prompt', `prompt--${sizeOf(n)}`, cls), key, mount },
    h('p', { class: 'prompt__text', lang }, segs.map(s => {
      if (s.text) return soft(s.text);
      const cls = cx('blank', s.own && 'blank--own', s.fill && 'is-filled', !s.fill && s.slot === nextSlot && 'is-next');
      return s.fill
        ? h('span', { class: cls, key: `f${s.slot}${s.fill}` }, h('span', { class: 'strip' }, soft(s.fill)))
        : h('span', { class: cls, key: `e${s.slot}`, role: 'img', 'aria-label': t('blank') });
    })),
    foot);
}
export const PromptById = (id, lang, cards, opts) => Prompt({ text: cardText(id, lang), pick: cardPick(id), lang, answers: (cards || []).map(c => cardText(c, lang)), ...opts });

/** An answer on paper. */
export const PaperText = (s, lang, ...extra) => h('span', { class: cx('paper', s.length > 70 && 'paper--long', s.length > 120 && 'paper--xlong') },
  h('span', { class: 'paper__text', lang }, soft(s)), extra);
export const Paper = (id, lang, ...extra) => PaperText(cardText(id, lang), lang, ...extra);

export { cardText, cardPick };
