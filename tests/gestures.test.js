import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MIN_ONSET_INTERVAL, detectPitch, median, noteName, spectralFeatures} from '../analysis.js';
import {BODY_HOLD, BODY_RATE_KEYS, DEFAULT_GESTURE_CONFIG, DROPPED_GESTURES, DROPPED_SETTINGS, GESTURES, GESTURE_DEMO_SECTIONS, PlayingClassifier, fullDbFromPlaying, makeGestureDemo, pulseRegularity, validateGestureConfig} from '../gestures.js';
import {analyzeTake, takeCsv} from '../take.js';
import {strum, voicing} from '../chord-demo.js';
const rate = 48000;
// The judging is tested at fixed values (the defaults until 2026-12-21: all four styles on, volume alone decides
// 激しい at strength .62), so that the tests do not move when the defaults are tuned to a player's setup.
const CONFIG = Object.freeze({...DEFAULT_GESTURE_CONFIG, gateDb: -55, fullDb: -15, intenseThreshold: .8, levelWeight: 1,
  enabled: Object.freeze(GESTURES.map(g => g.id))});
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

// Each 4 s demo section must be classified as intended once the style has had time to establish. Right after
// another style the windows (1.5 s of attacks) still hold its attacks for a while, so the share is lower there.
test('demo: quiet / intense / cutting / calm are each recognized in their own section', async () => {
  const {rows} = await analyzeTake(makeGestureDemo(rate), rate, CONFIG);
  const share = (from, to, state) => { const part = rows.filter(r => r.time >= from && r.time < to); return part.filter(r => r.state === state).length / part.length; };
  assert.equal(GESTURE_DEMO_SECTIONS.length, 4);
  assert.deepEqual(new Set(rows.map(r => r.state)), new Set(['quiet', 'intense', 'cutting', 'calm']), 'the four sections and nothing else (no gaps)');
  assert(share(.5, 4, 'quiet') > .95, 'soft and slow: calm stage 1 (quiet)');
  assert(share(5.2, 8, 'intense') > .9, 'intense');
  assert(share(8, 12, 'cutting') > .75, `cutting right after intense: ${share(8, 12, 'cutting').toFixed(2)}`);
  assert(share(9, 12, 'cutting') > .98, 'cutting once established');
  assert(share(12, 16, 'calm') > .55, `calm stage 2 right after cutting: ${share(12, 16, 'calm').toFixed(2)}`);
  assert(share(13.8, 16, 'calm') > .98, 'calm stage 2 once the scratches have left the window');
  // Body swing (盛り上がり = fast for that style): the intense section (5.5 notes per second, line 4) builds up (D),
  // so does the cutting (8 scratches per second, line 4: G); the slow quiet and calm sections (1 and 2 per second,
  // line 3) keep their normal command.
  const commands = (from, to, command) => { const part = rows.filter(r => r.time >= from && r.time < to); return part.filter(r => r.command === command).length / part.length; };
  assert(commands(6, 8, 'HypeUp_01') > .95, 'intense + built up -> HypeUp_01 (Hype_03 for the first second while the tempo is held)');
  assert(commands(.5, 4, 'Chill_01') > .95, 'quiet stays Chill_01 (the body swing alone)');
  assert(commands(9, 12, 'GrooveUp_02') > .95, 'fast cutting after intense stays built up: GrooveUp_02');
  assert(commands(13.8, 16, 'Chill_03') > .95, 'calm stage 2 sends Chill_03');
  const {assignments, bodyAssignments} = CONFIG, letters = [...Object.values(assignments), ...Object.values(bodyAssignments)];
  // Quiet keeps Chill_01 when built up (its motion is already the body swing alone); every other style has two commands,
  // from the sets made for it (Hype / HypeUp for intense ...).
  assert.deepEqual([...new Set(letters)].sort(), ['ChillUp_01', 'Chill_01', 'Chill_03', 'GrooveUp_02', 'Groove_02', 'HypeUp_01', 'Hype_03']);
  for (const [style, prefix] of Object.entries({intense: 'Hype', quiet: 'Chill', calm: 'Chill', cutting: 'Groove'})) {
    assert(assignments[style].startsWith(`${prefix}_`), style);
    if (style !== 'quiet') assert(bodyAssignments[style].startsWith(`${prefix}Up_`), style);
  }
  assert.equal(assignments.quiet, bodyAssignments.quiet);
});
// Replays analysis values exported by 04 (time, level, attack flag, pitch, clarity, flatness, distortion flag).
// levelOnsets: ignore the recorded attack flags and distortion flags and find the attacks again from the levels, as
// FeatureExtractor does with distortion detection off (the default; flux attacks need the spectrum, not exported).
// speed: replay faster (times divided by it), as if the same take were played at a higher tempo.
const replayTake = (file, config, {levelOnsets = false, speed = 1} = {}) => {
  const classifier = new PlayingClassifier(config), num = v => v === '' ? null : Number(v);
  let onsetCount = 0, previousDb = -120, lastOnset = -Infinity;
  const recentDb = [-120, -120, -120, -120];
  return readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8').trim().split(/\r?\n/).slice(1).map(line => {
    const [time, db, onset, f0, clarity, flatness, distorted] = line.split(',');
    if (!levelOnsets) onsetCount += Number(onset);
    else {
      const t = num(time) / speed, level = num(db);
      if (level > config.gateDb && level - Math.min(...recentDb) >= 6 && level - previousDb >= 3 && t - lastOnset > MIN_ONSET_INTERVAL) { onsetCount++; lastOnset = t; }
      recentDb.shift(); recentDb.push(level); previousDb = level;
    }
    return classifier.step({time: num(time) / speed, db: num(db), onsetCount, f0: num(f0), pitchClarity: num(clarity), flatness: num(flatness), distorted: !levelOnsets && distorted === '1'});
  });
};
// Real clean G3 take of chord cutting (1.2-17.6 s), exported with distortion detection on: its attack flags include
// flux attacks on noise in quiet tails, so the rhythm is not used there (half of it is cutting, as before).
test('G3 take: chord cutting is cutting', () => {
  const rows = replayTake('g3-cutting.csv', CONFIG);
  const part = rows.filter(r => r.time >= 1.2 && r.time < 17.6), share = state => part.filter(r => r.state === state).length / part.length;
  assert(share('cutting') > .4, `cutting ${share('cutting').toFixed(2)}`);
});
// The same take with the attacks found from the levels (distortion detection off, the default): muted strokes and
// ringing accent chords alternate on a ~0.24 s grid (8th + quarter). A ringing chord drops the percussive share for a
// moment; the hysteresis (leave cutting only well below the threshold) keeps it cutting instead of flickering.
// Before cutting is established (the first ~2.5 s) and after its score falls (the last ~2 s) the strokes are hard
// and dense, so they read intense (with the dB-averaged strength until 2026-12-18: calm, also not cutting).
test('G3 take: chord cutting on a steady rhythm is cutting most of the time, without flicker', () => {
  const part = replayTake('g3-cutting.csv', CONFIG, {levelOnsets: true}).filter(r => r.time >= 1.2 && r.time < 17.6);
  const share = part.filter(r => r.state === 'cutting').length / part.length;
  const switches = part.filter((r, i) => i && r.state !== part[i - 1].state).length;
  assert(share > .7, `cutting ${share.toFixed(2)}`);
  assert(switches <= 4, `switches ${switches}`);
  assert(part.every(r => r.state !== 'intense' || r.time < 4 || r.time > 15.5), 'never intense once cutting is established');
  // Hard muted strokes read as strong: the dB average counted the near-silent gaps between them (about 0.44).
  assert(median(part.map(r => r.metrics.intensity)) > .7, 'strength of hard cutting');
  const steady = part.filter(r => r.time >= 4 && r.metrics.rhythm !== null);
  assert(steady.every(r => r.metrics.pulsePeriod > .2 && r.metrics.pulsePeriod < .28), 'pulse found at the ~0.24 s grid');
  assert(median(steady.map(r => r.metrics.rhythm)) > .6, 'played on the beat');
});
// 盛り上がり of cutting on the real chord cutting take (level attacks, the defaults): at its own speed (a ~0.24 s grid,
// 2.7-3.3 strokes per second found) it stays ふつう; replayed 1.8x faster (a 0.13 s grid, ~4.7 found) it builds up.
// With the line of 7 used until 2026-12-21 it never did: the found rate jumps by 0.67 and never stayed above 7.
test('G3 take: chord cutting builds up when played faster, at the default cutting line', () => {
  const cutting = (config, speed) => replayTake('g3-cutting.csv', config, {levelOnsets: true, speed}).filter(r => r.state === 'cutting');
  const own = cutting(DEFAULT_GESTURE_CONFIG, 1);
  assert(own.length > 400 && own.every(r => !r.body), 'own speed: ふつう');
  const fast = cutting(DEFAULT_GESTURE_CONFIG, 1.8), built = fast.filter(r => r.body).length / fast.length;
  assert(fast.length > 400 && built > .7, `1.8x: built up ${built.toFixed(2)}`);
  assert(cutting({...DEFAULT_GESTURE_CONFIG, cuttingBodyRate: 7}, 1.8).every(r => !r.body), 'the old line of 7: never');
});
test('rhythm: attacks on one pulse (with skipped steps and frame-time jitter) score high, attacks at random times low', () => {
  let seed = 11; const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const mean = make => { let sum = 0; for (let i = 0; i < 50; i++) sum += pulseRegularity(make()).rhythm; return sum / 50; };
  // Attack times are frame times: off by up to half a hop (~11 ms) either way.
  const grid = (step, keep) => () => { const t = []; for (let i = 0; i * step < 3; i++) if (random() < keep) t.push(i * step + (random() - .5) * .023); return t; };
  const scattered = () => { const t = [0]; while (t.at(-1) < 3) t.push(t.at(-1) + .12 + .38 * random()); return t; };
  assert(mean(grid(.125, .6)) > .6, '16ths with rests');
  assert(mean(grid(.25, 1)) > .8, 'steady 8ths');
  assert(mean(scattered) < .25, 'random times');
  assert.equal(pulseRegularity([0, .25, .5, .75, 1]), null, 'too few attacks to tell');
});
// Real G3 take (analysis values exported by 04, 4.3-10 s): two slow slides down of over an octave, two hard picks
// each ringing while the pitch moves. The style follows the volume: 激しい while a hard pick is loud, then 落ち着いた
// as the ring fades. Two picks in 6 s are slow, so it never builds up.
test('G3 take: slow slides follow the volume (hard pick, fading ring) and never build up', () => {
  const rows = replayTake('g3-slides.csv', CONFIG, {levelOnsets: true}).filter(r => r.time >= 4.3 && r.time < 10);
  assert(rows.every(r => r.state !== 'cutting'), [...new Set(rows.map(r => r.state))].join());
  assert(rows.some(r => r.state === 'intense') && rows.some(r => ['quiet', 'calm'].includes(r.state)), [...new Set(rows.map(r => r.state))].join());
  assert(rows.every(r => r.state === 'silence' || r.metrics.intensity >= .5 || r.state !== 'intense'), 'intense only while loud');
  assert(rows.every(r => !r.body), 'slow: no 盛り上がり');
});
// 03 「思い切り弾いて5秒測って設定」: fullDb from the player's hardest playing, so that playing reads about 100%.
test('calibration: hardest playing sets fullDb so that it reads about 100%, without changing the style', () => {
  const frames = (file, from, to) => readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8').trim().split(/\r?\n/).slice(1)
    .map(line => line.split(',')).map(([time, db]) => ({time: Number(time), db: Number(db)})).filter(f => f.time >= from && f.time < to);
  for (const [file, from, to, state] of [['g3-bridge-mute.csv', 12, 17, 'intense'], ['g3-cutting.csv', 4, 9, 'cutting']]) {
    const result = fullDbFromPlaying(frames(file, from, to), CONFIG);
    assert(result.fullDb > -35 && result.fullDb < -20, `${file}: ${result.fullDb}`);
    const before = replayTake(file, CONFIG, {levelOnsets: true}).filter(r => r.time >= from && r.time < to);
    const after = replayTake(file, {...CONFIG, fullDb: result.fullDb}, {levelOnsets: true}).filter(r => r.time >= from && r.time < to);
    assert(median(before.map(r => r.metrics.intensity)) < .8, 'at the default fullDb this playing reads below 80%');
    assert(median(after.map(r => r.metrics.intensity)) > .95, `${file}: about 100% once calibrated`);
    assert(after.filter(r => r.state === state).length / after.length > .9, `${file}: still ${state}`);
  }
  assert.equal(fullDbFromPlaying(frames('g3-cutting.csv', 4, 5), CONFIG), null, 'one second is too short');
  assert.equal(fullDbFromPlaying(frames('g3-cutting.csv', 0, .5), CONFIG), null, 'no playing');
  const quiet = fullDbFromPlaying(frames('g3-cutting.csv', 4, 9).map(f => ({...f, db: f.db - 20})), CONFIG);
  assert(quiet.tooQuiet && !('fullDb' in quiet), 'too little room above the silence gate');
});
// Settings of the dropped styles (bend, slide down, long tone, vibrato, until 2026-12-18) are gone.
test('only the three styles are judged; the dropped styles and their settings are gone', () => {
  assert.deepEqual(GESTURES.map(g => g.id), ['intense', 'quiet', 'calm', 'cutting']);
  for (const key of DROPPED_SETTINGS) assert(!(key in CONFIG), key);
  for (const id of DROPPED_GESTURES) assert(!(id in CONFIG.assignments), id);
  assert(!validateGestureConfig({...CONFIG, enabled: ['bend']}), 'a dropped style cannot be switched on');
  assert(!validateGestureConfig({...CONFIG, assignments: {...CONFIG.assignments, cutting: ''}}));
});
// 盛り上がり comes from the tempo, with a line per style (attacks per second, held a second): loud slow = 激しい
// ふつう (A), loud fast = 激しい 盛り上がり (D), soft slow = 落ち着いた ふつう (M), soft fast = 落ち着いた 盛り上がり (F).
test('body swing: within each style, slow is ふつう and fast is 盛り上がり, against that style\'s own tempo line', () => {
  const run = (config = CONFIG) => {
    const classifier = new PlayingClassifier(config);
    let r, t = 0, onsets = 0, nextOnset = 0;
    // db for seconds with rate attacks per second (onsetCount counts up as the analysis does)
    return (db, seconds, rate) => {
      for (const end = t + seconds; t < end; t += .02) {
        if (t >= nextOnset) { onsets++; nextOnset = t + 1 / rate; }
        r = classifier.step({time: t, db, onsetCount: onsets, f0: null, pitchClarity: 0, flatness: null});
      }
      return r;
    };
  };
  let play = run(), r;
  r = play(-19, 3, 1.5); assert.equal(r.state, 'intense'); assert.equal(r.command, 'Hype_03', 'loud and slow: 激しい ふつう');
  r = play(-19, .8, 5); assert.equal(r.state, 'intense'); assert.equal(r.command, 'Hype_03', 'loud and fast, not yet held');
  r = play(-19, 2, 5); assert.equal(r.command, 'HypeUp_01', 'loud and fast: 激しい 盛り上がり'); assert.equal(r.body, true); assert.equal(r.metrics.bodyRate, 4);
  r = play(-19, 3, 3.4); assert.equal(r.command, 'HypeUp_01', 'one attack below the line: keeps the swing (hysteresis)');
  assert(r.metrics.onsetRate < 4 && r.metrics.onsetRate >= 4 - .7, `rate ${r.metrics.onsetRate}`);
  r = play(-19, .3, 1);
  assert.equal(r.command, 'HypeUp_01', `a short dip does not stop the swing (hold ${BODY_HOLD} s)`);
  assert.equal(play(-19, 3, 1).command, 'Hype_03', 'slow again: 激しい ふつう');
  assert.equal(play(-120, 1, 1).command, 'STOP');

  play = run();
  r = play(-33, 3, 1.5); assert.equal(r.state, 'calm'); assert.equal(r.command, 'Chill_03', 'soft and slow: 落ち着いた ふつう');
  r = play(-33, 3, 3.5); assert.equal(r.state, 'calm', 'fast but soft stays calm'); assert.equal(r.command, 'ChillUp_01', 'soft and fast: 落ち着いた 盛り上がり');
  assert.equal(r.metrics.bodyRate, 3);
  r = play(-40, 3, 3.5); assert.equal(r.state, 'quiet'); assert.equal(r.body, true, 'stage 1 uses the calm line too'); assert.equal(r.command, 'Chill_01');

  // Each style has its own line: the same 3.5 per second builds up calm (line 3) but not intense (line 4).
  play = run();
  assert.equal(play(-19, 3, 3.5).command, 'Hype_03', '3.5 per second is below the intense line');
  play = run({...CONFIG, intenseBodyRate: 3});
  assert.equal(play(-19, 3, 3.5).command, 'HypeUp_01', 'a lower intense line builds it up');
  play = run({...CONFIG, calmBodyRate: 5});
  assert.equal(play(-33, 3, 3.5).command, 'Chill_03', 'a higher calm line keeps it ふつう');

  const custom = new PlayingClassifier({...CONFIG, bodyAssignments: {...CONFIG.bodyAssignments, intense: 'Hype_03'}});
  for (let s = 0, n = 0; s < 4; s += .02) r = custom.step({time: s, db: -19, onsetCount: n = Math.floor(s * 5), f0: null, pitchClarity: 0, flatness: null});
  assert.equal(r.body, true); assert.equal(r.command, 'Hype_03', 'body variant can be mapped back to the normal command');
  assert(!validateGestureConfig({...CONFIG, bodyAssignments: {intense: 'Chill_02'}}));
  for (const key of BODY_RATE_KEYS) {
    assert(!validateGestureConfig({...CONFIG, [key]: 9}), key);
    assert(!validateGestureConfig({...CONFIG, [key]: undefined}), key);
  }
});
// Strummed chords that keep ringing: the level hardly rises at a strum, so the level attacks miss them (0 per second
// here); the tempo comes from the strums found in the spectrum (analysis.js), as for 02's BPM.
test('body swing: strummed ringing chords give the tempo, quarters stay ふつう and 8ths build up', async () => {
  const strummed = (bpm, perBeat, gain, seconds = 8) => {
    const step = 60 / bpm / perBeat, x = new Float32Array(rate * (seconds + 1)), at = [];
    for (let t = .2; t < seconds; t += step) at.push(t);
    at.forEach((t, i) => { const k = Math.floor(t / 2) % 4; strum(x, rate, t, voicing([0, 7, 9, 5][k], k === 2 ? 'min' : 'maj'), {down: i % 2 === 0, gain: i % 2 ? gain * .8 : gain, until: (at[i + 1] ?? t + 1) + .02}); });
    return x;
  };
  const commands = async (...args) => {
    const {rows} = await analyzeTake(strummed(...args), rate, CONFIG), part = rows.filter(r => r.time > 3 && r.time < 8);
    return {share: command => part.filter(r => r.command === command).length / part.length, tempo: median(part.map(r => r.metrics.tempoRate)), attacks: median(part.map(r => r.metrics.onsetRate))};
  };
  let r = await commands(120, 2, .12);
  assert(r.attacks < 1, `level attacks miss the strums (${r.attacks})`);
  assert(r.tempo >= 3.9, `tempo ${r.tempo}`);
  assert(r.share('HypeUp_01') > .95, 'loud 8ths at 120: 激しい 盛り上がり');
  assert((await commands(90, 1, .12)).share('Hype_03') > .95, 'loud quarters at 90: 激しい ふつう');
  assert((await commands(120, 2, .02)).share('ChillUp_01') > .95, 'soft 8ths at 120: 落ち着いた 盛り上がり');
  r = await commands(90, 1, .02);
  assert(r.share('Chill_03') + r.share('Chill_01') > .95, 'soft quarters at 90: 落ち着いた ふつう');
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
  const config = {...CONFIG, detectDistortion: true};
  const fast = await analyzeTake(distortedLine(.18, [110, 110, 146.83, 164.81]), rate, config);
  const slow = await analyzeTake(distortedLine(.7, [110, 164.81, 220, 277.18]), rate, config);
  const after = (rows, from) => rows.filter(r => r.time >= from);
  assert(after(fast.rows, 1).every(r => r.distorted) && after(slow.rows, 1).every(r => r.distorted), 'distortion on');
  assert(fast.summary.onsets >= 26, `fast picks found: ${fast.summary.onsets}`);
  assert(slow.summary.onsets >= 8, `slow picks found: ${slow.summary.onsets}`);
  const share = (rows, state) => after(rows, 2).filter(r => r.state === state).length / after(rows, 2).length;
  assert(share(fast.rows, 'intense') > .9, 'fast distorted picking is intense');
  assert(share(slow.rows, 'calm') + share(slow.rows, 'quiet') > .9, 'slow distorted arpeggio is calm (stage 1 or 2)');
  const off = await analyzeTake(distortedLine(.18, [110]), rate, CONFIG);
  assert(off.rows.every(r => !r.distorted), 'distortion detection is off unless enabled');
  const demo = await analyzeTake(makeGestureDemo(rate), rate, config);
  // Muted cutting scratches (8-12 s) are noise-like and may read as distortion; that only changes the volume weight.
  assert(demo.rows.filter(r => r.time < 8).every(r => !r.distorted), 'clean demo notes are not distortion');
});
test('silence becomes STOP after the hold time; assignments are configurable', () => {
  const config = {...CONFIG, assignments: {...CONFIG.assignments, quiet: 'Chill_02'}};
  const classifier = new PlayingClassifier(config);
  const frame = (time, db) => ({time, db, onsetCount: 0, f0: null, pitchClarity: 0, flatness: null});
  assert.equal(classifier.step(frame(0, -120)).command, 'STOP');
  let r; for (let t = .02; t < 1; t += .02) r = classifier.step(frame(t, -40));
  assert.equal(r.state, 'quiet'); assert.equal(r.command, 'Chill_02');
  for (let t = 1; t < 1.3; t += .02) r = classifier.step(frame(t, -120));
  assert.equal(r.state, 'quiet', 'short gap keeps the command');
  for (let t = 1.3; t < 1.6; t += .02) r = classifier.step(frame(t, -120));
  assert.equal(r.command, 'STOP');
  assert(!validateGestureConfig({...CONFIG, assignments: {intense: 'ChillUp_01'}}));
});
test('quiet sound below startDb never starts a command; once started it holds down to gateDb', () => {
  const classifier = new PlayingClassifier(CONFIG);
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
  assert(!validateGestureConfig({...CONFIG, startDb: -60}), 'startDb below gateDb is invalid');
});
test('offline result is repeatable and exports CSV', async () => {
  const samples = makeGestureDemo(rate).subarray(0, rate * 3);
  const a = await analyzeTake(samples, rate, CONFIG), b = await analyzeTake(samples, rate, CONFIG);
  assert.deepEqual(a, b);
  const csv = takeCsv(a);
  assert(csv.startsWith('﻿time_s,command,state'));
  assert.equal(csv.split('\r\n').length, a.rows.length + 1);
  await assert.rejects(analyzeTake(new Float32Array(10), rate, CONFIG));
});

// Calm in two stages by the intense score (the volume alone: (intensity - .3) / .4 = (dB + 43) / 16 at the default
// gate and full levels): below quietThreshold (.4, -36.6 dBFS) stage 1 = the body swing alone (T); up to
// intenseThreshold (.8, -30.2 dBFS) stage 2 (M).
test('calm playing: stage 1 (quiet) below quietThreshold, stage 2 above it, with hysteresis', () => {
  const classifier = new PlayingClassifier(CONFIG);
  const frame = (time, db) => ({time, db, onsetCount: 0, f0: null, pitchClarity: 0, flatness: null});
  let r, t = 0;
  const play = (db, seconds) => { for (const end = t + seconds; t < end; t += .02) r = classifier.step(frame(t, db)); return r; };
  r = play(-40, 3); assert.equal(r.state, 'quiet'); assert.equal(r.command, 'Chill_01');
  assert(r.scores.intense < CONFIG.quietThreshold);
  r = play(-36.2, 3); assert.equal(r.state, 'quiet', `just over the threshold (${r.scores.intense.toFixed(2)}): stays in stage 1`);
  r = play(-33, 3); assert.equal(r.state, 'calm'); assert.equal(r.command, 'Chill_03');
  r = play(-36.2, 3); assert.equal(r.state, 'calm', 'and stage 2 holds down to the threshold');
  r = play(-39, 3); assert.equal(r.state, 'quiet');
  r = play(-28, 3); assert.equal(r.state, 'intense', 'louder than the intense line: 激しい, even without picks');
  const off = new PlayingClassifier({...CONFIG, quietThreshold: 0});
  for (let s = 0; s < 3; s += .02) r = off.step(frame(s, -40));
  assert.equal(r.state, 'calm', 'quietThreshold 0: no stage 1');
  assert(!validateGestureConfig({...CONFIG, quietThreshold: .8}), 'stage 1 must stay below intenseThreshold');
});

// 03 判定する奏法: styles switched off are skipped in the priority order; sound no style that is on matches is STOP.
test('enabled styles: only the styles that are on come out, the rest of the playing is STOP', async () => {
  const {rows} = await analyzeTake(makeGestureDemo(rate), rate, {...CONFIG, enabled: ['cutting']});
  assert.deepEqual(new Set(rows.map(r => r.state)), new Set(['silence', 'cutting']));
  const part = (from, to) => rows.filter(r => r.time >= from && r.time < to);
  assert(part(9, 12).every(r => r.state === 'cutting'), 'cutting is still found');
  assert(part(5, 8).every(r => r.state === 'silence' && r.command === 'STOP' && r.unmatched), 'intense playing (off) is STOP, marked unmatched');
  // the same take with every style on is unchanged by the switch
  const all = await analyzeTake(makeGestureDemo(rate), rate, CONFIG);
  assert(all.rows.every(r => !r.unmatched));
  const noCutting = await analyzeTake(makeGestureDemo(rate), rate, {...CONFIG, enabled: CONFIG.enabled.filter(id => id !== 'cutting')});
  assert(noCutting.rows.every(r => r.state !== 'cutting'));
  assert(noCutting.rows.filter(r => r.time >= 9 && r.time < 12).every(r => r.state !== 'silence'), 'cutting off: the scratches read as the next style that matches');
});
test('enabled styles: calm stages and the hold before an unmatched STOP', () => {
  const frame = (time, db) => ({time, db, onsetCount: 0, f0: null, pitchClarity: 0, flatness: null});
  const run = enabled => {
    const classifier = new PlayingClassifier({...CONFIG, enabled});
    let r, t = 0;
    return (db, seconds) => { for (const end = t + seconds; t < end; t += .02) r = classifier.step(frame(t, db)); return r; };
  };
  let play = run(CONFIG.enabled.filter(id => id !== 'quiet'));
  assert.equal(play(-40, 3).state, 'calm', 'quiet off: calm covers stage 1 too');
  play = run(['quiet', 'cutting']);
  assert.equal(play(-40, 3).state, 'quiet');
  let r = play(-33, .02);
  for (let i = 0; i < 200 && !r.unmatched; i++) r = play(-33, .02);  // the smoothed level climbs out of stage 1
  assert.equal(r.state, 'quiet', 'not at once: an unmatched STOP waits switchHold like a style change');
  assert.equal(play(-33, .1).state, 'quiet');
  r = play(-33, .2);
  assert.equal(r.state, 'silence'); assert.equal(r.command, 'STOP'); assert(r.unmatched);
  assert.equal(play(-39, 3).state, 'quiet', 'back in range: quiet again');
  assert(!play(-120, 1).unmatched, 'real silence is not unmatched');
  for (const enabled of [[], ['cutting', 'cutting'], ['cutting', 'jump'], undefined, 'cutting'])
    assert(!validateGestureConfig({...CONFIG, enabled}), `invalid: ${JSON.stringify(enabled)}`);
  assert(validateGestureConfig({...CONFIG, enabled: ['cutting']}));
});

test('defaults: the values tuned in the browser (2026-12-21) are valid, and the demo still finds 激しい, 落ち着いた2 and カッティング', async () => {
  const d = DEFAULT_GESTURE_CONFIG;
  assert(validateGestureConfig(d));
  assert.deepEqual([d.gateDb, d.fullDb, d.intenseThreshold, d.levelWeight, [...d.enabled]], [-82, -20, .73, .74, ['intense', 'calm', 'cutting']]);
  const {rows} = await analyzeTake(makeGestureDemo(rate), rate, d);
  const seen = new Set(rows.map(r => r.state));
  for (const id of d.enabled) assert(seen.has(id), `${id}: ${[...seen].join(' ')}`);
  assert(!seen.has('quiet'), 'stage 1 is off');
});
