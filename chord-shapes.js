// Where to press for a chord (06): a guitar chord diagram, as on chord-sheet sites. Pure: returns an SVG string.
// Standard tuning. A shape is six frets from the low E string to the high E string; -1 = not played (×), 0 = open (○).
// fingers: the finger on each string, 1 人差し指 2 中指 3 薬指 4 小指, 0 = none (open or not played).
// The common open chords are written out; every other chord is a barre chord, the E-form (root on the 6th string) or
// the A-form (root on the 5th string), whichever sits lower on the neck.
import {chordName} from './chord.js';

export const OPEN_STRINGS = Object.freeze([40, 45, 50, 55, 59, 64]); // E2 A2 D3 G3 B3 E4 (6th string first)
const X = -1;
// Open chords by name, [frets, fingers] (the E and A open chords come from the barre forms at fret 0).
const OPEN = {
  C: [[X, 3, 2, 0, 1, 0], [0, 3, 2, 0, 1, 0]], C7: [[X, 3, 2, 3, 1, 0], [0, 3, 2, 4, 1, 0]], CM7: [[X, 3, 2, 0, 0, 0], [0, 3, 2, 0, 0, 0]],
  D: [[X, X, 0, 2, 3, 2], [0, 0, 0, 1, 3, 2]], Dm: [[X, X, 0, 2, 3, 1], [0, 0, 0, 2, 3, 1]], D7: [[X, X, 0, 2, 1, 2], [0, 0, 0, 2, 1, 3]],
  Dm7: [[X, X, 0, 2, 1, 1], [0, 0, 0, 2, 1, 1]], D5: [[X, X, 0, 2, 3, X], [0, 0, 0, 1, 3, 0]],
  DM7: [[X, X, 0, 2, 2, 2], [0, 0, 0, 1, 2, 3]], Dsus4: [[X, X, 0, 2, 3, 3], [0, 0, 0, 1, 3, 4]],
  FM7: [[X, X, 3, 2, 1, 0], [0, 0, 3, 2, 1, 0]],
  G: [[3, 2, 0, 0, 0, 3], [2, 1, 0, 0, 0, 3]], G7: [[3, 2, 0, 0, 0, 1], [3, 2, 0, 0, 0, 1]], GM7: [[3, 2, 0, 0, 0, 2], [3, 2, 0, 0, 0, 1]],
  B7: [[X, 2, 1, 2, 0, 2], [0, 2, 1, 3, 0, 4]]
};
// Barre forms: frets above the barre (fret f) per string, X = not played.
const E_FORM = {maj: [0, 2, 2, 1, 0, 0], min: [0, 2, 2, 0, 0, 0], 7: [0, 2, 0, 1, 0, 0], m7: [0, 2, 0, 0, 0, 0], 5: [0, 2, 2, X, X, X],
  M7: [0, X, 1, 1, 0, X], sus4: [0, 2, 2, 2, 0, 0], dim: [0, 1, 2, 0, X, X]};
const A_FORM = {maj: [X, 0, 2, 2, 2, 0], min: [X, 0, 2, 2, 1, 0], 7: [X, 0, 2, 0, 2, 0], m7: [X, 0, 2, 0, 1, 0], 5: [X, 0, 2, 2, X, X],
  M7: [X, 0, 2, 1, 2, 0], sus4: [X, 0, 2, 2, 3, 0], dim: [X, 0, 1, 2, 1, X]};
// Their fingers: [as an open chord (f = 0, the forefinger is free), higher up (the forefinger holds fret f)].
const E_FINGERS = {maj: [[0, 2, 3, 1, 0, 0], [1, 3, 4, 2, 1, 1]], min: [[0, 2, 3, 0, 0, 0], [1, 3, 4, 1, 1, 1]],
  7: [[0, 2, 0, 1, 0, 0], [1, 3, 1, 2, 1, 1]], m7: [[0, 2, 0, 0, 0, 0], [1, 3, 1, 1, 1, 1]], 5: [[0, 2, 3, 0, 0, 0], [1, 3, 4, 0, 0, 0]],
  M7: [[0, 0, 1, 2, 0, 0], [1, 0, 3, 4, 2, 0]], sus4: [[0, 2, 3, 4, 0, 0], [1, 2, 3, 4, 1, 1]], dim: [[0, 1, 2, 0, 0, 0], [1, 2, 3, 1, 0, 0]]};
const A_FINGERS = {maj: [[0, 0, 1, 2, 3, 0], [0, 1, 2, 3, 4, 1]], min: [[0, 0, 2, 3, 1, 0], [0, 1, 3, 4, 2, 1]],
  7: [[0, 0, 2, 0, 3, 0], [0, 1, 3, 1, 4, 1]], m7: [[0, 0, 2, 0, 1, 0], [0, 1, 3, 1, 2, 1]], 5: [[0, 0, 1, 2, 0, 0], [0, 1, 3, 4, 0, 0]],
  M7: [[0, 0, 2, 1, 3, 0], [0, 1, 3, 2, 4, 1]], sus4: [[0, 0, 1, 2, 3, 0], [0, 1, 2, 3, 4, 1]], dim: [[0, 0, 1, 3, 2, 0], [0, 1, 2, 4, 3, 0]]};

// {frets: [6 numbers], fingers: [6 numbers], barre: {fret, from, to} | null} (from/to: string index, 0 = 6th string).
export function chordShape(root, type) {
  const open = OPEN[chordName(root, type)];
  if (open) return {frets: open[0], fingers: open[1], barre: null};
  const e = (root - 4 + 12) % 12, a = (root - 9 + 12) % 12;
  const [form, fingering, f] = e <= a ? [E_FORM[type], E_FINGERS[type], e] : [A_FORM[type], A_FINGERS[type], a];
  const frets = form.map(d => d === X ? X : d + f), fingers = fingering[f > 0 ? 1 : 0];
  // A barre when the forefinger holds several strings at fret f (not for the power chord, played with single fingers,
  // nor across a muted string, as in the E-form M7 1x221x).
  const at = frets.map((fret, i) => fret === f ? i : -1).filter(i => i >= 0);
  const across = at.length > 1 && frets.slice(at[0], at[at.length - 1] + 1).every(fret => fret !== X);
  const barre = f > 0 && type !== '5' && across ? {fret: f, from: at[0], to: at[at.length - 1]} : null;
  return {frets, fingers, barre};
}
// The notes (MIDI) a shape sounds, low to high.
export const shapeNotes = shape => shape.frets.flatMap((fret, i) => fret < 0 ? [] : [OPEN_STRINGS[i] + fret]);

// A chord diagram, as in Japanese chord books: strings across (1st string on top, 6th at the bottom), frets standing,
// the nut on the left (a double line; from a higher fret a single line), the fret numbers over the fret wires.
// A red dot where to press, a thick rounded red bar for a barre, ○ open string and × not played left of the nut.
// Drawn large (width 120 and up, where the kanji can be read; fingers: true / false to choose), the string numbers stand on the left and each dot
// says its finger: 人 人差し指, 中 中指, 薬 薬指, 小 小指 (the barre 人). 3 frets wide, 4 when the shape needs them;
// width is for 3.
export const FINGER_NAMES = Object.freeze(['', '人', '中', '薬', '小']);
export function chordDiagram(root, type, {width = 52, label = `${chordName(root, type)} の押さえ方`, fingers: large = width >= 120} = {}) {
  const {frets, fingers, barre} = chordShape(root, type);
  const pressed = frets.filter(f => f > 0), high = Math.max(...pressed, 0);
  const top = high > 4 ? Math.min(...pressed) : 1, count = Math.max(3, high - top + 1);
  const left = 22, fretW = 16, right = left + count * fretW, gap = 8, R = 3.5;
  const W = right + 3, H = 58, W3 = left + 3 * fretW + 3;
  const y = i => 12 + (5 - i) * gap;                // string i (0 = 6th string) -> its line
  const x = fret => left + (fret - top + .5) * fretW; // the middle of a fret
  const parts = [];
  for (let i = 0; i < 6; i++) {
    parts.push(`<line x1="${left}" y1="${y(i)}" x2="${right}" y2="${y(i)}"/>`);
    if (large) parts.push(`<text class="cd-string" x="4" y="${y(i) + 2.6}">${6 - i}</text>`);
  }
  for (let k = 1; k <= count; k++) {
    parts.push(`<line x1="${left + k * fretW}" y1="${y(5)}" x2="${left + k * fretW}" y2="${y(0)}"/>`);
    parts.push(`<text class="cd-fr" x="${left + k * fretW}" y="${y(5) - 4.5}">${top + k - 1}</text>`);
  }
  if (top === 1) parts.push(`<line class="cd-nut" x1="${left - 3}" y1="${y(5)}" x2="${left - 3}" y2="${y(0)}"/><line class="cd-nut" x1="${left}" y1="${y(5)}" x2="${left}" y2="${y(0)}"/>`);
  else parts.push(`<line class="cd-edge" x1="${left}" y1="${y(5)}" x2="${left}" y2="${y(0)}"/>`);
  const onBarre = (fret, i) => barre && fret === barre.fret && i >= barre.from && i <= barre.to;
  const finger = (cx, cy, n) => large ? `<text class="cd-finger" x="${cx}" y="${cy + 1.75}">${FINGER_NAMES[n]}</text>` : '';
  if (barre) {
    parts.push(`<rect class="cd-dot" x="${x(barre.fret) - R}" y="${y(barre.to) - R - 1}" width="${2 * R}" height="${y(barre.from) - y(barre.to) + 2 * R + 2}" rx="${R}"/>`);
    parts.push(finger(x(barre.fret), (y(barre.from) + y(barre.to)) / 2, 1));
  }
  frets.forEach((fret, i) => {
    const mx = left - 9;
    if (fret < 0) parts.push(`<text class="cd-mark" x="${mx}" y="${y(i) + 2.8}">×</text>`);
    else if (fret === 0) parts.push(`<circle class="cd-open" cx="${mx}" cy="${y(i)}" r="2.5"/>`);
    else if (!onBarre(fret, i)) parts.push(`<circle class="cd-dot" cx="${x(fret)}" cy="${y(i)}" r="${R}"/>${finger(x(fret), y(i), fingers[i])}`);
  });
  const w = width * W / W3;
  return `<svg class="chord-diagram" viewBox="0 0 ${W} ${H}" width="${Math.round(w)}" height="${Math.round(w * H / W)}" role="img" aria-label="${label}">${parts.join('')}</svg>`;
}
