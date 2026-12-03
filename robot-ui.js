// 05 コマンドの動作コード / 仮入力 / シミュレーター / Arduino (Web Serial)
import {COMMAND_IDS, DEFAULT_PROGRAMS, FIRMWARE, MODES, MotionPlayer, SERVO_NAMES, firmwareProblem, parseMotionCode, stepPose, toWire} from './motion.js';
import {every} from './clock.js';

const $ = id => document.getElementById(id);
const STORAGE_KEY = 'guitar-motion-lab/programs/v2';
// v1 = before the axle_ver2 modes. Its E-H are kept; A-D start from the new モード defaults.
const LEGACY_STORAGE_KEY = 'guitar-motion-lab/programs/v1', LEGACY_KEPT = ['E', 'F', 'G', 'H'];
const HEARTBEAT_MS = 300;

export function initRobot() {
  let programs = loadPrograms(), selected = 'A', labels = {};
  const player = new MotionPlayer();
  let pose = {x: 0, y: 0, heading: -Math.PI / 2}, trail = [], lastFrame = performance.now();
  let current = {command: 'STOP', source: '—'}, sequenceTimer = null, lastGuitar = null;
  // What the Arduino itself confirmed (from its replies), so the screen shows whether a line really arrived.
  function setAck(text, state = '') { $('arduinoAck').textContent = `Arduino：${text}`; $('arduinoAck').dataset.state = state; }
  // firmware: the sketch name from its READY line (null until then); decides which commands can run.
  const serial = {port: null, writer: null, reader: null, closed: null, heartbeat: null, ready: false, firmware: null};

  // ---------- programs ----------
  function loadPrograms() {
    const base = Object.fromEntries(COMMAND_IDS.map(id => [id, {...DEFAULT_PROGRAMS[id]}]));
    try {
      const current = localStorage.getItem(STORAGE_KEY), legacy = current === null;
      const saved = JSON.parse(current ?? localStorage.getItem(LEGACY_STORAGE_KEY) ?? '{}');
      for (const id of legacy ? LEGACY_KEPT : COMMAND_IDS) if (typeof saved[id]?.code === 'string') base[id] = {code: saved[id].code, loop: !!saved[id].loop};
    } catch {}
    return base;
  }
  const save = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(programs)); } catch {} };
  const compile = id => parseMotionCode(programs[id].code, {loop: programs[id].loop});
  const unsupported = id => firmwareProblem(compile(id), serial.firmware);

  function renderTabs() {
    $('cmdTabs').replaceChildren(...COMMAND_IDS.map(id => {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(id === selected));
      b.dataset.command = id;
      const errors = compile(id).errors.length, problem = !errors && unsupported(id);
      b.innerHTML = `<b>${id}</b><small>${labels[id] ?? '未割り当て'}</small>${errors ? '<em>エラー</em>' : problem ? '<em>非対応</em>' : ''}`;
      if (problem) b.title = problem;
      b.onclick = () => { selected = id; showEditor(); };
      return b;
    }));
    for (const b of $('commandPad').children) {
      const problem = b.dataset.command !== 'STOP' && unsupported(b.dataset.command);
      b.classList.toggle('unsupported', !!problem); b.title = problem || '';
    }
    renderLink();
  }
  function showEditor() {
    $('motionCode').value = programs[selected].code;
    $('motionLoop').checked = programs[selected].loop;
    $('motionCodeLabel').textContent = `コマンド ${selected} の動作コード`;
    $('motionRun').textContent = `コマンド ${selected} を実行`;
    validate();
    renderTabs();
  }
  function validate() {
    const program = compile(selected);
    $('motionCode').setAttribute('aria-invalid', String(!!program.errors.length));
    if (program.errors.length) {
      $('motionStatus').textContent = program.errors.map(e => e.line ? `${e.line}行目：${e.message}` : e.message).join(' / ');
      $('motionStatus').className = 'small error'; $('motionWire').textContent = '—'; $('motionRun').disabled = true;
      return;
    }
    try {
      const wire = toWire(selected, program);
      $('motionStatus').textContent = program.mode
        ? `OK · スケッチのモード ${program.mode}（${MODES[program.mode].name}）· 動きはArduino側の設定で決まります（シミュレーターは目安）`
        : `OK · 命令 ${program.ops.length} 個 · 1周 ${program.totalWait} ミリ秒 · ${program.loop ? 'くり返す' : '1回だけ'}`;
      $('motionStatus').className = 'small ok'; $('motionWire').textContent = wire; $('motionRun').disabled = false;
      const problem = firmwareProblem(program, serial.firmware);
      if (problem) { $('motionStatus').textContent = `⚠ ${problem}`; $('motionStatus').className = 'small error'; $('motionRun').disabled = true; }
    } catch (error) {
      $('motionStatus').textContent = error.message; $('motionStatus').className = 'small error'; $('motionWire').textContent = '—'; $('motionRun').disabled = true;
    }
  }
  $('motionCode').oninput = () => { programs[selected].code = $('motionCode').value; save(); validate(); renderTabs(); };
  $('motionLoop').onchange = () => { programs[selected].loop = $('motionLoop').checked; save(); validate(); };
  $('motionReset').onclick = () => { programs[selected] = {...DEFAULT_PROGRAMS[selected]}; save(); showEditor(); };
  $('motionRun').onclick = () => execute(selected, '仮入力');
  // Tab inserts spaces instead of leaving the editor.
  $('motionCode').onkeydown = e => {
    if (e.key !== 'Tab') return;
    e.preventDefault(); const t = e.target, at = t.selectionStart;
    t.setRangeText('  ', at, t.selectionEnd, 'end'); t.dispatchEvent(new Event('input'));
  };

  // ---------- running a command ----------
  function execute(command, source) {
    if (command === 'STOP') {
      player.stop(performance.now());
      current = {command: 'STOP', source};
      send('STOP');
    } else {
      const program = compile(command);
      const problem = firmwareProblem(program, serial.firmware);
      if (problem) { log(`× ${command}：${problem}`, 'error'); return false; }
      let wire;
      try { wire = toWire(command, program); } catch (error) { log(`× ${command}: ${error.message}`, 'error'); return false; }
      player.run(command, program, performance.now());
      current = {command, source};
      send(wire);
    }
    renderStatus();
    return true;
  }
  function renderStatus() {
    $('runCommand').textContent = current.command;
    $('runCommand').dataset.stop = String(current.command === 'STOP');
    $('runSource').textContent = `${current.command === 'STOP' ? '停止中' : labels[current.command] ?? 'コマンド'} · ${current.source}`;
    for (const b of $('commandPad').children) b.setAttribute('aria-pressed', String(b.dataset.command === current.command));
  }
  $('commandPad').replaceChildren(...[...COMMAND_IDS, 'STOP'].map(id => {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.command = id; b.textContent = id; b.className = id === 'STOP' ? 'danger-soft' : '';
    b.onclick = () => { cancelSequence(); execute(id, '仮入力'); };
    return b;
  }));

  // "A 2 B 1.5 STOP": command, then seconds (default 2). The last command keeps running.
  function parseSequence(text) {
    const tokens = text.trim().toUpperCase().split(/[\s,、]+/).filter(Boolean), steps = [];
    for (let i = 0; i < tokens.length; i++) {
      const command = tokens[i];
      if (![...COMMAND_IDS, 'STOP'].includes(command)) throw new Error(`「${command}」はコマンドではありません`);
      let seconds = 2;
      if (i + 1 < tokens.length && /^\d+(\.\d+)?$/.test(tokens[i + 1])) seconds = Number(tokens[++i]);
      if (seconds <= 0 || seconds > 60) throw new Error('秒数は0〜60秒です');
      steps.push({command, seconds});
    }
    if (!steps.length) throw new Error('コマンドを入力してください');
    return steps;
  }
  function cancelSequence() { clearTimeout(sequenceTimer); sequenceTimer = null; $('sequenceRun').textContent = '連続実行'; }
  $('sequenceRun').onclick = () => {
    if (sequenceTimer) { cancelSequence(); execute('STOP', '連続入力を中止'); return; }
    let steps;
    try { steps = parseSequence($('sequence').value); } catch (error) { $('sequenceStatus').textContent = error.message; return; }
    $('sequenceRun').textContent = '中止';
    const next = i => {
      if (i >= steps.length) { cancelSequence(); $('sequenceStatus').textContent = '連続入力が終わりました（最後のコマンドを継続中）。'; return; }
      $('sequenceStatus').textContent = `${i + 1} / ${steps.length}：${steps[i].command}（${steps[i].seconds} 秒）`;
      if (!execute(steps[i].command, '連続入力')) { cancelSequence(); return; }
      sequenceTimer = setTimeout(() => next(i + 1), steps[i].seconds * 1000);
    };
    next(0);
  };
  $('sequence').onkeydown = e => { if (e.key === 'Enter') $('sequenceRun').click(); };
  window.addEventListener('keydown', e => { if (e.key === 'Escape') { cancelSequence(); execute('STOP', 'Escキー'); } });

  // ---------- Arduino over Web Serial ----------
  function log(text, kind = '') {
    const line = document.createElement('div');
    line.textContent = `${new Date().toLocaleTimeString()}  ${text}`; if (kind) line.className = kind;
    $('serialLog').append(line);
    while ($('serialLog').children.length > 80) $('serialLog').firstChild.remove();
    $('serialLog').scrollTop = $('serialLog').scrollHeight;
  }
  function renderLink() {
    const on = $('guitarLink').checked, connected = !!serial.writer;
    // Assigned commands the connected sketch cannot run: the guitar link sends STOP for them.
    const blocked = Object.keys(labels).filter(id => unsupported(id)).sort();
    $('guitarLink03').checked = on;
    $('linkStatus').textContent = (!on ? '送信オフ（チェックで05のサーボへ送信）' : !connected ? '送信オン・Arduino未接続（シミュレーターのみ）' : `送信中 → ${lastGuitar ?? '待機'}（${$('arduinoAck').textContent}）`)
      + (blocked.length ? ` ／ ⚠ ${blocked.map(id => `${id}（${labels[id]}）`).join('・')}は ${serial.firmware} で動きません（代わりにSTOP）` : '');
    $('linkStatus').dataset.on = String(on && connected);
    $('linkStatus').dataset.warn = String(blocked.length > 0);
  }
  $('guitarLink03').onchange = () => { $('guitarLink').checked = $('guitarLink03').checked; $('guitarLink').onchange(); };
  $('guitarLink').onchange = () => {
    const on = $('guitarLink').checked;
    log(on ? 'ギター判定の自動送信：オン' : 'ギター判定の自動送信：オフ');
    // Turning the link off must not leave the last guitar command looping on the robot.
    if (!on && current.source === 'ギター判定' && current.command !== 'STOP') execute('STOP', '自動送信オフ');
    lastGuitar = null; renderLink();
  };
  function setSerialState(text, active) {
    $('serialBadge').textContent = text; $('serialBadge').classList.toggle('active', active);
    $('serialConnect').disabled = active || !('serial' in navigator); $('serialDisconnect').disabled = !serial.port;
    renderLink();
  }
  async function write(line) {
    if (!serial.writer) return;
    try { await serial.writer.write(line + '\n'); } catch (error) { log(`送信エラー：${error.message}`, 'error'); disconnect(); }
  }
  function send(line) {
    if (!serial.writer) { log(`(未接続・シミュレーターのみ) ${line}`); return; }
    write(line); log(`→ ${line}`, 'out');
    if (serial.ready) setAck(`${line === 'STOP' ? 'STOP' : line.split(' ')[1]} を送信・応答待ち`);
  }
  async function readLoop() {
    let buffer = '';
    try {
      while (serial.reader) {
        const {value, done} = await serial.reader.read();
        if (done) break;
        buffer += value;
        let index;
        while ((index = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, index).replace(/\r$/, ''); buffer = buffer.slice(index + 1);
          if (!line) continue;
          log(`← ${line}`, line.startsWith('ERR') || line.startsWith('WD') ? 'error' : 'in');
          const [word, kind, letter] = line.split(' ');
          if (word === 'OK' && kind === 'RUN') setAck(`${letter} を実行中（受信確認）`, 'ok');
          else if (word === 'OK' && kind === 'STOP') setAck('停止（受信確認）', 'ok');
          else if (word === 'WD') { setAck('1秒間通信が途切れたため自動停止', 'error'); current = {command: 'STOP', source: 'Arduinoの自動停止'}; lastGuitar = null; player.stop(performance.now()); renderStatus(); }
          else if (word === 'ERR') setAck(`エラー ${line.slice(4)}`, 'error');
          else if (word === 'READY' && serial.ready) { setAck('再起動しました（電源不足の可能性）', 'error'); current = {command: 'STOP', source: 'Arduino再起動'}; player.stop(performance.now()); renderStatus(); }
          renderLink();
          if (line.startsWith('READY') && !serial.ready) {
            serial.ready = true; serial.firmware = kind || null;
            setAck('待機中（STOP）', 'ok'); setSerialState(`${serial.firmware ?? 'ARDUINO'} 接続中`, true);
            $('serialStatus').textContent = `Arduinoの準備ができました（スケッチ：${serial.firmware ?? '不明'}）。コマンドを実行するとサーボが動きます。`;
            firmwareChanged();
          }
        }
      }
    } catch (error) { if (serial.port) log(`受信エラー：${error.message}`, 'error'); }
  }
  // Re-check every command against the sketch that answered READY (motion.js FIRMWARE).
  function firmwareChanged() {
    validate(); renderTabs();
    if (!serial.firmware) return;
    if (!FIRMWARE[serial.firmware]) { log(`スケッチ ${serial.firmware}：対応表にないため、コマンドが実行できるかは事前に確認しません`); return; }
    const blocked = COMMAND_IDS.filter(id => unsupported(id));
    log(blocked.length ? `スケッチ ${serial.firmware}：${blocked.join(', ')} はこのスケッチでは実行できません（05のタブに「非対応」と表示）` : `スケッチ ${serial.firmware}：A〜H をすべて実行できます`);
  }
  async function connect() {
    if (!('serial' in navigator)) return;
    try {
      const port = await navigator.serial.requestPort();
      await port.open({baudRate: 115200});
      const encoder = new TextEncoderStream(), decoder = new TextDecoderStream();
      serial.port = port; serial.ready = false;
      serial.closed = [encoder.readable.pipeTo(port.writable).catch(() => {}), port.readable.pipeTo(decoder.writable).catch(() => {})];
      serial.writer = encoder.writable.getWriter(); serial.reader = decoder.readable.getReader();
      setSerialState('起動待ち', true);
      $('serialStatus').textContent = '接続しました。Arduinoの再起動を待っています…';
      readLoop();
      // Uno/Nano reboot when the port opens; ask again in case the boot banner was missed.
      setTimeout(() => { if (serial.port && !serial.ready) write('HELLO'); }, 2000);
      setTimeout(() => { if (serial.port && !serial.ready) $('serialStatus').textContent = '応答がありません。servo_runner か axle_ver2 を書き込んだか、ボーレート115200か確認してください。'; }, 4000);
      serial.heartbeat = every(HEARTBEAT_MS, () => write('HB')); // keeps its rate while the page is hidden
    } catch (error) {
      if (error.name !== 'NotFoundError') $('serialStatus').textContent = `接続できませんでした：${error.message}`;
      await disconnect();
    }
  }
  async function disconnect() {
    const {port, writer, reader, closed, heartbeat} = serial;
    heartbeat?.();
    Object.assign(serial, {port: null, writer: null, reader: null, closed: null, heartbeat: null, ready: false, firmware: null});
    try { if (writer) { await writer.write('STOP\n'); } } catch {}
    try { await reader?.cancel(); } catch {}
    try { await writer?.close(); } catch {}
    await Promise.all(closed ?? []);
    try { await port?.close(); } catch {}
    setSerialState('未接続', false); setAck('未接続'); firmwareChanged();
    $('serialStatus').textContent = port ? '切断しました（切断前にSTOPを送信）。' : $('serialStatus').textContent;
  }
  $('serialConnect').onclick = connect;
  $('serialDisconnect').onclick = disconnect;
  if ('serial' in navigator) {
    navigator.serial.addEventListener('disconnect', e => { if (e.target === serial.port) { log('USBが外れました', 'error'); disconnect(); } });
    setSerialState('未接続', false);
    $('serialStatus').textContent = 'Arduinoに firmware/servo_runner を書き込み、USBで接続してください。未接続でもシミュレーターで動きを確認できます。';
  } else {
    setSerialState('非対応', false);
    $('serialStatus').textContent = 'このブラウザはWeb Serialに対応していません。ChromeまたはEdgeで開いてください（シミュレーターは使えます）。';
  }
  window.addEventListener('pagehide', () => { if (serial.writer) serial.writer.write('STOP\n').catch(() => {}); });

  // ---------- simulator ----------
  $('simReset').onclick = () => { pose = {x: 0, y: 0, heading: -Math.PI / 2}; trail = []; };
  $('servoReadout').innerHTML = SERVO_NAMES.map((name, i) => `<div><span>${i + 1} ${name}</span><b id="simAngle${i}">90°</b><b id="simWheel${i}">0</b></div>`).join('');
  function frame(now) {
    const dt = Math.min(.1, (now - lastFrame) / 1000); lastFrame = now;
    const state = player.update(now);
    pose = stepPose(pose, state.wheels, dt);
    const limit = 3.2; // wrap around the 6.4 m preview field
    if (Math.abs(pose.x) > limit || Math.abs(pose.y) > limit) { pose.x = ((pose.x + limit) % (2 * limit) + 2 * limit) % (2 * limit) - limit; pose.y = ((pose.y + limit) % (2 * limit) + 2 * limit) % (2 * limit) - limit; trail = []; }
    if (!trail.length || Math.hypot(trail.at(-1).x - pose.x, trail.at(-1).y - pose.y) > .02) { trail.push({x: pose.x, y: pose.y}); if (trail.length > 400) trail.shift(); }
    draw(state);
    state.angles.forEach((a, i) => { $(`simAngle${i}`).textContent = `${Math.round(a)}°`; $(`simWheel${i}`).textContent = `${state.wheels[i] > 0 ? '+' : ''}${state.wheels[i]}`; });
    requestAnimationFrame(frame);
  }
  function draw({angles, wheels}) {
    const canvas = $('robotSim'), dpr = window.devicePixelRatio || 1, w = canvas.clientWidth || 600, h = canvas.clientHeight || 360;
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const pen = canvas.getContext('2d'); pen.setTransform(dpr, 0, 0, dpr, 0, 0); pen.clearRect(0, 0, w, h);
    // field (left) with 0.5 m grid
    const field = Math.min(h - 20, w * .55), fx = 10, fy = (h - field) / 2, scale = field / 6.4;
    const toX = x => fx + field / 2 + x * scale, toY = y => fy + field / 2 + y * scale;
    pen.fillStyle = '#f6f9f7'; pen.fillRect(fx, fy, field, field);
    pen.strokeStyle = '#e4ece6'; pen.lineWidth = 1;
    for (let m = -3; m <= 3; m += .5) { pen.beginPath(); pen.moveTo(toX(m), fy); pen.lineTo(toX(m), fy + field); pen.moveTo(fx, toY(m)); pen.lineTo(fx + field, toY(m)); pen.stroke(); }
    pen.strokeStyle = '#9fc7bd'; pen.lineWidth = 2; pen.beginPath();
    trail.forEach((p, i) => i ? pen.lineTo(toX(p.x), toY(p.y)) : pen.moveTo(toX(p.x), toY(p.y))); pen.stroke();
    pen.save(); pen.translate(toX(pose.x), toY(pose.y)); pen.rotate(pose.heading + Math.PI / 2);
    pen.fillStyle = '#283c33'; pen.fillRect(-9, -13, 18, 26); pen.fillStyle = '#b5f578'; pen.beginPath(); pen.moveTo(0, -18); pen.lineTo(-5, -11); pen.lineTo(5, -11); pen.fill();
    pen.restore();
    pen.fillStyle = '#61746a'; pen.font = '11px system-ui, sans-serif'; pen.fillText('上から見た走行（推定・未校正）', fx + 6, fy + 14);
    // body close-up (right): legs show angle-servo angle, wheels show speed
    const cx = fx + field + (w - fx - field) / 2, cy = h / 2, bw = Math.min(90, (w - field) * .28), bh = bw * 1.5;
    pen.fillStyle = '#edf5f0'; pen.strokeStyle = '#283c33'; pen.lineWidth = 2;
    pen.fillRect(cx - bw / 2, cy - bh / 2, bw, bh); pen.strokeRect(cx - bw / 2, cy - bh / 2, bw, bh);
    pen.fillStyle = '#283c33'; pen.textAlign = 'center'; pen.fillText('前', cx, cy - bh / 2 - 10); pen.textAlign = 'left';
    const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
    corners.forEach(([sx, sy], i) => {
      const ax = cx + sx * (bw / 2 + 26), ay = cy + sy * (bh / 2 - 14);
      // angle servo: dial, 90° = straight down
      pen.strokeStyle = '#d2ded6'; pen.lineWidth = 1; pen.beginPath(); pen.arc(ax, ay, 20, 0, Math.PI * 2); pen.stroke();
      const rad = (angles[i] - 90) * Math.PI / 180 * (sx < 0 ? 1 : -1);
      pen.strokeStyle = '#8e5bd6'; pen.lineWidth = 4; pen.beginPath(); pen.moveTo(ax, ay); pen.lineTo(ax + Math.sin(rad) * 20, ay - Math.cos(rad) * 20); pen.stroke();
      // wheel: bar + arrow by speed
      const wx = ax + sx * 30, speed = wheels[i];
      pen.fillStyle = speed ? (speed > 0 ? '#428577' : '#d9534f') : '#9aa8a0';
      pen.fillRect(wx - 5, ay - 16, 10, 32);
      if (speed) { const len = Math.abs(speed) / 100 * 22, dir = speed > 0 ? -1 : 1; pen.beginPath(); pen.moveTo(wx, ay + dir * (18 + len)); pen.lineTo(wx - 5, ay + dir * (18 + len) - dir * 7); pen.lineTo(wx + 5, ay + dir * (18 + len) - dir * 7); pen.fill(); pen.fillRect(wx - 1.5, ay + dir * 16, 3, dir * len); }
      pen.fillStyle = '#61746a'; pen.textAlign = 'center'; pen.fillText(String(i + 1), ax, ay + 34); pen.textAlign = 'left';
    });
  }
  requestAnimationFrame(frame);

  showEditor(); renderStatus();
  return {
    setLabels(assignments, names) {
      labels = {};
      for (const [gesture, command] of Object.entries(assignments)) labels[command] = labels[command] ? `${labels[command]}・${names[gesture]}` : names[gesture];
      renderTabs(); renderStatus();
    },
    // Called with every live decision; sends only on change and only when linked.
    fromGuitar(command) {
      if (!$('guitarLink').checked) { lastGuitar = null; return; }
      if (command === lastGuitar) return;
      lastGuitar = command; cancelSequence();
      // A command that cannot run (an error in its code, or not supported by the connected sketch)
      // must not leave the previous motion running on the robot.
      if (!execute(command, 'ギター判定')) execute('STOP', `ギター判定 ${command} は実行できないため停止`);
      renderLink();
    },
    stop(source) { cancelSequence(); lastGuitar = null; renderLink(); if (current.command !== 'STOP') execute('STOP', source); }
  };
}
