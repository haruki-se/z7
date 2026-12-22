import test from 'node:test';
import assert from 'node:assert/strict';
import {CHORD_TYPES, ROOT_NAMES, chordName, chordNotes} from '../chord.js';
import {chordDiagram, chordShape, shapeNotes} from '../chord-shapes.js';

test('every chord the classifier knows has a shape that sounds its notes, with the root in the bass', () => {
  for (const {id} of CHORD_TYPES) for (let root = 0; root < 12; root++) {
    const name = chordName(root, id), shape = chordShape(root, id), notes = shapeNotes(shape);
    assert.equal(shape.frets.length, 6, name);
    // Its notes, all of them; a seventh chord may leave out the 5th (the open C7, x32310).
    const heard = new Set(notes.map(n => n % 12)), want = chordNotes(root, id), fifth = (root + 7) % 12;
    assert([...heard].every(pc => want.includes(pc)), `${name}: only its notes`);
    assert(want.every(pc => heard.has(pc) || (pc === fifth && (id === '7' || id === 'm7'))), `${name}: all its notes`);
    assert.equal(Math.min(...notes) % 12, root, `${name}: the root is the lowest note`);
    const pressed = shape.frets.filter(f => f > 0);
    assert(Math.max(...pressed, 0) - Math.min(...pressed, 99) <= 3, `${name}: fits in four frets`);
    assert(notes.length >= 3, name);
  }
});

test('open chords are the usual ones, the rest are barre chords low on the neck', () => {
  assert.deepEqual(chordShape(0, 'maj').frets, [-1, 3, 2, 0, 1, 0]);   // C
  assert.deepEqual(chordShape(9, 'min').frets, [-1, 0, 2, 2, 1, 0]);   // Am
  assert.deepEqual(chordShape(4, 'maj').frets, [0, 2, 2, 1, 0, 0]);    // E
  assert.deepEqual(chordShape(5, 'maj'), {frets: [1, 3, 3, 2, 1, 1], fingers: [1, 3, 4, 2, 1, 1], barre: {fret: 1, from: 0, to: 5}}); // F
  assert.deepEqual(chordShape(11, 'min'), {frets: [-1, 2, 4, 4, 3, 2], fingers: [0, 1, 3, 4, 2, 1], barre: {fret: 2, from: 1, to: 5}}); // Bm
  assert.equal(chordShape(4, '5').barre, null);
  for (const {id} of CHORD_TYPES) for (let root = 0; root < 12; root++)
    assert(Math.max(...chordShape(root, id).frets) <= 9, `${ROOT_NAMES[root]}${id}`);
});

// Fingers: one on every pressed string and none elsewhere; a finger stays on one fret (the forefinger across a barre),
// and a higher finger never sits on a lower fret than a lower finger (the hand is not crossed).
test('every shape says which finger presses each string, as a hand can', () => {
  for (const {id} of CHORD_TYPES) for (let root = 0; root < 12; root++) {
    const name = chordName(root, id), {frets, fingers, barre} = chordShape(root, id);
    assert.equal(fingers.length, 6, name);
    frets.forEach((fret, i) => assert.equal(fret > 0, fingers[i] > 0, `${name}: string ${6 - i}`));
    const fretOf = {};
    frets.forEach((fret, i) => {
      if (fret <= 0) return;
      assert(fingers[i] >= 1 && fingers[i] <= 4, name);
      assert(fretOf[fingers[i]] === undefined || fretOf[fingers[i]] === fret, `${name}: finger ${fingers[i]} on one fret`);
      fretOf[fingers[i]] = fret;
    });
    for (const [a, fa] of Object.entries(fretOf)) for (const [b, fb] of Object.entries(fretOf)) if (Number(a) < Number(b)) assert(fa <= fb, `${name}: fingers ${a} ${b}`);
    if (barre) for (let i = barre.from; i <= barre.to; i++) if (frets[i] === barre.fret) assert.equal(fingers[i], 1, `${name}: the barre is the forefinger`);
  }
});

test('the diagram marks open and muted strings, the barre, the fret numbers and (large) the fingers', () => {
  const c = chordDiagram(0, 'maj');
  assert.match(c, /^<svg class="chord-diagram"/);
  assert.equal((c.match(/×/g) || []).length, 1);
  assert.equal((c.match(/class="cd-open"/g) || []).length, 2);
  assert.match(c, /cd-nut/);
  assert.deepEqual([...c.matchAll(/class="cd-fr"[^>]*>(\d+)</g)].map(m => m[1]), ['1', '2', '3']);
  const cm = chordDiagram(0, 'min'); // A-form at the 3rd fret
  assert.deepEqual([...cm.matchAll(/class="cd-fr"[^>]*>(\d+)</g)].map(m => m[1]), ['3', '4', '5']);
  assert.doesNotMatch(cm, /cd-nut/);
  assert.match(cm, /<rect class="cd-dot"/);
  assert.equal((chordDiagram(0, 'sus4').match(/class="cd-fr"/g) || []).length, 4, 'sus4 on the A-form needs a 4th fret');
  // Drawn large: F = 人 on the barre, 中 on the 3rd string, 薬 on the 5th and 小 on the 4th; the string numbers 1-6.
  const f = chordDiagram(5, 'maj', {width: 150});
  assert.deepEqual([...f.matchAll(/class="cd-finger"[^>]*>(.)</g)].map(m => m[1]), ['人', '薬', '小', '中']);
  assert.deepEqual([...f.matchAll(/class="cd-string"[^>]*>(\d)</g)].map(m => m[1]), ['6', '5', '4', '3', '2', '1']);
  const small = chordDiagram(5, 'maj', {width: 56});
  assert.doesNotMatch(small, /cd-finger|cd-string/, 'too small to read');
});
