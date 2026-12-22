import {encodeWav} from './recording.js';
import {clamp} from './analysis.js';
import {BODY_RATE_KEYS, GESTURES, SILENCE, COMMAND_LETTERS, DEFAULT_GESTURE_CONFIG, DROPPED_GESTURES, DROPPED_SETTINGS, FULL_MIN_RANGE, GESTURE_DEMO_SECONDS, PlayingClassifier, fullDbFromPlaying, makeGestureDemo, validateGestureConfig} from './gestures.js';
import {analyzeTake, takeCsv} from './take.js';
import {COMMAND_SETS, commandSet, keptCommand, renamedCommand} from './motion.js';
import {selectChannel} from './comparison.js';
import {initRobot} from './robot-ui.js';
import {initChord} from './chord-ui.js';
import {every} from './clock.js';
import {MOTION_GROUPS, groupOf} from './motion-groups.js';
import {JUDGE_CHANNEL, readTheme} from './judge-map.js';
const $ = id => document.getElementById(id);
const STORAGE_KEY = 'guitar-motion-lab/gesture-config/v4';
// v3 = commands as letters A-Z (until 2026-12-21): each moves to its name now, the same motion (motion.js renamedCommand).
const V3_STORAGE_KEY = 'guitar-motion-lab/gesture-config/v3';
// v2 = commands of the motion set before 2026-12-18: a kept motion moves to its letter of v3 (motion.js keptCommand),
// then to its name; a removed one takes the style's new default.
const V2_STORAGE_KEY = 'guitar-motion-lab/gesture-config/v2';
function renewAssignments(saved, defaults) {
  return saved && Object.fromEntries(Object.entries(saved).map(([style, old]) => [style, renamedCommand(keptCommand(old)) ?? defaults[style] ?? old]));
}
const renameAssignments = saved => saved && Object.fromEntries(Object.entries(saved).map(([style, old]) => [style, renamedCommand(old) ?? old]));
const ATTACK_DB = 6, LIVE_SECONDS = 10;
const STYLE = Object.fromEntries([...GESTURES, SILENCE].map(g => [g.id, g]));
const THEME = readTheme();
const judgeChannel = new BroadcastChannel(JUDGE_CHANNEL); // frames for the map tab, see sendToJudgeMap
const font = (size, weight = 400, family = THEME.sans) => `${weight} ${size}px ${family}`;
let settings = loadSettings();
const classifier = new PlayingClassifier(settings);
let decision = null, history = [], commandLog = [], noiseProbe = null, fullProbe = null;
let lastRecording = null, take = null, takeUrl = null;
const robot = initRobot();
let chord = null; // 06 コードで動かす (initChord below)
let session = null, feature = null, receivedAt = 0;
let monitoring = false;
let recorder = null, recordingUrl = null, recordingTimer = null, recordingId = 0;
function finishRecording() {
  clearTimeout(recordingTimer);
  $('recordStop').disabled = true;
  $('tabRec').dataset.live = 'false';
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
  $('tabRec').dataset.live = 'true'; // the tab's dot pulses, also while the other tab is open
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
  const old = session; session = null; feature = null; noiseProbe = null; fullProbe = null; $('measureFull').disabled = false;
  classifier.reset(); decision = null; history = [];
  robot.fromGuitar('STOP'); // only acts when the guitar link is on
  chord?.reset();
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
  judgeChannel.postMessage({type: 'stop'});
}
// demo: {make(sampleRate) -> Float32Array, label, monitor} for another demo than the 01 one (06's demos), or null;
// monitor: turn the speaker output on, so the demo is heard.
async function startAudio(mode, demo = null) {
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
      const samples = demo ? demo.make(s.context.sampleRate) : makeGestureDemo(s.context.sampleRate);
      const buffer = s.context.createBuffer(1, samples.length, s.context.sampleRate);
      buffer.copyToChannel(samples, 0);
      s.source = s.context.createBufferSource(); s.source.buffer = buffer; s.source.loop = true;
      s.device = demo?.label ?? '合成デモ音源（落ち着いた1 → 激しい → カッティング → 落ち着いた2）';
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
    if (demo?.monitor) { monitoring = true; updateMonitor(); }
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
// The input level and the strength the judgement uses (01). (02 演奏の特徴 was removed on 2026-12-22.)
function renderFeatures() {
  const f = feature;
  $('level').textContent = f && f.db > -120 ? f.db.toFixed(1) : '−∞';
  $('bar').style.width = `${f ? clamp((f.db + 90) / 90 * 100, 0, 100) : 0}%`;
  $('bar').style.background = f?.clipped ? THEME.danger : THEME.signal;
  document.querySelector('.meter').setAttribute('aria-valuenow', String(f ? clamp(f.db, -90, 0) : -90));
  // The strength the judgement uses (loudness over ~0.2 s, 100 at 強く弾いた音), not the level of this frame.
  $('intensity').innerHTML = `${Math.round(f && decision ? decision.metrics.intensity * 100 : 0)}<small> / 100</small>`;
  $('distortion').textContent = !settings.detectDistortion ? '歪み対応: OFF' : !f ? '歪み: —' : f.distorted ? `歪み: ON（音量の重み ${settings.distortedLevelWeight}）` : `歪み: OFF（音量の重み ${settings.levelWeight}）`;
  if (session?.ready && !fullProbe) message('status', !isFresh() ? '新しい音声を待っています。' : f?.clipped ? '入力が上限付近です。G3の出力を下げてください。' : f.db <= settings.gateDb ? '入力待ち · 音を鳴らしてください' : decision?.state === SILENCE.id && f.db <= settings.startDb ? `音量が小さいため送信しません（${settings.startDb} dBFSを超えると開始）` : '信号を解析中');
}

setInterval(() => { renderFeatures(); renderCommand(); }, 50); stopAudio();

// ---------- 03 コマンド判定（ライブ） ----------
function loadSettings() {
  try {
    let saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (!saved && (saved = JSON.parse(localStorage.getItem(V3_STORAGE_KEY) || 'null')))
      saved = {...saved, assignments: renameAssignments(saved.assignments), bodyAssignments: renameAssignments(saved.bodyAssignments)};
    else if (!saved && (saved = JSON.parse(localStorage.getItem(V2_STORAGE_KEY) || 'null')))
      saved = {...saved, assignments: renewAssignments(saved.assignments, DEFAULT_GESTURE_CONFIG.assignments),
        bodyAssignments: renewAssignments(saved.bodyAssignments, DEFAULT_GESTURE_CONFIG.bodyAssignments)};
    const merged = {...DEFAULT_GESTURE_CONFIG, ...saved, assignments: {...DEFAULT_GESTURE_CONFIG.assignments, ...saved?.assignments},
      bodyAssignments: {...DEFAULT_GESTURE_CONFIG.bodyAssignments, ...saved?.bodyAssignments}};
    // Settings saved before startDb existed: keep it inside gateDb..fullDb.
    if (saved && saved.startDb === undefined) merged.startDb = clamp(DEFAULT_GESTURE_CONFIG.startDb, merged.gateDb, merged.fullDb);
    // Saved before styles could be switched off: judge them all. Unknown ids are dropped, and at least one stays on.
    const enabled = GESTURES.map(g => g.id).filter(id => !Array.isArray(saved?.enabled) || saved.enabled.includes(id));
    merged.enabled = enabled.length ? enabled : [...DEFAULT_GESTURE_CONFIG.enabled];
    // Saved while bridge mute was a style (until 2026-12-17): drop its setting and commands.
    delete merged.muteDecayDb; delete merged.assignments.mute; delete merged.bodyAssignments.mute;
    // Saved while bend, slide down, long tone and vibrato were styles (until 2026-12-18): drop their settings and commands.
    for (const key of DROPPED_SETTINGS) delete merged[key];
    for (const id of DROPPED_GESTURES) { delete merged.assignments[id]; delete merged.bodyAssignments[id]; }
    // Saved before 盛り上がり came from the tempo with a line per style (2026-12-18): one 0-1 line (bodyLevel) for
    // all styles, and a style split that mixed volume and speed. The split now uses the volume alone, so its old
    // weight and threshold no longer mean the same: they go back to the defaults.
    if (saved && saved.intenseBodyRate === undefined) {
      delete merged.bodyLevel;
      for (const key of ['levelWeight', 'intenseThreshold', 'quietThreshold']) merged[key] = DEFAULT_GESTURE_CONFIG[key];
    }
    // The cutting line's earlier defaults (4 per second for a few hours on 2026-12-18, then 7 until 2026-12-21, which
    // real cutting hardly reached) move to the current one (4).
    if (saved?.cuttingBodyRate === 4 || saved?.cuttingBodyRate === 7) merged.cuttingBodyRate = DEFAULT_GESTURE_CONFIG.cuttingBodyRate;
    if (saved && validateGestureConfig(merged)) return merged;
  } catch {}
  return defaultSettings();
}
function defaultSettings() { return {...DEFAULT_GESTURE_CONFIG, assignments: {...DEFAULT_GESTURE_CONFIG.assignments}, bodyAssignments: {...DEFAULT_GESTURE_CONFIG.bodyAssignments}, enabled: [...DEFAULT_GESTURE_CONFIG.enabled]}; }
function applySettings(next, note) {
  if (!validateGestureConfig(next)) { message('tuningStatus', '値が範囲外です。無音判定 ≦ 送信開始 ≦ 強く弾いた音 とし、強く弾いた音は無音判定より6 dB以上大きくしてください。'); return false; }
  settings = next; classifier.config = settings;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch {}
  session?.worklet?.port.postMessage(workletSettings());
  robot.setStyles(GESTURES, settings.assignments, settings.bodyAssignments);
  if (take) { $('takeBadge').textContent = '設定変更あり・再解析で反映'; $('takeBadge').classList.remove('active'); }
  if (note) message('tuningStatus', note);
  return true;
}
function workletSettings() { return {channel: $('channel').value, gateDb: settings.gateDb, attackDb: ATTACK_DB, detectDistortion: settings.detectDistortion}; }
const TUNING = ['gateDb', 'startDb', 'fullDb', 'intenseThreshold', 'quietThreshold', 'levelWeight', 'distortedLevelWeight', 'cuttingThreshold', 'cuttingDecayDb', 'cuttingRhythmWeight', 'switchHold', 'silenceHold', ...BODY_RATE_KEYS];
function fillTuning() {
  for (const id of TUNING) { $(id).value = settings[id]; $(id).removeAttribute('aria-invalid'); }
  for (const g of GESTURES) { $(`assign-${g.id}`).value = settings.assignments[g.id]; $(`assign-body-${g.id}`).value = settings.bodyAssignments[g.id]; }
  $('detectDistortion').checked = settings.detectDistortion;
  fillFullKnob();
  renderJudged();
}
// 判定する奏法: a switch per style (like 06's コードの種類); at least one stays on. Off rows of the table are dimmed.
function renderJudged() {
  const on = settings.enabled;
  // A grouped style (05 motion groups on) shows ? : its motion is picked at random.
  const grouped = robot.groups().on;
  $('judgeStyles').innerHTML = GESTURES.map(g => `<label class="accept-chip" style="--chip:${g.color}"><input type="checkbox" value="${g.id}"
    ${on.includes(g.id) ? 'checked' : ''} ${on.length === 1 && on.includes(g.id) ? 'disabled' : ''}><b>${grouped && groupOf(g.id) ? '?' : settings.assignments[g.id]}</b>${g.name}</label>`).join('');
  for (const g of GESTURES) $(`assign-${g.id}`).closest('tr').classList.toggle('off', !on.includes(g.id));
  $('judgeStylesNote').textContent = on.length === GESTURES.length ? 'すべての奏法を判定しています。' : 'オフの奏法は判定しません。オンの奏法のどれにも当てはまらない音は STOP です。';
}
$('judgeStyles').onchange = e => {
  const style = GESTURES.find(g => g.id === e.target.value), enabled = GESTURES.map(g => g.id).filter(id => id === style.id ? e.target.checked : settings.enabled.includes(id));
  if (enabled.length && applySettings({...settings, enabled}, `${style.name}を${e.target.checked ? '判定する' : '判定しない'}ようにしました。`)) renderJudged();
};
$('detectDistortion').onchange = e => applySettings({...settings, detectDistortion: e.target.checked}, e.target.checked ? '歪みの自動判定をONにしました。' : '歪みの自動判定をOFFにしました。');
for (const id of TUNING) $(id).onchange = () => {
  const ok = applySettings({...settings, [id]: Number($(id).value)}, '設定を保存しました。');
  $(id).setAttribute('aria-invalid', String(!ok));
  fillFullKnob();
};
// Thresholds dragged on the judgement map tab (judge-map-view.js): applied and saved like the inputs above.
const MAP_TUNING = {intenseThreshold: '激しい／落ち着いたの境目', quietThreshold: '落ち着いた演奏1／2の境目', cuttingThreshold: 'カッティングのしきい値', fullDb: '強く弾いた音'};
judgeChannel.onmessage = ({data}) => {
  if (data?.type !== 'settings') return;
  const patch = Object.fromEntries(Object.entries(data.patch ?? {}).filter(([key, value]) => key in MAP_TUNING && Number.isFinite(value)));
  const names = Object.keys(patch).map(key => `${MAP_TUNING[key]}を ${patch[key]}`);
  if (names.length && applySettings({...settings, ...patch}, `判定マップで${names.join('、')}にしました。`)) fillTuning();
};
// The 判定する奏法 switches are kept: they choose what to judge, not how.
$('resetTuning').onclick = () => { applySettings({...defaultSettings(), enabled: [...settings.enabled]}, '初期値に戻しました（判定する奏法のオン・オフはそのまま）。'); fillTuning(); };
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
// 強く弾いた音 by hand (01's つまみ, also on the judgement map): kept at or above 送信開始 and 無音判定 + 6 dB.
const dbText = db => `${db < 0 ? '−' : ''}${Math.abs(db)} dBFS`;
function fillFullKnob() { $('fullKnob').value = String(settings.fullDb); $('fullKnobValue').textContent = dbText(settings.fullDb); }
function setFullDb(db, note) {
  const fullDb = Math.min(0, Math.max(Math.round(db), settings.gateDb + 6, settings.startDb));
  if (fullDb !== settings.fullDb && applySettings({...settings, fullDb}, note)) $('fullDb').value = fullDb;
  fillFullKnob();
}
$('fullKnob').oninput = e => setFullDb(Number(e.target.value), null);
$('fullKnob').onchange = () => message('tuningStatus', `強く弾いた音を ${settings.fullDb} dBFS にしました（つまみ）。`);
// 強く弾いた音 from the player's own hardest playing (gestures.js fullDbFromPlaying): 5 s, of which the playing
// between the first and the last stroke counts, so there is time to start after pressing the button.
const FULL_PROBE_MS = 5000;
$('measureFull').onclick = () => {
  if (!session?.ready) { message('tuningStatus', '先にG3入力を開始してください。'); return; }
  fullProbe = {until: performance.now() + FULL_PROBE_MS, frames: []};
  $('measureFull').disabled = true;
  const text = '測定中…5秒間、いちばん激しく弾くときの強さで弾き続けてください（弾き始める前と弾き終えたあとの無音は数えません）。';
  message('tuningStatus', text); message('status', text);
};
function finishFullProbe() {
  const result = fullDbFromPlaying(fullProbe.frames, settings); fullProbe = null;
  $('measureFull').disabled = false;
  if (!result) { message('tuningStatus', '弾いている音が1.5秒分ありませんでした。ボタンを押してから5秒間、思い切り弾き続けてください。'); return; }
  if (result.tooQuiet) { message('tuningStatus', `音が小さすぎます（${result.loudDb.toFixed(1)} dBFS。無音判定 ${settings.gateDb} dBFS との差が ${FULL_MIN_RANGE} dB 未満）。G3の出力を上げてからもう一度測ってください。`); return; }
  const before = settings.fullDb, startDb = Math.min(settings.startDb, result.fullDb);
  if (applySettings({...settings, fullDb: result.fullDb, startDb}, `思い切り弾いた音の大きさ ${result.loudDb.toFixed(1)} dBFS → 強く弾いた音を ${result.fullDb} dBFS にしました（それまで ${before}）。この強さで弾くと演奏の強さ約100％です。`)) fillTuning();
}

// The commands, grouped by set (Hype / HypeUp / Chill ...). Short group labels: a select is as wide as its longest one.
const commandOptions = COMMAND_SETS.map(set => `<optgroup label="${set.prefix}">${COMMAND_LETTERS.filter(id => commandSet(id) === set).map(id => `<option>${id}</option>`).join('')}</optgroup>`).join('');
$('gestureRows').replaceChildren(...GESTURES.map(g => {
  const row = document.createElement('tr');
  row.innerHTML = `<th scope="row"><i style="background:${g.color}"></i>${g.name}<small>${g.hint}</small></th>
    <td><select id="assign-${g.id}" aria-label="${g.name}に割り当てるコマンド">${commandOptions}</select></td>
    <td><select id="assign-body-${g.id}" aria-label="${g.name}（盛り上がり・ボディ揺らし）に割り当てるコマンド">${commandOptions}</select></td>`;
  const [normal, body] = row.querySelectorAll('select');
  normal.onchange = e => { if (applySettings({...settings, assignments: {...settings.assignments, [g.id]: e.target.value}}, `${g.name} → コマンド ${e.target.value}`)) renderJudged(); };
  body.onchange = e => applySettings({...settings, bodyAssignments: {...settings.bodyAssignments, [g.id]: e.target.value}}, `${g.name}（盛り上がり）→ コマンド ${e.target.value}`);
  return row;
}));
$('legend').innerHTML = [...GESTURES, SILENCE].map(g => `<span><i style="background:${g.color}"></i>${g.name}</span>`).join('')
  + '<span><i class="line-db"></i>音量</span><span><i class="line-intense"></i>激しさのスコア</span><span><i class="line-cutting"></i>カッティングのスコア（点線＝しきい値）</span>';
fillTuning();
// 05 演奏 icons: the same assignments as the selects above, so both stay in step.
robot.setStyles(GESTURES, settings.assignments, settings.bodyAssignments, (style, body, command) => {
  const key = body ? 'bodyAssignments' : 'assignments', name = GESTURES.find(g => g.id === style).name;
  if (applySettings({...settings, [key]: {...settings[key], [style]: command}}, `${name}${body ? '（盛り上がり）' : ''} → コマンド ${command}`)) fillTuning();
});
// 03 table: with 05's motion groups on, the grouped styles' commands here are not sent (they are used again when
// grouping is off); their rows are dimmed and a note lists what each group picks from.
function renderGroupNote(groups) {
  renderJudged();
  for (const g of GESTURES) $(`assign-${g.id}`).closest('tr').classList.toggle('grouped', groups.on && !!groupOf(g.id));
  $('groupNote').hidden = !groups.on;
  // A pool by command set and count (Hype 9個), not every name: they would fill the panel.
  const count = pool => COMMAND_SETS.map(s => [s.prefix, pool.filter(id => commandSet(id) === s).length])
    .filter(([, n]) => n).map(([prefix, n]) => `${prefix} ${n}個`).join('・');
  $('groupNote').textContent = groups.on ? `05 で「3つに分けてランダムに動かす」がオンです。${MOTION_GROUPS.map(group => {
    const {normal, body} = groups.pools[group.id];
    return `${group.name}${group.styles.length > 1 ? '（1・2）' : ''}は ${count(normal) || '（なし：この表のコマンド）'}${body.length ? `／盛り上がり ${count(body)}` : ''}`;
  }).join('、')} の動きからランダムに送ります（どの動きかは 05 で見られます）。この表の${MOTION_GROUPS.map(g => g.name).join('・')}のコマンドは、オフにしたときに使います。` : '';
}
renderGroupNote(robot.groups());
robot.onGroups(renderGroupNote);
chord = initChord({robot, playDemo: demo => startAudio('demo', demo), stopDemo: () => stopAudio()});
robot.onPrograms(() => chord.refresh());

function onFeature(data) {
  feature = data; receivedAt = performance.now();
  decision = classifier.step(data);
  // With 05's motion groups on, a grouped style sends a motion picked at random from its group (kept while the group
  // goes on). Everything after this (03 display, history, the judgement map, the robot) shows and sends that motion;
  // assigned is the style's own command.
  decision.assigned = decision.command;
  decision.command = robot.motionFor(decision.state, decision.body, decision.command);
  chord.feed(data, decision.state === SILENCE.id, session?.mode);
  history.push({time: data.time, state: decision.state, command: decision.command, db: data.db, intense: decision.scores.intense, cutting: decision.scores.cutting, onset: data.onset});
  while (history.length && history[0].time < data.time - LIVE_SECONDS - 1) history.shift();
  if (decision.changed) {
    commandLog.unshift({time: data.time, state: decision.state, body: decision.body, command: decision.command});
    commandLog.length = Math.min(commandLog.length, 8);
    $('commandLog').replaceChildren(...commandLog.map(e => {
      const li = document.createElement('li');
      li.innerHTML = `<b style="color:${STYLE[e.state].color}">${e.command}</b> ${STYLE[e.state].name}${e.body ? '＋揺らし' : ''}<small>${e.time.toFixed(2)} 秒</small>`;
      return li;
    }));
  }
  sendToJudgeMap(data);
  if (noiseProbe) { noiseProbe.levels.push(data.db); if (performance.now() >= noiseProbe.until) finishNoiseProbe(); }
  if (fullProbe) { fullProbe.frames.push({time: data.time, db: data.db}); if (performance.now() >= fullProbe.until) finishFullProbe(); }
}
// The judgement map lives in its own tab (judge-map.html) so it can be captured on its own, e.g. in OBS.
// Frames go out from the analysis messages, which keep arriving while this tab is in the background.
let judgeSentAt = 0;
function sendToJudgeMap(f) {
  const now = performance.now();
  if (now - judgeSentAt < 30 || !session?.ready) return;
  judgeSentAt = now;
  // groupsOn: 05's motion groups pick the motion at random, so the map shows ランダム instead of the style's letters.
  judgeChannel.postMessage({type: 'frame', mode: session.mode, decision, db: f.db, reason: reasonText(decision), settings: {...settings, groupsOn: robot.groups().on}});
}

function reasonText(d) {
  if (d?.state === SILENCE.id && d.unmatched) return '判定する奏法のどれにも当てはまらないため停止中（「判定する奏法」でオンにした奏法だけを判定します）';
  if (!d || d.state === SILENCE.id) return '音を鳴らすと判定を始めます。';
  const m = d.metrics, pct = v => `${Math.round(v * 100)}%`;
  const text = {
    cutting: `短く音程のないアタック ${pct(m.percussiveRatio)} · ${m.onsetRate.toFixed(1)} 回/秒${m.rhythm === null ? '' : ` · リズムの揃い ${pct(m.rhythm)}（拍 ${m.pulsePeriod.toFixed(2)} 秒）`}`,
    intense: `強さ ${pct(m.intensity)} · ${m.onsetRate.toFixed(1)} 回/秒`,
    quiet: `強さ ${pct(m.intensity)} · ${m.onsetRate.toFixed(1)} 回/秒`,
    calm: `強さ ${pct(m.intensity)} · ${m.onsetRate.toFixed(1)} 回/秒`,
  }[d.state];
  const body = ` · テンポ ${m.tempoRate.toFixed(1)} 回/秒、境目 ${m.bodyRate} 回/秒${m.tempoRate >= m.bodyRate ? '以上' : '未満'}${d.body ? '（ボディ揺らし中）' : ''}`;
  const next = d.unmatched ? '（判定する奏法に当てはまらないため停止へ）' : d.candidate !== d.state && STYLE[d.candidate] ? `（${STYLE[d.candidate].name}へ切り替え中）` : '';
  return text + next + body;
}
function showCurrent(prefix, state, command, body = false) {
  const box = $(prefix === 'take' ? 'takeCurrent' : 'current');
  box.dataset.state = state; box.style.setProperty('--state', STYLE[state].color);
  const letter = $(prefix === 'take' ? 'takeLetter' : 'commandLetter');
  letter.textContent = command; letter.dataset.long = String(command.length > 4); // a command name (Hype_03) needs a smaller size
  $(prefix === 'take' ? 'takeName' : 'commandName').textContent = STYLE[state].name + (body ? '＋ボディ揺らし' : '');
}
function renderCommand() {
  const live = isFresh() ? decision : null;
  const state = live?.state ?? SILENCE.id;
  showCurrent('live', state, live?.command ?? SILENCE.command, !!live?.body);
  robot.showStyle(state, !!live?.body);
  $('commandReason').textContent = session?.ready ? reasonText(live) : '入力またはデモ演奏を開始してください。';
  const now = history.at(-1)?.time ?? 0;
  drawTimeline($('liveTimeline'), history, now - LIVE_SECONDS, now, {relative: true});
}

// Sending to the robot has its own clock: page timers (the 50 ms screen update above) slow down to
// once a second while the page is hidden, which would delay commands and trip the Arduino watchdog.
// silent: no sound (03's silence, or no frames): the robot shakes its head now and then (robot-ui.js idle).
function sendGuitarCommand() {
  if (!session?.ready) return;
  const fresh = isFresh();
  robot.fromGuitar(fresh ? decision?.command ?? 'STOP' : 'STOP', {silent: !fresh || !decision || decision.state === SILENCE.id});
}
every(50, sendGuitarCommand);

// ---------- shared timeline drawing ----------
const TIMELINE_LEFT = 74, TIMELINE_RIGHT_PAD = 10;
function drawTimeline(canvas, rows, from, to, {playhead = null, relative = false} = {}) {
  const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth || 900, h = canvas.clientHeight || 260;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const pen = canvas.getContext('2d'); pen.setTransform(dpr, 0, 0, dpr, 0, 0); pen.clearRect(0, 0, w, h);
  const left = TIMELINE_LEFT, right = w - TIMELINE_RIGHT_PAD, span = Math.max(to - from, 1e-3), x = t => left + (t - from) / span * (right - left);
  const band = [10, 48], level = [62, 146], score = [160, h - 24];
  pen.font = font(11); pen.textBaseline = 'middle'; pen.fillStyle = THEME.muted;
  pen.fillText('コマンド', 8, (band[0] + band[1]) / 2); pen.fillText('音量', 8, (level[0] + level[1]) / 2); pen.fillText('スコア', 8, (score[0] + score[1]) / 2);
  pen.strokeStyle = THEME.line; pen.lineWidth = 1;
  for (const [top, bottom] of [band, level, score]) pen.strokeRect(left + .5, top + .5, right - left, bottom - top);
  const step = span > 120 ? 30 : span > 40 ? 10 : span > 12 ? 2 : 1;
  pen.textAlign = 'center'; pen.font = font(10, 400, THEME.mono);
  for (let t = Math.ceil(from / step) * step; t <= to + 1e-9; t += step) {
    const px = x(t); pen.strokeStyle = THEME.line; pen.beginPath(); pen.moveTo(px, band[0]); pen.lineTo(px, score[1]); pen.stroke();
    pen.fillStyle = THEME.faint; pen.fillText(relative ? `${Math.round(t - to)}s` : `${Math.round(t)}s`, px, h - 10);
  }
  pen.textAlign = 'left'; pen.font = font(11);
  const visible = rows.filter((r, i) => r.time >= from - 1 && (rows[i - 1]?.time ?? -Infinity) <= to);
  for (let i = 0; i < visible.length;) { // command band, merged into segments
    let j = i; while (j + 1 < visible.length && visible[j + 1].state === visible[i].state && visible[j + 1].command === visible[i].command) j++;
    const x0 = Math.max(left, x(visible[i].time)), x1 = Math.min(right, x(visible[j + 1]?.time ?? Math.min(to, visible[j].time + .03)));
    if (x1 > x0) {
      pen.fillStyle = STYLE[visible[i].state].color; pen.fillRect(x0, band[0] + 1, x1 - x0, band[1] - band[0] - 1);
      const label = visible[i].state === SILENCE.id ? '' : visible[i].command;
      if (label && x1 - x0 > 16) { pen.fillStyle = '#fff'; pen.font = font(13, 800); pen.fillText(label, x0 + 6, (band[0] + band[1]) / 2); pen.font = font(11); }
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
  line(level, r => r.db, THEME.signal, -70, 0);
  pen.strokeStyle = THEME.ink; pen.lineWidth = 1;
  for (const r of visible) if (r.onset && r.time >= from && r.time <= to) { const px = x(r.time); pen.beginPath(); pen.moveTo(px, level[0]); pen.lineTo(px, level[0] + 8); pen.stroke(); }
  // Score lane: the two scores that decide the style (0..1), each with its threshold dashed.
  for (const [id, threshold, dx] of [['intense', settings.intenseThreshold, 4], ['cutting', settings.cuttingThreshold, 44]]) {
    const y = score[1] - threshold * (score[1] - score[0]), color = STYLE[id].color;
    pen.setLineDash([4, 4]); pen.strokeStyle = color + '88'; pen.beginPath(); pen.moveTo(left, y); pen.lineTo(right, y); pen.stroke(); pen.setLineDash([]);
    pen.fillStyle = color; pen.fillText(threshold.toFixed(2), left + dx, y - 7);
    line(score, r => r[id] ?? null, color, 0, 1);
  }
  if (playhead !== null && playhead >= from && playhead <= to) {
    pen.strokeStyle = THEME.ink; pen.lineWidth = 2; pen.beginPath(); pen.moveTo(x(playhead), band[0] - 4); pen.lineTo(x(playhead), score[1]); pen.stroke();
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
    take = {name, result, rows: result.rows.map(r => ({time: r.time, state: r.state, body: r.body, command: r.command, db: r.db, intense: r.scores.intense, cutting: r.scores.cutting, onset: r.onset}))};
    $('takeResult').hidden = false;
    $('takeAudio').src = url; $('takeAudio').volume = Number($('volume').value) / 100;
    const {seconds, bodySeconds, switches, onsets} = result.summary;
    $('takeSummary').replaceChildren(...[...GESTURES, SILENCE].map(g => {
      const tr = document.createElement('tr');
      // The command, then the built-up one when it differs (names are long: one per line).
      const [own, built] = g.id === SILENCE.id ? [SILENCE.command, SILENCE.command] : [result.config.assignments[g.id], result.config.bodyAssignments[g.id]];
      const letters = own === built ? own : `${own}<br><small>盛り上がり ${built}</small>`;
      const body = g.id !== SILENCE.id && bodySeconds[g.id] > 0 ? `<small>うち揺らし ${bodySeconds[g.id].toFixed(1)} 秒</small>` : '';
      tr.innerHTML = `<td><b style="color:${g.color}">${letters}</b></td><td>${g.name}${body}</td><td>${seconds[g.id].toFixed(1)}</td><td>${Math.round(seconds[g.id] / result.duration * 100)}%</td>`;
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
  showCurrent('take', row?.state ?? SILENCE.id, row?.command ?? SILENCE.command, !!row?.body);
  $('takeTime').textContent = `${time.toFixed(2)} 秒 / ${take.result.duration.toFixed(1)} 秒`;
  drawTimeline($('takeTimeline'), take.rows, 0, take.result.duration, {playhead: time});
}
(function loop() { if (take && !$('takeAudio').paused) renderTake(); requestAnimationFrame(loop); })();
$('takeAudio').onseeked = $('takeAudio').onpause = renderTake;
$('takeAudio').onplay = () => { monitoring = false; updateMonitor(); };
$('takeTimeline').onclick = event => {
  if (!take) return;
  // The click in the canvas's own drawing units (clientWidth), which differ from the screen's under the page zoom (.compact).
  const rect = $('takeTimeline').getBoundingClientRect(), w = $('takeTimeline').clientWidth || rect.width;
  const at = (event.clientX - rect.left) * w / rect.width;
  const ratio = clamp((at - TIMELINE_LEFT) / (w - TIMELINE_RIGHT_PAD - TIMELINE_LEFT), 0, 1);
  $('takeAudio').currentTime = ratio * take.result.duration;
  $('takeAudio').play().catch(() => {});
};
window.addEventListener('resize', () => renderTake());

// 録音 / 演奏を通して確認: two tabs of one card (04). The tab open is kept between visits.
const TAKE_TAB_KEY = 'z7-take-tab';
const takeTabs = [...$('takeTabs').querySelectorAll('[role=tab]')];
function openTakeTab(tab, focus = false) {
  for (const t of takeTabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on)); t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')).hidden = !on;
  }
  if (focus) tab.focus();
  try { localStorage.setItem(TAKE_TAB_KEY, tab.dataset.tab); } catch {}
  renderTake(); // the timeline had no size while hidden
}
for (const t of takeTabs) {
  t.addEventListener('click', () => openTakeTab(t));
  t.addEventListener('keydown', e => {
    const i = takeTabs.indexOf(t), next = {ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: takeTabs.length - 1}[e.key];
    if (next === undefined) return;
    e.preventDefault();
    openTakeTab(takeTabs[(next + takeTabs.length) % takeTabs.length], true);
  });
}
openTakeTab(takeTabs.find(t => t.dataset.tab === (() => { try { return localStorage.getItem(TAKE_TAB_KEY); } catch { return null; } })()) ?? takeTabs[0]);

// ---------- the two modes: 通常演奏 (03 judges the playing style) and コード入力 (06 judges the chord) ----------
// The mode on screen is the mode that moves the robot: コード入力 is robot-ui.js's play mode 'chord', switched here,
// from the 「コードで遊ぶ」 tab or by a practice game (each switch lands in onPlayMode). Each page load starts in 通常演奏,
// as chord mode did before (it sends to a connected robot without the 03 link).
const modeButtons = [...document.querySelectorAll('button[data-mode]')];
const nav = $('modeSwitch'), glide = nav.querySelector('.glide'), navButtons = [...nav.querySelectorAll('button')];
let navHover = null, glideAt = null, glideTimer = 0;
const MODE_NOTE = {
  play: '通常演奏モード：奏法を判定し、「この判定を Arduino へ送る」がオンならその動きを送ります。',
  chord: 'コード演奏モード：コードを判定し、接続中のラジコンへコードごとの動きを送ります（奏法の判定は送りません）。'
};
// On a switch the page eases into the mode's colour (style.css --theme), the mode's card slides in from the side
// its button is on, and a note under the bar says which mode is on now.
const MODE_NAME = {play: '通常演奏モード', chord: 'コード演奏モード'};
const MODE_THEME = {play: '#e9f3ec', chord: '#e6eefb'};
let shownMode = null, toastTimer = 0, enterTimer = 0;
function showMode(mode) {
  const switched = shownMode && shownMode !== mode;
  shownMode = mode;
  document.body.dataset.mode = mode;
  for (const b of modeButtons) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
  $('panelPlay').hidden = mode !== 'play';
  $('panelChord').hidden = mode !== 'chord';
  $('modeNote').textContent = MODE_NOTE[mode];
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', MODE_THEME[mode]);
  if (switched) {
    const panel = $(mode === 'chord' ? 'panelChord' : 'panelPlay');
    panel.style.setProperty('--from', mode === 'chord' ? 1 : -1);
    for (const p of document.querySelectorAll('.mode-panel')) p.classList.remove('entering');
    void panel.offsetWidth; panel.classList.add('entering');
    clearTimeout(enterTimer);
    enterTimer = setTimeout(() => panel.classList.remove('entering'), 600); // not animationend: the cards' own animations bubble up
    const toast = $('modeToast');
    toast.textContent = `${MODE_NAME[mode]}に切り替えました`;
    void toast.offsetWidth; toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2200);
  }
  placeGlide();
  // Charts drawn while hidden have no size: draw them again now they show.
  renderTake();
}
for (const b of modeButtons) b.addEventListener('click', () => robot.setPlayMode('chord', b.dataset.mode === 'chord'));
robot.onPlayMode(mode => showMode(mode === 'chord' ? 'chord' : 'play'));
// The glide: a drop of glass that rests on the mode on, follows the pointer and stretches while it moves.
function placeGlide() {
  const a = navHover || navButtons.find(b => b.getAttribute('aria-pressed') === 'true') || navButtons[0];
  for (const b of navButtons) b.classList.toggle('on', b === a);
  glide.style.width = `${a.offsetWidth}px`;
  glide.style.setProperty('--x', `${a.offsetLeft}px`);
  if (glideAt && glideAt !== a && nav.classList.contains('ready')) {
    nav.classList.add('moving');
    clearTimeout(glideTimer);
    glideTimer = setTimeout(() => nav.classList.remove('moving'), 260);
  }
  glideAt = a;
}
for (const b of navButtons) {
  b.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') { navHover = b; placeGlide(); } });
  b.addEventListener('focus', () => { navHover = b; placeGlide(); });
  b.addEventListener('blur', () => { navHover = null; placeGlide(); });
  // The bar's buttons also take the page to the mode's sections (they are below 01), even when that mode is on already.
  // Listened after the switch above, so the panel shows by then.
  b.addEventListener('click', () => { navHover = null; scrollToMode(b.dataset.mode); });
}
function scrollToMode(mode) {
  const panel = $(mode === 'chord' ? 'panelChord' : 'panelPlay');
  if (panel.hidden) return; // the switch was refused
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  panel.scrollIntoView({behavior: smooth ? 'smooth' : 'auto', block: 'start'});
}
nav.addEventListener('pointerleave', () => { navHover = null; placeGlide(); });
window.addEventListener('resize', placeGlide);
document.fonts?.ready.then(placeGlide);
showMode('play');
requestAnimationFrame(() => requestAnimationFrame(() => nav.classList.add('ready')));

// ⚙ in the bar: to the settings (演奏とコマンドの動作, the card with the gear), opened if folded, lit up briefly.
$('settingsButton').addEventListener('click', () => {
  const card = $('robot');
  if (card.classList.contains('folded')) card.querySelector('.fold').click();
  const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  card.scrollIntoView({behavior: smooth ? 'smooth' : 'auto', block: 'start'});
  card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash');
  setTimeout(() => card.classList.remove('flash'), 1500);
});

// The other cards (.module.fit) are as tall as 01, measured open even while 01 is folded.
const inputCard = $('input');
function fitCards() {
  const wasFolded = inputCard.classList.contains('folded');
  if (wasFolded) inputCard.classList.remove('folded');
  document.documentElement.style.setProperty('--card-h', `${inputCard.offsetHeight}px`);
  if (wasFolded) inputCard.classList.add('folded');
}
new ResizeObserver(fitCards).observe(inputCard);
window.addEventListener('resize', fitCards);

// Cards with a fold button can be collapsed to their heading; the choice is kept between visits.
const FOLD_KEY = 'z7-folded';
const folded = new Set((() => { try { return JSON.parse(localStorage.getItem(FOLD_KEY)) || []; } catch { return []; } })());
for (const button of document.querySelectorAll('.fold')) {
  const card = button.closest('.module'), title = card.querySelector('h2').textContent;
  const setFolded = on => {
    card.classList.toggle('folded', on);
    button.setAttribute('aria-expanded', String(!on));
    button.setAttribute('aria-label', `${title}を${on ? '表示' : '隠す'}`);
    button.title = on ? '表示する' : '隠す';
  };
  setFolded(folded.has(card.id));
  button.addEventListener('click', () => {
    const on = !card.classList.contains('folded');
    setFolded(on);
    on ? folded.add(card.id) : folded.delete(card.id);
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...folded])); } catch {}
  });
}

