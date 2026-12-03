import test from 'node:test';
import assert from 'node:assert/strict';
import {detectPitch, noteName, spectralFeatures, FeatureExtractor} from '../analysis.js';
import {DEFAULT_GESTURE_CONFIG, GESTURE_DEMO_SECTIONS, PlayingClassifier, makeGestureDemo, validateGestureConfig} from '../gestures.js';
import {analyzeTake, takeCsv} from '../take.js';
const rate = 48000;
const harmonic = (frequency, length = 2048, amplitude = .3) => Float32Array.from({length}, (_, i) => {
  const p = 2 * Math.PI * frequency * i / rate;
  return amplitude * (Math.sin(p) + .5 * Math.sin(2 * p) + .3 * Math.sin(3 * p));
});
const noise = (length = 2048) => { let seed = 7; return Float32Array.from({length}, () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - .5) * .5); };

test('YIN finds the fundamental of guitar-range notes, including low E', () => {
  for (const f of [82.41, 110, 196, 329.63, 659.25]) {
    const {f0, clarity} = detectPitch(harmonic(f), rate);
    assert(Math.abs(1200 * Math.log2(f0 / f)) < 10, `${f} Hz -> ${f0}`);
    assert(clarity > .9);
  }
  assert.equal(noteName(82.41), 'E2'); assert.equal(noteName(440), 'A4');
});
test('noise has low pitch clarity and higher spectral flatness than a tone', () => {
  assert(detectPitch(noise(), rate).clarity < .6);
  assert(spectralFeatures(noise(), rate).flatness > 10 * spectralFeatures(harmonic(196), rate).flatness);
});

// Each 4 s demo section must be classified as intended once the style has had time to establish.
test('demo: calm / intense / bend / cutting are each recognized in their own section', async () => {
  const {rows} = await analyzeTake(makeGestureDemo(rate), rate, DEFAULT_GESTURE_CONFIG);
  const share = (from, to, state) => { const part = rows.filter(r => r.time >= from && r.time < to); return part.filter(r => r.state === state).length / part.length; };
  assert(share(.5, 4, 'calm') > .95, 'calm');
  assert(share(5.2, 8, 'intense') > .9, 'intense');
  assert(share(8.6, 9.3, 'bend') > .9 && share(10.9, 11.4, 'bend') > .9, 'bend');
  assert(share(13.2, 16, 'cutting') > .9, 'cutting');
  assert.equal(GESTURE_DEMO_SECTIONS.length, 4);
  assert(share(0, 8.4, 'bend') === 0, 'no bend before the first bend');
});
// Distorted legato: a slightly inharmonic power chord rings into the next pick; tanh clipping keeps the level flat
// (as on the G3) and the amplified string noise lifts spectral flatness into the distortion range.
const distortedLine = (interval, frequencies, seconds = 6) => {
  const x = new Float32Array(rate * seconds); let seed = 1, phase = 0;
  for (let i = 0; i < x.length; i++) {
    const t = i / rate, n = Math.floor(t / interval), age = t - n * interval;
    phase += 2 * Math.PI * frequencies[n % frequencies.length] / rate;
    seed = (seed * 1664525 + 1013904223) >>> 0; const random = seed / 2 ** 32 - .5;
    const clean = (.3 * Math.exp(-age * 2) * Math.min(1, age / .003) + .002) * (Math.sin(phase) + .5 * Math.sin(2.003 * phase) + .3 * Math.sin(3.01 * phase) + .7 * Math.sin(1.4983 * phase + 1) + .5 * Math.sin(2.0021 * 1.4983 * phase))
      + (age < .01 ? random * .5 * (1 - age / .01) : 0) + random * .03;
    x[i] = Math.tanh(clean * 60) * .2;
  }
  return x;
};
test('distortion is detected; with it on, picking speed (not the flat, loud level) decides intense vs calm', async () => {
  const config = {...DEFAULT_GESTURE_CONFIG, detectDistortion: true};
  const fast = await analyzeTake(distortedLine(.18, [110, 110, 146.83, 164.81]), rate, config);
  const slow = await analyzeTake(distortedLine(.7, [110, 164.81, 220, 277.18]), rate, config);
  const after = (rows, from) => rows.filter(r => r.time >= from);
  assert(after(fast.rows, 1).every(r => r.distorted) && after(slow.rows, 1).every(r => r.distorted), 'distortion on');
  assert(fast.summary.onsets >= 26, `fast picks found: ${fast.summary.onsets}`);
  assert(slow.summary.onsets >= 8, `slow picks found: ${slow.summary.onsets}`);
  const share = (rows, state) => after(rows, 2).filter(r => r.state === state).length / after(rows, 2).length;
  assert(share(fast.rows, 'intense') > .9, 'fast distorted picking is intense');
  assert(share(slow.rows, 'calm') > .9, 'slow distorted arpeggio is calm');
  const off = await analyzeTake(distortedLine(.18, [110]), rate, DEFAULT_GESTURE_CONFIG);
  assert(off.rows.every(r => !r.distorted), 'distortion detection is off unless enabled');
  const demo = await analyzeTake(makeGestureDemo(rate), rate, config);
  // Muted cutting scratches (12 s on) are noise-like and may read as distortion; that only changes the volume weight.
  assert(demo.rows.filter(r => r.time < 12).every(r => !r.distorted), 'clean demo notes are not distortion');
});
test('a sudden pitch jump without an attack (hammer-on) is not a bend; a slow small drift is not either', () => {
  const run = frequencies => {
    const extractor = new FeatureExtractor(rate), classifier = new PlayingClassifier(DEFAULT_GESTURE_CONFIG);
    let states = new Set(), phase = 0;
    const signal = new Float32Array(rate * 2);
    for (let i = 0; i < signal.length; i++) {
      phase += 2 * Math.PI * frequencies(i / rate) / rate;
      signal[i] = .2 * Math.min(1, i / 200) * (Math.sin(phase) + .4 * Math.sin(2 * phase));
    }
    for (let s = 0; s + 2048 <= signal.length; s += 1024) states.add(classifier.step(extractor.analyze(signal.subarray(s, s + 2048), (s + 2048) / rate)).state);
    return states;
  };
  assert(!run(t => t < 1 ? 196 : 220).has('bend'), 'hammer-on');
  assert(!run(t => 196 * 2 ** (10 * Math.sin(2 * Math.PI * 5 * t) / 1200)).has('bend'), 'narrow vibrato');
  assert(run(t => 196 * 2 ** (Math.min(1, Math.max(0, (t - .5) / .3)) * 150 / 1200)).has('bend'), 'real bend');
});
test('silence becomes STOP after the hold time; assignments are configurable', () => {
  const config = {...DEFAULT_GESTURE_CONFIG, assignments: {...DEFAULT_GESTURE_CONFIG.assignments, calm: 'E'}};
  const classifier = new PlayingClassifier(config);
  const frame = (time, db) => ({time, db, onsetCount: 0, f0: null, pitchClarity: 0, flatness: null});
  assert.equal(classifier.step(frame(0, -120)).command, 'STOP');
  let r; for (let t = .02; t < 1; t += .02) r = classifier.step(frame(t, -40));
  assert.equal(r.state, 'calm'); assert.equal(r.command, 'E');
  for (let t = 1; t < 1.3; t += .02) r = classifier.step(frame(t, -120));
  assert.equal(r.state, 'calm', 'short gap keeps the command');
  for (let t = 1.3; t < 1.6; t += .02) r = classifier.step(frame(t, -120));
  assert.equal(r.command, 'STOP');
  assert(!validateGestureConfig({...DEFAULT_GESTURE_CONFIG, bendCents: 5}));
  assert(!validateGestureConfig({...DEFAULT_GESTURE_CONFIG, assignments: {intense: 'A'}}));
});
test('quiet sound below startDb never starts a command; once started it holds down to gateDb', () => {
  const classifier = new PlayingClassifier(DEFAULT_GESTURE_CONFIG);
  const frame = (time, db) => ({time, db, onsetCount: 0, f0: null, pitchClarity: 0, flatness: null});
  let r; for (let t = 0; t < 2; t += .02) { r = classifier.step(frame(t, -48)); assert.equal(r.command, 'STOP', 'quiet sound stays STOP'); }
  for (let t = 2; t < 2.5; t += .02) r = classifier.step(frame(t, -35));
  assert.notEqual(r.command, 'STOP', 'loud enough sound starts a command');
  for (let t = 2.5; t < 3; t += .02) r = classifier.step(frame(t, -48));
  assert.notEqual(r.command, 'STOP', 'quieter decay keeps the running command');
  for (let t = 3; t < 3.6; t += .02) r = classifier.step(frame(t, -120));
  assert.equal(r.command, 'STOP');
  for (let t = 3.6; t < 4.5; t += .02) r = classifier.step(frame(t, -48));
  assert.equal(r.command, 'STOP', 'quiet sound after STOP does not restart');
  assert(!validateGestureConfig({...DEFAULT_GESTURE_CONFIG, startDb: -60}), 'startDb below gateDb is invalid');
});
test('offline result is repeatable and exports CSV', async () => {
  const samples = makeGestureDemo(rate).subarray(0, rate * 3);
  const a = await analyzeTake(samples, rate, DEFAULT_GESTURE_CONFIG), b = await analyzeTake(samples, rate, DEFAULT_GESTURE_CONFIG);
  assert.deepEqual(a, b);
  const csv = takeCsv(a);
  assert(csv.startsWith('﻿time_s,command,state'));
  assert.equal(csv.split('\r\n').length, a.rows.length + 1);
  await assert.rejects(analyzeTake(new Float32Array(10), rate, DEFAULT_GESTURE_CONFIG));
});
