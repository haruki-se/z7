// Playing-style -> command classifier. Pure logic: the same code runs live (app.js) and offline (take.js, tests).
// Input: one FeatureExtractor frame at a time (~21 ms hop). Output: the command that should be active now.
import {clamp, median} from './analysis.js';

export const GESTURES = Object.freeze([
  {id: 'intense', name: '激しい演奏', color: '#d9534f', hint: '強い音量と速い発音が続く'},
  {id: 'bend', name: 'チョーキング', color: '#8e5bd6', hint: '発音後に音程がなめらかに上がる'},
  {id: 'calm', name: '落ち着いた演奏', color: '#3b8fd1', hint: '音量が控えめ・発音がゆっくり'},
  {id: 'cutting', name: 'カッティング', color: '#e39a26', hint: '短く減衰する音程のないアタックが連続'}
]);
export const SILENCE = Object.freeze({id: 'silence', name: '無音（停止）', color: '#9aa8a0', command: 'STOP'});
export const COMMAND_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

export const DEFAULT_GESTURE_CONFIG = Object.freeze({
  gateDb: -55, fullDb: -15,
  // A command starts only when the level goes above startDb. Once running it holds down to gateDb (hysteresis),
  // so quiet noise / soft touches between gateDb and startDb never send a command from STOP.
  startDb: -42,
  bendCents: 70,          // rise from the note's start pitch that counts as a bend (100 = half step)
  intenseThreshold: .6,   // intense score at or above this -> 激しい, otherwise 落ち着いた
  levelWeight: .5,        // share of the intense score from volume; the rest comes from picking speed
  detectDistortion: false,  // opt-in: auto-detect G3 distortion (clean muted cutting can also read as distortion)
  distortedLevelWeight: .1, // same while distortion is on: clipping flattens volume, so picking speed decides
  // Cutting: tuned on a real clean G3 take (chord cutting) plus a clean single-note take as the non-cutting case.
  // 8 dB / 0.4: 66% of the cutting take found, 0 s false cutting on single notes (10 dB / 0.6 found only 20%).
  cuttingThreshold: .4,   // share of percussive attacks in the last 1.5 s (x count and density factors)
  cuttingDecayDb: 8,      // a percussive attack loses at least this much within 120 ms
  switchHold: .2,         // a new style must persist this long before the command switches
  silenceHold: .4,        // silence this long -> STOP
  assignments: Object.freeze({intense: 'A', bend: 'B', calm: 'C', cutting: 'D'})
});

export function validateGestureConfig(c) {
  const ok = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
  return ok(c.gateDb, -90, -10) && ok(c.fullDb, c.gateDb + 6, 0) && ok(c.startDb, c.gateDb, c.fullDb) && ok(c.bendCents, 30, 300) &&
    ok(c.intenseThreshold, .2, .95) && ok(c.levelWeight, 0, 1) && ok(c.distortedLevelWeight, 0, 1) && typeof c.detectDistortion === 'boolean' && ok(c.cuttingThreshold, .2, 1) && ok(c.cuttingDecayDb, 3, 40) &&
    ok(c.switchHold, 0, 2) && ok(c.silenceHold, .05, 3) &&
    GESTURES.every(g => typeof c.assignments?.[g.id] === 'string' && c.assignments[g.id].length > 0);
}

const ONSET_WINDOW = 1.5, INTENSITY_TAU = .6, CLEAR_PITCH = .85, MAX_BEND_CENTS = 400, BEND_HOLD = .3;

export class PlayingClassifier {
  constructor(config = DEFAULT_GESTURE_CONFIG) { this.config = config; this.reset(); }
  reset() {
    this.state = SILENCE.id; this.pending = null; this.pendingSince = 0;
    this.lastTime = null; this.lastCount = null; this.silentSince = 0; this.everSounded = false;
    this.intensity = 0; this.onsets = []; this.note = null; this.bendUntil = -Infinity; this.distorted = false;
  }

  step(f) {
    const c = this.config, t = f.time;
    const dt = this.lastTime === null ? 0 : clamp(t - this.lastTime, 0, .2);
    this.lastTime = t;
    const sounding = Number.isFinite(f.db) && f.db > c.gateDb;
    const loud = Number.isFinite(f.db) && f.db > c.startDb;
    const level = sounding ? clamp((f.db - c.gateDb) / (c.fullDb - c.gateDb), 0, 1) : 0;
    this.intensity += (level - this.intensity) * (1 - Math.exp(-dt / INTENSITY_TAU));

    const newOnset = this.lastCount !== null && f.onsetCount > this.lastCount;
    this.lastCount = f.onsetCount;
    if (newOnset) {
      this.closeOnsets(t);
      this.onsets.push({time: t, peakDb: f.db, minDb: f.db, clarity: [], flatness: [], percussive: null});
      this.note = {start: t, ref: null, refSamples: [], cents: 0, gradual: 0};
    }
    this.trackOnsets(f, t, sounding);
    this.onsets = this.onsets.filter(o => t - o.time <= ONSET_WINDOW);

    let bendCents = 0;
    if (!sounding) this.note = null;
    else bendCents = this.trackPitch(f, t);

    // --- scores (0..1) ---
    const onsetRate = this.onsets.length / ONSET_WINDOW;
    if (typeof f.distorted === 'boolean') this.distorted = f.distorted;
    const levelWeight = this.distorted ? c.distortedLevelWeight : c.levelWeight;
    const intense = levelWeight * clamp((this.intensity - .3) / .4, 0, 1) + (1 - levelWeight) * clamp((onsetRate - 1.5) / 3, 0, 1);
    const judged = this.onsets.filter(o => o.percussive !== null);
    const percussiveRatio = judged.length ? judged.filter(o => o.percussive).length / judged.length : 0;
    const cutting = percussiveRatio * clamp((judged.length - 1) / 2, 0, 1) * clamp(onsetRate / 3, 0, 1);
    const bending = t <= this.bendUntil;
    const bend = bending ? 1 : clamp(bendCents / c.bendCents, 0, 1) * (this.note?.gradual >= 2 ? 1 : .5);
    const scores = {intense, bend, calm: sounding || this.intensity > .05 ? 1 - intense : 0, cutting};

    // --- decision: technique events take priority over overall style ---
    if (loud) this.everSounded = true;
    if (sounding) this.silentSince = null;
    else if (this.silentSince === null) this.silentSince = t;
    let candidate;
    if (!this.everSounded || (!sounding && t - this.silentSince >= c.silenceHold)) candidate = SILENCE.id;
    else if (bending) candidate = 'bend';
    else if (!sounding) candidate = null; // short gap between attacks (e.g. cutting): keep state and pending switch
    else if (cutting >= c.cuttingThreshold) candidate = 'cutting';
    else if (intense >= c.intenseThreshold) candidate = 'intense';
    else candidate = 'calm';
    // Leaving STOP needs a loud enough sound; quiet sound alone never starts a command.
    if (this.state === SILENCE.id && !loud) candidate = SILENCE.id;

    const previous = this.state;
    if (candidate === null) { /* hold */ }
    else if (candidate === this.state) this.pending = null;
    else if (candidate === 'bend' || candidate === SILENCE.id || this.state === SILENCE.id || c.switchHold === 0) this.state = candidate;
    else {
      if (this.pending !== candidate) { this.pending = candidate; this.pendingSince = t; }
      if (t - this.pendingSince >= c.switchHold) { this.state = candidate; this.pending = null; }
    }
    if (this.state !== previous) this.pending = null;
    return {
      time: t, state: this.state, command: this.commandFor(this.state), changed: this.state !== previous,
      candidate: candidate ?? this.state, scores,
      metrics: {intensity: this.intensity, onsetRate, percussiveRatio, bendCents, judgedOnsets: judged.length, distorted: this.distorted, levelWeight}
    };
  }

  commandFor(state) { return state === SILENCE.id ? SILENCE.command : this.config.assignments[state]; }

  // Percussive attack: short (energy falls fast) and without a clear pitch (muted strings / scratch).
  trackOnsets(f, t, sounding) {
    for (const o of this.onsets) {
      if (o.percussive !== null) continue;
      const age = t - o.time;
      if (age <= .03) o.peakDb = Math.max(o.peakDb, f.db);
      else o.minDb = Math.min(o.minDb, sounding ? f.db : -120);
      if (age <= .07) { o.clarity.push(f.pitchClarity ?? 0); if (f.flatness !== null) o.flatness.push(f.flatness); }
      if (age >= .12) this.judge(o);
    }
  }
  closeOnsets() { for (const o of this.onsets) if (o.percussive === null && o.minDb < o.peakDb) this.judge(o); }
  judge(o) {
    const clarity = o.clarity.length ? o.clarity.reduce((a, b) => a + b) / o.clarity.length : 0;
    o.decayDb = o.peakDb - o.minDb;
    o.percussive = o.decayDb >= this.config.cuttingDecayDb && clarity < .6;
  }

  // Bend: after the attack settles, the pitch rises smoothly (several in-between frames) by >= bendCents
  // without a new attack. A sudden jump (hammer-on, slide, octave error) resets the reference instead.
  trackPitch(f, t) {
    if (!this.note) this.note = {start: t, ref: null, refSamples: [], cents: 0, gradual: 0};
    const note = this.note, c = this.config;
    if (!f.f0 || f.pitchClarity < CLEAR_PITCH) return note.cents;
    if (note.ref === null) {
      if (t - note.start < .04) return 0;
      note.refSamples.push(f.f0);
      if (note.refSamples.length >= 3) note.ref = median(note.refSamples);
      return 0;
    }
    const cents = 1200 * Math.log2(f.f0 / note.ref);
    if (Math.abs(cents - note.cents) > 150 || cents > MAX_BEND_CENTS) {
      this.note = {start: t - .04, ref: null, refSamples: [f.f0], cents: 0, gradual: 0};
      return 0;
    }
    if (cents > 15 && cents < c.bendCents) note.gradual++;
    note.cents = cents;
    if (cents >= c.bendCents && note.gradual >= 2) this.bendUntil = t + BEND_HOLD;
    else if (t <= this.bendUntil && cents >= c.bendCents * .5) this.bendUntil = t + BEND_HOLD;
    return cents;
  }
}

// Deterministic 16 s demo with four sections: calm / intense / bends / cutting (4 s each).
export const GESTURE_DEMO_SECTIONS = Object.freeze([
  {from: 0, to: 4, state: 'calm'}, {from: 4, to: 8, state: 'intense'},
  {from: 8, to: 12, state: 'bend'}, {from: 12, to: 16, state: 'cutting'}
]);
export function makeGestureDemo(sampleRate) {
  const data = new Float32Array(sampleRate * 16);
  const tone = phase => (Math.sin(phase) + .5 * Math.sin(2 * phase) + .3 * Math.sin(3 * phase) + .15 * Math.sin(4 * phase)) / 1.95;
  const pluck = (start, length, frequency, amplitude, decay, bend = null) => {
    let phase = 0;
    const from = Math.round(start * sampleRate), to = Math.min(data.length, Math.round((start + length) * sampleRate));
    for (let i = from; i < to; i++) {
      const age = (i - from) / sampleRate;
      let cents = 0;
      if (bend) {
        const {at, up, hold, down, amount} = bend;
        if (age >= at && age < at + up) cents = amount * (age - at) / up;
        else if (age >= at + up && age < at + up + hold) cents = amount;
        else if (age >= at + up + hold && age < at + up + hold + down) cents = amount * (1 - (age - at - up - hold) / down);
      }
      phase += 2 * Math.PI * frequency * 2 ** (cents / 1200) / sampleRate;
      data[i] += amplitude * Math.min(1, age / .004) * Math.exp(-age * decay) * tone(phase);
    }
  };
  // 0-4 s calm: soft, slow, sustained notes
  [196, 246.94, 220, 164.81].forEach((f, i) => pluck(i, 1, f, .035, 1.5));
  // 4-8 s intense: loud repeated notes, 5.5 per second
  for (let i = 0; i < 22; i++) pluck(4 + i * .18, .18, [110, 110, 146.83, 164.81][i % 4], .55, 10);
  // 8-12 s bends: whole-step bend up, hold, release
  pluck(8, 2, 220, .2, .6, {at: .4, up: .25, hold: .6, down: .2, amount: 200});
  pluck(10, 2, 293.66, .2, .6, {at: .4, up: .3, hold: .6, down: .2, amount: 200});
  // 12-16 s cutting: 16th-note muted scratches (filtered noise, very short), 8 per second
  let seed = 12345, low = 0;
  for (let n = 0; n < 32; n++) {
    const from = Math.round((12 + n * .125) * sampleRate), amplitude = n % 4 === 0 ? .6 : .35;
    for (let i = 0; i < .08 * sampleRate && from + i < data.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      low += .35 * ((seed / 2 ** 32) * 2 - 1 - low);
      const age = i / sampleRate;
      data[from + i] += amplitude * Math.min(1, age / .002) * Math.exp(-age * 70) * low * 2.5;
    }
  }
  return data;
}
