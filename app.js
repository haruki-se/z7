import {encodeWav} from './recording.js';
import {clamp, noteName} from './analysis.js';
import {GESTURES, SILENCE, COMMAND_LETTERS, DEFAULT_GESTURE_CONFIG, PlayingClassifier, makeGestureDemo, validateGestureConfig} from './gestures.js';
import {analyzeTake, takeCsv} from './take.js';
import {selectChannel} from './comparison.js';
import {initRobot} from './robot-ui.js';
import {every} from './clock.js';
const $ = id => document.getElementById(id);
const STORAGE_KEY = 'guitar-motion-lab/gesture-config/v1';
const ATTACK_DB = 6, LIVE_SECONDS = 10;
const STYLE = Object.fromEntries([...GESTURES, SILENCE].map(g => [g.id, g]));
let settings = loadSettings();
const classifier = new PlayingClassifier(settings);
let decision = null, history = [], commandLog = [], noiseProbe = null;
let lastRecording = null, take = null, takeUrl = null;
const robot = initRobot();
const GESTURE_NAMES = Object.fromEntries(GESTURES.map(g => [g.id, g.name]));
let session = null, feature = null, receivedAt = 0;
let monitoring = false;
let recorder = null, recordingUrl = null, recordingTimer = null, recordingId = 0;
function finishRecording() {
  clearTimeout(recordingTimer);
  $('recordStop').disabled = true;
  if (!recorder) return;
  const active = recorder; recorder = null;
  session?.worklet?.port.postMessage({recordId: null});
  $('record').disabled = !session?.ready;
  if (!active.chunks.length) { message('recordStatus', '録音データがありません。少し長く録音してください。'); return; }
  lastRecording = {chunks: active.chunks, sampleRate: active.sampleRate};
  $('analyzeRecording').disabled = false;
  const blob = encodeWav(active.chunks, active.sampleRate);
  $('playback').pause();
  if (recordingUrl) URL.revokeObjectURL(recordingUrl);
  recordingUrl = URL.createObjectURL(blob);
  $('playback').src = recordingUrl; $('playback').hidden = false; $('playback').load();
  $('recordPlay').disabled = false;
  $('download').href = recordingUrl; $('download').hidden = false;
  $('download').download = `guitar-recording-${Date.now()}.wav`;
  message('recordStatus', '録音が完了しました。「録音を再生」で聴けます。ダウンロードは不要です。');
}
$('record').onclick = () => {
  if (!session?.ready || recorder) return;
  $('playback').pause();
  recorder = {id: ++recordingId, chunks: [], sampleRate: session.context.sampleRate};
  session.worklet.port.postMessage({recordId: recorder.id});
  $('record').disabled = true; $('recordStop').disabled = false;
  message('recordStatus', '録音中…（最大10分）');
  recordingTimer = setTimeout(finishRecording, 10 * 60 * 1000);
};
$('recordStop').onclick = finishRecording;
$('recordPlay').onclick = async () => {
  if (!recordingUrl) return;
  try {
    $('playback').muted = false;
    $('playback').volume = Number($('volume').value) / 100;
    $('playback').currentTime = 0;
    await $('playback').play();
    message('recordStatus', '録音を再生中です。');
  } catch (error) {
    message('recordStatus', `録音を再生できませんでした：${error.message}`);
  }
};
$('playback').onerror = () => {
  message('recordStatus', `録音を読み込めませんでした（エラー ${$('playback').error?.code ?? '不明'}）。もう一度録音してください。`);
};
$('playback').onended = () => message('recordStatus', '再生が終了しました。もう一度再生・保存できます。');
$('playback').onplay = () => { monitoring = false; updateMonitor(); };
function updateMonitor() {
  if (session?.gain) session.gain.gain.setTargetAtTime(monitoring ? Number($('volume').value) / 100 : 0, session.context.currentTime, .015);
  $('monitor').setAttribute('aria-pressed', String(monitoring));
  $('monitor').textContent = monitoring ? 'スピーカー出力をオフ' : 'スピーカー出力をオン';
  message('outputStatus', monitoring ? '出力オン · Windowsの既定の出力へ再生中' : '出力オフ');
}
$('monitor').onclick = async () => {
  const current = session;
  if (!current?.ready) return;
  try {
    await current.context.resume();
    if (session !== current) return;
    monitoring = !monitoring; updateMonitor();
  } catch { message('outputStatus', '出力を開始できません。入力を再接続してください。'); }
};
$('volume').oninput = () => {
  $('volumeValue').value = `${$('volume').value}%`;
  $('playback').volume = Number($('volume').value) / 100;
  updateMonitor();
};
const secureAudio = !!navigator.mediaDevices?.getUserMedia && !!window.AudioWorkletNode;
function message(id, text) { $(id).textContent = text; }
async function devices() {
  if (!navigator.mediaDevices) return;
  const selected = $('device').value, list = await navigator.mediaDevices.enumerateDevices();
  $('device').replaceChildren(new Option('既定の入力', ''));
  list.filter(d => d.kind === 'audioinput').forEach((d, i) => $('device').add(new Option(d.label || `入力 ${i + 1}`, d.deviceId)));
  if ([...$('device').options].some(o => o.value === selected)) $('device').value = selected;
}
function stopAudio(reason = '入力またはデモ演奏を開始してください。') {
  finishRecording(); $('record').disabled = true;
  monitoring = false; updateMonitor(); $('monitor').disabled = true;
  const old = session; session = null; feature = null; noiseProbe = null;
  classifier.reset(); decision = null; history = [];
  robot.fromGuitar('STOP'); // only acts when the guitar link is on
  if (old) {
    old.input?.getTracks().forEach(track => track.stop());
    if (old.mode === 'demo') { try { old.source?.stop(); } catch {} }
    old.worklet?.disconnect(); old.context.close().catch(() => {});
  }
  $('start').disabled = !secureAudio; $('demo').disabled = !window.AudioWorkletNode;
  $('device').disabled = false; $('stop').disabled = true;
  message('connection', '停止中'); $('connection').classList.remove('active');
  message('detail', 'G3をUSBで接続し、入力デバイスを選んでください。');
  message('status', reason); renderFeatures();
}
async function startAudio(mode) {
  stopAudio(); let s;
  try {
    s = {mode, context: new AudioContext({latencyHint: 'interactive'}), ready: false}; session = s;
    $('start').disabled = $('demo').disabled = $('device').disabled = true; $('stop').disabled = false;
    message('status', '音声入力を準備しています…');
    await s.context.resume(); if (session !== s) return;
    if (mode === 'live') {
      const deviceId = $('device').value;
      const input = await navigator.mediaDevices.getUserMedia({audio: {deviceId: deviceId ? {exact: deviceId} : undefined, echoCancellation: false, noiseSuppression: false, autoGainControl: false}});
      if (session !== s) { input.getTracks().forEach(track => track.stop()); return; }
      s.input = input; s.source = s.context.createMediaStreamSource(input);
      const track = input.getAudioTracks()[0]; s.device = track.label;
      track.onended = () => { if (session === s) stopAudio('入力が切断されました。接続を確認してください。'); };
      await devices().catch(() => {}); if (session !== s) return;
      if (track.getSettings().deviceId) $('device').value = track.getSettings().deviceId;
    } else {
      const buffer = s.context.createBuffer(1, s.context.sampleRate * 16, s.context.sampleRate);
      buffer.copyToChannel(makeGestureDemo(s.context.sampleRate), 0);
      s.source = s.context.createBufferSource(); s.source.buffer = buffer; s.source.loop = true;
      s.device = '合成デモ音源（落ち着いた → 激しい → チョーキング → カッティング）';
    }
    await s.context.audioWorklet.addModule('./feature-worklet.js'); if (session !== s) return;
    s.worklet = new AudioWorkletNode(s.context, 'guitar-features');
    s.worklet.port.onmessage = ({data}) => { if (session !== s) return; if (data.samples) { if (recorder?.id === data.recordId) recorder.chunks.push(data.samples); return; } onFeature(data); };
    s.worklet.onprocessorerror = () => { if (session === s) stopAudio('音声解析が停止しました。入力を再接続してください。'); };
    s.worklet.port.postMessage(workletSettings());
    s.source.connect(s.worklet); s.worklet.connect(s.context.destination);
    s.gain = s.context.createGain(); s.gain.gain.value = 0;
    s.source.connect(s.gain); s.gain.connect(s.context.destination);


    if (mode === 'demo') s.source.start(); s.ready = true;
    $('monitor').disabled = false;
    $('record').disabled = !!recorder;

    message('connection', mode === 'live' ? 'LIVE INPUT' : 'DEMO'); $('connection').classList.add('active');
    message('detail', `${s.device} · ${s.context.sampleRate} Hz`);
  } catch (error) {
    if (s && session !== s) return;
    const messages = {NotAllowedError: '入力の使用を許可してください。', NotFoundError: '入力が見つかりません。USB接続を確認してください。', NotReadableError: '入力を開けません。他のアプリの使用状況を確認してください。', OverconstrainedError: '入力を選び直してください。'};
    stopAudio(messages[error.name] || `入力を開始できませんでした：${error.message}`);
  }
}
function isFresh(now = performance.now()) { return !!session?.ready && session.context.state === 'running' && !!feature && now - receivedAt < 250; }
$('start').onclick = () => startAudio('live'); $('demo').onclick = () => startAudio('demo'); $('stop').onclick = () => stopAudio();
$('channel').onchange = () => { feature = null; classifier.reset(); history = []; session?.worklet?.port.postMessage(workletSettings()); renderFeatures(); };
window.addEventListener('keydown', e => { if (e.key === 'Escape') stopAudio(); });
window.addEventListener('pagehide', () => stopAudio());
if (navigator.mediaDevices) navigator.mediaDevices.addEventListener('devicechange', () => devices().catch(() => {}));
devices().catch(() => {});
function renderFeatures() {
  const f = feature;
  $('level').textContent = f && f.db > -120 ? f.db.toFixed(1) : '−∞';
  $('bar').style.width = `${f ? clamp((f.db + 90) / 90 * 100, 0, 100) : 0}%`;
  $('bar').style.background = f?.clipped ? '#ff977f' : '#428577';
  document.querySelector('.meter').setAttribute('aria-valuenow', String(f ? clamp(f.db, -90, 0) : -90));
  $('intensity').innerHTML = `${Math.round(f ? clamp((f.db - settings.gateDb) / (settings.fullDb - settings.gateDb), 0, 1) * 100 : 0)}<small> / 100</small>`;
  $('distortion').textContent = !settings.detectDistortion ? '歪み対応: OFF' : !f ? '歪み: —' : f.distorted ? `歪み: ON（音量の重み ${settings.distortedLevelWeight}）` : `歪み: OFF（音量の重み ${settings.levelWeight}）`;
  $('onsetRate').textContent = decision ? `直近1.5秒 ${decision.metrics.onsetRate.toFixed(1)} 回/秒` : '— 回/秒';
  const clear = f?.f0 && f.pitchClarity >= .85;
  $('pitch').textContent = clear ? noteName(f.f0) : '—';
  $('pitchHz').textContent = clear ? `${f.f0.toFixed(1)} Hz` : '和音・ノイズでは表示しません';
  $('clarity').textContent = f?.f0 ? `${Math.round(f.pitchClarity * 100)}%` : '—';
  $('attacks').textContent = f?.onsetCount || 0;
  $('bpm').textContent = f?.bpm ? `${Math.round(f.bpm)} BPM` : '—';
  $('tempoStatus').textContent = f?.bpm ? `発音間隔の安定度 ${Math.round(f.tempoConfidence * 100)}%` : '4回以上の安定した発音で推定';
  $('centroid').textContent = f?.centroid ? `${Math.round(f.centroid)} Hz` : '—';
  if (session?.ready) message('status', !isFresh() ? '新しい音声を待っています。' : f?.clipped ? '入力が上限付近です。G3の出力を下げてください。' : f.db <= settings.gateDb ? '入力待ち · 音を鳴らしてください' : decision?.state === SILENCE.id && f.db <= settings.startDb ? `音量が小さいため送信しません（${settings.startDb} dBFSを超えると開始）` : '信号を解析中 · 演奏の特徴を表示しています');
  const canvas = $('wave'), pen = canvas.getContext('2d'); pen.clearRect(0, 0, canvas.width, canvas.height);
  if (f) { pen.strokeStyle = '#428577'; pen.lineWidth = 2; pen.beginPath(); f.wave.forEach((v, i) => { const x = i / (f.wave.length - 1) * canvas.width, y = canvas.height / 2 - v * canvas.height * .45; i ? pen.lineTo(x, y) : pen.moveTo(x, y); }); pen.stroke(); }
}

setInterval(() => { renderFeatures(); renderCommand(); }, 50); stopAudio();

// ---------- 03 コマンド判定（ライブ） ----------
function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    const merged = {...DEFAULT_GESTURE_CONFIG, ...saved, assignments: {...DEFAULT_GESTURE_CONFIG.assignments, ...saved?.assignments}};
    // Settings saved before startDb existed: keep it inside gateDb..fullDb.
    if (saved && saved.startDb === undefined) merged.startDb = clamp(DEFAULT_GESTURE_CONFIG.startDb, merged.gateDb, merged.fullDb);
    if (saved && validateGestureConfig(merged)) return merged;
  } catch {}
  return {...DEFAULT_GESTURE_CONFIG, assignments: {...DEFAULT_GESTURE_CONFIG.assignments}};
}
function applySettings(next, note) {
  if (!validateGestureConfig(next)) { message('tuningStatus', '値が範囲外です。無音判定 ≦ 送信開始 ≦ 強く弾いた音 とし、強く弾いた音は無音判定より6 dB以上大きくしてください。'); return false; }
  settings = next; classifier.config = settings;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch {}
  session?.worklet?.port.postMessage(workletSettings());
  robot.setLabels(settings.assignments, GESTURE_NAMES);
  if (take) { $('takeBadge').textContent = '設定変更あり・再解析で反映'; $('takeBadge').classList.remove('active'); }
  if (note) message('tuningStatus', note);
  return true;
}
function workletSettings() { return {channel: $('channel').value, gateDb: settings.gateDb, attackDb: ATTACK_DB, detectDistortion: settings.detectDistortion}; }
const TUNING = ['gateDb', 'startDb', 'fullDb', 'bendCents', 'intenseThreshold', 'levelWeight', 'distortedLevelWeight', 'cuttingThreshold', 'cuttingDecayDb', 'switchHold', 'silenceHold'];
function fillTuning() {
  for (const id of TUNING) { $(id).value = settings[id]; $(id).removeAttribute('aria-invalid'); }
  for (const g of GESTURES) $(`assign-${g.id}`).value = settings.assignments[g.id];
  $('detectDistortion').checked = settings.detectDistortion;
}
$('detectDistortion').onchange = e => applySettings({...settings, detectDistortion: e.target.checked}, e.target.checked ? '歪みの自動判定をONにしました。' : '歪みの自動判定をOFFにしました。');
for (const id of TUNING) $(id).onchange = () => {
  const ok = applySettings({...settings, [id]: Number($(id).value)}, '設定を保存しました。');
  $(id).setAttribute('aria-invalid', String(!ok));
};
$('resetTuning').onclick = () => { applySettings({...DEFAULT_GESTURE_CONFIG, assignments: {...DEFAULT_GESTURE_CONFIG.assignments}}, '初期値に戻しました。'); fillTuning(); };
$('measureNoise').onclick = () => {
  if (!session?.ready) { message('tuningStatus', '先にG3入力を開始し、弦を押さえて鳴らさない状態にしてください。'); return; }
  noiseProbe = {until: performance.now() + 2000, levels: []};
  message('tuningStatus', '無音を測定中…弾かずに2秒お待ちください。');
};
function finishNoiseProbe() {
  const levels = noiseProbe.levels.sort((a, b) => a - b); noiseProbe = null;
  if (levels.length < 10) { message('tuningStatus', '測定できませんでした。入力を確認してもう一度お試しください。'); return; }
  const floor = levels[Math.floor(levels.length * .95)];
  const gateDb = clamp(Math.round(floor + 6), -90, -16);
  const fullDb = Math.max(settings.fullDb, gateDb + 6);
  const startDb = clamp(Math.max(settings.startDb, gateDb + 10), gateDb, fullDb);
  if (applySettings({...settings, gateDb, startDb, fullDb}, `ノイズ ${floor.toFixed(1)} dBFS → 無音判定を ${gateDb} dBFS、送信開始を ${startDb} dBFS にしました。`)) fillTuning();
}

$('gestureRows').replaceChildren(...GESTURES.map(g => {
  const row = document.createElement('tr');
  row.innerHTML = `<th scope="row"><i style="background:${g.color}"></i>${g.name}<small>${g.hint}</small></th>
    <td><select id="assign-${g.id}" aria-label="${g.name}に割り当てるコマンド">${COMMAND_LETTERS.map(l => `<option>${l}</option>`).join('')}</select></td>`;
  row.querySelector('select').onchange = e => applySettings({...settings, assignments: {...settings.assignments, [g.id]: e.target.value}}, `${g.name} → コマンド ${e.target.value}`);
  return row;
}));
$('legend').innerHTML = [...GESTURES, SILENCE].map(g => `<span><i style="background:${g.color}"></i>${g.name}</span>`).join('')
  + '<span><i class="line-db"></i>音量</span><span><i class="line-bend"></i>音程の上昇（セント）</span>';
fillTuning();
robot.setLabels(settings.assignments, GESTURE_NAMES);

function onFeature(data) {
  feature = data; receivedAt = performance.now();
  decision = classifier.step(data);
  history.push({time: data.time, state: decision.state, db: data.db, bendCents: decision.metrics.bendCents, onset: data.onset});
  while (history.length && history[0].time < data.time - LIVE_SECONDS - 1) history.shift();
  if (decision.changed) {
    commandLog.unshift({time: data.time, state: decision.state, command: decision.command});
    commandLog.length = Math.min(commandLog.length, 8);
    $('commandLog').replaceChildren(...commandLog.map(e => {
      const li = document.createElement('li');
      li.innerHTML = `<b style="color:${STYLE[e.state].color}">${e.command}</b> ${STYLE[e.state].name}<small>${e.time.toFixed(2)} 秒</small>`;
      return li;
    }));
  }
  if (noiseProbe) { noiseProbe.levels.push(data.db); if (performance.now() >= noiseProbe.until) finishNoiseProbe(); }
}
function reasonText(d) {
  if (!d || d.state === SILENCE.id) return '音を鳴らすと判定を始めます。';
  const m = d.metrics, pct = v => `${Math.round(v * 100)}%`;
  const text = {
    bend: `音程が +${Math.round(Math.max(0, m.bendCents))} セント上昇`,
    cutting: `短く音程のないアタック ${pct(m.percussiveRatio)} · ${m.onsetRate.toFixed(1)} 回/秒`,
    intense: `強さ ${pct(m.intensity)} · ${m.onsetRate.toFixed(1)} 回/秒`,
    calm: `強さ ${pct(m.intensity)} · ${m.onsetRate.toFixed(1)} 回/秒`
  }[d.state];
  return d.candidate !== d.state && STYLE[d.candidate] ? `${text}（${STYLE[d.candidate].name}へ切り替え中）` : text;
}
function showCurrent(prefix, state, command) {
  const box = $(prefix === 'take' ? 'takeCurrent' : 'current');
  box.dataset.state = state; box.style.setProperty('--state', STYLE[state].color);
  $(prefix === 'take' ? 'takeLetter' : 'commandLetter').textContent = command;
  $(prefix === 'take' ? 'takeName' : 'commandName').textContent = STYLE[state].name;
}
function renderCommand() {
  const live = isFresh() ? decision : null;
  const state = live?.state ?? SILENCE.id;
  showCurrent('live', state, live?.command ?? SILENCE.command);
  $('commandReason').textContent = session?.ready ? reasonText(live) : '入力またはデモ演奏を開始してください。';
  drawRadar($('judgeRadar'), live, isFresh() ? feature : null);
  const now = history.at(-1)?.time ?? 0;
  drawTimeline($('liveTimeline'), history, now - LIVE_SECONDS, now, {relative: true});
}

// Sending to the robot has its own clock: page timers (the 50 ms screen update above) slow down to
// once a second while the page is hidden, which would delay commands and trip the Arduino watchdog.
function sendGuitarCommand() { if (session?.ready) robot.fromGuitar(isFresh() ? decision?.command ?? 'STOP' : 'STOP'); }
every(50, sendGuitarCommand);

// ---------- judgement map: silence in the center, one axis per playing style ----------
// Each axis runs 0 (center ring) -> 1 (rim). The shaded band past the dashed line is where that style wins.
const RADAR_AXES = [
  {id: 'intense', angle: -Math.PI / 2}, {id: 'cutting', angle: 0},
  {id: 'calm', angle: Math.PI / 2}, {id: 'bend', angle: Math.PI}
];
const BEND_SPAN = 1.5; // bend axis shows 0 .. 1.5 x bendCents, so the threshold sits at 2/3
function radarAxis(id, d) {
  const s = settings;
  if (id === 'intense') return {value: d?.scores.intense ?? 0, threshold: s.intenseThreshold, rule: `激しさ ${s.intenseThreshold} 以上`};
  if (id === 'calm') return {value: d?.scores.calm ?? 0, threshold: 1 - s.intenseThreshold, rule: `激しさ ${s.intenseThreshold} 未満`};
  if (id === 'cutting') return {value: d?.scores.cutting ?? 0, threshold: s.cuttingThreshold, rule: `スコア ${s.cuttingThreshold} 以上`};
  return {value: d?.state === 'bend' ? 1 : clamp(Math.max(0, d?.metrics.bendCents ?? 0) / (s.bendCents * BEND_SPAN), 0, 1), threshold: 1 / BEND_SPAN, rule: `+${s.bendCents}¢ 上昇`};
}
function drawRadar(canvas, d, f) {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth || 600, h = canvas.clientHeight || 360;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const pen = canvas.getContext('2d'); pen.setTransform(dpr, 0, 0, dpr, 0, 0); pen.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2, R = Math.max(40, Math.min(h / 2 - 50, w / 2 - 110)), r0 = Math.max(30, R * .28);
  const radius = v => r0 + clamp(v, 0, 1) * (R - r0);
  const state = d?.state ?? SILENCE.id, wedge = Math.PI / 4;
  const alpha = (hex, a) => hex + Math.round(a * 255).toString(16).padStart(2, '0');
  const ring = (r, a0, a1) => { pen.beginPath(); pen.arc(cx, cy, r, a0, a1); };
  const band = (r1, r2, a0, a1) => { pen.beginPath(); pen.arc(cx, cy, r2, a0, a1); pen.arc(cx, cy, r1, a1, a0, true); pen.closePath(); };

  // wedges: faint base, then the winning zone beyond each threshold
  const axes = RADAR_AXES.map(a => ({...a, ...STYLE[a.id], ...radarAxis(a.id, d)}));
  for (const a of axes) {
    const a0 = a.angle - wedge, a1 = a.angle + wedge, active = state === a.id;
    band(r0, R, a0, a1); pen.fillStyle = alpha(a.color, .05); pen.fill();
    band(radius(a.threshold), R, a0, a1); pen.fillStyle = alpha(a.color, active ? .38 : .16); pen.fill();
    pen.setLineDash([5, 4]); pen.strokeStyle = a.color; pen.lineWidth = 1.5; ring(radius(a.threshold), a0, a1); pen.stroke(); pen.setLineDash([]);
  }
  // grid
  pen.strokeStyle = '#e4ece6'; pen.lineWidth = 1;
  for (const v of [.25, .5, .75, 1]) { ring(radius(v), 0, Math.PI * 2); pen.stroke(); }
  for (let k = 0; k < 4; k++) { const t = Math.PI / 4 + k * Math.PI / 2; pen.beginPath(); pen.moveTo(cx + Math.cos(t) * r0, cy + Math.sin(t) * r0); pen.lineTo(cx + Math.cos(t) * R, cy + Math.sin(t) * R); pen.stroke(); }

  // current scores as a polygon (collapsed into the center while silent)
  if (d && state !== SILENCE.id) {
    const color = STYLE[state].color, pts = axes.map(a => [cx + Math.cos(a.angle) * radius(a.value), cy + Math.sin(a.angle) * radius(a.value)]);
    pen.beginPath(); pts.forEach(([x, y], i) => i ? pen.lineTo(x, y) : pen.moveTo(x, y)); pen.closePath();
    pen.fillStyle = alpha(color, .22); pen.fill(); pen.strokeStyle = color; pen.lineWidth = 2; pen.stroke();
    axes.forEach((a, i) => { pen.beginPath(); pen.arc(pts[i][0], pts[i][1], state === a.id ? 7 : 4, 0, Math.PI * 2); pen.fillStyle = state === a.id ? a.color : '#fff'; pen.fill(); pen.strokeStyle = a.color; pen.lineWidth = 2; pen.stroke(); });
  }

  // center: silence + volume ring that fills up to the send-start level
  const level = f && Number.isFinite(f.db) ? clamp((f.db - settings.gateDb) / (settings.startDb - settings.gateDb), 0, 1) : 0;
  const silent = state === SILENCE.id;
  pen.beginPath(); pen.arc(cx, cy, r0 - 6, 0, Math.PI * 2); pen.fillStyle = silent ? '#eef2f0' : '#fff'; pen.fill();
  pen.strokeStyle = '#dfe6e2'; pen.lineWidth = 6; ring(r0 - 3, 0, Math.PI * 2); pen.stroke();
  if (level > 0) { pen.strokeStyle = level >= 1 ? '#428577' : '#9aa8a0'; ring(r0 - 3, -Math.PI / 2, -Math.PI / 2 + level * Math.PI * 2); pen.stroke(); }
  pen.textAlign = 'center'; pen.textBaseline = 'middle';
  pen.fillStyle = silent ? '#61746a' : STYLE[state].color; pen.font = `bold ${Math.round(r0 * .42)}px system-ui, sans-serif`;
  pen.fillText(silent ? '無音' : d.command, cx, cy - r0 * .26);
  pen.fillStyle = '#61746a'; pen.font = '11px system-ui, sans-serif';
  pen.fillText(f && f.db > -120 ? `${f.db.toFixed(0)} dB` : '−∞ dB', cx, cy + r0 * .16);
  pen.font = '10px system-ui, sans-serif'; pen.fillText(`開始 ${settings.startDb}`, cx, cy + r0 * .16 + 12);

  // labels at the end of each axis
  for (const a of axes) {
    const active = state === a.id, lx = cx + Math.cos(a.angle) * (R + 12), ly = cy + Math.sin(a.angle) * (R + 12);
    const vertical = Math.abs(Math.cos(a.angle)) < .5;
    pen.textAlign = vertical ? 'center' : Math.cos(a.angle) > 0 ? 'left' : 'right';
    const lines = [[`${a.name}  ${settings.assignments[a.id]}`, `${active ? 'bold ' : '600 '}13px system-ui, sans-serif`, a.color], [a.rule, '11px system-ui, sans-serif', '#61746a']];
    const y0 = vertical ? (Math.sin(a.angle) < 0 ? ly - 24 : ly + 2) : ly - 9;
    lines.forEach(([text, font, color], i) => { pen.font = font; pen.fillStyle = color; pen.fillText(text, lx, y0 + 8 + i * 16); });
  }
  pen.textAlign = 'left'; pen.textBaseline = 'alphabetic';
}

// ---------- shared timeline drawing ----------
const TIMELINE_LEFT = 74, TIMELINE_RIGHT_PAD = 10;
function drawTimeline(canvas, rows, from, to, {playhead = null, relative = false} = {}) {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth || 900, h = canvas.clientHeight || 260;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const pen = canvas.getContext('2d'); pen.setTransform(dpr, 0, 0, dpr, 0, 0); pen.clearRect(0, 0, w, h);
  const left = TIMELINE_LEFT, right = w - TIMELINE_RIGHT_PAD, span = Math.max(to - from, 1e-3), x = t => left + (t - from) / span * (right - left);
  const band = [10, 48], level = [62, 146], bend = [160, h - 24];
  pen.font = '11px system-ui, sans-serif'; pen.textBaseline = 'middle'; pen.fillStyle = '#61746a';
  pen.fillText('コマンド', 8, (band[0] + band[1]) / 2); pen.fillText('音量', 8, (level[0] + level[1]) / 2); pen.fillText('音程の上昇', 8, (bend[0] + bend[1]) / 2);
  pen.strokeStyle = '#e4ece6'; pen.lineWidth = 1;
  for (const [top, bottom] of [band, level, bend]) pen.strokeRect(left + .5, top + .5, right - left, bottom - top);
  const step = span > 120 ? 30 : span > 40 ? 10 : span > 12 ? 2 : 1;
  pen.textAlign = 'center';
  for (let t = Math.ceil(from / step) * step; t <= to + 1e-9; t += step) {
    const px = x(t); pen.strokeStyle = '#eef3f0'; pen.beginPath(); pen.moveTo(px, band[0]); pen.lineTo(px, bend[1]); pen.stroke();
    pen.fillStyle = '#61746a'; pen.fillText(relative ? `${Math.round(t - to)}s` : `${Math.round(t)}s`, px, h - 10);
  }
  pen.textAlign = 'left';
  const visible = rows.filter((r, i) => r.time >= from - 1 && (rows[i - 1]?.time ?? -Infinity) <= to);
  for (let i = 0; i < visible.length;) { // command band, merged into segments
    let j = i; while (j + 1 < visible.length && visible[j + 1].state === visible[i].state) j++;
    const x0 = Math.max(left, x(visible[i].time)), x1 = Math.min(right, x(visible[j + 1]?.time ?? Math.min(to, visible[j].time + .03)));
    if (x1 > x0) {
      pen.fillStyle = STYLE[visible[i].state].color; pen.fillRect(x0, band[0] + 1, x1 - x0, band[1] - band[0] - 1);
      const label = visible[i].state === SILENCE.id ? '' : settings.assignments[visible[i].state];
      if (label && x1 - x0 > 16) { pen.fillStyle = '#fff'; pen.font = 'bold 13px system-ui, sans-serif'; pen.fillText(label, x0 + 5, (band[0] + band[1]) / 2); pen.font = '11px system-ui, sans-serif'; }
    }
    i = j + 1;
  }
  const line = (lane, value, color, lo, hi) => {
    pen.strokeStyle = color; pen.lineWidth = 1.5; pen.beginPath(); let drawing = false;
    for (const r of visible) {
      const v = value(r); if (v === null || r.time < from || r.time > to) { drawing = false; continue; }
      const px = x(r.time), py = lane[1] - clamp((v - lo) / (hi - lo), 0, 1) * (lane[1] - lane[0]);
      drawing ? pen.lineTo(px, py) : pen.moveTo(px, py); drawing = true;
    }
    pen.stroke();
  };
  line(level, r => r.db, '#428577', -70, 0);
  pen.strokeStyle = '#283c33'; pen.lineWidth = 1;
  for (const r of visible) if (r.onset && r.time >= from && r.time <= to) { const px = x(r.time); pen.beginPath(); pen.moveTo(px, level[0]); pen.lineTo(px, level[0] + 8); pen.stroke(); }
  const thresholdY = bend[1] - settings.bendCents / 300 * (bend[1] - bend[0]);
  pen.setLineDash([4, 4]); pen.strokeStyle = '#b9a5df'; pen.beginPath(); pen.moveTo(left, thresholdY); pen.lineTo(right, thresholdY); pen.stroke(); pen.setLineDash([]);
  pen.fillStyle = '#8e5bd6'; pen.fillText(`${settings.bendCents}¢`, left + 4, thresholdY - 7);
  line(bend, r => r.db > settings.gateDb ? Math.max(0, r.bendCents) : null, '#8e5bd6', 0, 300);
  if (playhead !== null && playhead >= from && playhead <= to) {
    pen.strokeStyle = '#283c33'; pen.lineWidth = 2; pen.beginPath(); pen.moveTo(x(playhead), band[0] - 4); pen.lineTo(x(playhead), bend[1]); pen.stroke();
  }
}

// ---------- 04 演奏を通して確認（オフライン） ----------
async function runTake(samples, sampleRate, name, url) {
  for (const id of ['analyzeRecording', 'analyzeDemo', 'takeFile']) $(id).disabled = true;
  $('takeBadge').textContent = '解析中'; $('takeBadge').classList.remove('active');
  try {
    const result = await analyzeTake(samples, sampleRate, settings, {attackDb: ATTACK_DB, progress: p => message('takeStatus', `解析中… ${Math.round(p * 100)}%`)});
    $('takeAudio').pause();
    if (takeUrl) URL.revokeObjectURL(takeUrl);
    takeUrl = url;
    take = {name, result, rows: result.rows.map(r => ({time: r.time, state: r.state, command: r.command, db: r.db, bendCents: r.metrics.bendCents, onset: r.onset}))};
    $('takeResult').hidden = false;
    $('takeAudio').src = url; $('takeAudio').volume = Number($('volume').value) / 100;
    const {seconds, switches, onsets} = result.summary;
    $('takeSummary').replaceChildren(...[...GESTURES, SILENCE].map(g => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td><b style="color:${g.color}">${g.id === SILENCE.id ? SILENCE.command : result.config.assignments[g.id]}</b></td><td>${g.name}</td><td>${seconds[g.id].toFixed(1)}</td><td>${Math.round(seconds[g.id] / result.duration * 100)}%</td>`;
      return tr;
    }));
    $('takeFacts').textContent = `${name} · ${result.duration.toFixed(1)} 秒 · アタック ${onsets} 回 · コマンド切り替え ${switches} 回。タイムラインをクリックするとその位置から再生します。`;
    if ($('takeCsv').href) URL.revokeObjectURL($('takeCsv').href);
    $('takeCsv').href = URL.createObjectURL(new Blob([takeCsv(result)], {type: 'text/csv'}));
    $('takeCsv').download = `commands-${Date.now()}.csv`; $('takeCsv').hidden = false;
    $('takeBadge').textContent = '解析済み'; $('takeBadge').classList.add('active');
    message('takeStatus', '解析が完了しました。再生すると、その時点のコマンドを表示します。');
    renderTake();
  } catch (error) {
    URL.revokeObjectURL(url);
    $('takeBadge').textContent = '失敗';
    message('takeStatus', `解析できませんでした：${error.message}`);
  } finally {
    $('analyzeDemo').disabled = $('takeFile').disabled = false;
    $('analyzeRecording').disabled = !lastRecording;
  }
}
function concatChunks(chunks) {
  const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0)); let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.length; }
  return out;
}
$('analyzeRecording').onclick = () => { if (lastRecording) runTake(concatChunks(lastRecording.chunks), lastRecording.sampleRate, '録音', URL.createObjectURL(encodeWav(lastRecording.chunks, lastRecording.sampleRate))); };
$('analyzeDemo').onclick = () => {
  const samples = makeGestureDemo(48000);
  runTake(samples, 48000, 'デモ音源', URL.createObjectURL(encodeWav([samples], 48000)));
};
$('takeFile').onchange = async () => {
  const file = $('takeFile').files[0]; $('takeFile').value = '';
  if (!file) return;
  if (file.size > 200 * 1024 * 1024) { message('takeStatus', 'ファイルが大きすぎます（200 MBまで）。'); return; }
  try {
    message('takeStatus', '音声を読み込んでいます…');
    const decoded = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await file.arrayBuffer());
    const channels = Array.from({length: decoded.numberOfChannels}, (_, i) => decoded.getChannelData(i));
    runTake(selectChannel(channels, $('channel').value), decoded.sampleRate, file.name, URL.createObjectURL(file));
  } catch (error) { message('takeStatus', `音声を読み込めませんでした：${error.message || error.name}`); }
};
function takeRowAt(time) {
  const rows = take.rows; let lo = 0, hi = rows.length - 1;
  if (!rows.length || time < rows[0].time) return null;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (rows[mid].time <= time) lo = mid; else hi = mid - 1; }
  return rows[lo];
}
function renderTake() {
  if (!take) return;
  const time = $('takeAudio').currentTime || 0, row = takeRowAt(time);
  showCurrent('take', row?.state ?? SILENCE.id, row?.command ?? SILENCE.command);
  $('takeTime').textContent = `${time.toFixed(2)} 秒 / ${take.result.duration.toFixed(1)} 秒`;
  drawTimeline($('takeTimeline'), take.rows, 0, take.result.duration, {playhead: time});
}
(function loop() { if (take && !$('takeAudio').paused) renderTake(); requestAnimationFrame(loop); })();
$('takeAudio').onseeked = $('takeAudio').onpause = renderTake;
$('takeAudio').onplay = () => { monitoring = false; updateMonitor(); };
$('takeTimeline').onclick = event => {
  if (!take) return;
  const rect = $('takeTimeline').getBoundingClientRect(), right = rect.width - TIMELINE_RIGHT_PAD;
  const ratio = clamp((event.clientX - rect.left - TIMELINE_LEFT) / (right - TIMELINE_LEFT), 0, 1);
  $('takeAudio').currentTime = ratio * take.result.duration;
  $('takeAudio').play().catch(() => {});
};
window.addEventListener('resize', () => renderTake());
