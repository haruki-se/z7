// 06 コードで動かす: the chord being strummed -> a command. Pure logic, no DOM: app.js feeds it every analysis
// frame (its chroma, analysis.js), chord-ui.js shows it and sends the command.
//
// Each frame's chroma (12 pitch-class strengths) is compared with a template of every chord (12 roots x the chord
// types switched on) and of a single note. A template holds the chord's notes with their overtones (overtone h of a
// note sounds 12*log2(h) semitones above it, at weight OVERTONE_DECAY^(h-1)), since a string's overtones land on
// other pitch classes: the 3rd on the fifth, the 5th on the major third. Chroma and templates are compressed
// (power COMPRESS) before the comparison, so a third on one string counts against a root on three (without it,
// E major read as E5). The closest template (cosine similarity) is the frame's chord, if it is close enough
// (minScore); a single note is no chord. Pitch clarity (YIN) cannot tell notes from chords here: the open D chord
// (D3 A3 D4 F#4) is nearly periodic and reads as a clear note.
// OVERTONE_DECAY and COMPRESS were chosen on synthesized strums of 22 open, barre and power chords (3 timbres,
// 48 / 44.1 kHz; tests/chord.test.js): 99.9% of frames right, and 86% of a single-note melody's frames read as
// a note (the rest overlap two notes, which the hold filters out). Not yet checked on a real G3 recording.
// M7, sus4 and dim were added later (2026-12-16) only after checking that, with them on, the 22 chords above still
// read 100% right and a melody still gives no chord. Two voicings stay out of reach: the open EM7 (021100: one D#
// against three E's reads as E) and Csus4 as x33011 (its G is too faint; C + F reads as F5). Both fall back to a
// near chord rather than a wrong one, so a type that is hard to hear costs nothing when it is switched off.
// The chord shown changes only after the new one has been heard for `hold` seconds in a row (a strum's first
// frames still hold the previous chord in the long chroma window), and to no chord after `releaseHold`.
// 03's silence (its gate and hold) ends the chord at once.
import {COMMAND_IDS, keptCommand, renamedCommand} from './motion.js';

export const ROOT_NAMES = Object.freeze(['C', 'C#', 'D', 'E♭', 'E', 'F', 'F#', 'G', 'A♭', 'A', 'B♭', 'B']);
// color: the chord's colour on screen (major / minor as 07's bright / sad).
export const CHORD_TYPES = Object.freeze([
  {id: 'maj', suffix: '', name: 'メジャー', color: '#f5a524', intervals: [0, 4, 7]},
  {id: 'min', suffix: 'm', name: 'マイナー', color: '#3e63dd', intervals: [0, 3, 7]},
  {id: '7', suffix: '7', name: 'セブンス', color: '#d9480f', intervals: [0, 4, 7, 10]},
  {id: 'm7', suffix: 'm7', name: 'マイナーセブンス', color: '#7c5cd6', intervals: [0, 3, 7, 10]},
  {id: '5', suffix: '5', name: 'パワーコード', color: '#2f9e6e', intervals: [0, 7]},
  {id: 'M7', suffix: 'M7', name: 'メジャーセブンス', color: '#d6336c', intervals: [0, 4, 7, 11]},
  {id: 'sus4', suffix: 'sus4', name: 'サスフォー', color: '#0c8599', intervals: [0, 5, 7]},
  {id: 'dim', suffix: 'dim', name: 'ディミニッシュ', color: '#868e96', intervals: [0, 3, 6]}
].map(Object.freeze));
export const TYPE_IDS = Object.freeze(CHORD_TYPES.map(t => t.id));
const TYPE = Object.fromEntries(CHORD_TYPES.map(t => [t.id, t]));
export const MAX_CHORDS = 12;
const OVERTONES = 6, OVERTONE_DECAY = .4, COMPRESS = .75;

export const chordName = (root, type) => `${ROOT_NAMES[root]}${TYPE[type].suffix}`;
export const chordNotes = (root, type) => TYPE[type].intervals.map(i => (root + i) % 12);
export const sameChord = (a, b) => !!a && !!b && a.root === b.root && a.type === b.type;

// Well-known progressions, shown in 06 as examples to play (all in chord types this file judges).
// chords: 'C', 'Am', 'G7', 'Dm7', 'E5', 'FM7' (ROOT_NAMES + a type suffix).
// songs: songs often named as using it (in their own keys; examples, not checked chord by chord).
export const PROGRESSIONS = Object.freeze([
  {name: 'カノン進行', key: 'C', note: 'I→V→VIm→IIIm→IV→I→IV→V。J-POP のサビの定番', chords: 'C G Am Em F C F G',
    songs: ['パッヘルベル「カノン」', '森山直太朗「さくら（独唱）」', 'あいみょん「マリーゴールド」', 'Maroon 5「Memories」']},
  {name: '王道進行', key: 'C', note: 'IV→V→IIIm→VIm。切なく盛り上がる J-POP の定番', chords: 'F G Em Am',
    songs: ['YOASOBI「夜に駆ける」', 'スピッツ「ロビンソン」']},
  {name: '丸サ進行', key: 'C', note: 'IVM7→III7→VIm7→Vm7 I7。おしゃれな響き', chords: 'FM7 E7 Am7 Gm7 C7',
    songs: ['椎名林檎「丸の内サディスティック」', 'Grover Washington Jr.「Just the Two of Us」', 'ずっと真夜中でいいのに。「脳裏上のクラッカー」']},
  {name: '小室進行', key: 'C', note: 'VIm→IV→V→I。90年代の J-POP に多い', chords: 'Am F G C',
    songs: ['TM NETWORK「Get Wild」', '黒うさP「千本桜」', 'Linked Horizon「紅蓮の弓矢」']},
  {name: '50年代進行', key: 'C', note: 'I→VIm→IV→V。オールディーズ・ドゥーワップの定番', chords: 'C Am F G',
    songs: ['Ben E. King「Stand by Me」', 'The Penguins「Earth Angel」']},
  {name: 'ポップパンク進行', key: 'C', note: 'I→V→VIm→IV。洋楽ポップスで最もよく使われる', chords: 'C G Am F',
    songs: ['The Beatles「Let It Be」', 'Journey「Don\'t Stop Believin\'」', 'Jason Mraz「I\'m Yours」']},
  {name: 'ツーファイブワン', key: 'C', note: 'IIm7→V7→I。ジャズの基本', chords: 'Dm7 G7 C',
    songs: ['「枯葉（Autumn Leaves）」', '「Fly Me to the Moon」']},
  {name: '12小節ブルース', key: 'A', note: 'I7→IV7→V7。ブルース・ロックンロールの基本', chords: 'A7 A7 A7 A7 D7 D7 A7 A7 E7 D7 A7 E7',
    songs: ['Chuck Berry「Johnny B. Goode」', 'Elvis Presley「Hound Dog」']},
  {name: 'パワーコードのロック', key: 'E', note: 'I→♭III→IV。歪ませたリフの定番（3度がないのでメジャー・マイナーなし）', chords: 'E5 G5 A5 E5',
    songs: ['Deep Purple「Smoke on the Water」のリフ（原曲はキー G）']}
]);
// 'Am' -> {root: 9, type: 'min'}; null for a name this file cannot judge.
export function parseChordName(name) {
  const m = /^([A-G](?:#|♭|b)?)(.*)$/.exec(String(name).trim());
  if (!m) return null;
  const root = ROOT_NAMES.indexOf(m[1].replace(/b$/, '♭')), alias = {'C#': 1, 'D♭': 1, 'D#': 3, 'G♭': 6, 'G#': 8, 'A#': 10}[m[1].replace(/b$/, '♭')];
  const type = CHORD_TYPES.find(t => t.suffix === m[2]);
  const r = root >= 0 ? root : alias;
  return r === undefined || !type ? null : {root: r, type: type.id};
}
export const progressionChords = progression => progression.chords.split(/\s+/).map(parseChordName);

export const DEFAULT_CHORD_CONFIG = Object.freeze({
  // Chord types to tell apart. A type switched off is read as the nearest one left on (G7 as G with 7 off).
  // Since 2026-12-21 the types and list are the ones set up in the browser (M7, sus4 and dim off). Before, all types
  // were on and the list was C X, G Q, D U, A C, E D, Am A, Em Y, Dm W, FM7 P, Asus4 M, Dsus4 N, Bdim R.
  types: Object.freeze(['maj', 'min', '7', 'm7', '5']),
  chords: Object.freeze([
  // (2026-12-21: the same motions under their names; they were A C U C A Y W D.)
    {root: 0, type: 'maj', command: 'ChillUp_01'}, // C   伸び（前傾・後傾＋揺らし）
    {root: 7, type: 'maj', command: 'Hype_01'},    // G   前へ出て伸び
    {root: 2, type: 'maj', command: 'Groove_03'},  // D   そわそわ
    {root: 9, type: 'maj', command: 'Hype_01'},    // A   前へ出て伸び
    {root: 5, type: 'maj', command: 'STOP'},       // F
    {root: 9, type: 'min', command: 'ChillUp_01'}, // Am  伸び
    {root: 4, type: 'min', command: 'Chill_08'},   // Em  ごろん
    {root: 2, type: 'min', command: 'Hype_06'},    // Dm  毛を逆立てて後ずさり
    {root: 4, type: '7', command: 'STOP'},         // E7
    {root: 9, type: 'm7', command: 'STOP'},        // Am7
    {root: 7, type: 'm7', command: 'HypeUp_01'},   // Gm7 全力疾走 (4本同時に上下＋揺らし until 2026-12-22)
    {root: 0, type: '7', command: 'STOP'}          // C7
  ].map(Object.freeze)),
  other: 'STOP',     // a chord not in the list
  none: 'STOP',      // sound but no chord (single notes, or nothing clear)
  hold: .2,          // seconds a new chord must be heard in a row before it is taken
  releaseHold: .6,   // seconds without a chord before the chord ends (bridges a strum's noisy start)
  minScore: .85      // how close (cosine, 0-1) the chroma must be to the chord's template
});
export const copyChordConfig = c => JSON.parse(JSON.stringify(c));
// A setup saved before M7, sus4 and dim (types and list still as they were by default then) gets the current default
// types and list; any setup the player changed is kept as it is.
// (FIRST_LIST: the first 8 chords of the default list as it was until 2026-12-21.)
const FIRST_TYPES = ['maj', 'min', '7', 'm7', '5'];
const FIRST_LIST = ['0:maj:X', '7:maj:Q', '2:maj:U', '9:maj:C', '4:maj:D', '9:min:A', '4:min:Y', '2:min:W'];
export function upgradeChordConfig(saved) {
  const key = k => `${k.root}:${k.type}:${k.command}`, first = FIRST_LIST;
  const old = Array.isArray(saved?.types) && saved.types.join() === FIRST_TYPES.join() &&
    Array.isArray(saved.chords) && saved.chords.map(key).join() === first.join();
  if (!old) return saved;
  return {...saved, types: [...DEFAULT_CHORD_CONFIG.types], chords: copyChordConfig(DEFAULT_CHORD_CONFIG.chords)};
}

// A setup saved with the motion set before 2026-12-18 (the same letters meant other motions): a kept motion moves to
// its new letter (motion.js keptCommand); a removed one takes the new default of that chord (or of other / none), and
// STOP for a chord not in the default list.
export function renewChordCommands(saved) {
  if (!saved || !Array.isArray(saved.chords)) return saved;
  const fallback = k => DEFAULT_CHORD_CONFIG.chords.find(d => sameChord(d, k))?.command ?? 'STOP';
  return {...saved, chords: saved.chords.map(k => ({...k, command: keptCommand(k.command) ?? fallback(k)})),
    other: keptCommand(saved.other) ?? DEFAULT_CHORD_CONFIG.other, none: keptCommand(saved.none) ?? DEFAULT_CHORD_CONFIG.none};
}

// A setup saved with letters A-Z (until 2026-12-21): each becomes its name now, the same motion (motion.js
// renamedCommand). Names stay; anything else is STOP.
export function renameChordCommands(saved) {
  if (!saved || !Array.isArray(saved.chords)) return saved;
  const name = c => c === 'STOP' || COMMAND_IDS.includes(c) ? c : renamedCommand(c) ?? 'STOP';
  return {...saved, chords: saved.chords.map(k => ({...k, command: name(k.command)})), other: name(saved.other), none: name(saved.none)};
}

const command = v => v === 'STOP' || COMMAND_IDS.includes(v);
const num = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
export function validateChordConfig(c) {
  if (!c || !Array.isArray(c.types) || !c.types.length || !c.types.every(t => TYPE_IDS.includes(t)) || new Set(c.types).size !== c.types.length) return false;
  if (!Array.isArray(c.chords) || c.chords.length > MAX_CHORDS) return false;
  const keys = c.chords.map(k => `${k?.root}:${k?.type}`);
  return c.chords.every(k => Number.isInteger(k.root) && k.root >= 0 && k.root <= 11 && TYPE_IDS.includes(k.type) && command(k.command)) &&
    new Set(keys).size === keys.length && command(c.other) && command(c.none) &&
    num(c.hold, .05, 2) && num(c.releaseHold, .1, 5) && num(c.minScore, .5, .99);
}

// ---------- matching ----------
function profile(root, intervals) {
  const out = new Array(12).fill(0);
  for (const i of intervals) for (let h = 1; h <= OVERTONES; h++) out[(root + i + Math.round(12 * Math.log2(h))) % 12] += OVERTONE_DECAY ** (h - 1);
  const compressed = out.map(v => v ** COMPRESS), length = Math.hypot(...compressed);
  return compressed.map(v => v / length);
}
const SINGLE = Array.from({length: 12}, (_, root) => profile(root, [0]));
const TEMPLATES = Object.fromEntries(CHORD_TYPES.map(t => [t.id, Array.from({length: 12}, (_, root) => profile(root, t.intervals))]));
const cosine = (a, b, length) => { let dot = 0; for (let i = 0; i < 12; i++) dot += a[i] * b[i]; return dot / length; };

// The closest template to a chroma: {root, type, score, second}; type 'note' = a single note; second = the closest
// chord after it (for showing how clear the match was). null for an empty chroma.
export function matchChord(chroma, types = TYPE_IDS) {
  const compressed = chroma?.map(v => v ** COMPRESS), length = compressed ? Math.hypot(...compressed) : 0;
  if (!(length > 0)) return null;
  const all = [];
  for (let root = 0; root < 12; root++) {
    all.push({root, type: 'note', score: cosine(compressed, SINGLE[root], length)});
    for (const type of types) all.push({root, type, score: cosine(compressed, TEMPLATES[type][root], length)});
  }
  all.sort((a, b) => b.score - a.score);
  return {...all[0], second: all.slice(1).find(m => m.type !== 'note') ?? null};
}

// ---------- over time ----------
export class ChordClassifier {
  constructor(config = DEFAULT_CHORD_CONFIG) { this.config = config; this.reset(); }
  reset() {
    this.chord = null;      // {root, type, since} being played, or null
    this.candidate = null;  // {root, type, since} (root null = no chord) heard instead of it, not yet for long enough
    this.heard = null;      // matchChord of the latest frame
    this.command = 'STOP';
  }
  // The command for a chord (or null = no chord) under this config.
  commandFor(chord) {
    if (!chord) return this.config.none;
    return this.config.chords.find(k => sameChord(k, chord))?.command ?? this.config.other;
  }
  // frame: one analysis frame (time, chroma); silent: 03 judged silence. Returns {chord, command, changed, heard,
  // candidate, silent}: chord = {root, type} or null; heard = this frame's match ({root, type, score, second}, type
  // 'note' for a single note) or null; candidate: the chord (root null = none) about to replace it, or null.
  step(frame, silent = false) {
    const c = this.config, time = frame.time;
    this.heard = silent ? null : matchChord(frame.chroma, c.types);
    const h = this.heard, isChord = !!h && h.type !== 'note' && h.score >= c.minScore;
    const now = isChord ? {root: h.root, type: h.type} : {root: null, type: null};
    if (silent) { this.chord = null; this.candidate = null; }
    else if (this.chord ? sameChord(now, this.chord) : now.root === null) this.candidate = null;
    else {
      if (!this.candidate || this.candidate.root !== now.root || this.candidate.type !== now.type) this.candidate = {...now, since: time};
      if (time - this.candidate.since >= (now.root === null ? c.releaseHold : c.hold)) {
        this.chord = now.root === null ? null : {...now, since: time};
        this.candidate = null;
      }
    }
    const command = silent ? 'STOP' : this.commandFor(this.chord);
    const changed = command !== this.command;
    this.command = command;
    return {chord: this.chord, command, changed, heard: h, candidate: this.candidate, silent};
  }
}
