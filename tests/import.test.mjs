import test from 'node:test';
import assert from 'node:assert/strict';
import * as I from '../js/import.js';

test('sheet links', () => {
  const id = 'abcDEF_123-abcDEF_123-xyz';
  assert.deepEqual(I.parseSheetUrl(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=42`), { id, gid: '42' });
  assert.deepEqual(I.parseSheetUrl(`https://docs.google.com/spreadsheets/d/${id}/edit`), { id, gid: null });
  assert.equal(I.parseSheetUrl('https://example.com/x'), null);
});

test('typed csv with several sets, picks, quotes and line breaks', () => {
  const csv = 'Set,Goats,Special\n,About goats,\nPrompt,"My goat ate _______, again.",\nPrompt,Goat plus goat,PICK 2\nPrompt,_ _ _,\n' +
    'Response,"A ""polite"" goat\nin a hat.",\nresponse,A goat.,\nResponse,a goat,\nSet,Ducks,\nResponse,A duck.,\n';
  const [goats, ducks, ...rest] = I.parseAny(csv, 'farm.csv');
  assert.equal(rest.length, 0);
  assert.deepEqual(goats.black, [['My goat ate ____, again.', 'My goat ate ____, again.', 1], ['Goat plus goat', 'Goat plus goat', 2]]);
  assert.deepEqual(goats.white.map(c => c[0]), ['A "polite" goat in a hat.', 'A goat.']);
  assert.equal(goats.skipped, 1);
  assert.equal(ducks.name, 'Ducks');
});

test('plain lines, optional Romanian after a bar', () => {
  const [s] = I.parseAny('A goat. | O capră.\nWho let ____ in? | Cine a lăsat ____ înăuntru?\nWhy?\n\n', 'mine.txt');
  assert.deepEqual(s.white, [['A goat.', 'O capră.']]);
  assert.equal(s.black.length, 2);
});

test('a comma in plain lines is not csv', () => {
  assert.deepEqual(I.parseAny('Bread, butter and shame.\nA goat, briefly.')[0].white.length, 2);
});

test('json round trip keeps the id, edits change it', async () => {
  const [s] = I.parseAny('A goat.\nA duck.\n____ again?', 'a.txt');
  const p = await I.toPack(s);
  assert.match(p.id, /^x-[0-9a-f]{12}$/);
  assert.equal((await I.toPack(I.parseAny(JSON.stringify(p))[0])).id, p.id);
  s.white.push(['A cow.', 'O vacă.']);
  assert.notEqual((await I.toPack(s)).id, p.id);
});

test('merge removes duplicates; bad input throws a key', () => {
  const [a] = I.parseAny('A goat.\nA duck.'), [b] = I.parseAny('a goat\nA cow.');
  assert.equal(I.mergeSets([a, b], 'Farm').white.length, 3);
  for (const bad of ['', '{oops', '[]']) assert.throws(() => I.parseAny(bad), e => e.key === 'noCards');
});
