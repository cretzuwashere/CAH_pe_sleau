// Short synthesised sounds. Nothing is loaded; the audio context starts at the first tap.
let ctx = null, enabled = true;
export function setSound(v) { enabled = v; }
const start = () => { try { ctx ||= new AudioContext(); if (ctx.state === 'suspended') ctx.resume(); } catch { /* no audio here */ } };
addEventListener('pointerdown', start, { passive: true });
addEventListener('keydown', start, { passive: true });

function noise(len, freq, gain, at = 0, q = 0.9) {
  const n = Math.floor(ctx.sampleRate * len), buf = ctx.createBuffer(1, n, ctx.sampleRate), d = buf.getChannelData(0);
  for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n) ** 2;
  const src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = buf; f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q; g.gain.value = gain;
  src.connect(f).connect(g).connect(ctx.destination); src.start(ctx.currentTime + at);
}
function tone(freq, len, gain, at = 0) {
  const o = ctx.createOscillator(), g = ctx.createGain(), t0 = ctx.currentTime + at;
  o.frequency.value = freq;
  g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(gain, t0 + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t0 + len);
  o.connect(g).connect(ctx.destination); o.start(t0); o.stop(t0 + len + 0.05);
}
// A church bell is a stack of inharmonic partials.
const bell = (f, gain, at = 0) => [[0.5, 1.8], [1, 1.6], [1.19, 1.1], [1.5, 0.9], [2, 0.8], [2.74, 0.4]].forEach(([r, len], i) => tone(f * r, len, gain / (i + 1), at));

const SOUNDS = {
  tap: () => noise(0.05, 2600, 0.16),
  send: () => { noise(0.14, 1500, 0.22); noise(0.08, 500, 0.3, 0.1); },
  flip: () => { noise(0.07, 3200, 0.2); noise(0.09, 1100, 0.24, 0.07); },
  deal: () => [0, 0.06, 0.12].forEach(at => noise(0.06, 2400, 0.13, at)),
  discard: () => noise(0.22, 800, 0.24),
  turn: () => bell(523, 0.06),
  win: () => { bell(392, 0.1); bell(587, 0.07, 0.28); },
  over: () => { bell(294, 0.11); bell(392, 0.08, 0.5); bell(587, 0.07, 1); },
};
export function play(name) {
  if (!enabled || !ctx || ctx.state !== 'running') return;
  try { SOUNDS[name]?.(); } catch { /* sound is never essential */ }
}
