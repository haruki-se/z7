import test from 'node:test';
import assert from 'node:assert/strict';
import {FeatureExtractor} from '../analysis.js';
import {CHORD_TYPES, ChordClassifier, DEFAULT_CHORD_CONFIG, PROGRESSIONS, progressionChords} from '../chord.js';
import {makeChordDemo} from '../chord-demo.js';
import {BEAT_POINTS, ChordGame, RATINGS, StrumDetector} from '../chord-game.js';

const RATE = 48000;
// Plays samples through the analysis and the chord judging into the game, as 06 does; extra seconds of silence after.
// delay: seconds of silence before the samples (to play late).
function play(game, samples, {extra = 0, offset = 0, delay = 0} = {}) {
  const lead = Math.round(delay * RATE), all = new Float32Array(lead + samples.length + Math.round(extra * RATE));
  all.set(samples, lead);
  const extractor = new FeatureExtractor(RATE), classifier = new ChordClassifier({...DEFAULT_CHORD_CONFIG, types: CHORD_TYPES.map(t => t.id), chords: []}), strums = new StrumDetector(); // all types: the game judges the progression's own
  const events = [];
  for (let start = 0; start + 2048 <= all.length; start += 1024) {
    const frame = extractor.analyze(all.subarray(start, start + 2048), (start + 2048) / RATE + offset);
    const silent = frame.db < -55;
    const {chord} = classifier.step(frame, silent);
    events.push(...game.step(frame.time, chord, strums.step(frame)));
  }
  return events;
}
const progression = name => progressionChords(PROGRESSIONS.find(p => p.name === name));

test('wait mode: every chord of the demo is hit in order, soon after it lights up', () => {
  for (const name of ['王道進行', 'カノン進行', '丸サ進行']) {
    const chords = progression(name), game = new ChordGame(chords, {mode: 'wait'});
    const events = play(game, makeChordDemo(RATE, chords).samples);
    assert.equal(game.phase, 'done', name);
    assert.deepEqual(events.map(e => e.index), chords.map((_, i) => i), name);
    assert(game.results.every(r => r.rating === 'perfect'), `${name}: ${game.results.map(r => r.reaction.toFixed(2))}`);
    assert.equal(game.mistakes, 0, name);
    assert.equal(game.summary().accuracy, 1);
  }
});

test('wait mode: the time a chord takes is not scored', () => {
  const chords = [{root: 0, type: 'maj'}, {root: 7, type: 'maj'}];
  const quick = new ChordGame(chords), slow = new ChordGame(chords);
  for (const [game, gap] of [[quick, 1], [slow, 30]]) {
    game.step(0, null);
    game.step(gap, {root: 0, type: 'maj', since: gap - .2});
    game.step(2 * gap, {root: 7, type: 'maj', since: 2 * gap - .2});
    assert.equal(game.phase, 'done');
  }
  assert.deepEqual(slow.results.map(r => r.rating), ['perfect', 'perfect']);
  assert.equal(slow.summary().score, quick.summary().score);
  assert(slow.summary().seconds > quick.summary().seconds); // still shown
});
test('wait mode: the same chord twice in a row needs a new strum (or holding it longer)', () => {
  const chords = progression('12小節ブルース'), game = new ChordGame(chords, {mode: 'wait'});
  play(game, makeChordDemo(RATE, chords).samples);
  assert.equal(game.phase, 'done');
  // A7 four times: the 2nd to 4th come with the demo's next strums, not all at once.
  const at = game.results.slice(0, 4).map(r => r.at);
  for (let i = 1; i < 4; i++) assert(at[i] - at[i - 1] >= .15, `A7 #${i + 1} ${at.map(t => t.toFixed(2))}`);
});

test('wait mode: a wrong chord is a mistake and ends the combo; the right one still counts', () => {
  const chords = progression('小室進行'); // Am F G C
  const wrong = [{root: 7, type: 'maj'}, ...chords]; // G first, then the progression
  const game = new ChordGame(chords, {mode: 'wait'});
  play(game, makeChordDemo(RATE, wrong).samples);
  assert.equal(game.phase, 'done');
  assert.equal(game.mistakes, 1);
  assert.equal(game.maxCombo, 4);
});

test('strums: every strum of the demo is found, down and up, a few ms after it is played', () => {
  const chords = progression('ポップパンク進行'), samples = makeChordDemo(RATE, chords).samples;
  const extractor = new FeatureExtractor(RATE), strums = new StrumDetector(), found = [];
  for (let start = 0; start + 2048 <= samples.length; start += 1024) {
    const frame = extractor.analyze(samples.subarray(start, start + 2048), (start + 2048) / RATE);
    if (strums.step(frame)) found.push(frame.time);
  }
  assert.equal(found.length, chords.length * 4, found.map(t => t.toFixed(3)).join(' '));
  found.forEach((t, i) => assert(t - i * .5 >= 0 && t - i * .5 < .05, `strum ${i} at ${t.toFixed(3)}`));
});

test('tempo mode: strums on the beat with the right chords are Perfect; silence misses every bar', () => {
  const chords = progression('ポップパンク進行');
  const game = new ChordGame(chords, {mode: 'tempo', bpm: 120, beats: 4, countIn: 0, lead: 2048 / RATE}); // the demo: a strum each beat at 120
  play(game, makeChordDemo(RATE, chords).samples, {extra: 1});
  assert.equal(game.phase, 'done');
  assert.deepEqual(game.results.map(r => r.rating), ['perfect', 'perfect', 'perfect', 'perfect'], JSON.stringify(game.results.map(r => r.beats)));
  assert.equal(game.summary().accuracy, 1);
  // With lead (the demo starts one window before the first frame) the strums sit on the beat.
  assert(Math.abs(game.summary().meanOffset) < .02, game.summary().meanOffset);
  const quiet = new ChordGame(chords, {mode: 'tempo', bpm: 120, countIn: 1});
  play(quiet, new Float32Array(RATE * 12));
  assert.equal(quiet.phase, 'done');
  assert(quiet.results.every(r => r.rating === 'miss'));
  assert.equal(quiet.summary().score, 0);
});

test('tempo mode: the score is the timing; right chords between the beats score nothing, a little late still counts', () => {
  const chords = progression('ポップパンク進行'), samples = makeChordDemo(RATE, chords).samples;
  const offbeat = new ChordGame(chords, {mode: 'tempo', bpm: 120, countIn: 0});
  play(offbeat, samples, {delay: .25, extra: 1}); // every strum half a beat late
  assert(offbeat.results.every(r => r.right), 'the chords are right');
  assert(offbeat.results.every(r => r.rating === 'miss' && r.points === 0), JSON.stringify(offbeat.results.map(r => r.beats)));
  const onTime = new ChordGame(chords, {mode: 'tempo', bpm: 120, countIn: 0}), late = new ChordGame(chords, {mode: 'tempo', bpm: 120, countIn: 0});
  play(onTime, samples, {extra: 1});
  play(late, samples, {delay: .14, extra: 1}); // ~100 ms after the beat: Good beats, fewer points
  assert(late.results.every(r => r.rating === 'good' && r.points === 4 * BEAT_POINTS.good), late.results.map(r => r.points).join(' '));
  assert(late.summary().score < onTime.summary().score);
  assert(Math.abs(late.summary().meanOffset - onTime.summary().meanOffset - .14) < .02);
  assert.equal(BEAT_POINTS.perfect * 4, RATINGS.perfect.points);
});

test('tempo mode: the wrong chord on the beat scores nothing, and the view counts in then follows the bars', () => {
  const chords = progression('50年代進行');
  const late = new ChordGame(chords, {mode: 'tempo', bpm: 120, countIn: 0});
  play(late, makeChordDemo(RATE, [chords[0], ...chords]).samples, {extra: 1}); // every chord one bar late, strums on the beat
  assert.equal(late.results[0].rating, 'perfect'); // C was played in its own bar too
  assert(late.results.slice(1).every(r => r.rating === 'miss' && !r.right), late.results.map(r => r.rating).join(' '));
  const game = new ChordGame(chords, {mode: 'tempo', bpm: 120, countIn: 1});
  game.step(10, null);
  assert.deepEqual(game.view(10.1), {now: -1, next: 0, beat: 0, countdown: 4, beats: null});
  assert.deepEqual(game.view(11.6), {now: -1, next: 0, beat: 3, countdown: 1, beats: null});
  game.step(12.02, null, true); // a strum 5 ms after the first beat (12.0 + STRUM_LAG)
  assert.deepEqual(game.view(12.7), {now: 0, next: 1, beat: 1, countdown: null, beats: ['perfect', 'miss', null, null]});
  assert.equal(game.strum.rating, 'perfect');
});
