// Where to press for a chord (06): a guitar chord diagram, as on chord-sheet sites. Pure: returns an SVG string.
// Standard tuning. A shape is six frets from the low E string to the high E string; -1 = not played (×), 0 = open (○).
// The common open chords are written out; every other chord is a barre chord, the E-form (root on the 6th string) or
// the A-form (root on the 5th string), whichever sits lower on the neck.
import {chordName} from './chord.js';

export const OPEN_STRINGS = Object.freeze([40, 45, 50, 55, 59, 64]); // E2 A2 D3 G3 B3 E4 (6th string first)
const X = -1;
// Open chords by name (the E and A open chords come from the barre forms at fret 0).
const OPEN = {
  C: [X, 3, 2, 0, 1, 0], C7: [X, 3, 2, 3, 1, 0], CM7: [X, 3, 2, 0, 0, 0],
  D: [X, X, 0, 2, 3, 2], Dm: [X, X, 0, 2, 3, 1], D7: [X, X, 0, 2, 1, 2], Dm7: [X, X, 0, 2, 1, 1], D5: [X, X, 0, 2, 3, X],
  DM7: [X, X, 0, 2, 2, 2], Dsus4: [X, X, 0, 2, 3, 3],
  FM7: [X, X, 3, 2, 1, 0],
  G: [3, 2, 0, 0, 0, 3], G7: [3, 2, 0, 0, 0, 1], GM7: [3, 2, 0, 0, 0, 2],
  B7: [X, 2, 1, 2, 0, 2]
};
// Barre forms: frets above the barre (fret f) per string, X = not played.
const E_FORM = {maj: [0, 2, 2, 1, 0, 0], min: [0, 2, 2, 0, 0, 0], 7: [0, 2, 0, 1, 0, 0], m7: [0, 2, 0, 0, 0, 0], 5: [0, 2, 2, X, X, X],
  M7: [0, X, 1, 1, 0, X], sus4: [0, 2, 2, 2, 0, 0], dim: [0, 1, 2, 0, X, X]};
const A_FORM = {maj: [X, 0, 2, 2, 2, 0], min: [X, 0, 2, 2, 1, 0], 7: [X, 0, 2, 0, 2, 0], m7: [X, 0, 2, 0, 1, 0], 5: [X, 0, 2, 2, X, X],
  M7: [X, 0, 2, 1, 2, 0], sus4: [X, 0, 2, 2, 3, 0], dim: [X, 0, 1, 2, 1, X]};

// {frets: [6 numbers], barre: {fret, from, to} | null} (from/to: string index, 0 = 6th string).
export function chordShape(root, type) {
  const open = OPEN[chordName(root, type)];
  if (open) return {frets: open, barre: null};
  const e = (root - 4 + 12) % 12, a = (root - 9 + 12) % 12;
  const [form, f] = e <= a ? [E_FORM[type], e] : [A_FORM[type], a];
  const frets = form.map(d => d === X ? X : d + f);
  // A barre when the forefinger holds several strings at fret f (not for the power chord, played with single fingers,
  // nor across a muted string, as in the E-form M7 1x221x).
  const at = frets.map((fret, i) => fret === f ? i : -1).filter(i => i >= 0);
  const across = at.length > 1 && frets.slice(at[0], at[at.length - 1] + 1).every(fret => fret !== X);
  const barre = f > 0 && type !== '5' && across ? {fret: f, from: at[0], to: at[at.length - 1]} : null;
  return {frets, barre};
}
// The notes (MIDI) a shape sounds, low to high.
export const shapeNotes = shape => shape.frets.flatMap((fret, i) => fret < 0 ? [] : [OPEN_STRINGS[i] + fret]);

// A chord diagram: strings vertical (6th string left), frets across, the nut on top (or "3fr" when it starts higher).
// ○ open string, × not played, ● where to press, a bar for a barre.
export function chordDiagram(root, type, {width = 52, label = `${chordName(root, type)} の押さえ方`} = {}) {
  const {frets, barre} = chordShape(root, type), ROWS = 4;
  const pressed = frets.filter(f => f > 0), top = Math.max(...pressed, 0) > ROWS ? Math.min(...pressed) : 1;
  const W = 68, H = 72, left = 10, right = 50, y0 = 16, y1 = 64, gap = (right - left) / 5, row = (y1 - y0) / ROWS;
  const x = i => left + i * gap, y = fret => y0 + (fret - top + .5) * row;
  const parts = [];
  for (let i = 0; i < 6; i++) parts.push(`<line x1="${x(i)}" y1="${y0}" x2="${x(i)}" y2="${y1}"/>`);
  for (let r = 0; r <= ROWS; r++) parts.push(`<line x1="${left}" y1="${y0 + r * row}" x2="${right}" y2="${y0 + r * row}"/>`);
  if (top === 1) parts.push(`<rect class="cd-nut" x="${left - .5}" y="${y0 - 2.5}" width="${right - left + 1}" height="3"/>`);
  else parts.push(`<text class="cd-fr" x="${right + 5}" y="${y(top) + 3}">${top}fr</text>`);
  if (barre) parts.push(`<rect class="cd-dot" x="${x(barre.from) - 3.5}" y="${y(barre.fret) - 3.5}" width="${x(barre.to) - x(barre.from) + 7}" height="7" rx="3.5"/>`);
  frets.forEach((fret, i) => {
    if (fret < 0) parts.push(`<text class="cd-mark" x="${x(i)}" y="${y0 - 5}">×</text>`);
    else if (fret === 0) parts.push(`<circle class="cd-open" cx="${x(i)}" cy="${y0 - 7}" r="2.6"/>`);
    else if (!(barre && fret === barre.fret && i >= barre.from && i <= barre.to)) parts.push(`<circle class="cd-dot" cx="${x(i)}" cy="${y(fret)}" r="3.6"/>`);
  });
  return `<svg class="chord-diagram" viewBox="0 0 ${W} ${H}" width="${width}" height="${Math.round(width * H / W)}" role="img" aria-label="${label}">${parts.join('')}</svg>`;
}
