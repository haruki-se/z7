// Playing-style -> command classifier. Pure logic: the same code runs live (app.js) and offline (take.js, tests).
// Input: one FeatureExtractor frame at a time (~21 ms hop). Output: the command that should be active now.
// Three styles: 激しい演奏, 落ち着いた演奏 (two stages) and カッティング. Bend, slide down, long tone and vibrato were
// judged too until 2026-12-18 (with their own pitch tracks); they were dropped to judge these three more reliably.
// Each style has two commands: the normal one (assignments) and a body-swing one (bodyAssignments) used while the
// playing is built up. Since 2026-12-18 (second change) the style comes from the volume and 盛り上がり from the
// tempo: 激しい = loud, 落ち着いた = soft, カッティング = short strokes; within each, slow = ふつう and fast =
// 盛り上がり, with a tempo line (attacks per second) per style (bodyRate). Calm playing comes in two stages: quiet
// (stage 1, intense score below quietThreshold) and calm (stage 2, up to intenseThreshold); both use calmBodyRate.
import {clamp} from './analysis.js';
import {COMMAND_IDS} from './motion.js';

export const GESTURES = Object.freeze([
  {id: 'intense', name: '激しい演奏', color: '#e5484d', hint: '強い音量と速い発音が続く'},
  {id: 'quiet', name: '落ち着いた演奏1', color: '#5fa8d3', hint: 'とても控えめ・ゆっくり（激しさが1段階目の境目未満）'},
  {id: 'calm', name: '落ち着いた演奏2', color: '#0b84e6', hint: '音量が控えめ・発音がゆっくり（1より少し強い）'},
  {id: 'cutting', name: 'カッティング', color: '#ec7a12', hint: '短く減衰する音程のないアタックが一定のリズムで連続'}
]);
// Ids of the styles dropped on 2026-12-18 (saved settings may still name them).
export const DROPPED_GESTURES = Object.freeze(['bend', 'slide', 'sustain', 'vibrato']);
export const DROPPED_SETTINGS = Object.freeze(['bendCents', 'slideCents', 'vibratoCents', 'sustainSeconds']);
export const SILENCE = Object.freeze({id: 'silence', name: '無音（停止）', color: '#8d8b85', command: 'STOP'});
export const COMMAND_LETTERS = COMMAND_IDS;  // the commands (motion.js); named so since it held the letters A-Z

export const DEFAULT_GESTURE_CONFIG = Object.freeze({
  // Strength (強さ, see LOUDNESS_TAU) runs from 0 at gateDb to 1 at fullDb (強く弾いた音). 03's 「思い切り弾いて
  // 5秒測って設定」 sets fullDb from the player's own hardest playing (fullDbFromPlaying).
  // Defaults since 2026-12-21: the values tuned in the browser with the THR II (were -55 / -15, .8, 1 and all four
  // styles on). With them strength .3 is -63.4 dBFS and .7 is -38.6 dBFS.
  gateDb: -82, fullDb: -20,
  // A command starts only when the level goes above startDb. Once running it holds down to gateDb (hysteresis),
  // so quiet noise / soft touches between gateDb and startDb never send a command from STOP.
  startDb: -42,
  // Intense score = levelWeight x volume part + the rest x picking speed (see step). With levelWeight 1 it is the
  // volume alone: strength .3 -> 0 .. .7 -> 1. The default .74 mixes in a quarter of picking speed, so .73 is
  // reached by loud playing alone (strength .69 and up) or by fairly loud, fast playing.
  // (Before 2026-12-18, levelWeight .5 and threshold .6: fast soft playing read intense and loud slow playing calm,
  // and then the tempo could not tell ふつう from 盛り上がり within one style.)
  intenseThreshold: .73,  // intense score at or above this -> 激しい, otherwise 落ち着いた
  // Calm in two stages: intense score below this -> 落ち着いた演奏1 (body swing only), up to intenseThreshold ->
  // 落ち着いた演奏2. 0 turns stage 1 off. Leaving stage 1 needs QUIET_RELEASE more (hysteresis). (Stage 1 is off
  // by default since 2026-12-21, see enabled.)
  quietThreshold: .4,
  levelWeight: .74,       // share of the intense score from volume; the rest comes from picking speed
  detectDistortion: false,  // opt-in: auto-detect G3 distortion (clean muted cutting can also read as distortion)
  distortedLevelWeight: .1, // same while distortion is on: clipping flattens volume, so picking speed decides
  // Cutting: tuned on a real clean G3 take (chord cutting) plus a clean single-note take as the non-cutting case.
  // 8 dB / 0.4: 66% of the cutting take found, 0 s false cutting on single notes (10 dB / 0.6 found only 20%).
  cuttingThreshold: .4,   // share of percussive attacks in the last 1.5 s (x count and density factors)
  cuttingDecayDb: 8,      // a percussive attack loses at least this much within 120 ms
  // Rhythm (0..1, see pulseRegularity): how well the attacks of the last RHYTHM_WINDOW sit on one steady pulse.
  // The cutting score is multiplied by 1 + cuttingRhythmWeight x (2 x rhythm - 1): x1.5 on a steady pulse, x0.5 for
  // attacks at random times (with the default 0.5); x1 while there are too few attacks to tell. 0 = rhythm unused.
  cuttingRhythmWeight: .5,
  switchHold: .2,         // a new style must persist this long before the command switches
  silenceHold: .4,        // silence this long -> STOP
  // Body swing (D-G, 盛り上がり): the tempo, as strums per second over the last 1.5 s (tempoRate), at or above the
  // style's line for BODY_START; it ends below the line - BODY_RELEASE (hysteresis). One per style; quiet (stage 1)
  // uses calm's. 8th notes at 120 BPM = 4 per second. The 1.5 s window counts whole attacks, so the rate moves in
  // steps of 0.67 per second. Cutting: muted strokes are not all found (real G3 chord cutting on a ~0.24 s grid,
  // level attacks: 2.7-3.3 per second, about 70% of the strokes), and the found rate jumps by 0.67 around its mean, so
  // it must sit well above the line to stay there for BODY_START. The line was 7 from 2026-12-18 to 21: never reached
  // (the take replayed 1.8x faster, a 0.13 s grid: 4.7 per second found, 0% built up at a line of 7, 5 or 4.5).
  // At 4 the take stays ふつう at its own speed and builds up 1.6x (55%) and 1.8x faster (84%).
  intenseBodyRate: 4, calmBodyRate: 3, cuttingBodyRate: 4,
  // Default commands (motion.js DEFAULT_PROGRAMS): intense Hype_03 爪とぎ / built up HypeUp_01 全力疾走 (4本同時に上下＋揺らし until 2026-12-22),
  // quiet Chill_01 ボディ揺らしだけ (also when fast: its motion is already the smallest), calm Chill_03 ふみふみ /
  // ChillUp_01 伸び, cutting Groove_02 お尻ふりふり / GrooveUp_02 じゃれる (until 2026-12-21 the letters J D B I A M X).
  // (05's motion groups, on by default, pick from pools instead.)
  assignments: Object.freeze({intense: 'Hype_03', quiet: 'Chill_01', calm: 'Chill_03', cutting: 'Groove_02'}),
  bodyAssignments: Object.freeze({intense: 'HypeUp_01', quiet: 'Chill_01', calm: 'ChillUp_01', cutting: 'GrooveUp_02'}),
  // Styles that are judged at all (03 「判定する奏法」). An off style is skipped, so the next style on that matches
  // wins; sound no style on matches is STOP (after switchHold). Quiet is stage 1 of calm: with quiet off, calm covers
  // its range too (like quietThreshold 0). Quiet is off by default since 2026-12-21.
  enabled: Object.freeze(['intense', 'calm', 'cutting'])
});

export function validateGestureConfig(c) {
  const ok = (v, lo, hi) => Number.isFinite(v) && v >= lo && v <= hi;
  return ok(c.gateDb, -90, -10) && ok(c.fullDb, c.gateDb + 6, 0) && ok(c.startDb, c.gateDb, c.fullDb) &&
    ok(c.intenseThreshold, .2, .95) && ok(c.quietThreshold, 0, c.intenseThreshold - .05) && ok(c.levelWeight, 0, 1) && ok(c.distortedLevelWeight, 0, 1) && typeof c.detectDistortion === 'boolean' && ok(c.cuttingThreshold, .2, 1) && ok(c.cuttingDecayDb, 3, 40) && ok(c.cuttingRhythmWeight, 0, 1) &&
    ok(c.switchHold, 0, 2) && ok(c.silenceHold, .05, 3) && BODY_RATE_KEYS.every(key => ok(c[key], BODY_RATE_MIN, BODY_RATE_MAX)) &&
    GESTURES.every(g => typeof c.assignments?.[g.id] === 'string' && c.assignments[g.id].length > 0 &&
      typeof c.bodyAssignments?.[g.id] === 'string' && c.bodyAssignments[g.id].length > 0) &&
    Array.isArray(c.enabled) && c.enabled.length > 0 && new Set(c.enabled).size === c.enabled.length && c.enabled.every(id => GESTURES.some(g => g.id === id));
}

const ONSET_WINDOW = 1.5;
// Strength (強さ, also the 盛り上がり level): short-term loudness. The power, not the dB level, is averaged over
// LOUDNESS_TAU and put on the gateDb..fullDb scale. Until 2026-12-18 the dB level was averaged (time constant 0.6 s),
// which counted the near-silent decay between damped strokes as weak playing: hard chord cutting on a G3 stayed
// around 0.45 and fast bridge-muted picking around 0.55 (the 盛り上がり line 0.8 was never reached), while slow
// ringing chords read higher than both. The power average follows the strokes, as the ear does (the same takes:
// about 0.75 and 0.67 at the default fullDb; 03's 「思い切り弾いて測る」 brings the player's hardest to about 1).
// After the playing stops it falls by about 22 dB per second (0.3 s: 14 dB/s, kept 盛り上がり going while a single
// hard pick was fading out).
const LOUDNESS_TAU = .2;
const QUIET_RELEASE = .05;
// Cutting is left only when its score falls this far below cuttingThreshold (hysteresis). Real cutting mixes muted
// strokes with ringing accent chords (G3 take: short-long pattern), and 1.5 s holds only 3-4 attacks, so one ringing
// chord drops the percussive share to .25-.33. G3 chord cutting (level-based attacks): 52% cutting with 6 switches
// without it, 72% with 2 switches with it; the demo's cutting after intense 81% and calm after cutting 60% (with the
// 3 s share used before: 76% / 56% / 31%).
const CUTTING_RELEASE = .2;
// Rhythm: attacks of the last RHYTHM_WINDOW s, at least RHYTHM_MIN_ONSETS of them (with fewer, attacks at random
// times line up with some pulse by chance about as well as a played rhythm). See pulseRegularity.
const RHYTHM_WINDOW = 3, RHYTHM_MIN_ONSETS = 6;
// Sound that no style that is on matches: STOP, but after switchHold like a style change (not at once like silence).
const UNMATCHED = 'unmatched';
// Body swing (盛り上がり). A new style starts directly with the matching variant. The swing starts once the tempo
// has stayed at the style's line or above for BODY_START (a held tempo, not one quick pair of strokes), and stops
// once it has stayed below the line - BODY_RELEASE (attacks per second) for BODY_HOLD (a short dip does not stop it).
// The 1.5 s window moves in steps of 0.67 per second, so the release is one attack fewer than the line.
export const BODY_RELEASE = .7, BODY_HOLD = .5, BODY_START = 1;
// The tempo line of each style (settings key), its allowed range, and the top of the 盛り上がり meter (excite = 1).
export const BODY_RATE_KEYS = Object.freeze(['intenseBodyRate', 'calmBodyRate', 'cuttingBodyRate']);
export const BODY_RATE_MIN = 1, BODY_RATE_MAX = 8;
export const bodyRateKey = style => style === 'quiet' ? 'calmBodyRate' : `${style}BodyRate`;

// Rhythm regularity of attack times (s), 0..1: do they sit on one steady pulse (a grid of period 0.1-0.6 s, with
// skipped grid steps allowed, so 16ths with rests or an 8th + quarter pattern count too)? For each period, the phase
// coherence R = |mean of e^(2 pi i t / period)| (1 = every attack on the grid); the best period wins. Attacks at random
// times reach a median best R of about 2.1 / sqrt(n) by chance (simulated, n = 6-14), which is taken off:
// (R - chance) / (1 - chance). Real G3 chord cutting (level-based attacks, 3 s): R .90-.99 with ~10 attacks -> ~.8.
// null while there are fewer than RHYTHM_MIN_ONSETS attacks.
export function pulseRegularity(times) {
  if (times.length < RHYTHM_MIN_ONSETS) return null;
  let best = 0, period = 0;
  for (let T = .1; T <= .6; T *= 1.01) {
    let c = 0, s = 0;
    for (const t of times) { const a = 2 * Math.PI * t / T; c += Math.cos(a); s += Math.sin(a); }
    const R = Math.hypot(c, s) / times.length;
    if (R > best) { best = R; period = T; }
  }
  const chance = Math.min(.95, 2.1 / Math.sqrt(times.length));
  return {rhythm: clamp((best - chance) / (1 - chance), 0, 1), period, coherence: best};
}

export class PlayingClassifier {
  constructor(config = DEFAULT_GESTURE_CONFIG) { this.config = config; this.reset(); }
  reset() {
    this.state = SILENCE.id; this.pending = null; this.pendingSince = 0; this.body = false; this.bodySince = null; this.strongSince = null;
    this.lastTime = null; this.lastCount = null; this.silentSince = 0; this.everSounded = false;
    this.intensity = 0; this.power = 0; this.onsets = []; this.distorted = false;
    this.attacks = []; this.pulse = null; this.strums = [];
  }

  step(f) {
    const c = this.config, t = f.time;
    const dt = this.lastTime === null ? 0 : clamp(t - this.lastTime, 0, .2);
    this.lastTime = t;
    const sounding = Number.isFinite(f.db) && f.db > c.gateDb;
    const loud = Number.isFinite(f.db) && f.db > c.startDb;
    this.power += ((sounding ? 10 ** (f.db / 10) : 0) - this.power) * (1 - Math.exp(-dt / LOUDNESS_TAU));
    this.intensity = strengthOf(this.power, c);

    const newOnset = this.lastCount !== null && f.onsetCount > this.lastCount;
    this.lastCount = f.onsetCount;
    if (newOnset) {
      this.closeOnsets(t);
      this.onsets.push({time: t, peakDb: f.db, minDb: f.db, clarity: [], percussive: null});
    }
    this.trackOnsets(f, t, sounding);
    this.onsets = this.onsets.filter(o => t - o.time <= ONSET_WINDOW);
    // Attacks of the last RHYTHM_WINDOW (the same objects as in onsets, judged there): rhythm, recomputed only when
    // the list changes.
    const attacks = this.attacks.length;
    if (newOnset) this.attacks.push(this.onsets.at(-1));
    while (this.attacks.length && t - this.attacks[0].time > RHYTHM_WINDOW) this.attacks.shift();
    if (newOnset || this.attacks.length !== attacks) this.pulse = pulseRegularity(this.attacks.map(o => o.time));

    // Tempo for 盛り上がり: strums per second over ONSET_WINDOW. f.strum (analysis.js) adds strums found in the
    // spectrum to the level attacks: a strum over a chord that is still ringing barely raises the level, so the level
    // attacks alone missed most strummed chords (synthetic ringing 8ths: 3 of 32) and strumming never built up.
    // Values replayed without it (exported takes) fall back to the level attacks.
    if (typeof f.strum === 'boolean' ? f.strum : newOnset) this.strums.push(t);
    while (this.strums.length && t - this.strums[0] > ONSET_WINDOW) this.strums.shift();
    const tempoRate = this.strums.length / ONSET_WINDOW;

    // --- scores (0..1) ---
    const onsetRate = this.onsets.length / ONSET_WINDOW;
    if (typeof f.distorted === 'boolean') this.distorted = f.distorted;
    const levelWeight = this.distorted ? c.distortedLevelWeight : c.levelWeight;
    const speed = clamp((onsetRate - 1.5) / 3, 0, 1);  // 1.5 -> 0 .. 4.5 attacks per second -> 1
    const intense = levelWeight * clamp((this.intensity - .3) / .4, 0, 1) + (1 - levelWeight) * speed;
    const judged = this.onsets.filter(o => o.percussive !== null);
    const share = key => judged.length ? judged.filter(o => o[key]).length / judged.length : 0;
    const repeated = clamp((judged.length - 1) / 2, 0, 1) * clamp(onsetRate / 3, 0, 1);
    // Cutting = short unpitched strokes played on a steady rhythm. The rhythm raises or lowers the percussive score,
    // but never makes cutting on its own (rhythmic picked notes have no percussive attacks); its use is keeping
    // irregular playing out (synthetic scratches + ringing notes at random times: 63% cutting without it, 8% with it).
    // Not while distorted: spectral-flux attacks also fire on noise in quiet tails and, through MIN_ONSET_INTERVAL,
    // hide the real stroke after them. With them (G3 cutting take recorded with distortion detection on) the timing
    // reads as random and cutting fell from 50% to 0%.
    // (2026-12-17 to 18 the percussive share was counted over the 3 s rhythm window instead: steadier in long cutting,
    // but the previous style's attacks stayed in it for up to 3 s. Leaving cutting is now held by CUTTING_RELEASE.)
    const rhythmWeight = this.distorted ? 0 : c.cuttingRhythmWeight ?? 0, rhythm = rhythmWeight > 0 ? this.pulse?.rhythm ?? null : null;
    const percussiveRatio = share('percussive');
    const rhythmFactor = rhythm === null ? 1 : 1 + rhythmWeight * (2 * rhythm - 1);
    const cutting = clamp(percussiveRatio * repeated * rhythmFactor, 0, 1);
    // 盛り上がり meter (0..1 of BODY_RATE_MAX). The swing itself compares tempoRate with the style's line below.
    // (Until 2026-12-18 strength alone, then the mean of strength and speed: the same line for every style.)
    const excite = clamp(tempoRate / BODY_RATE_MAX, 0, 1);
    const calm = sounding || this.intensity > .05 ? 1 - intense : 0;
    const scores = {intense, quiet: calm, calm, cutting, excite};

    // --- decision: cutting first, then intense / calm from the intense score ---
    if (loud) this.everSounded = true;
    if (sounding) this.silentSince = null;
    else if (this.silentSince === null) this.silentSince = t;
    // Styles that are off are skipped (enabled): the next one that is on and matches wins.
    const on = this.enabledSet();
    let candidate;
    if (!this.everSounded || (!sounding && t - this.silentSince >= c.silenceHold)) candidate = SILENCE.id;
    else if (!sounding) candidate = null; // short gap between attacks (e.g. cutting): keep state and pending switch
    else if (cutting >= c.cuttingThreshold - (this.state === 'cutting' ? CUTTING_RELEASE : 0) && on.has('cutting')) candidate = 'cutting';
    else candidate = this.overall(intense, on);
    // Leaving STOP needs a loud enough sound; quiet sound alone never starts a command.
    if (this.state === SILENCE.id && !loud) candidate = SILENCE.id;
    const unmatched = candidate === UNMATCHED;
    if (unmatched) candidate = SILENCE.id;

    const previous = this.state;
    if (candidate === null) { /* hold */ }
    else if (candidate === this.state) this.pending = null;
    // Silence switches at once (not after switchHold); so does the first style after silence.
    else if ((candidate === SILENCE.id && !unmatched) || this.state === SILENCE.id || c.switchHold === 0) this.state = candidate;
    else {
      if (this.pending !== candidate) { this.pending = candidate; this.pendingSince = t; }
      if (t - this.pendingSince >= c.switchHold) { this.state = candidate; this.pending = null; }
    }
    if (this.state !== previous) this.pending = null;

    // --- body swing: the built-up variant of the same style, from the tempo against that style's line ---
    const bodyRate = this.state === SILENCE.id ? null : c[bodyRateKey(this.state)];
    if (bodyRate === null || tempoRate < bodyRate) this.strongSince = null;
    else if (this.strongSince === null) this.strongSince = t;
    const previousBody = this.body;
    const wantBody = this.body ? tempoRate >= bodyRate - BODY_RELEASE : this.strongSince !== null && t - this.strongSince >= BODY_START;
    if (this.state === SILENCE.id) { this.body = false; this.bodySince = null; this.strongSince = null; }
    else if (this.state !== previous || wantBody) { this.body = wantBody; this.bodySince = null; }
    else if (!this.body) this.bodySince = null;
    else if (this.bodySince === null) this.bodySince = t;
    else if (t - this.bodySince >= BODY_HOLD) { this.body = false; this.bodySince = null; }

    return {
      time: t, state: this.state, body: this.body, command: this.commandFor(this.state, this.body),
      changed: this.state !== previous || this.body !== previousBody,
      candidate: candidate ?? this.state, unmatched, scores,
      // strongFor: how long the tempo has stayed at the style's line (bodyRate, null in silence) or above (the swing
      // starts at BODY_START), for meters.
      metrics: {intensity: this.intensity, speed, excite, tempoRate, bodyRate, strongFor: this.strongSince === null ? 0 : t - this.strongSince, onsetRate, percussiveRatio, judgedOnsets: judged.length, distorted: this.distorted, levelWeight,
        rhythm: this.pulse?.rhythm ?? null, rhythmFactor, pulsePeriod: this.pulse?.period ?? null}
    };
  }

  // Overall style from the intense score, among the styles that are on. An off style leaves its range unmatched,
  // except quiet (stage 1 of calm): with quiet off, calm covers its range too.
  overall(intense, on) {
    const c = this.config;
    if (intense >= c.intenseThreshold) return on.has('intense') ? 'intense' : UNMATCHED;
    if (on.has('quiet') && intense < c.quietThreshold + (this.state === 'quiet' ? QUIET_RELEASE : 0)) return 'quiet';
    return on.has('calm') ? 'calm' : UNMATCHED;
  }
  enabledSet() {
    const list = this.config.enabled ?? DEFAULT_GESTURE_CONFIG.enabled;
    if (this.enabledFrom !== list) { this.enabledFrom = list; this.on = new Set(list); }
    return this.on;
  }

  commandFor(state, body = false) {
    return state === SILENCE.id ? SILENCE.command : (body ? this.config.bodyAssignments : this.config.assignments)[state];
  }

  // Percussive attack: short (energy falls fast within 120 ms) and without a clear pitch (muted strings / scratch).
  // Judged at 120 ms (or at the next attack).
  trackOnsets(f, t, sounding) {
    for (const o of this.onsets) {
      if (o.percussive !== null) continue;
      const age = t - o.time, db = sounding ? f.db : -120;
      if (age <= .03) o.peakDb = Math.max(o.peakDb, f.db);
      else if (age <= .12) o.minDb = Math.min(o.minDb, db);
      if (age <= .07) o.clarity.push(f.pitchClarity ?? 0);
      if (age >= .12) this.judge(o);
    }
  }
  closeOnsets() {
    for (const o of this.onsets) if (o.percussive === null && o.minDb < o.peakDb) this.judge(o);
  }
  judge(o) {
    const clarity = o.clarity.length ? o.clarity.reduce((a, b) => a + b) / o.clarity.length : 0;
    o.decayDb = o.peakDb - o.minDb;
    o.clarityAvg = clarity;
    o.percussive = o.decayDb >= this.config.cuttingDecayDb && clarity < .6;
  }
}

// Strength 0..1 of an averaged power (see LOUDNESS_TAU): 0 at gateDb, 1 at fullDb.
function strengthOf(power, c) {
  return power > 0 ? clamp((10 * Math.log10(power) - c.gateDb) / (c.fullDb - c.gateDb), 0, 1) : 0;
}

// Calibrating fullDb (強く弾いた音) from a few seconds of the player's hardest playing: the loudness the classifier
// computes (see LOUDNESS_TAU) is followed over the playing, and its median becomes fullDb, so playing that hard
// reads about 100% (half the time at 100%), well above the 激しい line (strength .62). Leading silence (before
// the first stroke) and the tail after the last stroke are left out, and so is the first LOUDNESS_TAU (rising).
export const FULL_MIN_SECONDS = 1.5, FULL_MIN_RANGE = 15;
// frames: [{time, db}] in order. Returns {fullDb, loudDb, seconds}, {tooQuiet, loudDb, seconds} when the playing is
// less than FULL_MIN_RANGE dB above gateDb (too little room between silence and strong), or null when there is too
// little playing to tell.
export function fullDbFromPlaying(frames, config = DEFAULT_GESTURE_CONFIG) {
  const loud = frames.map((f, i) => f.db > config.startDb ? i : -1).filter(i => i >= 0);
  if (!loud.length) return null;
  const playing = frames.slice(loud[0], loud.at(-1) + 1), seconds = playing.at(-1).time - playing[0].time;
  if (seconds < FULL_MIN_SECONDS) return null;
  let power = 0, last = playing[0].time;
  const levels = [];
  for (const f of playing) {
    const dt = clamp(f.time - last, 0, .2); last = f.time;
    power += ((f.db > config.gateDb ? 10 ** (f.db / 10) : 0) - power) * (1 - Math.exp(-dt / LOUDNESS_TAU));
    if (f.time - playing[0].time >= LOUDNESS_TAU && power > 0) levels.push(10 * Math.log10(power));
  }
  levels.sort((a, b) => a - b);
  const loudDb = levels[Math.floor(levels.length / 2)], fullDb = Math.min(0, Math.round(loudDb));
  if (fullDb < config.gateDb + FULL_MIN_RANGE) return {tooQuiet: true, loudDb, seconds};
  return {fullDb, loudDb, seconds};
}

// Deterministic 16 s demo with four sections (4 s each), one per playing style (calm in both stages).
export const GESTURE_DEMO_SECTIONS = Object.freeze([
  {from: 0, to: 4, state: 'quiet'}, {from: 4, to: 8, state: 'intense'},
  {from: 8, to: 12, state: 'cutting'}, {from: 12, to: 16, state: 'calm'}
]);
export const GESTURE_DEMO_SECONDS = 16;
export function makeGestureDemo(sampleRate) {
  const data = new Float32Array(sampleRate * GESTURE_DEMO_SECONDS);
  const tone = phase => (Math.sin(phase) + .5 * Math.sin(2 * phase) + .3 * Math.sin(3 * phase) + .15 * Math.sin(4 * phase)) / 1.95;
  const pluck = (start, length, frequency, amplitude, decay) => {
    let phase = 0;
    const from = Math.round(start * sampleRate), to = Math.min(data.length, Math.round((start + length) * sampleRate));
    for (let i = from; i < to; i++) {
      const age = (i - from) / sampleRate;
      phase += 2 * Math.PI * frequency / sampleRate;
      data[i] += amplitude * Math.min(1, age / .004) * Math.exp(-age * decay) * tone(phase);
    }
  };
  // 0-4 s calm stage 1 (quiet): soft, slow, sustained notes
  [196, 246.94, 220, 164.81].forEach((f, i) => pluck(i, 1, f, .035, 1.5));
  // 4-8 s intense: loud repeated notes, 5.5 per second
  for (let i = 0; i < 22; i++) pluck(4 + i * .18, .18, [110, 110, 146.83, 164.81][i % 4], .55, 10);
  // 8-12 s cutting: 16th-note muted scratches (filtered noise, very short), 8 per second
  let seed = 12345, low = 0;
  for (let n = 0; n < 32; n++) {
    // Fast (8 per second, above the cutting tempo line): built up (G).
    const from = Math.round((8 + n * .125) * sampleRate), amplitude = n % 4 === 0 ? .4 : .23;
    for (let i = 0; i < .08 * sampleRate && from + i < data.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      low += .35 * ((seed / 2 ** 32) * 2 - 1 - low);
      const age = i / sampleRate;
      data[from + i] += amplitude * Math.min(1, age / .002) * Math.exp(-age * 70) * low * 2.5;
    }
  }
  // 12-16 s calm stage 2: moderate notes, 2 per second
  for (let i = 0; i < 8; i++) pluck(12 + i * .5, .5, [220, 261.63, 246.94, 196][i % 4], .09, 2.5);
  return data;
}
