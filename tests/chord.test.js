import test from 'node:test';
import assert from 'node:assert/strict';
import {FeatureExtractor, chroma, chromaSize} from '../analysis.js';
import {CHORD_TYPES, ChordClassifier, DEFAULT_CHORD_CONFIG, chordName, copyChordConfig, matchChord, renameChordCommands, renewChordCommands, upgradeChordConfig, validateChordConfig} from '../chord.js';
import {renamedCommand} from '../motion.js';
import {CHORD_SECONDS, makeChordDemo, pluck, strum, voicing} from '../chord-demo.js';

const GATE_DB = -55;
// The judging is tested on the default setup until 2026-12-21 (all types on, a chord of each), so that the tests do not
// move when the defaults are set to a player's own list.
const CONFIG = Object.freeze({...copyChordConfig(DEFAULT_CHORD_CONFIG), types: CHORD_TYPES.map(t => t.id), chords: [
  [0, 'maj', 'X'], [7, 'maj', 'Q'], [2, 'maj', 'U'], [9, 'maj', 'C'], [4, 'maj', 'D'], [9, 'min', 'A'], [4, 'min', 'Y'], [2, 'min', 'W'],
  [5, 'M7', 'P'], [9, 'sus4', 'M'], [2, 'sus4', 'N'], [11, 'dim', 'R']].map(([root, type, letter]) => ({root, type, command: renamedCommand(letter)}))});
// Standard tuning, low E to high E. A shape: one character per string, low E first ('x' = not played, a-f = frets 10-15).
const OPEN = [40, 45, 50, 55, 59, 64];
const shape = s => [...s].map((f, i) => f === 'x' ? null : OPEN[i] + parseInt(f, 16)).filter(v => v !== null);
// Open, barre and power chords as a guitarist holds them: [shape, root, type].
const CHORDS = {
  C: ['x32010', 0, 'maj'], G: ['320003', 7, 'maj'], D: ['xx0232', 2, 'maj'], A: ['x02220', 9, 'maj'], E: ['022100', 4, 'maj'], F: ['133211', 5, 'maj'],
  Am: ['x02210', 9, 'min'], Em: ['022000', 4, 'min'], Dm: ['xx0231', 2, 'min'], Bm: ['x24432', 11, 'min'], Fm: ['133111', 5, 'min'],
  G7: ['320001', 7, '7'], A7: ['x02020', 9, '7'], D7: ['xx0212', 2, '7'], E7: ['020100', 4, '7'], B7: ['x21202', 11, '7'],
  Am7: ['x02010', 9, 'm7'], Em7: ['022030', 4, 'm7'],
  E5: ['022xxx', 4, '5'], A5: ['x022xx', 9, '5'], G5: ['355xxx', 7, '5'], C5: ['x355xx', 0, '5']
};
// The types added later (M7, sus4, dim). Left out: the open EM7 021100 (reads E) and Csus4 x33011 (reads F5); chord.js.
const ADDED = {
  CM7: ['x32000', 0, 'M7'], FM7: ['xx3210', 5, 'M7'], GM7: ['320002', 7, 'M7'], DM7: ['xx0222', 2, 'M7'], AM7: ['x02120', 9, 'M7'],
  'B♭M7': ['x13231', 10, 'M7'], EM7: ['xx2444', 4, 'M7'],
  Asus4: ['x02230', 9, 'sus4'], Dsus4: ['xx0233', 2, 'sus4'], Esus4: ['022200', 4, 'sus4'], Gsus4: ['330013', 7, 'sus4'], Bsus4: ['x24452', 11, 'sus4'],
  Csus4: ['x35563', 0, 'sus4'],
  Bdim: ['x2343x', 11, 'dim'], Cdim: ['x3454x', 0, 'dim'], Edim: ['xx2353', 4, 'dim'], 'F#dim': ['2342xx', 6, 'dim']
};
// Bright and dull strings besides the default one (overtones 2, 3, ... relative to the fundamental).
const TIMBRES = {default: undefined, bright: [.9, .7, .5, .4, .3, .2, .15], dull: [.2, .1, .05]};

// Runs samples through the live analysis (2048-sample frames, half-frame hop) and the chord classifier.
// Silence is 03's gate alone here (its hold does not matter for these tests).
function listen(samples, rate, config = CONFIG) {
  const extractor = new FeatureExtractor(rate), classifier = new ChordClassifier(config), out = [];
  for (let start = 0; start + 2048 <= samples.length; start += 1024) {
    const frame = extractor.analyze(samples.subarray(start, start + 2048), (start + 2048) / rate);
    out.push({time: frame.time, frame, ...classifier.step(frame, frame.db <= GATE_DB)});
  }
  return out;
}
const at = (results, time) => results.find(r => r.time >= time);
const label = chord => chord ? chordName(chord.root, chord.type) : 'none';

test('the default setup is valid, and broken setups are refused', () => {
  assert(validateChordConfig(DEFAULT_CHORD_CONFIG));
  assert(validateChordConfig(CONFIG));
  const c = copyChordConfig(CONFIG);
  assert(validateChordConfig(c));
  assert(!validateChordConfig({...c, types: []}), 'at least one chord type');
  assert(!validateChordConfig({...c, types: ['maj', 'maj']}));
  assert(!validateChordConfig({...c, chords: [...c.chords, {...c.chords[0], command: 'Chill_01'}]}), 'a chord listed twice');
  assert(!validateChordConfig({...c, chords: [{root: 12, type: 'maj', command: 'Chill_01'}]}));
  assert(!validateChordConfig({...c, chords: [{root: 0, type: 'add9', command: 'Chill_01'}]}));
  assert(!validateChordConfig({...c, other: 'a'}));
  assert(!validateChordConfig({...c, other: 'A'}), 'a letter (until 2026-12-21) is no command any more');
  assert(!validateChordConfig({...c, minScore: 1.5}));
  // the default since 2026-12-21: the list set up in the browser, without M7, sus4 and dim
  assert.deepEqual(DEFAULT_CHORD_CONFIG.chords.map(k => `${chordName(k.root, k.type)} ${k.command}`), ['C ChillUp_01', 'G Hype_01', 'D Groove_03', 'A Hype_01', 'F STOP', 'Am ChillUp_01', 'Em Chill_08', 'Dm Hype_06', 'E7 STOP', 'Am7 STOP', 'Gm7 HypeUp_01', 'C7 STOP']);
  assert.deepEqual([...DEFAULT_CHORD_CONFIG.types], ['maj', 'min', '7', 'm7', '5']);
  // a setup saved before M7, sus4 and dim (the first 8 chords of the old default) gets the current default; a changed
  // one is kept as it is
  // (saved with letters: chord-ui.js upgrades, then renews and renames the commands)
  const letters = ['X', 'Q', 'U', 'C', 'D', 'A', 'Y', 'W'];
  const before = {...c, types: ['maj', 'min', '7', 'm7', '5'], chords: c.chords.slice(0, 8).map((k, i) => ({...k, command: letters[i]}))};
  assert.deepEqual(upgradeChordConfig(before), copyChordConfig(DEFAULT_CHORD_CONFIG));
  const changed = {...before, chords: before.chords.map((k, i) => i ? k : {...k, command: 'A'})};
  assert.equal(upgradeChordConfig(changed), changed);
  assert.equal(upgradeChordConfig(null), null);
  // A setup saved with the motion set before 2026-12-18: kept motions move (K -> A, Z -> C), removed ones take the
  // chord's new default, or STOP for a chord not in the default list.
  const old = {...c, chords: [{root: 9, type: 'min', command: 'K'}, {root: 9, type: 'maj', command: 'Z'}, {root: 0, type: 'maj', command: 'R'},
    {root: 6, type: 'maj', command: 'Q'}], other: 'T', none: 'M'};
  const renewed = renewChordCommands(old);
  assert.deepEqual(renewed.chords.map(k => k.command), ['A', 'C', DEFAULT_CHORD_CONFIG.chords[0].command, 'STOP']);
  assert.equal(renewed.other, 'B'); assert.equal(renewed.none, 'STOP');
  // A setup saved with letters (until 2026-12-21): each letter becomes its name now (the same motion).
  const renamed = renameChordCommands({...c, chords: [{root: 0, type: 'maj', command: 'J'}, {root: 7, type: 'maj', command: 'C'},
    {root: 9, type: 'min', command: 'STOP'}, {root: 2, type: 'maj', command: 'Hype_02'}, {root: 4, type: 'maj', command: '?'}], other: 'B', none: 'STOP'});
  assert.deepEqual(renamed.chords.map(k => k.command), ['Hype_03', 'Hype_01', 'STOP', 'Hype_02', 'STOP']);
  assert.equal(renamed.other, 'Chill_01'); assert.equal(renamed.none, 'STOP');
  assert(validateChordConfig(renamed));
  assert(validateChordConfig(renameChordCommands(renewed)));
});

test('chroma: a long window of the latest samples, peaks placed on their notes', () => {
  assert.equal(chromaSize(48000), 8192); assert.equal(chromaSize(44100), 8192); assert.equal(chromaSize(96000), 16384);
  const rate = 48000, a = Float32Array.from({length: 8192}, (_, i) => .3 * Math.sin(2 * Math.PI * 110 * i / rate));
  const c = chroma(a, rate);
  assert(c[9] > .99, `A2 lands on A: ${c}`);
  assert.equal(chroma(new Float32Array(8192), rate), null);
  // Off-pitch peaks (a quarter tone and more from any note) are dropped.
  const between = Float32Array.from({length: 8192}, (_, i) => .3 * Math.sin(2 * Math.PI * 110 * 2 ** (.5 / 12) * i / rate));
  assert.equal(chroma(between, rate), null);
  // The extractor keeps the latest samples between frames: no chroma in silence, one once the note sounds.
  const extractor = new FeatureExtractor(rate);
  assert.equal(extractor.analyze(new Float32Array(2048), 2048 / rate).chroma, null);
  const note = new Float32Array(rate);
  pluck(note, rate, 0, 57);
  let frame;
  for (let start = 0; start + 2048 <= 12000; start += 1024) frame = extractor.analyze(note.subarray(start, start + 2048), (start + 2048) / rate);
  assert.equal(frame.chroma.indexOf(Math.max(...frame.chroma)), 9);
});

test('ideal chord profiles match their own chord; a lone note matches a note', () => {
  for (const type of CHORD_TYPES) for (let root = 0; root < 12; root++) {
    const profile = new Array(12).fill(0);
    for (const i of type.intervals) profile[(root + i) % 12] = 1;
    const m = matchChord(profile);
    assert.deepEqual([m.root, m.type], [root, type.id], chordName(root, type.id));
  }
  const lone = new Array(12).fill(0); lone[4] = 1;
  assert.deepEqual([matchChord(lone).root, matchChord(lone).type], [4, 'note']);
  assert.equal(matchChord(new Array(12).fill(0)), null);
  assert.equal(matchChord(null), null);
});

// Every type is on by default; the 22 chords are also checked with only the first five types (as before M7, sus4
// and dim were added), so the new types cost the old chords nothing.
const FIRST_TYPES = {...copyChordConfig(CONFIG), types: ['maj', 'min', '7', 'm7', '5']};
for (const rate of [48000, 44100]) for (const [setup, config, chords] of [['all types', CONFIG, {...CHORDS, ...ADDED}], ['the first five types', FIRST_TYPES, CHORDS]])
test(`strummed open, barre and power chords are recognized (${rate} Hz, 3 string timbres, ${setup})`, () => {
  const wrong = [];
  for (const [timbre, harmonics] of Object.entries(TIMBRES)) for (const [name, [frets, root, type]] of Object.entries(chords)) {
    const samples = new Float32Array(rate * 1.5);
    strum(samples, rate, .05, shape(frets), {until: 1.5, harmonics, gain: .1});
    const r = listen(samples, rate, config), got = at(r, 1);
    if (!got.chord || got.chord.root !== root || got.chord.type !== type) wrong.push(`${name} (${timbre}) → ${label(got.chord)}`);
    // the first strum is taken within half a second
    const first = r.find(x => x.chord);
    if (first && first.time > .55) wrong.push(`${name} (${timbre}) took until ${first.time.toFixed(2)} s`);
  }
  assert.deepEqual(wrong, []);
});

test('a single-note melody is no chord: it sends the no-chord command, never a chord command', () => {
  const rate = 48000;
  for (const harmonics of Object.values(TIMBRES)) {
    const samples = new Float32Array(rate * 5);
    [40, 45, 48, 50, 52, 55, 57, 59, 62, 64, 67, 69].forEach((m, i) => pluck(samples, rate, i * .4, m, {seconds: .45, harmonics}));
    const r = listen(samples, rate, {...copyChordConfig(CONFIG), none: 'Chill_07'});
    assert.deepEqual(r.filter(x => x.chord).map(x => label(x.chord)), []);
    assert(r.some(x => x.command === 'Chill_07'), 'sound without a chord sends the none command');
  }
});

test('noise is no chord', () => {
  const rate = 48000, samples = new Float32Array(rate * 2);
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - .5;
  for (let i = 0; i < samples.length; i++) samples[i] = .2 * random();
  assert.deepEqual(listen(samples, rate).filter(x => x.chord).map(x => label(x.chord)), []);
});

test('the 06 demo: every chord of the list is recognized in order and sends its command', () => {
  const rate = 48000, list = CONFIG.chords, {samples, steps} = makeChordDemo(rate, list);
  assert.equal(steps.length, list.length);
  const r = listen(samples, rate);
  for (const [i, step] of steps.entries()) {
    const got = at(r, step.at + CHORD_SECONDS - .1);
    assert.equal(label(got.chord), chordName(step.root, step.type), `chord ${i + 1}`);
    assert.equal(got.command, list[i].command);
    // taken within 0.6 s of the chord change (the long window still holds the last chord for a moment)
    const taken = r.find(x => x.time > step.at && x.chord && x.chord.root === step.root && x.chord.type === step.type);
    assert(taken.time - step.at < .6, `${chordName(step.root, step.type)} taken after ${(taken.time - step.at).toFixed(2)} s`);
  }
  // demo voicings: E-form barre chords on the low E string
  assert.deepEqual(voicing(9, 'min'), [45, 52, 57, 60, 64, 69]);
  assert.deepEqual(voicing(4, '5'), [40, 47, 52]);
  // and the added types, strummed by the demo, read as themselves
  const added = [{root: 5, type: 'M7', command: 'Chill_01'}, {root: 2, type: 'sus4', command: 'Groove_03'}, {root: 11, type: 'dim', command: 'Chill_11'}];
  const demo = makeChordDemo(rate, added), heard = listen(demo.samples, rate);
  for (const step of demo.steps) assert.equal(label(at(heard, step.at + CHORD_SECONDS - .1).chord), chordName(step.root, step.type));
});

test('commands: a listed chord sends its own, an unlisted chord `other`, silence STOP at once', () => {
  const rate = 48000, config = {...copyChordConfig(CONFIG), other: 'Chill_05'};
  const samples = new Float32Array(rate * 4);
  strum(samples, rate, .05, shape(CHORDS.Am[0]), {until: 1.5, gain: .1});   // listed: ChillUp_01
  strum(samples, rate, 2, shape(CHORDS.B7[0]), {until: 3.5, gain: .1});     // not listed: other
  const r = listen(samples, rate, config);
  assert.equal(at(r, 1).command, 'ChillUp_01');
  assert.equal(at(r, 1.7).command, 'STOP', 'silence between the chords');
  assert.equal(at(r, 1.7).chord, null);
  assert.equal(at(r, 3).command, 'Chill_05');
  assert.equal(label(at(r, 3).chord), 'B7');
});

test('a chord type switched off is read as the nearest type left on', () => {
  const rate = 48000, samples = new Float32Array(rate * 1.5);
  strum(samples, rate, .05, shape(CHORDS.G7[0]), {until: 1.5, gain: .1});
  assert.equal(label(at(listen(samples, rate), 1).chord), 'G7');
  assert.equal(label(at(listen(samples, rate, {...copyChordConfig(CONFIG), types: ['maj', 'min']}), 1).chord), 'G');
});

test('a chord change needs `hold` seconds: a short glimpse of another chord does not switch', () => {
  const classifier = new ChordClassifier(CONFIG), hop = 1024 / 48000;
  const profile = (root, intervals) => { const p = new Array(12).fill(0); for (const i of intervals) p[(root + i) % 12] = 1; return p; };
  const C = profile(0, [0, 4, 7]), G = profile(7, [0, 4, 7]);
  let t = 0, r;
  const feed = (chroma, seconds) => { for (const end = t + seconds; t < end; t += hop) r = classifier.step({time: t, chroma}); };
  feed(C, .5); assert.equal(label(r.chord), 'C');
  feed(G, .1); assert.equal(label(r.chord), 'C', 'G for 0.1 s is not enough');
  assert.equal(label(r.candidate), 'G');
  feed(C, .1); feed(G, .3); assert.equal(label(r.chord), 'G');
  assert.equal(r.command, 'GrooveUp_01', 'G sends GrooveUp_01 (とことこ行ったり来たり)');
  // no chord for longer than releaseHold ends it
  feed(null, .3); assert.equal(label(r.chord), 'G');
  feed(null, .5); assert.equal(r.chord, null); assert.equal(r.command, 'STOP');
});

test('well-known progressions: every chord is one the classifier judges, and the demo strums them in order', async () => {
  const {PROGRESSIONS, progressionChords, parseChordName, chordName} = await import('../chord.js');
  assert(PROGRESSIONS.length >= 6);
  for (const p of PROGRESSIONS) {
    const chords = progressionChords(p);
    assert(chords.length >= 3 && chords.every(Boolean), p.name);
    assert.equal(chords.map(k => chordName(k.root, k.type)).join(' '), p.chords, `${p.name}: names round-trip`);
  }
  assert.deepEqual(parseChordName('B♭m7'), {root: 10, type: 'm7'});
  assert.deepEqual(parseChordName('Bbm7'), {root: 10, type: 'm7'});
  assert.equal(parseChordName('Cmaj7'), null);
});
