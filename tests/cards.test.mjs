import test from 'node:test';
import assert from 'node:assert/strict';
import { PACKS } from '../js/cards/index.js';

const blanks = s => (s.match(/_+/g) || []);
const norm = s => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, ' ').trim();

test('at least 1000 white cards in total', () => {
  const n = PACKS.reduce((a, p) => a + p.white.length, 0);
  assert.ok(n >= 1000, `only ${n}`);
});

for (const p of PACKS) {
  test(`pack ${p.id} is well formed`, () => {
    assert.ok(p.name.en && p.name.ro && p.desc.en && p.desc.ro && p.icon);
    for (const [en, ro, pick] of p.black) {
      const a = blanks(en), b = blanks(ro);
      assert.ok([...a, ...b].every(x => x === '____'), `blank length: ${en}`);
      assert.equal(a.length, b.length, `blank count differs: ${en} | ${ro}`);
      assert.equal(pick, Math.max(1, a.length), `pick: ${en}`);
      assert.ok(pick <= 2, `pick over 2: ${en}`);
    }
    for (const c of p.white) {
      assert.equal(c.length, 2, `white card shape: ${c}`);
      for (const s of c) {
        assert.ok(s && s === s.trim() && !s.includes('_'), `white text: ${s}`);
        assert.ok(/[.!?…"”]$/.test(s), `final period: ${s}`);
        assert.ok(s.length <= 120, `too long: ${s}`);
      }
    }
    for (const c of [...p.black, ...p.white]) assert.ok(!/[şţŞŢ]/.test(c[1]), `cedilla: ${c[1]}`);
  });
}

test('no duplicate cards across packs', () => {
  for (const kind of ['black', 'white']) for (const i of [0, 1]) {
    const seen = new Map();
    for (const p of PACKS) for (const c of p[kind]) {
      const k = norm(c[i]);
      assert.ok(!seen.has(k), `${kind} duplicate "${c[i]}" in ${p.id} and ${seen.get(k)}`);
      seen.set(k, p.id);
    }
  }
});
