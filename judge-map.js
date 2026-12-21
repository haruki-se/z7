// Judgement map: silence in the center, one axis per playing style. Drawn on the main page's
// canvas helpers and on the separate map tab (judge-map.html), which gets its data over a BroadcastChannel.
import {clamp} from './analysis.js';
import {GESTURES, SILENCE} from './gestures.js';

export const JUDGE_CHANNEL = 'z7-judge-map';
const STYLE = Object.fromEntries([...GESTURES, SILENCE].map(g => [g.id, g]));

// Canvas colours and type come from the page's design tokens (style.css :root), so the drawings match the page.
export function readTheme() {
  const css = getComputedStyle(document.documentElement), v = (name, fallback) => css.getPropertyValue(name).trim() || fallback;
  return {ink: v('--ink', '#17171b'), muted: v('--muted', '#75726b'), faint: v('--faint', '#a9a59c'), line: v('--line', '#e4e0d7'),
    surface: v('--surface', '#fbfaf7'), surface2: v('--surface-2', '#f5f3ee'), signal: v('--signal', '#1d9a57'), danger: v('--danger', '#d4402c'),
    sans: v('--font-sans', 'system-ui, sans-serif'), mono: v('--font-mono', 'monospace')};
}

// Each axis runs 0 (center ring) -> 1 (rim). The shaded band past the dashed line is where that style wins.
// Only the styles that are on in 03 (settings.enabled) get an axis: they are spaced evenly clockwise in this order,
// the first one at the top, so the dial stays a full circle. Each dashed line can be dragged (DRAG).
// Intense at the top faces quiet at the bottom; cutting on the right faces calm on the left.
const AXIS_ORDER = ['intense', 'cutting', 'quiet', 'calm'].filter(id => GESTURES.some(g => g.id === id));
function radarAxis(id, d, s, on) {
  if (id === 'calm' && !on.has('quiet')) return {value: d?.scores.calm ?? 0, threshold: 1 - s.intenseThreshold, rule: `激しさ ${s.intenseThreshold} 未満`};
  if (id === 'intense') return {value: d?.scores.intense ?? 0, threshold: s.intenseThreshold, rule: `激しさ ${s.intenseThreshold} 以上`};
  if (id === 'quiet') return {value: d?.scores.quiet ?? 0, threshold: 1 - s.quietThreshold, rule: `激しさ ${s.quietThreshold} 未満`};
  if (id === 'calm') return {value: d?.scores.calm ?? 0, threshold: 1 - s.intenseThreshold, rule: `激しさ ${s.quietThreshold}〜${s.intenseThreshold}`};
  return {value: d?.scores.cutting ?? 0, threshold: s.cuttingThreshold, rule: `スコア ${s.cuttingThreshold} 以上`};
}

// Dragging a threshold line: the axis position v (0..1) -> the setting it stands for, rounded and kept inside the
// range validateGestureConfig accepts. Intense and calm share intenseThreshold (calm's line is at 1 - it).
const round = (v, step) => Math.round(v / step) * step;
const DRAG = {
  intense: v => ({intenseThreshold: +clamp(round(v, .01), .2, .95).toFixed(2)}),
  quiet: v => ({quietThreshold: +clamp(round(1 - v, .01), 0, .9).toFixed(2)}),
  calm: v => ({intenseThreshold: +clamp(round(1 - v, .01), .2, .95).toFixed(2)}),
  cutting: v => ({cuttingThreshold: +clamp(round(v, .01), .2, 1).toFixed(2)})
};
const GRAB = 14; // px from a threshold line that still picks it up
// layout: what drawJudgeMap returned. The axis whose threshold line is under (x, y), or null.
export function thresholdAt(layout, x, y) {
  if (!layout) return null;
  const dx = x - layout.cx, dy = y - layout.cy, r = Math.hypot(dx, dy), angle = Math.atan2(dy, dx);
  for (const a of layout.axes) {
    const off = Math.abs(Math.atan2(Math.sin(angle - a.angle), Math.cos(angle - a.angle)));
    if (off <= layout.wedge && Math.abs(r - layout.radius(a.threshold)) <= GRAB) return a.id;
  }
  return null;
}
// The settings patch for dragging axis id's threshold line to (x, y): the distance along that axis counts.
export function thresholdPatch(layout, id, x, y) {
  const a = layout.axes.find(axis => axis.id === id);
  if (!a) return {};  // the style was switched off while dragging
  const along = (x - layout.cx) * Math.cos(a.angle) + (y - layout.cy) * Math.sin(a.angle);
  return DRAG[id](clamp((along - layout.r0) / (layout.R - layout.r0), 0, 1));
}

// ui: {hover, drag} = axis ids to highlight (the map tab's pointer). Returns the layout for thresholdAt / thresholdPatch.
export function drawJudgeMap(canvas, d, f, settings, THEME = readTheme(), ui = {}) {
  const font = (size, weight = 400, family = THEME.sans) => `${weight} ${size}px ${family}`;
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth || 600, h = canvas.clientHeight || 360;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const pen = canvas.getContext('2d'); pen.setTransform(dpr, 0, 0, dpr, 0, 0); pen.clearRect(0, 0, w, h);
  const compact = w < 480, cx = w / 2, cy = h / 2, side = compact ? 86 : 110;
  // text grows with the dial (up to 1.5x) so a full-screen map stays readable, e.g. in a screen recording
  const k = clamp(Math.min(h / 2 - 50, w / 2 - side) / 180, 1, 1.5);
  const on = new Set(settings.enabled ?? AXIS_ORDER), ids = AXIS_ORDER.filter(id => on.has(id));
  const state = d?.state ?? SILENCE.id, wedge = Math.PI / ids.length;
  const axes = ids.map((id, i) => ({id, angle: -Math.PI / 2 + i * 2 * wedge, ...STYLE[id], ...radarAxis(id, d, settings, on)}));
  // label text at the end of each axis; narrow canvases stack side labels as name / keys / rule so the dial can grow
  const labelOf = a => {
    const vertical = Math.abs(Math.cos(a.angle)) < .5, keys = settings.groupsOn ? 'ランダム' : `${settings.assignments[a.id]}/${settings.bodyAssignments[a.id]}`;
    const head = font((compact ? 12 : 13) * k, state === a.id ? 800 : 600), rule = font((compact ? 10 : 11) * k);
    return compact && !vertical ? [[a.name, head, a.color], [keys, head, a.color], [a.rule, rule, THEME.muted]] : [[`${a.name}  ${keys}`, head, a.color], [a.rule, rule, THEME.muted]];
  };
  // the dial is as big as the labels allow: each slanted label runs from its axis tip toward the canvas edge
  const widest = a => Math.max(...labelOf(a).map(([text, f]) => { pen.font = f; return pen.measureText(text).width; }));
  let room = Math.min(h / 2 - 50 * k, w / 2 - 8);
  for (const a of axes) { const c = Math.abs(Math.cos(a.angle)); if (c >= .1) room = Math.min(room, (w / 2 - 8 - widest(a)) / c - 12 * k); }
  const R = Math.max(40, room), r0 = Math.max(30, R * .28);
  const radius = v => r0 + clamp(v, 0, 1) * (R - r0);
  const alpha = (hex, a) => hex + Math.round(a * 255).toString(16).padStart(2, '0');
  const ring = (r, a0, a1) => { pen.beginPath(); pen.arc(cx, cy, r, a0, a1); };
  const band = (r1, r2, a0, a1) => { pen.beginPath(); pen.arc(cx, cy, r2, a0, a1); pen.arc(cx, cy, r1, a1, a0, true); pen.closePath(); };

  // wedges: faint base, then the winning zone beyond each threshold
  for (const a of axes) {
    const a0 = a.angle - wedge, a1 = a.angle + wedge, active = state === a.id;
    band(r0, R, a0, a1); pen.fillStyle = alpha(a.color, .05); pen.fill();
    band(radius(a.threshold), R, a0, a1); pen.fillStyle = alpha(a.color, active ? .38 : .16); pen.fill();
    const grabbed = ui.drag === a.id || (!ui.drag && ui.hover === a.id);
    pen.setLineDash(grabbed ? [] : [5, 4]); pen.strokeStyle = a.color; pen.lineWidth = grabbed ? 3 : 1.5; ring(radius(a.threshold), a0, a1); pen.stroke(); pen.setLineDash([]);
  }
  // grid
  pen.strokeStyle = THEME.line; pen.lineWidth = 1;
  for (const v of [.25, .5, .75, 1]) { ring(radius(v), 0, Math.PI * 2); pen.stroke(); }
  if (axes.length > 1) for (const a of axes) { const t = a.angle + wedge; pen.beginPath(); pen.moveTo(cx + Math.cos(t) * r0, cy + Math.sin(t) * r0); pen.lineTo(cx + Math.cos(t) * R, cy + Math.sin(t) * R); pen.stroke(); }

  // current scores as a polygon (collapsed into the center while silent); with one or two axes, a spoke per axis
  if (d && state !== SILENCE.id) {
    const color = STYLE[state].color, pts = axes.map(a => [cx + Math.cos(a.angle) * radius(a.value), cy + Math.sin(a.angle) * radius(a.value)]);
    if (axes.length >= 3) {
      pen.beginPath(); pts.forEach(([x, y], i) => i ? pen.lineTo(x, y) : pen.moveTo(x, y)); pen.closePath();
      pen.fillStyle = alpha(color, .22); pen.fill(); pen.strokeStyle = color; pen.lineWidth = 2; pen.stroke();
    } else {
      pen.strokeStyle = color; pen.lineWidth = 2;
      axes.forEach((a, i) => { pen.beginPath(); pen.moveTo(cx + Math.cos(a.angle) * r0, cy + Math.sin(a.angle) * r0); pen.lineTo(...pts[i]); pen.stroke(); });
    }
    axes.forEach((a, i) => { pen.beginPath(); pen.arc(pts[i][0], pts[i][1], state === a.id ? 7 : 4, 0, Math.PI * 2); pen.fillStyle = state === a.id ? a.color : THEME.surface; pen.fill(); pen.strokeStyle = a.color; pen.lineWidth = 2; pen.stroke(); });
  }

  // drag handles: a short thick grip on each threshold line, across the axis (score points are round)
  pen.lineCap = 'round';
  for (const a of axes) {
    const grabbed = ui.drag === a.id || (!ui.drag && ui.hover === a.id), r = radius(a.threshold), half = (grabbed ? 16 : 11) / r;
    pen.strokeStyle = THEME.surface; pen.lineWidth = grabbed ? 10 : 8; ring(r, a.angle - half, a.angle + half); pen.stroke();
    pen.strokeStyle = a.color; pen.lineWidth = grabbed ? 6 : 4; ring(r, a.angle - half, a.angle + half); pen.stroke();
  }
  pen.lineCap = 'butt';

  // center: silence + volume ring that fills up to the send-start level
  const level = f && Number.isFinite(f.db) ? clamp((f.db - settings.gateDb) / (settings.startDb - settings.gateDb), 0, 1) : 0;
  const silent = state === SILENCE.id;
  pen.beginPath(); pen.arc(cx, cy, r0 - 6, 0, Math.PI * 2); pen.fillStyle = THEME.surface; pen.fill();
  pen.strokeStyle = THEME.line; pen.lineWidth = 6; ring(r0 - 3, 0, Math.PI * 2); pen.stroke();
  if (level > 0) { pen.strokeStyle = level >= 1 ? THEME.signal : THEME.faint; ring(r0 - 3, -Math.PI / 2, -Math.PI / 2 + level * Math.PI * 2); pen.stroke(); }
  pen.textAlign = 'center'; pen.textBaseline = 'middle';
  pen.fillStyle = silent ? THEME.muted : STYLE[state].color; pen.font = font(Math.round(r0 * .42), 800);
  pen.fillText(silent ? '無音' : d.command, cx, cy - r0 * .26);
  pen.fillStyle = THEME.muted; pen.font = font(10.5 * k, 400, THEME.mono);
  pen.fillText(f && f.db > -120 ? `${f.db.toFixed(0)} dB` : '−∞ dB', cx, cy + r0 * .16);
  if (r0 >= 40) { pen.font = font(10 * k, 400, THEME.mono); pen.fillText(`開始 ${settings.startDb}`, cx, cy + r0 * .16 + 12 * k); }

  // labels at the end of each axis
  for (const a of axes) {
    const lx = cx + Math.cos(a.angle) * (R + 12 * k), ly = cy + Math.sin(a.angle) * (R + 12 * k);
    const vertical = Math.abs(Math.cos(a.angle)) < .5, lines = labelOf(a);
    // only an axis straight up / down is centred; the slanted ones read away from it, so neighbours never overlap
    pen.textAlign = Math.abs(Math.cos(a.angle)) < .1 ? 'center' : Math.cos(a.angle) > 0 ? 'left' : 'right';
    const y0 = vertical ? (Math.sin(a.angle) < 0 ? ly - 24 * k : ly + 2 * k) : ly - ((lines.length - 1) * 8 + 9) * k;
    lines.forEach(([text, font, color], i) => { pen.font = font; pen.fillStyle = color; pen.fillText(text, lx, y0 + (8 + i * 16) * k); });
  }
  pen.textAlign = 'left'; pen.textBaseline = 'alphabetic';
  return {cx, cy, r0, R, wedge, radius, axes: axes.map(({id, angle, threshold}) => ({id, angle, threshold}))};
}
