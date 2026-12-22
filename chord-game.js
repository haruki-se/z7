// 06 practice game: play a chord progression; the chord to play next lights up, and each chord is rated when it is
// heard. Pure logic, driven by the chord judged from the audio (ChordClassifier in chord.js), the analysis frames' time
// and the strums found in them (StrumDetector). The screen is chord-game-ui.js.
//
// Two ways to play:
//   wait  (自分のペース)：the game waits for each chord. Every chord played is Perfect: the time it took is shown in
//                         the results but never scored (a wrong chord only ends the combo).
//                         The same chord twice in a row needs a new strum, or holding it 1 s more.
//   tempo (テンポに合わせる)：one chord per bar (4 beats) at the tempo, after a count-in bar. Scored on the timing:
//                         each beat earns points by how close the nearest strum is to it (Perfect ±BEAT_PERFECT,
//                         Good ±BEAT_GOOD); the bar's chord must be the right one (heard for at least CHORD_HEARD of the
//                         bar, the window moved DETECT_LAG later), or the bar scores nothing.
import {sameChord} from './chord.js';

export const RATINGS = Object.freeze({
  perfect: {name: 'Perfect', points: 100},
  good: {name: 'Good', points: 40},
  miss: {name: 'Miss', points: 0}
});
export const DETECT_LAG = .3;          // seconds from a strum to the chord being judged (06 measured 0.30-0.35)
export const CHORD_HEARD = .25;        // tempo: share of the bar the right chord must be heard
export const STRUM_LAG = .015;         // tempo: a strum is found this much after it is played (half a 1024-sample hop)
export const BEAT_PERFECT = .06, BEAT_GOOD = .13; // tempo: seconds off the beat
export const BEAT_POINTS = Object.freeze({perfect: 25, good: 12, miss: 0}); // per beat: 4 Perfect beats = 100 a bar
export const BAR_PERFECT = 75, BAR_GOOD = 35; // tempo: a bar's points for its rating
export const REPEAT_HOLD = 1;          // wait mode: the same chord again counts after this long without a strum
const RESTRUM = .15;                   // wait mode: a repeated chord counts this long after its new strum
const COMBO_BONUS = 10;                // points per chord already in the combo (up to 10)

// Strums: a sudden change of the spectrum (spectral flux, analysis.js) well above its recent level. 03's level onset
// misses a strum over a chord still ringing (the level rises only 2-5 dB); the flux jumps 30-50 times.
export const STRUM_FLUX = .5, STRUM_RATIO = 8, STRUM_GAP = .12, STRUM_GATE_DB = -50;
export class StrumDetector {
  constructor() { this.recent = []; this.last = -Infinity; this.above = false; }
  step(frame) {
    const flux = frame.flux ?? 0, base = this.recent.length ? [...this.recent].sort((a, b) => a - b)[this.recent.length >> 1] : 0;
    const above = frame.db > STRUM_GATE_DB && flux >= Math.max(STRUM_FLUX, STRUM_RATIO * base);
    const strum = (above && !this.above && frame.time - this.last >= STRUM_GAP) || (!!frame.onset && frame.time - this.last >= STRUM_GAP);
    if (strum) this.last = frame.time;
    this.above = above;
    if (!above) { this.recent.push(flux); if (this.recent.length > 24) this.recent.shift(); }
    return strum;
  }
}
const beatRating = err => err === null || err === undefined ? 'miss' : Math.abs(err) <= BEAT_PERFECT ? 'perfect' : Math.abs(err) <= BEAT_GOOD ? 'good' : 'miss';

export class ChordGame {
  // chords: [{root, type}]; mode 'wait' | 'tempo'; bpm and beats (per chord) for tempo; countIn: bars before the first.
  // lead: seconds the beat grid starts before the first frame (the demo starts at the first window's start, one
  // window (2048 samples) before the first frame's time).
  constructor(chords, {mode = 'wait', bpm = 80, beats = 4, countIn = 1, lead = 0} = {}) {
    if (!chords.length) throw new Error('コードがありません');
    this.chords = chords.map(({root, type}) => ({root, type}));
    this.mode = mode; this.bpm = bpm; this.beats = beats; this.countIn = mode === 'tempo' ? countIn : 0; this.lead = lead;
    this.reset();
  }
  get bar() { return this.beats * 60 / this.bpm; }
  get beatLength() { return 60 / this.bpm; }
  // How far from a beat a strum still counts for it (never more than ~half a beat at a fast tempo).
  get beatWindow() { return Math.min(BEAT_GOOD, this.beatLength * .45); }
  reset() {
    this.phase = 'ready';      // ready (waiting for the first frame) -> play -> done
    this.t0 = null; this.time = null; this.index = 0;
    this.results = [];          // per chord: {rating, at, points, reaction? | heard, beats?}
    this.score = 0; this.combo = 0; this.maxCombo = 0; this.mistakes = 0;
    this.targetSince = null; this.lastHit = -Infinity; this.lastStrum = -Infinity; this.wrongSince = null;
    this.heardFor = this.chords.map(() => 0);
    this.beatErrors = new Map(); // tempo: beat number (0 = the first chord's first beat) -> seconds off
    this.strum = null;           // tempo: the latest strum {time, beat, err, rating} (rating null = between beats)
  }
  // One analysis frame: time (s), chord = the judged chord {root, type, since} or null, strum = a strum in this frame.
  // Returns the chords rated in this frame: [{index, rating}].
  step(time, chord, strum = false) {
    if (this.phase === 'done') return [];
    if (this.phase === 'ready') { this.phase = 'play'; this.t0 = time - this.lead; this.time = time; this.targetSince = time; }
    const dt = Math.min(Math.max(time - this.time, 0), .1);
    this.time = time;
    if (strum) this.lastStrum = time;
    return this.mode === 'tempo' ? this.stepTempo(time, chord, dt, strum) : this.stepWait(time, chord);
  }
  rate(index, rating, points, extra = {}) {
    if (rating !== 'miss') { this.score += points + COMBO_BONUS * Math.min(this.combo, 10); this.combo++; this.maxCombo = Math.max(this.maxCombo, this.combo); }
    else { this.score += points; this.combo = 0; }
    this.results[index] = {rating, at: this.time, points, ...extra};
    return {index, rating};
  }
  stepWait(time, chord) {
    const target = this.chords[this.index], events = [];
    if (chord && sameChord(chord, target)) {
      const repeated = this.index > 0 && sameChord(this.chords[this.index - 1], target);
      const fresh = chord.since > this.lastHit ||
        (repeated && ((this.lastStrum > this.lastHit && time - this.lastStrum >= RESTRUM) || time - this.lastHit >= REPEAT_HOLD));
      if (fresh) {
        events.push(this.rate(this.index, 'perfect', RATINGS.perfect.points, {reaction: time - this.targetSince})); // the time is not scored
        this.index++; this.lastHit = time; this.targetSince = time; this.wrongSince = null;
        if (this.index >= this.chords.length) this.phase = 'done';
      }
    } else if (chord && chord.since > this.lastHit && chord.since !== this.wrongSince) {
      // A different chord played (once per chord): a mistake, and the combo ends.
      this.wrongSince = chord.since; this.mistakes++; this.combo = 0;
    }
    return events;
  }
  // Tempo: chord i is due from start(i) for a bar; beat k (counted from the first chord) is at beatTime(k).
  start(i) { return this.t0 + (this.countIn + i) * this.bar; }
  beatTime(k) { return this.start(0) + k * this.beatLength; }
  stepTempo(time, chord, dt, strum) {
    const events = [], lastBeat = this.chords.length * this.beats - 1;
    if (strum) {
      // The nearest beat; a closer strum replaces a farther one (several strums a beat, e.g. eighths, are fine).
      const played = time - STRUM_LAG, k = Math.round((played - this.beatTime(0)) / this.beatLength);
      const err = k >= 0 && k <= lastBeat ? played - this.beatTime(k) : null;
      const counts = err !== null && Math.abs(err) <= this.beatWindow;
      if (counts && (!this.beatErrors.has(k) || Math.abs(err) < Math.abs(this.beatErrors.get(k)))) this.beatErrors.set(k, err);
      this.strum = {time, beat: k, err: counts ? err : null, rating: counts ? beatRating(err) : null};
    }
    for (let i = this.index; i < this.chords.length; i++) {
      const from = this.start(i) + DETECT_LAG, to = from + this.bar;
      if (time < from) break;
      if (time <= to) { if (chord && sameChord(chord, this.chords[i])) this.heardFor[i] += dt; continue; }
      if (i !== this.index) break;
      const heard = Math.min(this.heardFor[i] / this.bar, 1), right = heard >= CHORD_HEARD;
      const beats = Array.from({length: this.beats}, (_, b) => this.beatErrors.get(i * this.beats + b) ?? null);
      const points = right ? beats.reduce((sum, err) => sum + BEAT_POINTS[beatRating(err)], 0) : 0;
      events.push(this.rate(i, points >= BAR_PERFECT ? 'perfect' : points >= BAR_GOOD ? 'good' : 'miss', points, {heard, right, beats}));
      this.index++;
      if (this.index >= this.chords.length) this.phase = 'done';
    }
    return events;
  }
  // For the screen. now: the index of the chord to play now (-1 in the count-in), next: the one after it,
  // beat: 0-based beat in the bar (tempo), countdown: beats left in the count-in (tempo),
  // beats: this bar's beats so far, 'perfect' / 'good' / 'miss' by the strum nearest each (null = not yet).
  view(time = this.time) {
    if (this.mode === 'wait' || this.phase !== 'play' || time === null) {
      const now = this.phase === 'done' ? -1 : this.index;
      return {now, next: now >= 0 && now + 1 < this.chords.length ? now + 1 : -1, beat: null, countdown: null, beats: null};
    }
    const pos = (time - this.t0) / this.bar - this.countIn, now = Math.floor(pos);
    const beat = Math.min(Math.floor((pos - now) * this.beats), this.beats - 1);
    if (now < 0) return {now: -1, next: 0, beat, countdown: this.beats - beat, beats: null};
    const beats = Array.from({length: this.beats}, (_, b) => {
      const k = now * this.beats + b;
      if (this.beatErrors.has(k)) return beatRating(this.beatErrors.get(k));
      return time - STRUM_LAG > this.beatTime(k) + this.beatWindow ? 'miss' : null;
    });
    return {now: now < this.chords.length ? now : -1, next: now + 1 < this.chords.length ? now + 1 : -1, beat, countdown: null, beats};
  }
  // After the end: totals. accuracy: wait = chords played / all; tempo = points / the most possible.
  summary() {
    const n = this.chords.length, counts = Object.fromEntries(Object.keys(RATINGS).map(k => [k, 0]));
    for (const r of this.results) if (r) counts[r.rating]++;
    const accuracy = this.results.reduce((sum, r) => sum + (r ? r.points / 100 : 0), 0) / n;
    const errs = [...this.beatErrors.values()];
    return {score: this.score, accuracy, counts, maxCombo: this.maxCombo, mistakes: this.mistakes,
      seconds: this.time === null ? 0 : this.time - this.t0,
      // tempo: how the strums sat against the beat (+ = late), and the share of beats hit
      meanOffset: errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : null,
      beatsHit: this.mode === 'tempo' ? errs.length / (n * this.beats) : null};
  }
}

// ---------- ゲームの動き: the robot reacts to how the game goes ----------
// While a game moves the robot, it sends only these (not 06's chord list): a chord played right (a Perfect or Good bar
// in tempo mode) the correct motion, a wrong one (a Miss bar, or a wrong chord in wait mode) the incorrect motion, each
// for a while and then STOP. A combo every REWARD_EVERY chords sends a reward motion instead (the bigger the combo,
// the bigger the motion: 4, 8, 12 and up), clearing the progression a victory motion. The defaults stay in place (no
// wheels), so cutting them short never leaves the robot somewhere else.
export const REWARD_EVERY = 4;
export const REWARD_KINDS = Object.freeze([
  {id: 'correct', name: '正解', ms: 1500},
  {id: 'miss', name: '不正解', ms: 2000},
  {id: 'combo1', name: `${REWARD_EVERY}コンボ`, ms: 3000},
  {id: 'combo2', name: `${REWARD_EVERY * 2}コンボ`, ms: 3000},
  {id: 'combo3', name: `${REWARD_EVERY * 3}コンボ〜`, ms: 3000},
  {id: 'clear', name: 'クリア', ms: 5000}
]);
export const DEFAULT_REWARDS = Object.freeze({
  correct: 'Groove_06',   // うなずき
  miss: 'Game_01',        // 首をかしげる (motion.js GAME_PROGRAMS)
  combo1: 'GrooveUp_07',  // 足踏みダンス
  combo2: 'Game_08',      // 跳ねる (HypeUp_05 until 2026-12-22)
  combo3: 'Game_09',      // ロデオ (HypeUp_06 until then)
  clear: 'Game_10'});     // 4本同時に上下＋揺らし (HypeUp_01 until then)
// Defaults replaced since: the first one for a wrong chord (Chill_04 香箱座り, 2026-12-21), and the HypeUp ones, which
// travel since 2026-12-22 (the same motions are Game_08-10 now).
const OLD_REWARDS = Object.freeze({miss: 'Chill_04', combo2: 'HypeUp_05', combo3: 'HypeUp_06', clear: 'HypeUp_01'});
// Saved choices: a kind holds a command of `ids` or '' (none: STOP); anything else takes the default, and so does a
// default replaced since (OLD_REWARDS).
export function normalizeRewards(saved, ids) {
  const kept = id => saved?.[id] === '' || (ids.includes(saved?.[id]) && saved[id] !== OLD_REWARDS[id]);
  return Object.fromEntries(REWARD_KINDS.map(({id}) => [id, kept(id) ? saved[id] : DEFAULT_REWARDS[id]]));
}
// Misses in a row build up (the tilt itself is over in a moment): from the 2nd one in a row, each sits the robot a
// step lower (SIT_STEPS, the 5th step and on stays there), and it stays sitting until a chord is played right, which
// stands it up (STAND_UP) instead of the correct motion.
export const SIT_STEPS = Object.freeze(['Game_02', 'Game_03', 'Game_04', 'Game_05', 'Game_06']);
export const STAND_UP = 'Game_07';
// The command for a step's motion: kind from rewardFor, streak = misses in a row including this one, choices =
// normalizeRewards. Returns the command ('' = none).
export function gameMotion(kind, streak, choices) {
  if (kind === 'miss' && streak >= 2) return SIT_STEPS[Math.min(streak - 2, SIT_STEPS.length - 1)];
  if (kind === 'correct' && streak > 0) return STAND_UP;  // streak: the misses before this chord
  return choices[kind];
}
// What one step of the game earned: before = {combo, mistakes} just before game.step, events = what it returned.
// {kind} with kind a REWARD_KINDS id (combos also {combo}), or null.
export function rewardFor(before, game, events) {
  if (events.length && game.phase === 'done') return {kind: 'clear'};
  if (events.some(e => e.rating === 'miss') || game.mistakes > before.mistakes) return {kind: 'miss'};
  if (!events.length) return null;
  if (game.combo !== before.combo && game.combo >= REWARD_EVERY && game.combo % REWARD_EVERY === 0)
    return {kind: `combo${Math.min(game.combo / REWARD_EVERY, 3)}`, combo: game.combo};
  return {kind: 'correct'};
}
// A new motion replaces the one playing, except that a correct chord does not cut a combo or clear motion short.
export const replacesReward = (playing, kind) => !playing || kind !== 'correct' || playing === 'correct' || playing === 'miss';
