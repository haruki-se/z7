import test from 'node:test';
import assert from 'node:assert/strict';
import {FeatureExtractor, MotionMapper, DEFAULT_CONFIG, estimateTempo, makeDemo, spectralCentroid, validateConfig} from '../analysis.js';
import {strum, voicing, makeChordDemo} from '../chord-demo.js';
const rate = 48000, size = 2048;
const sine = (frequency, amplitude = .5) => Float32Array.from({length: size}, (_, i) => amplitude * Math.sin(2 * Math.PI * frequency * i / rate));

test('known sine: RMS, peak, and FFT centroid represent the input', () => {
  const f = new FeatureExtractor(rate).analyze(sine(750), .05);
  assert(Math.abs(f.db - -9.03) < .1);
  assert(Math.abs(f.peak - .5) < .001);
  assert(Math.abs(f.centroid - 750) < 5);
  assert.equal(f.clipped, false);
  assert(Math.abs(spectralCentroid(sine(3000), rate) - 3000) < 5);
});
test('silence has no tempo, onset, or spectral centroid', () => {
  const extractor = new FeatureExtractor(rate);
  for (let t = 0; t < 5; t += .025) {
    const f = extractor.analyze(new Float32Array(size), t);
    assert.equal(f.bpm, null); assert.equal(f.onset, false); assert.equal(f.centroid, null);
  }
});
test('120 BPM demo yields repeated attacks and stable tempo', () => {
  const extractor = new FeatureExtractor(rate), demo = makeDemo(rate);
  let f, maxBpm = 0;
  for (let start = 0; start + size <= demo.length; start += 1024) {
    f = extractor.analyze(demo.subarray(start, start + size), (start + size) / rate);
    if (f.bpm) maxBpm = f.bpm;
  }
  assert(f.onsetCount >= 14 && f.onsetCount <= 17, `attack count: ${f.onsetCount}`);
  assert(Math.abs(maxBpm - 120) < 5, `BPM: ${maxBpm}`);
  for (let t = 8; t < 11; t += .025) f = extractor.analyze(new Float32Array(size), t);
  assert.equal(f.bpm, null, 'old tempo must expire');
});
// Strummed chords: each strum takes over strings that are still ringing, so the level hardly rises (the level
// attacks found 1-13 of the strums); the tempo comes from the strums found in the spectrum.
const strummed = (bpm, positions, {jitter = .01, bars = 4, seed = 3} = {}) => {
  const beat = 60 / bpm, samples = new Float32Array(Math.round((bars * 4 * beat + 1.5) * rate)), list = [];
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  for (let b = 0; b < bars; b++) for (const p of positions) list.push({at: .2 + (b * 4 + p) * beat + (random() - .5) * 2 * jitter, root: [0, 7, 9, 5][b % 4], down: Number.isInteger(p)});
  list.forEach((s, i) => strum(samples, rate, s.at, voicing(s.root, s.root === 9 ? 'min' : 'maj'), {down: s.down, gain: s.down ? .12 : .1, until: (list[i + 1]?.at ?? s.at + 2) + .02}));
  return samples;
};
const tempoOf = samples => {
  const extractor = new FeatureExtractor(rate), shown = [];
  for (let start = 0; start + size <= samples.length; start += 1024) {
    const f = extractor.analyze(samples.subarray(start, start + size), (start + size) / rate);
    if (f.time > 3) shown.push(f.bpm);
  }
  return shown;
};
test('strummed chords give the tempo: quarters, 8ths, 16ths and a pattern with rests', () => {
  for (const [bpm, positions] of [[90, [0, 1, 2, 3]], [140, [0, 1, 2, 3]], [100, [0, .5, 1, 1.5, 2, 2.5, 3, 3.5]],
    [120, [0, 1, 1.5, 2.5, 3, 3.5]], [80, [0, 1, 1.5, 2.5, 3, 3.5]], [90, Array.from({length: 16}, (_, i) => i / 4)]]) {
    const shown = tempoOf(strummed(bpm, positions)), playing = shown.slice(0, Math.floor(shown.length * .7));
    assert(playing.every(v => v !== null && Math.abs(v - bpm) < 3), `${bpm} BPM ${positions.length}/bar: ${[...new Set(playing.map(v => v && Math.round(v)))]}`);
  }
  // 06's chord demo: a strum each half second.
  const demo = makeChordDemo(rate, [{root: 0, type: 'maj'}, {root: 7, type: 'maj'}, {root: 9, type: 'min'}, {root: 5, type: 'maj'}]);
  const shown = tempoOf(demo.samples).filter(v => v !== null);
  assert(shown.length && shown.every(v => Math.abs(v - 120) < 3), `chord demo: ${[...new Set(shown.map(Math.round))]}`);
});
test('tempo: strums at random times rarely give one; too few strums give none', () => {
  let seed = 9, found = 0;
  const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  for (let n = 0; n < 200; n++) { const times = []; for (let t = 0; t < 6;) { t += .15 + .55 * random(); times.push(t); } if (estimateTempo(times)) found++; }
  assert(found < 10, `${found} of 200`);
  assert.equal(estimateTempo([0, .5, 1, 1.5]), null);
  assert(Math.abs(estimateTempo([0, .5, 1, 1.5, 2, 2.5]).bpm - 120) < 1);
  assert(Math.abs(estimateTempo([0, .3, .6, .9, 1.2, 1.5, 1.8]).bpm - 100) < 1, '8ths at 100: the 0.3 s grid doubled');
});
// A chord left ringing is one strum. G2 (98 Hz) and B2 (123.5 Hz) share one bin of the 2048-sample frame and beat
// there every ~40 ms (two hops); with a floor per frame this moved every quiet bin by ~3 dB every other frame and read
// as ~7 strums a second (real THR II take, 2026-12-18), which raised 盛り上がり by itself.
test('a held chord whose low notes beat in one bin is one strum', () => {
  const x = new Float32Array(rate * 4.5), notes = [98.0, 123.47, 146.83, 196.0, 246.94, 392.0];
  let seed = 5; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  notes.forEach((f, n) => { const a0 = [.09, .08, .05, .04, .03, .02][n], phase = 2 * Math.PI * random();
    for (let i = Math.round(.2 * rate); i < x.length; i++) { const t = i / rate - .2, envelope = Math.exp(-t / 2.5) * Math.min(1, t / .005);
      for (let h = 1; h <= 4; h++) x[i] += a0 * envelope / h ** 1.5 * Math.sin(2 * Math.PI * f * h * t + phase * h); } });
  for (let i = 0; i < x.length; i++) x[i] += 2e-5 * (2 * random() - 1);
  const extractor = new FeatureExtractor(rate), strums = [];
  for (let s = 0; s + size <= x.length; s += size / 2) { const f = extractor.analyze(x.subarray(s, s + size), (s + size) / rate); if (f.strum) strums.push(+f.time.toFixed(2)); }
  assert.deepEqual(strums, [.21], `strums at ${strums}`);
});
test('sustained tone does not invent repeated attacks or tempo', () => {
  const extractor = new FeatureExtractor(rate); let f;
  for (let t = .05; t < 5; t += .025) f = extractor.analyze(sine(750), t);
  assert.equal(f.onsetCount, 1); assert.equal(f.bpm, null);
});
test('clipping and sensitivity limits are explicit', () => {
  assert(new FeatureExtractor(rate).analyze(sine(750, 1), .05).clipped);
  assert(!validateConfig({...DEFAULT_CONFIG, fullDb: -54}));
  assert(!validateConfig({...DEFAULT_CONFIG, maxSpeed: Infinity}));
});
test('mapping A rises with loudness, bounds output, stops immediately on silence or stale data', () => {
  const mapper = new MotionMapper(); let output;
  for (let i = 0; i < 100; i++) output = mapper.step({db: -5, onsetCount: 1}, DEFAULT_CONFIG, i * .05);
  assert(output.speed > .29 && output.speed <= .3); assert.equal(output.turn, 0);
  assert.equal(mapper.step({db: -80, onsetCount: 1}, DEFAULT_CONFIG, 5).speed, 0);
  assert.equal(mapper.step({db: -5, onsetCount: 1}, DEFAULT_CONFIG, 5.05, false).speed, 0);
  assert.equal(mapper.step({db: NaN}, DEFAULT_CONFIG, 6).speed, 0);
});
test('mapping B alternates turns on new attacks and stays within wheel limits', () => {
  const mapper = new MotionMapper(), config = {...DEFAULT_CONFIG, profile: 'expression', maxSpeed: .6, maxTurn: .6};
  const a = mapper.step({db: -5, onsetCount: 1, bpm: 120}, config, 1);
  const b = mapper.step({db: -5, onsetCount: 2, bpm: 200}, config, 2);
  assert(a.turn > 0); assert(b.turn < 0);
  for (const o of [a, b]) { assert(Math.abs(o.left) <= 1); assert(Math.abs(o.right) <= 1); assert(o.speed <= .6); }
});
