// Shared by AudioWorklet and deterministic Node tests. No DOM or network access.
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

// In-place radix-2 FFT. Twiddle tables are cached per size (the worklet calls this ~200 times/s).
const twiddles = new Map();
export function fft(re, im, inverse = false) {
  const n = re.length;
  let table = twiddles.get(n);
  if (!table) {
    table = {cos: new Float64Array(n / 2), sin: new Float64Array(n / 2)};
    for (let k = 0; k < n / 2; k++) { table.cos[k] = Math.cos(2 * Math.PI * k / n); table.sin[k] = Math.sin(2 * Math.PI * k / n); }
    twiddles.set(n, table);
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2, step = n / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const c = table.cos[k * step], s = sign * table.sin[k * step], a = start + k, b = a + half;
        const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

// Hann-windowed magnitude spectrum -> brightness (centroid) and noisiness (flatness).
// Flatness = geometric / arithmetic mean of power in 80 Hz–8 kHz: ~0 for clear tones, larger for noise.
// With `previous` (the bands of the last frame: {power, floor}) it also returns flux: the mean dB rise per bin in
// 80 Hz–8 kHz. The floor 30 dB under the frame's mean power makes flux follow spectral shape, not loudness, so a new pick
// shows up even when distortion keeps the level flat. Both frames are compared over one floor (the lower of their two):
// with a floor per frame, a chord whose low notes beat in one bin (G2 98.5 Hz and B2 123.5 Hz share the 117 Hz bin
// and beat every ~40 ms, two hops) moved the mean power, and with it every bin resting on the floor, by 3 dB every other
// frame, which read as a strum about 7 times a second while the chord just rang (real THR II take, 2026-12-18).
export function spectralFeatures(samples, sampleRate, previous = null) {
  const n = samples.length;
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = samples[i] * .5 * (1 - Math.cos(2 * Math.PI * i / (n - 1)));
  fft(re, im);
  let weight = 0, total = 0, logSum = 0, powerSum = 0, bins = 0;
  const low = Math.max(1, Math.floor(80 * n / sampleRate)), high = Math.min(n / 2, Math.ceil(8000 * n / sampleRate));
  for (let k = 1; k <= n / 2; k++) {
    const power = re[k] * re[k] + im[k] * im[k], magnitude = Math.sqrt(power);
    weight += magnitude; total += magnitude * k * sampleRate / n;
    if (k >= low && k <= high) { logSum += Math.log(power + 1e-12); powerSum += power + 1e-12; bins++; }
  }
  const floor = powerSum / Math.max(1, bins) * 1e-3, power = new Float32Array(Math.max(0, high - low + 1));
  let flux = null;
  for (let k = low; k <= high; k++) power[k - low] = re[k] * re[k] + im[k] * im[k];
  if (previous?.power?.length === power.length) {
    const common = Math.min(floor, previous.floor) + 1e-20;
    flux = 0;
    for (let i = 0; i < power.length; i++) flux += Math.max(0, 10 * Math.log10((power[i] + common) / (previous.power[i] + common)));
    flux /= power.length;
  }
  return {
    centroid: weight > 1e-8 ? total / weight : null,
    flatness: bins && powerSum > bins * 1e-11 ? Math.exp(logSum / bins) / (powerSum / bins) : null,
    flux, bands: {power, floor}
  };
}
export const spectralCentroid = (samples, sampleRate) => spectralFeatures(samples, sampleRate).centroid;

// YIN fundamental-frequency estimate (de Cheveigné & Kawahara 2002) for single notes.
// The difference function uses an FFT cross-correlation, so a 2048-sample frame costs 3 FFTs.
// clarity = 1 - normalized difference: near 1 for a clean single note, low for chords/noise.
export function detectPitch(samples, sampleRate, minHz = 70, maxHz = 1400, threshold = .15) {
  const n = samples.length, w = n >> 1;
  const tauMin = Math.max(2, Math.floor(sampleRate / maxHz)), tauMax = Math.min(w - 1, Math.ceil(sampleRate / minHz));
  let size = 1; while (size < n + w) size *= 2;
  const aRe = new Float64Array(size), aIm = new Float64Array(size), bRe = new Float64Array(size), bIm = new Float64Array(size);
  for (let i = 0; i < n; i++) aRe[i] = samples[i];
  for (let i = 0; i < w; i++) bRe[i] = samples[i];
  fft(aRe, aIm); fft(bRe, bIm);
  for (let k = 0; k < size; k++) { // conj(B) * A  -> r(tau) = sum_j x[j] x[j + tau]
    const re = bRe[k] * aRe[k] + bIm[k] * aIm[k], im = bRe[k] * aIm[k] - bIm[k] * aRe[k];
    aRe[k] = re; aIm[k] = im;
  }
  fft(aRe, aIm, true);
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + samples[i] * samples[i];
  const energy = prefix[w];
  if (energy < 1e-9) return {f0: null, clarity: 0};
  const cmnd = new Float64Array(tauMax + 1); cmnd[0] = 1;
  let running = 0;
  for (let tau = 1; tau <= tauMax; tau++) {
    const d = Math.max(0, energy + prefix[tau + w] - prefix[tau] - 2 * aRe[tau]);
    running += d;
    cmnd[tau] = running > 0 ? d * tau / running : 1;
  }
  let best = -1;
  for (let tau = tauMin; tau <= tauMax; tau++) {
    if (cmnd[tau] < threshold) {
      while (tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau]) tau++;
      best = tau; break;
    }
  }
  if (best < 0) { // no dip under the threshold: report the global minimum with its (low) clarity
    best = tauMin;
    for (let tau = tauMin + 1; tau <= tauMax; tau++) if (cmnd[tau] < cmnd[best]) best = tau;
  }
  let shift = 0;
  if (best > tauMin && best < tauMax) {
    const a = cmnd[best - 1], b = cmnd[best], c = cmnd[best + 1], denominator = a - 2 * b + c;
    if (Math.abs(denominator) > 1e-12) shift = clamp(.5 * (a - c) / denominator, -1, 1);
  }
  return {f0: sampleRate / (best + shift), clarity: clamp(1 - cmnd[best], 0, 1)};
}

// Chroma: how strong each of the 12 pitch classes is (C = 0 ... B = 11), for 06's chord detection (chord.js).
// A chord needs every string's note, and the 2048-sample frame cannot separate the low strings (23 Hz bins at
// 48 kHz; E2 82 Hz and F2 87 Hz are 5 Hz apart). So chroma looks at a longer stretch of the latest samples:
// CHROMA_SECONDS rounded up to a power of two (8192 samples: 171 ms at 48 kHz, 186 ms at 44.1 kHz).
// Spectral peaks between CHROMA_MIN_HZ and CHROMA_MAX_HZ count, each at its interpolated frequency (a parabola
// through the log magnitudes), so a peak's pitch is exact although the bins are 6 Hz wide. A peak must be the
// largest within 3 bins (this drops the Hann window's side lobes next to a strong peak) and within PEAK_RANGE_DB
// of the strongest. Peaks over .4 semitone away from a note (noise, beating) are dropped.
// Weight = sqrt(magnitude), so the loud low strings do not drown out the third on the upper strings.
export const CHROMA_SECONDS = .16, CHROMA_MIN_HZ = 70, CHROMA_MAX_HZ = 2000;
const PEAK_RANGE_DB = 40, PEAK_NEIGHBORS = 3, OFF_PITCH = .4;
export const chromaSize = sampleRate => { let n = 1024; while (n < sampleRate * CHROMA_SECONDS) n *= 2; return n; };
const hann = new Map();
// samples: the latest chromaSize(sampleRate) samples. Returns 12 values summing to 1, or null without a peak.
export function chroma(samples, sampleRate) {
  const n = samples.length;
  let window = hann.get(n);
  if (!window) { window = Float64Array.from({length: n}, (_, i) => .5 * (1 - Math.cos(2 * Math.PI * i / (n - 1)))); hann.set(n, window); }
  const re = new Float64Array(n), im = new Float64Array(n);
  for (let i = 0; i < n; i++) re[i] = samples[i] * window[i];
  fft(re, im);
  const low = Math.max(PEAK_NEIGHBORS + 1, Math.floor(CHROMA_MIN_HZ * n / sampleRate));
  const high = Math.min(n / 2 - PEAK_NEIGHBORS - 1, Math.ceil(CHROMA_MAX_HZ * n / sampleRate));
  const magnitude = new Float64Array(high + PEAK_NEIGHBORS + 1);
  let strongest = 0;
  for (let k = low - PEAK_NEIGHBORS; k <= high + PEAK_NEIGHBORS; k++) {
    magnitude[k] = Math.hypot(re[k], im[k]);
    if (k >= low && k <= high) strongest = Math.max(strongest, magnitude[k]);
  }
  if (strongest <= 0) return null;
  const floor = strongest * 10 ** (-PEAK_RANGE_DB / 20), out = new Array(12).fill(0);
  let total = 0;
  for (let k = low; k <= high; k++) {
    const m = magnitude[k];
    if (m < floor) continue;
    let peak = true;
    for (let j = 1; j <= PEAK_NEIGHBORS && peak; j++) peak = m > magnitude[k - j] && m >= magnitude[k + j];
    if (!peak) continue;
    const a = Math.log(magnitude[k - 1] + 1e-12), b = Math.log(m), c = Math.log(magnitude[k + 1] + 1e-12), denominator = a - 2 * b + c;
    const shift = Math.abs(denominator) > 1e-12 ? clamp(.5 * (a - c) / denominator, -.5, .5) : 0;
    const midi = 69 + 12 * Math.log2((k + shift) * sampleRate / n / 440), note = Math.round(midi);
    if (Math.abs(midi - note) > OFF_PITCH) continue;
    const weight = Math.sqrt(m);
    out[(note % 12 + 12) % 12] += weight; total += weight;
  }
  return total > 0 ? out.map(v => v / total) : null;
}

export const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function noteName(frequency) {
  if (!frequency) return null;
  const midi = Math.round(69 + 12 * Math.log2(frequency / 440));
  return `${NOTE_NAMES[(midi % 12 + 12) % 12]}${Math.floor(midi / 12) - 1}`;
}

// Attack = rise of attackDb over the quietest of the last 4 frames (a smoothed average lags in fast, loud playing)
// and >= 3 dB over the previous frame. 100 ms allows 16th-note cutting at up to ~150 BPM; the 3 dB rise test still rejects ringing notes.
export const MIN_ONSET_INTERVAL = .1;

// Distortion (G3 drive/distortion on): clipping fills the spectrum between harmonics, so flatness jumps.
// Measured on G3 takes, frames above -40 dB: clean median 0.0000 (90%: 0.0002), distorted median 0.115 (10%: 0.037).
// Flatness is smoothed over ~0.3 s of loud frames only (quiet tails of clean notes reach ~0.009) with hysteresis.
// Opt-in (detectDistortion): clean muted cutting is noise-like too and read as distortion on a real G3 take, which
// switched on flux onsets that counted noise in quiet tails (15 extra attacks) and pushed cutting toward 激しい.
export const DISTORTION_ON = .02, DISTORTION_OFF = .006;
const DISTORTION_TAU = .3, DISTORTION_MIN_DB_OVER_GATE = 15;
// Distorted playing keeps the level almost flat (G3 take: -18.7 to -17.3 dB for 9 s, no level-based onset at all),
// so while distorted a pick is also accepted when the spectral flux rises past this many dB and past
// FLUX_OVER_MEDIAN x the recent median (a noisy sustain raises the bar). Tuned on synthetic clipped legato
// (fast / slow / repeated notes): 91-100% of picks found, 0-3 extra per 6 s. Not yet checked on a real G3 take.
export const FLUX_ONSET_DB = 1.5, FLUX_OVER_MEDIAN = 2;
const FLUX_HISTORY = 20; // ~0.5 s of frames

// Tempo (BPM) also from strummed chords. A strum over a chord that is still ringing barely raises the level, so the
// level attacks missed most of them (synthetic ringing strums: 8ths 3 of 32, 16ths 2 of 64) and BPM showed only for
// separated notes. For the tempo only (not onsetCount, which the playing-style judgement uses), a strum is also
// taken where the spectral flux rises past STRUM_FLUX_DB and STRUM_OVER_MEDIAN x the recent median: on synthetic
// ringing strums the flux is 1.4-7.8 dB at a strum and about 0.05 between them.
export const STRUM_FLUX_DB = 1, STRUM_OVER_MEDIAN = 2, STRUM_MAX_FALL_DB = 2;
// A gentle strum reaches the six strings over ~0.15 s and its level goes on rising after the attack; the later strings
// read as a second strum 0.11-0.13 s after it (real THR II take: 4 of 7 strums counted twice). So a strum found in the
// spectrum only (no level attack) comes at least this long after the last strum: 16ths up to ~115 BPM.
export const STRUM_MIN_INTERVAL = .13;
// The tempo looks at the strums of the last TEMPO_WINDOW s (at least TEMPO_MIN_STRUMS, the last one within
// TEMPO_HOLD s) and is shown between TEMPO_MIN_BPM and TEMPO_MAX_BPM.
export const TEMPO_WINDOW = 6, TEMPO_MIN_STRUMS = 5, TEMPO_HOLD = 2, TEMPO_MIN_BPM = 60, TEMPO_MAX_BPM = 150, TEMPO_MIN_CONFIDENCE = .4;
// Tempo from strum times, strumming patterns with rests included (D-DU-UDU): the grid that fits the strums is the
// longest period (up to 1 s) whose phase coherence R = |mean e^(2 pi i t / T)| is close to the best one (every
// strum lands on it; a shorter grid fits too, a longer one leaves strums between its lines and R drops). The beat is
// that grid doubled until it is at most TEMPO_MAX_BPM (8ths at 100 -> 100, 16ths at 90 -> 90). Without accents an
// 8th grid at 75 BPM is the same as quarters at 150: the tempo can read double or half.
// Returns {bpm, confidence 0..1 (R over the chance level of n random times), grid s} or null.
export function estimateTempo(times) {
  if (times.length < TEMPO_MIN_STRUMS) return null;
  const coherence = T => { let c = 0, s = 0; for (const t of times) { const a = 2 * Math.PI * t / T; c += Math.cos(a); s += Math.sin(a); } return Math.hypot(c, s) / times.length; };
  const periods = [];
  for (let T = .1; T <= 1; T *= 1.01) periods.push([T, coherence(T)]);
  const best = Math.max(...periods.map(([, R]) => R)), chance = Math.min(.95, 2.1 / Math.sqrt(times.length));
  // Strum times come in frames (~21 ms hop) and some strums are missed or doubled: 16ths at 90 BPM reach R ~0.78
  // (exact times 0.98). Accepted while R is well above what n random times would give.
  if ((best - chance) / (1 - chance) < TEMPO_MIN_CONFIDENCE) return null;
  // The longest period near the best, refined to its local peak.
  let i = periods.findLastIndex(([, R]) => R >= .9 * best);
  while (i > 0 && periods[i - 1][1] > periods[i][1]) i--;
  while (i < periods.length - 1 && periods[i + 1][1] > periods[i][1]) i++;
  const [grid, R] = periods[i];
  let bpm = 60 / grid;
  while (bpm > TEMPO_MAX_BPM) bpm /= 2;
  if (bpm < TEMPO_MIN_BPM) return null;
  return {bpm, confidence: clamp((R - chance) / (1 - chance), 0, 1), grid};
}

export class FeatureExtractor {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.recentDb = [-120, -120, -120, -120]; // ~85 ms of past frame levels
    this.previousDb = -120;
    this.onsets = [];
    this.onsetCount = 0;
    this.lastOnset = -Infinity;
    this.strums = []; this.lastStrum = -Infinity; this.previousStrumFlux = 0; this.tempo = null;
    this.lastTime = null;
    this.distortion = 0; this.distorted = false;
    this.previousSpectrum = null; this.previousFlux = 0; this.recentFlux = [];
    this.longWindow = new Float32Array(chromaSize(sampleRate)); // the latest samples, for chroma
  }
  // Frames overlap by half (the worklet and take.js both hop half a frame): the second half of each frame is new.
  // The first frame is new as a whole.
  remember(samples) {
    const fresh = this.lastTime === null ? samples : samples.subarray(samples.length >> 1), keep = this.longWindow;
    if (fresh.length >= keep.length) { keep.set(fresh.subarray(fresh.length - keep.length)); return; }
    keep.copyWithin(0, fresh.length); keep.set(fresh, keep.length - fresh.length);
  }
  analyze(samples, time, gateDb = -55, attackDb = 6, detectDistortion = false) {
    let squares = 0, peak = 0;
    for (const v of samples) { squares += v * v; peak = Math.max(peak, Math.abs(v)); }
    const rms = Math.sqrt(squares / samples.length);
    const db = Math.max(-120, 20 * Math.log10(Math.max(rms, 1e-6)));
    this.remember(samples);
    const dt = this.lastTime === null ? samples.length / 2 / this.sampleRate : clamp(time - this.lastTime, 0, .2);
    this.lastTime = time;
    const sounding = db > gateDb;
    const spectrum = sounding ? spectralFeatures(samples, this.sampleRate, this.previousSpectrum) : {centroid: null, flatness: null, flux: null, bands: null};
    this.previousSpectrum = spectrum.bands;

    if (!detectDistortion) { this.distortion = 0; this.distorted = false; }
    else if (sounding && spectrum.flatness !== null && db > gateDb + DISTORTION_MIN_DB_OVER_GATE) {
      this.distortion += (spectrum.flatness - this.distortion) * (1 - Math.exp(-dt / DISTORTION_TAU));
      if (this.distortion >= DISTORTION_ON) this.distorted = true;
      else if (this.distortion <= DISTORTION_OFF) this.distorted = false;
    }
    const flux = spectrum.flux ?? 0;
    const fluxThreshold = Math.max(FLUX_ONSET_DB, FLUX_OVER_MEDIAN * (this.recentFlux.length ? median(this.recentFlux) : 0));
    const levelOnset = sounding && db - Math.min(...this.recentDb) >= attackDb && db - this.previousDb >= 3;
    const fluxOnset = this.distorted && sounding && flux >= fluxThreshold && this.previousFlux < fluxThreshold;
    const onset = (levelOnset || fluxOnset) && time - this.lastOnset > MIN_ONSET_INTERVAL;
    const strumThreshold = Math.max(STRUM_FLUX_DB, STRUM_OVER_MEDIAN * (this.recentFlux.length ? median(this.recentFlux) : 0));
    // Not while the level falls: a note cut off short splatters across the spectrum (the analysis.js demo's notes stop
    // at 0.32 s and read as an extra strum after every note, giving 90 instead of 120 BPM).
    const strumRise = sounding && flux >= strumThreshold && this.previousStrumFlux < strumThreshold && db >= this.previousDb - STRUM_MAX_FALL_DB;
    this.previousStrumFlux = flux;
    // A strum found in the spectrum only also waits STRUM_MIN_INTERVAL after the last one (see there).
    const strum = (onset || strumRise && time - this.lastStrum > STRUM_MIN_INTERVAL) && time - this.lastStrum > MIN_ONSET_INTERVAL;
    if (strum) {
      this.lastStrum = time; this.strums.push(time);
      while (time - this.strums[0] > TEMPO_WINDOW) this.strums.shift();
      this.tempo = estimateTempo(this.strums);
    }
    this.previousFlux = flux;
    if (sounding) { this.recentFlux.push(flux); if (this.recentFlux.length > FLUX_HISTORY) this.recentFlux.shift(); }
    if (onset) { this.lastOnset = time; this.onsetCount++; }
    this.recentDb.shift(); this.recentDb.push(db);
    this.previousDb = db;
    // Until 2026-12-18: the median interval of the last 9 level attacks (only evenly spaced notes gave a tempo).
    if (time - this.lastStrum > TEMPO_HOLD) { this.tempo = null; this.strums = []; }
    const bpm = this.tempo?.bpm ?? null, tempoConfidence = this.tempo?.confidence ?? 0;
    const pitch = sounding ? detectPitch(samples, this.sampleRate) : {f0: null, clarity: 0};
    return {time, rms, db, peak, clipped: peak >= .98, onset, onsetCount: this.onsetCount, strum, bpm, tempoConfidence,
      centroid: spectrum.centroid, flatness: spectrum.flatness, flux: spectrum.flux, distortion: this.distortion, distorted: this.distorted,
      f0: pitch.f0, pitchClarity: pitch.clarity, chroma: sounding ? chroma(this.longWindow, this.sampleRate) : null,
      wave: Array.from({length: 128}, (_, i) => samples[Math.floor(i * samples.length / 128)])};
  }
}

export const DEFAULT_CONFIG = Object.freeze({gateDb: -55, fullDb: -15, attackDb: 6, maxSpeed: .3, maxTurn: .3, smoothing: .18, profile: 'volume'});
export function validateConfig(c) {
  return ['volume', 'expression'].includes(c.profile) &&
    Number.isFinite(c.gateDb) && c.gateDb >= -90 && c.gateDb <= -10 &&
    Number.isFinite(c.fullDb) && c.fullDb >= c.gateDb + 6 && c.fullDb <= 0 &&
    Number.isFinite(c.attackDb) && c.attackDb >= 3 && c.attackDb <= 20 &&
    Number.isFinite(c.maxSpeed) && c.maxSpeed >= 0 && c.maxSpeed <= .6 &&
    Number.isFinite(c.maxTurn) && c.maxTurn >= 0 && c.maxTurn <= .6 &&
    Number.isFinite(c.smoothing) && c.smoothing >= .05 && c.smoothing <= 1;
}
export class MotionMapper {
  constructor() { this.reset(); }
  reset() { this.speed = 0; this.lastTime = null; this.lastCount = 0; this.turnAt = -Infinity; this.direction = -1; }
  step(feature, config, now, fresh = true) {
    const dt = this.lastTime === null ? .05 : clamp(now - this.lastTime, 0, .1);
    this.lastTime = now;
    if (!validateConfig(config) || !fresh || !feature || !Number.isFinite(feature.db) || feature.db <= config.gateDb) {
      this.speed = 0; this.turnAt = -Infinity;
      if (feature) this.lastCount = feature.onsetCount;
      return {speed: 0, turn: 0, left: 0, right: 0, intensity: 0};
    }
    const intensity = clamp((feature.db - config.gateDb) / (config.fullDb - config.gateDb), 0, 1);
    if (feature.onsetCount > this.lastCount) { this.direction *= -1; this.turnAt = now; this.lastCount = feature.onsetCount; }
    const rhythm = config.profile === 'expression' && feature.bpm ? clamp(feature.bpm / 120, .6, 1.4) : 1;
    const target = Math.min(config.maxSpeed, intensity * config.maxSpeed * rhythm);
    this.speed += (target - this.speed) * (1 - Math.exp(-dt / config.smoothing));
    const turn = config.profile === 'expression' ? this.direction * config.maxTurn * intensity * Math.exp(-(now - this.turnAt) / .25) : 0;
    // Normalize the wheel pair together to retain the intended curvature.
    const scale = Math.max(1, Math.abs(this.speed + turn), Math.abs(this.speed - turn));
    return {speed: this.speed, turn, left: (this.speed + turn) / scale, right: (this.speed - turn) / scale, intensity};
  }
}
export function makeDemo(sampleRate, duration = 8) {
  const data = new Float32Array(sampleRate * duration);
  for (let i = 0; i < data.length; i++) {
    const t = i / sampleRate, beat = Math.floor(t / .5), phase = t % .5;
    const envelope = phase < .32 ? Math.min(1, phase / .008) * Math.exp(-phase * 12) : 0;
    const frequency = [110, 146.83, 164.81, 220][beat % 4];
    const amplitude = beat % 4 === 0 ? .65 : beat % 2 ? .16 : .35;
    data[i] = amplitude * envelope * (Math.sin(2 * Math.PI * frequency * t) + .25 * Math.sin(4 * Math.PI * frequency * t)) / 1.25;
  }
  return data;
}
