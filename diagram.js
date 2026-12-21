// Motion diagram in the style of a guitar chord chart (the motions of 06 and 07).
//   strings (vertical lines) = the 4 legs: 左前 右前 左後 右後 (servo 1-4)
//   frets (rows)             = leg angle in 4 bands: 0-45° at the top ... 135-180° at the bottom
//   ● = first pose, ○ = second pose (a leg in the same band in both: ● with a ring)
//   o above a string = that leg does not move (like an open string); × on every string = STOP
//   thick bar on the left = body swing (like a barre); ▲ / ▼ under the chart = the tires drive forward / back
// Modes run inside the sketch, so their poses come from MODES[key].preview (the simulator approximation).
import {MODES, SERVO_COUNT, parseMotionCode} from './motion.js';

// Tire direction of the modes that walk (axle_ver2: k / j forward, v backward).
const TRAVEL = {k: 1, j: 1, v: -1};
const SCALE = 1.25, W = 60, H = 70, X0 = 12, X1 = 54, Y0 = 16, Y1 = 58, FRETS = 4;
const xOf = leg => X0 + leg * (X1 - X0) / (SERVO_COUNT - 1);
const band = deg => Math.min(FRETS - 1, Math.floor(deg / (180 / FRETS)));
const yOf = deg => Y0 + (band(deg) + .5) * (Y1 - Y0) / FRETS;

// The leg angles at each pause of one loop (at most two distinct poses), plus swing / travel.
export function motionSummary(program) {
  if (!program || program.errors?.length) return null;
  const base = program.mode ? MODES[program.mode] : null;
  const ops = base ? parseMotionCode(base.preview).ops : program.ops;
  const angles = Array(SERVO_COUNT).fill(90), poses = [];
  let travel = base ? TRAVEL[base.base ?? program.mode] ?? 0 : 0;
  const snapshot = () => { if (!poses.length || poses.at(-1).some((a, i) => a !== angles[i])) poses.push([...angles]); };
  for (const op of ops) {
    if (op.type === 'angle') { if (op.servo < 0) angles.fill(op.deg); else angles[op.servo] = op.deg; }
    if (op.type === 'wheel' && op.speed) travel = Math.sign(op.speed);
    if (op.type === 'wait') snapshot();
  }
  snapshot();
  // a loop's last pose is often the start again: keep the two that differ most from each other
  const distinct = poses.filter((p, i) => poses.findIndex(q => q.every((a, j) => a === p[j])) === i);
  return {poses: distinct.slice(-2), body: !!(base?.body || program.body), travel, empty: !ops.length};
}

// SVG markup. program: parseMotionCode result, or null for STOP. color: the playing style's colour (or none).
export function motionDiagram(program, color = 'currentColor') {
  const lines = [];
  for (let i = 0; i <= FRETS; i++) { const y = Y0 + i * (Y1 - Y0) / FRETS; lines.push(`<line x1="${X0}" y1="${y}" x2="${X1}" y2="${y}"/>`); }
  for (let leg = 0; leg < SERVO_COUNT; leg++) lines.push(`<line x1="${xOf(leg)}" y1="${Y0}" x2="${xOf(leg)}" y2="${Y1}"/>`);
  const grid = `<g class="dg-grid">${lines.join('')}</g>`;
  const svg = body => `<svg class="diagram" viewBox="0 0 ${W} ${H}" width="${W * SCALE}" height="${H * SCALE}" aria-hidden="true">${grid}${body}</svg>`;
  if (program === null) // STOP: every string muted
    return svg(Array.from({length: SERVO_COUNT}, (_, leg) => `<text class="dg-mark" x="${xOf(leg)}" y="${Y0 - 5}">×</text>`).join(''));
  const s = motionSummary(program);
  if (!s || s.empty) return svg(`<text class="dg-empty" x="${(X0 + X1) / 2}" y="${(Y0 + Y1) / 2 + 3}">${s ? '未設定' : 'エラー'}</text>`);
  const [first, second = first] = s.poses, marks = [];
  for (let leg = 0; leg < SERVO_COUNT; leg++) {
    const x = xOf(leg);
    if (s.poses.every(p => p[leg] === first[leg])) marks.push(`<text class="dg-mark" x="${x}" y="${Y0 - 5}">o</text>`);
    if (band(first[leg]) !== band(second[leg])) marks.push(`<circle class="dg-open" cx="${x}" cy="${yOf(second[leg])}" r="4.2" stroke="${color}"/>`);
    else if (first[leg] !== second[leg]) marks.push(`<circle class="dg-open" cx="${x}" cy="${yOf(first[leg])}" r="6.2" stroke="${color}"/>`);
    marks.push(`<circle cx="${x}" cy="${yOf(first[leg])}" r="4.2" fill="${color}"/>`);
  }
  if (s.body) marks.push(`<rect class="dg-barre" x="3" y="${Y0 - 1}" width="5" height="${Y1 - Y0 + 2}" rx="2.5" fill="${color}"/>`);
  if (s.travel) marks.push(`<text class="dg-travel" x="${(X0 + X1) / 2}" y="${H - 2}" fill="${color}">${s.travel > 0 ? '▲ 前進' : '▼ 後退'}</text>`);
  return svg(marks.join(''));
}
