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
// With `previous` (the logPower of the last frame) it also returns flux: the mean dB rise per bin in 80 Hz–8 kHz.
// The floor 30 dB under the frame's mean power makes flux follow spectral shape, not loudness, so a new pick
// shows up even when distortion keeps the level flat.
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
  const floor = powerSum / Math.max(1, bins) * 1e-3, logPower = new Float32Array(Math.max(0, high - low + 1));
  let flux = null;
  for (let k = low; k <= high; k++) logPower[k - low] = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + floor + 1e-20);
  if (previous?.length === logPower.length) {
    flux = 0;
    for (let i = 0; i < logPower.length; i++) flux += Math.max(0, logPower[i] - previous[i]);
    flux /= logPower.length;
  }
  return {
    centroid: weight > 1e-8 ? total / weight : null,
    flatness: bins && powerSum > bins * 1e-11 ? Math.exp(logSum / bins) / (powerSum / bins) : null,
    flux, logPower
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

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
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

export class FeatureExtractor {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.recentDb = [-120, -120, -120, -120]; // ~85 ms of past frame levels
    this.previousDb = -120;
    this.onsets = [];
    this.onsetCount = 0;
    this.lastOnset = -Infinity;
    this.lastTime = null;
    this.distortion = 0; this.distorted = false;
    this.previousSpectrum = null; this.previousFlux = 0; this.recentFlux = [];
  }
  analyze(samples, time, gateDb = -55, attackDb = 6, detectDistortion = false) {
    let squares = 0, peak = 0;
    for (const v of samples) { squares += v * v; peak = Math.max(peak, Math.abs(v)); }
    const rms = Math.sqrt(squares / samples.length);
    const db = Math.max(-120, 20 * Math.log10(Math.max(rms, 1e-6)));
    const dt = this.lastTime === null ? samples.length / 2 / this.sampleRate : clamp(time - this.lastTime, 0, .2);
    this.lastTime = time;
    const sounding = db > gateDb;
    const spectrum = sounding ? spectralFeatures(samples, this.sampleRate, this.previousSpectrum) : {centroid: null, flatness: null, flux: null, logPower: null};
    this.previousSpectrum = spectrum.logPower;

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
    this.previousFlux = flux;
    if (sounding) { this.recentFlux.push(flux); if (this.recentFlux.length > FLUX_HISTORY) this.recentFlux.shift(); }
    if (onset) {
      if (time - this.lastOnset > 2) this.onsets = [];
      this.lastOnset = time; this.onsets.push(time);
      if (this.onsets.length > 9) this.onsets.shift();
      this.onsetCount++;
    }
    this.recentDb.shift(); this.recentDb.push(db);
    this.previousDb = db;
    let bpm = null, tempoConfidence = 0;
    if (time - this.lastOnset <= 2 && this.onsets.length >= 4) {
      const intervals = this.onsets.slice(1).map((t, i) => t - this.onsets[i]);
      const interval = median(intervals);
      const deviation = median(intervals.map(v => Math.abs(v - interval))) / interval;
      if (interval >= .25 && interval <= 1.5 && deviation < .2) {
        bpm = 60 / interval; tempoConfidence = clamp(1 - deviation * 5, 0, 1);
      }
    }
    const pitch = sounding ? detectPitch(samples, this.sampleRate) : {f0: null, clarity: 0};
    return {time, rms, db, peak, clipped: peak >= .98, onset, onsetCount: this.onsetCount, bpm, tempoConfidence,
      centroid: spectrum.centroid, flatness: spectrum.flatness, flux: spectrum.flux, distortion: this.distortion, distorted: this.distorted,
      f0: pitch.f0, pitchClarity: pitch.clarity,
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
