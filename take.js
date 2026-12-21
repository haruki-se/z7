// Offline: run a whole take (recording / file / demo) through the same extractor + classifier used live.
import {FeatureExtractor, noteName} from './analysis.js';
import {GESTURES, SILENCE, PlayingClassifier, validateGestureConfig} from './gestures.js';

export const FRAME_SIZE = 2048, HOP_SIZE = 1024, MAX_TAKE_SECONDS = 600;

export async function analyzeTake(samples, sampleRate, config, {attackDb = 6, progress = () => {}, yieldEvery = 400} = {}) {
  if (!validateGestureConfig(config)) throw new Error('判定設定の値を確認してください。');
  if (!(samples instanceof Float32Array) || !(sampleRate >= 8000 && sampleRate <= 192000)) throw new Error('音声データが無効です。');
  const duration = samples.length / sampleRate;
  if (duration < .2 || duration > MAX_TAKE_SECONDS) throw new Error(`音声は0.2秒以上${MAX_TAKE_SECONDS / 60}分以内にしてください。`);
  const extractor = new FeatureExtractor(sampleRate), classifier = new PlayingClassifier(config), rows = [];
  let frame = 0;
  for (let start = 0; start + FRAME_SIZE <= samples.length; start += HOP_SIZE, frame++) {
    const {wave, ...f} = extractor.analyze(samples.subarray(start, start + FRAME_SIZE), (start + FRAME_SIZE) / sampleRate, config.gateDb, attackDb, config.detectDistortion);
    const r = classifier.step(f);
    rows.push({time: f.time, db: f.db, onset: f.onset, f0: f.f0, note: f.pitchClarity >= .85 ? noteName(f.f0) : null, pitchClarity: f.pitchClarity,
      flatness: f.flatness, centroid: f.centroid, flux: f.flux, distorted: f.distorted, state: r.state, body: r.body, command: r.command, unmatched: r.unmatched, scores: r.scores, metrics: r.metrics});
    if (frame % yieldEvery === yieldEvery - 1) { progress(start / samples.length); await new Promise(resolve => setTimeout(resolve)); }
  }
  progress(1);
  return {duration, sampleRate, config, rows, segments: toSegments(rows, duration), summary: summarizeTake(rows, duration)};
}

export function toSegments(rows, duration) {
  const segments = [];
  rows.forEach((row, i) => {
    const last = segments.at(-1);
    if (last && last.command === row.command && last.state === row.state) return;
    if (last) last.to = row.time;
    segments.push({from: i ? row.time : 0, to: duration, state: row.state, body: row.body, command: row.command});
  });
  return segments;
}

export function summarizeTake(rows, duration) {
  // seconds per style; bodySeconds = the part of it with the body swing (E-H)
  const seconds = Object.fromEntries([...GESTURES, SILENCE].map(g => [g.id, 0])), bodySeconds = {...seconds};
  for (let i = 0; i < rows.length; i++) {
    const span = (i + 1 < rows.length ? rows[i + 1].time : duration) - rows[i].time;
    seconds[rows[i].state] += span;
    if (rows[i].body) bodySeconds[rows[i].state] += span;
  }
  return {seconds, bodySeconds, switches: rows.filter((row, i) => i && row.command !== rows[i - 1].command).length, onsets: rows.filter(r => r.onset).length};
}

const fixed = (v, digits) => Number.isFinite(v) ? v.toFixed(digits) : '';
export function takeCsv(result) {
  const head = ['time_s', 'command', 'state', 'db', 'onset', 'f0_hz', 'note', 'pitch_clarity', 'flatness', 'centroid_hz',
    'score_intense', 'score_calm', 'score_cutting', 'intensity_avg', 'onset_rate', 'percussive_ratio', 'distorted', 'flux_db', 'body', 'score_excite',
    'score_quiet', 'rhythm', 'pulse_s'];
  const lines = result.rows.map(r => [fixed(r.time, 4), r.command, r.state, fixed(r.db, 2), r.onset ? 1 : 0, fixed(r.f0, 2), r.note ?? '', fixed(r.pitchClarity, 3),
    fixed(r.flatness, 4), fixed(r.centroid, 1), fixed(r.scores.intense, 3), fixed(r.scores.calm, 3), fixed(r.scores.cutting, 3),
    fixed(r.metrics.intensity, 3), fixed(r.metrics.onsetRate, 2), fixed(r.metrics.percussiveRatio, 3),
    r.distorted ? 1 : 0, fixed(r.flux, 2), r.body ? 1 : 0, fixed(r.scores.excite, 3),
    fixed(r.scores.quiet, 3), fixed(r.metrics.rhythm, 3), fixed(r.metrics.pulsePeriod, 3)].join(','));
  return '﻿' + [head.join(','), ...lines].join('\r\n');
}
