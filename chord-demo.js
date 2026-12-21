// 06 demo: a synthesized guitar strumming the chords of the 06 list in order, each for CHORD_SECONDS (a down-strum
// on the beat, an up-strum half a beat later), then the next. Played through the same analysis as the guitar
// (app.js startAudio), so 06 judges it. Also used by the tests as a stand-in for a strummed guitar.
import {CHORD_TYPES} from './chord.js';

export const CHORD_SECONDS = 2, STRUMS = [0, .5, 1, 1.5], STRUM_GAP = .012;

// Guitar voicings in the shape of an E-form barre chord: the root on the low E string (E2-D#3), the rest above it.
const SHAPES = {maj: [0, 7, 12, 16, 19, 24], min: [0, 7, 12, 15, 19, 24], 7: [0, 7, 10, 16, 19, 24], m7: [0, 7, 10, 15, 19, 24], 5: [0, 7, 12],
  M7: [0, 11, 16, 19], sus4: [0, 7, 12, 17, 19, 24], dim: [0, 6, 12, 15]};
export function voicing(root, type) {
  if (!CHORD_TYPES.some(t => t.id === type)) throw new Error(`unknown chord type ${type}`);
  const bass = 40 + ((root - 4) % 12 + 12) % 12; // E2 = MIDI 40
  return SHAPES[type].map(i => bass + i);
}

// Adds one plucked string to `samples`: harmonics that fade faster than the fundamental, a quick attack, a decay.
// harmonics: amplitude of overtone 2, 3, ... relative to the fundamental.
export function pluck(samples, sampleRate, at, midi, {gain = .12, seconds = 1.2, decay = 2.2, harmonics = [.5, .35, .2, .12, .08]} = {}) {
  const frequency = 440 * 2 ** ((midi - 69) / 12), from = Math.round(at * sampleRate), length = Math.round(seconds * sampleRate);
  for (let i = 0; i < length && from + i < samples.length; i++) {
    const t = i / sampleRate, w = 2 * Math.PI * frequency * t;
    let tone = Math.sin(w);
    harmonics.forEach((a, h) => { tone += a * Math.exp(-t * (2 + 3 * h)) * Math.sin((h + 2) * w); });
    const release = i > length - 400 ? (length - i) / 400 : 1;
    samples[from + i] += gain * Math.min(1, t / .004) * Math.exp(-t * decay) * release * tone;
  }
}
// One strum of the notes (low to high for a down-strum), each string STRUM_GAP after the last; it rings until `until`.
export function strum(samples, sampleRate, at, notes, {down = true, gain = .12, until = at + 1, harmonics} = {}) {
  (down ? notes : [...notes].reverse()).forEach((midi, i) =>
    pluck(samples, sampleRate, at + i * STRUM_GAP, midi, {gain: down ? gain : gain * .7, seconds: Math.max(.05, until - at - i * STRUM_GAP), harmonics}));
}

// chords: [{root, type}] in order. {samples, seconds, steps: [{at, root, type}]} for one loop.
export function makeChordDemo(sampleRate, chords) {
  const seconds = Math.max(1, chords.length) * CHORD_SECONDS, samples = new Float32Array(Math.round(seconds * sampleRate)), steps = [];
  chords.forEach(({root, type}, i) => {
    const at = i * CHORD_SECONDS, notes = voicing(root, type);
    steps.push({at, root, type});
    STRUMS.forEach((beat, s) => strum(samples, sampleRate, at + beat, notes, {down: s % 2 === 0, until: at + (STRUMS[s + 1] ?? CHORD_SECONDS) + .02}));
  });
  return {samples, seconds, steps};
}
