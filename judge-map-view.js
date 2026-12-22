// The judgement map tab: draws what the main page sends over the BroadcastChannel.
// Shown only while the main page is analysing (demo or G3 input); otherwise it waits.
// Dragging a dashed threshold line sends the new value back; the main page validates, applies and saves it.
import {BODY_RATE_MAX, BODY_RELEASE, BODY_START, GESTURES, SILENCE, bodyRateKey} from './gestures.js';
import {JUDGE_CHANNEL, drawJudgeMap, readTheme, thresholdAt, thresholdPatch} from './judge-map.js';

const $ = id => document.getElementById(id);
const STYLE = Object.fromEntries([...GESTURES, SILENCE].map(g => [g.id, g]));
const STALE_MS = 600; // no frame for this long = the main page stopped or was closed
const THEME = readTheme();
const channel = new BroadcastChannel(JUDGE_CHANNEL);
let last = null, receivedAt = 0, queued = false;
// layout: the last drawing, for hit tests. patch: values dragged here that the main page has not echoed back yet,
// drawn over its settings so the line follows the pointer without waiting for the next frame.
let layout = null, hover = null, drag = null, patch = {}, droppedAt = 0;

function setLive(live) {
  if (document.body.dataset.live === String(live)) return;
  document.body.dataset.live = String(live);
  $('jmStatus').classList.toggle('live', live);
}
function render() {
  queued = false;
  const live = !!last && performance.now() - receivedAt < STALE_MS;
  setLive(live);
  const d = live ? last.decision : null, state = d?.state ?? SILENCE.id;
  $('jmStatus').textContent = live ? (last.mode === 'live' ? 'LIVE' : 'DEMO') : '停止中';
  const box = $('jmCurrent');
  box.dataset.state = state; box.style.setProperty('--state', STYLE[state].color);
  $('jmLetter').textContent = d?.command ?? SILENCE.command;
  $('jmLetter').dataset.long = String($('jmLetter').textContent.length > 4);
  $('jmName').textContent = STYLE[state].name + (d?.body ? '＋ボディ揺らし' : '');
  $('jmReason').textContent = live ? last.reason : '入力またはデモ演奏を待っています。';
  renderMeter(live ? d : null, live ? {...last.settings, ...patch} : null, STYLE[state].color);
  const canvas = $('jmCanvas');
  layout = live ? drawJudgeMap(canvas, d, {db: last.db}, {...last.settings, ...patch}, THEME, {hover, drag}) : null;
  canvas.style.cursor = drag ? 'grabbing' : hover ? 'grab' : '';
}
// 盛り上がり meter: the tempo (strums per second over 1.5 s, 0..BODY_RATE_MAX) against the current style's line
// (start, held BODY_START) and the line - BODY_RELEASE (stop). In silence the calm line is shown. The small bar
// below fills while the start line is held.
function renderMeter(d, settings, color) {
  const meter = $('jmMeter'), m = d?.metrics, value = m ? Math.max(0, Math.min(1, m.excite)) : 0;
  const style = d && d.state !== SILENCE.id ? d.state : 'calm', rate = settings?.[bodyRateKey(style)] ?? 3;
  const on = rate / BODY_RATE_MAX, body = !!d?.body;
  meter.dataset.body = String(body);
  meter.style.setProperty('--state', color);
  meter.setAttribute('aria-valuenow', String(Math.round(value * 100)));
  $('jmMeterLabel').textContent = '盛り上がり（テンポ）';
  $('jmMeterFill').style.setProperty('--v', value);
  $('jmMeterOn').style.setProperty('--v', on);
  $('jmMeterOff').style.setProperty('--v', Math.max(0, (rate - BODY_RELEASE) / BODY_RATE_MAX));
  $('jmMeterValue').textContent = m ? m.tempoRate.toFixed(1) : '—';
  $('jmMeterParts').textContent = `回/秒 · ${STYLE[style].name.replace(/[12]$/, '')}の境目 ${rate} 回/秒`;
  const held = body ? 1 : Math.min(1, (m?.strongFor ?? 0) / BODY_START);
  $('jmMeterHold').style.setProperty('--v', held);
  // 強く弾いた音 knob: the main page's value (or the one being dragged here), sent back like the dragged lines.
  const knob = $('jmKnob');
  knob.disabled = !settings;
  if (settings) {
    if (document.activeElement !== knob || !('fullDb' in patch)) knob.value = String(settings.fullDb);
    knob.min = String(Math.max(-60, settings.gateDb + 6));
  }
  $('jmKnobValue').textContent = settings ? `${settings.fullDb} dBFS` : '—';
  $('jmMeterState').textContent = body ? 'ボディ揺らし中' : held > 0 ? `あと ${Math.max(0, BODY_START - m.strongFor).toFixed(1)} 秒` : 'ふつう';
}
// Drop patch values once the main page's settings carry them; after a drag, whatever it has 0.5 s later wins.
function settle(settings) {
  for (const [key, value] of Object.entries(patch)) if (settings[key] === value || (!drag && performance.now() - droppedAt > 500)) delete patch[key];
}
$('jmKnob').addEventListener('input', e => {
  if (!last) return;
  const s = {...last.settings, ...patch}, fullDb = Math.min(0, Math.max(Number(e.target.value), s.gateDb + 6, s.startDb));
  patch.fullDb = fullDb; droppedAt = performance.now();
  channel.postMessage({type: 'settings', patch: {fullDb}});
  schedule();
});
const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(render); } };

channel.onmessage = ({data}) => {
  if (data?.type === 'frame') { last = data; receivedAt = performance.now(); settle(data.settings); }
  if (data?.type === 'stop') last = null;
  schedule();
};
setInterval(schedule, 250); // notice when frames stop arriving
addEventListener('resize', schedule);
render();

// ---------- dragging threshold lines ----------
const canvas = $('jmCanvas');
const point = e => { const box = canvas.getBoundingClientRect(); return [e.clientX - box.left, e.clientY - box.top]; };
canvas.addEventListener('pointermove', e => {
  if (drag) {
    const next = thresholdPatch(layout, drag, ...point(e));
    if (Object.entries(next).some(([key, value]) => ({...last.settings, ...patch})[key] !== value)) {
      Object.assign(patch, next);
      channel.postMessage({type: 'settings', patch: next});
    }
  } else hover = thresholdAt(layout, ...point(e));
  schedule();
});
canvas.addEventListener('pointerdown', e => {
  const id = thresholdAt(layout, ...point(e));
  if (!id) return;
  drag = id; canvas.setPointerCapture(e.pointerId); e.preventDefault(); schedule();
});
const endDrag = () => { if (drag) { drag = null; droppedAt = performance.now(); schedule(); } };
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);
canvas.addEventListener('pointerleave', () => { if (!drag && hover) { hover = null; schedule(); } });
