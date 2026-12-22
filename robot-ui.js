// 05 演奏（奏法アイコン → コマンド）/ コマンド（動き）の動作コード / 仮入力 / 手動操作（WASD） / ランダム動作 / Arduino・ESP32 (Web Serial / Web Bluetooth)
import {COMMAND_IDS, COMMAND_SETS, DEFAULT_PROGRAMS, FIRMWARE, LETTERS, LETTER_PROGRAMS, MODES, REPLACED_DEFAULTS, REPLACED_GAME_PROGRAMS, canDrive, commandSet, driveLine, findCommand, firmwareProblem, idleRole, isEmptyProgram, loopMs, parseMotionCode, renamedCommand, setCommands, shortLabel, storesPrograms, toWire} from './motion.js';
import {motionDiagram} from './diagram.js';
import {every} from './clock.js';
import {DEFAULT_GROUP_POOLS, MOTION_GROUPS, MotionPicker, groupOf, normalizeMotionGroups, poolFor} from './motion-groups.js';

const $ = id => document.getElementById(id);
const STORAGE_KEY = 'guitar-motion-lab/programs/v6';
// v5 = the programs by letter A-Z (until 2026-12-21): code the player changed moves to the letter's name now (motion.js
// renamedCommand, the same motion); the rest takes the defaults. Older saves (v4 and before) are not read any more.
const V5_STORAGE_KEY = 'guitar-motion-lab/programs/v5';
const GROUPS_STORAGE_KEY = 'guitar-motion-lab/motion-groups/v3';
// v2 = pools of letters (until 2026-12-21): pools still as they were by default take the new defaults (with the motions
// added since); pools the player changed keep their motions under the new names. v1 is not read.
const V2_GROUPS_STORAGE_KEY = 'guitar-motion-lab/motion-groups/v2';
const V2_DEFAULT_POOLS = {intense: {normal: 'CFJORW', body: 'DGN'}, calm: {normal: 'BEIKPSTY', body: 'ALZ'}, cutting: {normal: 'HMUV', body: 'QX'}};
// Same motion, whatever the comments say.
const sameMotion = (a, b) => { const p = parseMotionCode(a), q = parseMotionCode(b); return !p.errors.length && p.mode === q.mode && p.tempo === q.tempo && p.body === q.body && JSON.stringify(p.ops) === JSON.stringify(q.ops); };
const HEARTBEAT_MS = 300;
// Play mode: 06 takes the robot over from the 03 judgements (see setPlayMode). (07's scale mode was removed on 2026-12-18.)
const PLAY_MODES = {
  chord: {name: 'コード入力モード', source: 'コード判定', section: '06', what: 'コード'}
};
// Nordic UART service, as advertised by firmware/axle_ver2 on an ESP32 (z7_link.h).
const NUS = {service: '6e400001-b5a3-f393-e0a9-e50e24dcca9e', rx: '6e400002-b5a3-f393-e0a9-e50e24dcca9e', tx: '6e400003-b5a3-f393-e0a9-e50e24dcca9e'};

export function initRobot() {
  // labels: command -> the playing styles that send it (for tooltips and warnings); the command's own name is its motion.
  // poolLabels: command -> the motion groups whose pools hold it (tooltips only: a pool skips what cannot run).
  let programs = loadPrograms(), selected = COMMAND_IDS[0], labels = {}, poolLabels = {};
  // Motion groups (motion-groups.js): on, and per group the ふつう / 盛り上がり pools; picker = the motion picked for the
  // stretch of playing going on.
  let groups = loadGroups();
  const picker = new MotionPicker(Math.random, id => loopMs(compile(id))), groupListeners = [];
  // The 演奏 icons: styles [{id, name, color, hint}], style -> command (normal / built up), the style playing now.
  let styles = [], assignments = {}, bodyAssignments = {}, activeStyle = null, onAssign = () => {};
  const openStyles = new Set(); // rows of the 演奏 list the user opened (kept across re-renders)
  let current = {command: 'STOP', source: '—'}, sequenceTimer = null, lastGuitar = null;
  // Play mode (06 chords): while one is on, the 03 judgements do not move the robot; the
  // command of that section does (sent on change, whether or not the 03 link is on). lastPlay: its last command sent.
  let playMode = null, lastPlay = null;
  const playModeListeners = [];
  // Manual drive (WASD): while on, only the held keys move the robot (tires only); guitar, play modes and sequences wait.
  // keys: the held directions ('w' 'a' 's' 'd', from the keyboard or the on-screen pad); sent: the last DRIVE line.
  const manual = {on: false, keys: new Set(), sent: 'DRIVE 0 0'};
  let randomReady = false; // the 01 random motion block is set up (renderLink redraws it from then on)
  // Random motion (01): on; the judged command it last swapped, where it came from, and the motion sent for it.
  const random = {on: false, judged: null, from: '', sent: null};
  // Idle (入力なし): while the 03 link or a play mode has the robot, its input is silent and nothing but STOP (or a pose
  // the game keeps) is in effect, the caller says idle; then now and then a motion of the idle pool (groups.idle) plays
  // once: the first IDLE_FIRST_MS after it went quiet, then every IDLE_MIN_MS〜IDLE_MAX_MS. lastGuitar / lastPlay stay, so
  // the next command that is not STOP runs as usual. What may be drawn depends on the pose (motion.js idleRole):
  //   standing: 'body', 'other' and 'down' motions; lying down (after a 'down' one): only 'body' and 'up' ones, so it
  //   stays down until getting up is drawn; a pose the game keeps (sitting, keep): only 'body' ones.
  // A looping motion (a mode, or a loop) is stopped after one loop. Anything else sent to the robot ends lying down
  // (STOP brings the legs back to the stance). seen: the last call saying idle; last: the motion drawn last.
  const IDLE_FIRST_MS = 5000, IDLE_MIN_MS = 8000, IDLE_MAX_MS = 15000;
  const idle = {since: null, next: 0, seen: 0, source: '', keep: false, down: false, last: null, stopTimer: null};
  function noteIdle(wanted, source = '') {
    const now = performance.now();
    if (!wanted) { idle.since = null; return; }
    if (idle.since === null) { idle.since = now; idle.next = now + IDLE_FIRST_MS; }
    idle.seen = now; idle.source = source; idle.keep = wanted === 'keep';
  }
  // The idle motions that may be drawn now, by the pose (above).
  function idleChoices() {
    const allowed = idle.keep ? ['body'] : idle.down ? ['body', 'up'] : ['body', 'other', 'down'];
    return groups.idle.filter(id => runnable(id) && allowed.includes(idleRole(compile(id))));
  }
  function playIdle(id, source) {
    const program = compile(id), role = idleRole(program);
    if (!execute(id, source, {fromIdle: true})) return;
    idle.last = id;
    if (role === 'down') idle.down = true;
    if (role === 'up') idle.down = false;
    if (program.mode || program.loop) {
      const ms = Math.max(loopMs(program), 1500);
      idle.stopTimer = setTimeout(() => { if (current.command === id && current.source === source) execute('STOP', `${source}（1回分で停止）`, {fromIdle: true}); }, ms);
    }
  }
  // Its own clock (clock.js), so it keeps time while the page is hidden.
  every(250, () => {
    const now = performance.now();
    if (idle.since === null || now - idle.seen > 600 || now < idle.next || manual.on || sequenceTimer) return;
    idle.next = now + IDLE_MIN_MS + Math.random() * (IDLE_MAX_MS - IDLE_MIN_MS);
    const choices = idleChoices(), fresh = choices.filter(id => id !== idle.last), pool = fresh.length ? fresh : choices;
    if (pool.length) playIdle(pool[Math.floor(Math.random() * pool.length)], `${idle.source}：入力なし（ときどき猫らしく）`);
  });
  // What the Arduino itself confirmed (from its replies), so the screen shows whether a line really arrived.
  function setAck(text, state = '') { $('arduinoAck').textContent = `Arduino：${text}`; $('arduinoAck').dataset.state = state; }
  // firmware / version: the sketch name and version from its READY line (null until then); decide which commands can run.
  const serial = {port: null, writer: null, reader: null, closed: null, heartbeat: null, ready: false, firmware: null, version: null};
  // 動作コード kept on the board (axle_ver2 version 7+): command -> the RUN line it confirmed with OK DEF.
  // While a command's line matches, the page sends only "RUN <command>" (one short line, quick over Bluetooth).
  let stored = {}, defining = {}, defineTimer = null;

  // ---------- programs ----------
  function loadPrograms() {
    const base = Object.fromEntries(COMMAND_IDS.map(id => [id, {...DEFAULT_PROGRAMS[id]}]));
    try {
      const current = localStorage.getItem(STORAGE_KEY);
      if (current !== null) {
        const saved = JSON.parse(current);
        for (const id of COMMAND_IDS) {
          const code = saved[id]?.code;
          // An empty saved slot takes its default if it has one; so does a default replaced since (the game's reactions).
          if ((REPLACED_GAME_PROGRAMS[id] ?? []).some(old => typeof code === 'string' && sameMotion(code, old))) continue;
          if (typeof code === 'string' && (code.trim() || !DEFAULT_PROGRAMS[id].code)) base[id] = {code, loop: !!saved[id].loop};
        }
      } else {
        // First visit since the commands got names: code saved under a letter moves to its name, if the player changed
        // it (code equal to a default of that letter, now or replaced since, takes the default, whose comment is current).
        const before = JSON.parse(localStorage.getItem(V5_STORAGE_KEY) ?? '{}');
        for (const letter of LETTERS) {
          const code = before[letter]?.code, defaults = [LETTER_PROGRAMS[letter].code, ...(REPLACED_DEFAULTS[letter] ?? [])];
          if (typeof code === 'string' && code.trim() && !defaults.some(old => sameMotion(code, old))) base[renamedCommand(letter)] = {code, loop: !!before[letter].loop};
        }
      }
    } catch {}
    return base;
  }
  function loadGroups() {
    try {
      const saved = JSON.parse(localStorage.getItem(GROUPS_STORAGE_KEY) ?? 'null');
      if (saved) return normalizeMotionGroups(saved);
      const old = JSON.parse(localStorage.getItem(V2_GROUPS_STORAGE_KEY) ?? 'null');
      if (!old) return normalizeMotionGroups(null);
      const pools = Object.fromEntries(MOTION_GROUPS.map(g => [g.id, Object.fromEntries(['normal', 'body'].map(kind => {
        const list = old.pools?.[g.id]?.[kind];
        if (!Array.isArray(list) || list.join('') === V2_DEFAULT_POOLS[g.id][kind]) return [kind, [...DEFAULT_GROUP_POOLS[g.id][kind]]];
        return [kind, list.map(renamedCommand).filter(Boolean)];
      }))]));
      return normalizeMotionGroups({on: old.on, pools});
    } catch { return normalizeMotionGroups(null); }
  }
  function saveGroups() {
    try { localStorage.setItem(GROUPS_STORAGE_KEY, JSON.stringify(groups)); } catch {}
    relabel(); renderTabs(); groupListeners.forEach(fn => fn(api.groups()));
  }
  const programListeners = []; // called after the programs change (06 shows the motions' names and diagrams)
  const save = () => { try { localStorage.setItem(STORAGE_KEY, JSON.stringify(programs)); } catch {} programListeners.forEach(fn => fn()); };
  const compile = id => parseMotionCode(programs[id].code, {loop: programs[id].loop});
  const EMPTY = 'このコマンドは動作が未設定です（05 で動作コードを書いてください）';
  const empty = id => isEmptyProgram(compile(id));
  // Random motion: the motions that can run now, and the one to send for a judged command (STOP stays STOP).
  const randomPool = () => COMMAND_IDS.filter(id => commandSet(id).group && !unsupported(id)); // not the game's reactions or the idle ones
  function randomFor(command, from) {
    if (!random.on || command === 'STOP') { random.judged = random.sent = null; return command; }
    const pool = randomPool(), others = pool.filter(id => id !== current.command), choices = others.length ? others : pool;
    if (!choices.length) return command;
    random.judged = command; random.from = from;
    random.sent = choices[Math.floor(Math.random() * choices.length)];
    return random.sent;
  }
  // Why this command cannot run now (empty, or the connected sketch cannot run it), or null.
  const unsupported = id => empty(id) ? EMPTY : firmwareProblem(compile(id), serial.firmware, serial.version, id);
  // A motion a group's pool may pick: set, without errors, and runnable on the connected sketch.
  const runnable = id => !compile(id).errors.length && !unsupported(id);
  // The playing styles with a row (and a command) of their own: with grouping on, the grouped ones are left out.
  const ownStyles = () => styles.filter(g => !(groups.on && groupOf(g.id)));
  function relabel() {
    labels = {}; poolLabels = {};
    const add = (map, command, name) => { map[command] = map[command] ? `${map[command]}・${name}` : name; };
    for (const g of ownStyles()) add(labels, assignments[g.id], g.name);
    for (const g of ownStyles()) add(labels, bodyAssignments[g.id], `${g.name}＋揺らし`);
    for (const id of groups.idle) add(poolLabels, id, '入力待ち（ランダム）');
    if (!groups.on) return;
    for (const group of MOTION_GROUPS) {
      for (const id of groups.pools[group.id].normal) add(poolLabels, id, `${group.name}（ランダム）`);
      for (const id of groups.pools[group.id].body) add(poolLabels, id, `${group.name}＋揺らし（ランダム）`);
    }
  }
  // The colour of a group: that of its last style (落ち着いた演奏2 for the calm group).
  const groupColor = group => styles.find(g => g.id === group.styles.at(-1))?.color ?? 'var(--ink)';

  // Tab caption: the motion's name = the program's own title (its first comment, up to '：'), or the mode's name.
  function caption(id) {
    const comment = /^\s*#\s*([^：:\n]+)/.exec(programs[id].code)?.[1].trim();
    const mode = compile(id).mode;
    return comment || (mode && MODES[mode].name) || '未割り当て';
  }
  // The colour of a command set: that of the group it is made for (motion.js COMMAND_SETS).
  const setColor = set => set.group ? groupColor(MOTION_GROUPS.find(g => g.id === set.group)) : set.kind === 'idle' ? '#7f8fa6' : '#e0457b'; // the game's: 06's pink
  // A heading per set (its name and colour; ↑ = built up), then its commands.
  function setHeading(set, tag = 'div') {
    const h = document.createElement(tag);
    h.className = 'cmd-set'; h.dataset.kind = set.kind; h.style.setProperty('--set', setColor(set));
    h.innerHTML = `<b>${set.prefix}</b><span>${esc(set.name)}${set.kind === 'body' ? '（ボディを揺らす）' : ''}</span>`;
    return h;
  }
  function renderTabs() {
    $('cmdTabs').replaceChildren(...COMMAND_SETS.flatMap(set => [setHeading(set), ...setCommands(set.id).map(id => {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(id === selected));
      b.dataset.command = id; b.style.setProperty('--set', setColor(set));
      const errors = compile(id).errors.length, problem = !errors && unsupported(id);
      // A dot for each playing style that sends this command, and for each motion group whose pool holds it
      // (a ring = the built-up variant).
      const dots = [...ownStyles().flatMap(g => [
        assignments[g.id] === id ? `<i style="--dot:${g.color}"></i>` : '',
        bodyAssignments[g.id] === id ? `<i class="body" style="--dot:${g.color}"></i>` : '']),
      ...(groups.on ? MOTION_GROUPS.flatMap(group => [
        groups.pools[group.id].normal.includes(id) ? `<i style="--dot:${groupColor(group)}"></i>` : '',
        groups.pools[group.id].body.includes(id) ? `<i class="body" style="--dot:${groupColor(group)}"></i>` : '']) : [])].join('');
      const sentBy = [labels[id], poolLabels[id]].filter(Boolean).join('・');
      b.innerHTML = `<b>${shortLabel(id)}</b><small>${esc(caption(id))}</small>${dots ? `<span class="dots">${dots}</span>` : ''}${errors ? '<em>エラー</em>' : empty(id) ? '<em class="empty">未設定</em>' : problem ? '<em>非対応</em>' : ''}`;
      b.title = [`${id}　${caption(id)}`, problem || (sentBy ? `演奏：${sentBy}` : 'どの演奏にも割り当てていません（仮入力・連続実行・ダンスで使えます）')].join('\n');
      b.onclick = () => { selected = id; showEditor(); };
      return b;
    })]));
    for (const b of $('commandPad').querySelectorAll('button[data-command]')) {
      const problem = b.dataset.command !== 'STOP' && unsupported(b.dataset.command);
      b.classList.toggle('unsupported', !!problem);
      b.title = problem || (b.dataset.command === 'STOP' ? '' : `${b.dataset.command}　${caption(b.dataset.command)}`);
      if (b.dataset.command !== 'STOP') b.style.setProperty('--set', setColor(commandSet(b.dataset.command)));
    }
    for (const h of $('commandPad').querySelectorAll('.cmd-set')) h.style.setProperty('--set', setColor(COMMAND_SETS.find(s => s.prefix === h.dataset.prefix)));
    renderStyles();
    renderLink();
  }

  // ---------- 演奏 (playing style -> motion list) ----------
  // One row per playing style: its coloured block, then the motion it sends normally and while built up.
  // Opening a row shows each motion's diagram, a select to change it, and a test button.
  const esc = text => String(text).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
  const commandOptions = () => COMMAND_SETS.map(set => `<optgroup label="${set.prefix}（${esc(set.name)}）">${setCommands(set.id)
    .map(id => `<option value="${id}">${id}　${esc(empty(id) ? '未設定' : caption(id))}</option>`).join('')}</optgroup>`).join('');
  // What is wrong with a command for the 演奏 list: 'none' (no motion), 'err' (code error / sketch cannot run it), or ''.
  const trouble = id => empty(id) ? 'none' : compile(id).errors.length || unsupported(id) ? 'err' : '';
  function troubleText(id) {
    const program = compile(id);
    if (empty(id)) return '動作が未設定です';
    if (program.errors.length) return '動作コードにエラーがあります';
    return unsupported(id) || '';
  }
  const motion = id => `<span class="mv ${trouble(id)}" title="${id}"><span class="key" style="--set:${commandSet(id) ? setColor(commandSet(id)) : 'var(--ink)'}">${shortLabel(id)}</span><span>${id}・${esc(empty(id) ? '未設定' : caption(id))}</span></span>`;
  function motionBox(g, body) {
    const id = body ? bodyAssignments[g.id] : assignments[g.id], label = body ? '盛り上がり' : 'ふつう', problem = troubleText(id);
    const program = compile(id), drawable = !empty(id) && !program.errors.length;
    return `<div class="mv-box">
      <button type="button" class="mv-chart" data-open="${id}" title="コマンド ${id} の動作コードを開く">${drawable ? motionDiagram(program, g.color) : ''}</button>
      <select data-body="${body}" aria-label="${esc(g.name)}の${label}の動き">${commandOptions()}</select>
      <small class="${problem ? 'e' : ''}">${label}${problem ? `・${esc(problem)}` : ''}</small>
    </div>`;
  }
  // Motion group row: the group's block, then its ふつう and 盛り上がり pools. Opening it shows a toggle per command
  // (a row per command set) for each pool, and a test button that runs a random pick of each.
  const poolKeys = (list, kind) => list.length
    ? `<span class="pool-keys" data-kind="${kind}">${list.map(id => `<span class="key ${trouble(id)}" data-id="${id}" style="--set:${setColor(commandSet(id))}" title="${id} ${esc(empty(id) ? '未設定' : caption(id))}${troubleText(id) ? `（${esc(troubleText(id))}）` : ''}">${shortLabel(id)}</span>`).join('')}</span>`
    : `<span class="pool-keys empty" data-kind="${kind}">なし</span>`;
  function poolBox(group, kind) {
    const list = groups.pools[group.id][kind], can = list.filter(runnable).length;
    const label = kind === 'body' ? '盛り上がり' : 'ふつう';
    const note = !list.length ? (kind === 'body' ? 'なし：盛り上がってもふつうの動きから選びます' : 'なし：03 の割り当てのコマンドを送ります')
      : can < list.length ? `${list.length} 個中 ${can} 個から選びます（${list.length - can} 個は実行できないため飛ばします）` : `${list.length} 個からランダムに1つ`;
    return `<div class="pool-box" data-kind="${kind}">
      <small class="${list.length && !can ? 'e' : ''}">${label}：${note}</small>
      <div class="pool-pick" role="group" aria-label="${esc(group.name)}の${label}の動き">${COMMAND_SETS.map(set => `<span class="pool-set" style="--set:${setColor(set)}">${set.prefix}</span>${setCommands(set.id).map(id =>
        `<button type="button" class="pool-chip ${trouble(id)}" data-id="${id}" style="--set:${setColor(set)}" aria-pressed="${list.includes(id)}" title="${id} ${esc(empty(id) ? '未設定' : caption(id))}">${shortLabel(id)}</button>`).join('')}`).join('')}</div>
    </div>`;
  }
  function groupRow(group) {
    const row = document.createElement('details'), active = group.styles.includes(activeStyle?.id);
    row.className = 'style-row group-row'; row.dataset.group = group.id; row.style.setProperty('--style', groupColor(group));
    row.open = openStyles.has(`group:${group.id}`);
    row.dataset.active = String(active); row.dataset.body = String(active && activeStyle.body);
    const pools = groups.pools[group.id];
    row.innerHTML = `<summary><span class="style-block" title="${esc(group.hint)}">${esc(group.name)}<small>ランダム</small></span>${poolKeys(pools.normal, 'normal')}${poolKeys(pools.body, 'body')}</summary>
      <div class="style-more">${poolBox(group, 'normal')}${poolBox(group, 'body')}
        <div class="style-test"><button type="button" title="ふつうの動きから1つを2秒、盛り上がりの動きから1つを2秒実行して停止します">ランダムにテスト実行</button></div></div>`;
    row.ontoggle = () => { if (row.open) openStyles.add(`group:${group.id}`); else openStyles.delete(`group:${group.id}`); };
    for (const box of row.querySelectorAll('.pool-box')) {
      const kind = box.dataset.kind;
      for (const chip of box.querySelectorAll('.pool-chip')) chip.onclick = () => {
        const list = groups.pools[group.id][kind], id = chip.dataset.id;
        groups.pools[group.id][kind] = list.includes(id) ? list.filter(x => x !== id) : COMMAND_IDS.filter(x => x === id || list.includes(x));
        saveGroups();
      };
    }
    row.querySelector('.style-test button').onclick = () => {
      const pick = kind => { const list = groups.pools[group.id][kind].filter(runnable); return list[Math.floor(Math.random() * list.length)]; };
      const steps = [pick('normal'), pick('body')].filter(Boolean).map(command => ({command, seconds: 2}));
      if (!steps.length) { $('sequenceStatus').textContent = `「${group.name}」には実行できる動きがありません。`; return; }
      runSequence([...steps, {command: 'STOP', seconds: 2}], `テスト「${group.name}」`);
    };
    return row;
  }
  // The idle row (入力待ち): one pool, played now and then while the input is silent (idle above). Each chip says what the
  // motion may do (idleRole), listed under the pool and in each chip's tooltip.
  const ROLE_NAMES = {body: 'ボディだけ（這いつくばった・座った姿勢のままでも選ぶ）', down: '這いつくばる（起き上がる動きが選ばれるまで立たない）', up: '起き上がる（這いつくばったときだけ選ぶ）', other: '立っているときだけ選ぶ（くり返す動きは1回分で止める）'};
  const ROLE_SHORT = {body: 'ボディだけ', down: '這いつくばる', up: '起き上がる', other: '立っているときだけ'};
  function idleRow() {
    const row = document.createElement('details'), list = groups.idle, can = list.filter(runnable).length;
    row.className = 'style-row group-row idle-row'; row.dataset.group = 'idle'; row.style.setProperty('--style', setColor(COMMAND_SETS.find(set => set.kind === 'idle')));
    row.open = openStyles.has('group:idle');
    const role = id => idleRole(compile(id));
    const roles = Object.keys(ROLE_SHORT).map(r => [r, list.filter(id => role(id) === r)]).filter(([, ids]) => ids.length)
      .map(([r, ids]) => `${ROLE_SHORT[r]}：${ids.map(shortLabel).join('・')}`).join(' ／ ');
    const note = !list.length ? 'なし：入力がなくても動きません'
      : `${can < list.length ? `${list.length} 個中 ${can} 個` : `${list.length} 個`}から、入力がない間ときどき1つ（5秒後から8〜15秒おき）。這いつくばったら、起き上がる動きが選ばれるまではボディだけの動きを選びます`;
    row.innerHTML = `<summary><span class="style-block" title="音が入ってこないとき、ときどき動く">入力待ち<small>ランダム</small></span>${poolKeys(list, 'idle')}</summary>
      <div class="style-more"><div class="pool-box" data-kind="idle">
        <small class="${list.length && !can ? 'e' : ''}">${esc(note)}</small>
        ${roles ? `<small>${esc(roles)}</small>` : ''}
        <div class="pool-pick" role="group" aria-label="入力待ちの動き">${COMMAND_SETS.map(set => `<span class="pool-set" style="--set:${setColor(set)}">${set.prefix}</span>${setCommands(set.id).map(id =>
          `<button type="button" class="pool-chip ${trouble(id)}" data-id="${id}" style="--set:${setColor(set)}" aria-pressed="${list.includes(id)}" title="${id} ${esc(empty(id) ? '未設定' : caption(id))}${role(id) ? `：${ROLE_NAMES[role(id)]}` : ''}">${shortLabel(id)}</button>`).join('')}`).join('')}</div>
      </div>
      <div class="style-test"><button type="button" title="入力待ちの動きから、いまの姿勢で選べるものを1つ実行します">ランダムにテスト実行</button></div></div>`;
    row.ontoggle = () => { if (row.open) openStyles.add('group:idle'); else openStyles.delete('group:idle'); };
    for (const chip of row.querySelectorAll('.pool-chip')) chip.onclick = () => {
      const id = chip.dataset.id;
      groups.idle = groups.idle.includes(id) ? groups.idle.filter(x => x !== id) : COMMAND_IDS.filter(x => x === id || groups.idle.includes(x));
      saveGroups();
    };
    row.querySelector('.style-test button').onclick = () => {
      const choices = idleChoices();
      if (!choices.length) { $('sequenceStatus').textContent = '「入力待ち」には、いまの姿勢で実行できる動きがありません。'; return; }
      cancelSequence(); playIdle(choices[Math.floor(Math.random() * choices.length)], 'テスト「入力待ち」');
    };
    return row;
  }
  // The motion picked for the group playing now, lit in its pool (whether or not the robot is linked).
  function markRunning() {
    const picked = picker.key === null ? null : picker.motion;
    for (const key of $('styleRows').querySelectorAll('.group-row .pool-keys .key')) key.dataset.running = String(key.dataset.id === picked);
  }
  function renderStyles() {
    const rows = ownStyles().map(g => {
      const row = document.createElement('details');
      row.className = 'style-row'; row.dataset.style = g.id; row.style.setProperty('--style', g.color);
      row.open = openStyles.has(g.id);
      row.dataset.active = String(activeStyle?.id === g.id); row.dataset.body = String(activeStyle?.id === g.id && activeStyle.body);
      row.innerHTML = `<summary><span class="style-block" title="${esc(g.hint)}">${esc(g.name)}</span>${motion(assignments[g.id])}${motion(bodyAssignments[g.id])}</summary>
        <div class="style-more">${motionBox(g, false)}${motionBox(g, true)}
          <div class="style-test"><button type="button" title="ふつうの動きを2秒、盛り上がりの動きを2秒実行して停止します">テスト実行</button></div></div>`;
      row.ontoggle = () => { if (row.open) openStyles.add(g.id); else openStyles.delete(g.id); };
      for (const select of row.querySelectorAll('select')) {
        const body = select.dataset.body === 'true';
        select.value = body ? bodyAssignments[g.id] : assignments[g.id];
        select.onchange = () => onAssign(g.id, body, select.value);
      }
      for (const chart of row.querySelectorAll('[data-open]')) chart.onclick = () => { selected = chart.dataset.open; showEditor(); $('motionCode').focus(); };
      row.querySelector('.style-test button').onclick = () =>
        runSequence([{command: assignments[g.id], seconds: 2}, {command: bodyAssignments[g.id], seconds: 2}, {command: 'STOP', seconds: 2}], `テスト「${g.name}」`);
      return row;
    });
    $('styleRows').replaceChildren(...(groups.on ? MOTION_GROUPS.map(groupRow) : []), idleRow(), ...rows);
    markRunning();
    $('groupOn').checked = groups.on;
    const used = id => ownStyles().some(g => assignments[g.id] === id || bodyAssignments[g.id] === id) ||
      groups.on && MOTION_GROUPS.some(group => groups.pools[group.id].normal.includes(id) || groups.pools[group.id].body.includes(id)) ||
      groups.idle.includes(id);
    const count = kind => ownStyles().filter(g => trouble(assignments[g.id]) === kind || trouble(bodyAssignments[g.id]) === kind).length;
    // A group: 未設定 when its ふつう pool is empty, エラー when it has motions but none can run.
    const groupCount = kind => groups.on ? MOTION_GROUPS.filter(group => {
      const list = groups.pools[group.id].normal;
      return kind === 'none' ? !list.length : list.length > 0 && !list.some(runnable);
    }).length : 0;
    const none = count('none') + groupCount('none'), err = count('err') + groupCount('err');
    $('styleStatus').innerHTML = `<span class="pill" data-warn="${none > 0}">未設定 <b>${none}</b></span><span class="pill" data-warn="${err > 0}">エラー <b>${err}</b></span>`
      + `<span class="pill">使っていない動き <b>${COMMAND_IDS.filter(id => !empty(id) && !used(id)).length}</b></span>`;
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
        ? `OK · スケッチのモード ${program.mode}（${MODES[program.mode].name}）${program.tempo !== 100 ? `· 速さ ${program.tempo}%` : ''} · 動きはArduino側の設定で決まります`
        : `OK · 命令 ${program.ops.length} 個 · 1周 ${program.totalWait} ミリ秒 · ${program.loop ? 'くり返す' : '1回だけ'}`;
      $('motionStatus').className = 'small ok'; $('motionWire').textContent = wire; $('motionRun').disabled = false;
      const problem = unsupported(selected);
      if (problem) { $('motionStatus').textContent = `⚠ ${problem}`; $('motionStatus').className = 'small error'; $('motionRun').disabled = true; }
    } catch (error) {
      $('motionStatus').textContent = error.message; $('motionStatus').className = 'small error'; $('motionWire').textContent = '—'; $('motionRun').disabled = true;
    }
  }
  $('motionCode').oninput = () => { programs[selected].code = $('motionCode').value; save(); validate(); renderTabs(); defineSoon(); };
  $('motionLoop').onchange = () => { programs[selected].loop = $('motionLoop').checked; save(); validate(); defineSoon(); };
  $('motionReset').onclick = () => { programs[selected] = {...DEFAULT_PROGRAMS[selected]}; save(); showEditor(); defineSoon(); };
  $('motionRun').onclick = () => execute(selected, '仮入力');
  // Tab inserts spaces instead of leaving the editor.
  $('motionCode').onkeydown = e => {
    if (e.key !== 'Tab') return;
    e.preventDefault(); const t = e.target, at = t.selectionStart;
    t.setRangeText('  ', at, t.selectionEnd, 'end'); t.dispatchEvent(new Event('input'));
  };

  // ---------- running a command ----------
  // fromIdle: an idle motion (above); anything else ends lying down and the wait to stop an idle loop.
  function execute(command, source, {fromIdle = false} = {}) {
    clearTimeout(idle.stopTimer); idle.stopTimer = null;
    if (!fromIdle) idle.down = false;
    if (command === 'STOP') {
      current = {command: 'STOP', source};
      send('STOP');
    } else {
      const program = compile(command);
      const problem = unsupported(command);
      if (problem) { log(`× ${command}：${problem}`, 'error'); return false; }
      let wire;
      try { wire = toWire(command, program); } catch (error) { log(`× ${command}: ${error.message}`, 'error'); return false; }
      current = {command, source};
      // Kept on the board with the same code: the short line is enough. Otherwise the full line (the board keeps it too).
      send(!program.mode && stored[command] === wire ? `RUN ${command}` : wire);
    }
    renderStatus();
    return true;
  }
  function renderStatus() {
    $('runCommand').textContent = current.command;
    $('runCommand').dataset.stop = String(current.command === 'STOP');
    $('runCommand').dataset.long = String(current.command.length > 4);
    $('runSource').textContent = `${current.command === 'STOP' ? '停止中' : caption(current.command)} · ${current.source}`;
    if (randomReady) renderRandom();
    for (const b of $('commandPad').querySelectorAll('button[data-command]')) b.setAttribute('aria-pressed', String(b.dataset.command === current.command));
    markRunning();
  }
  // A row per command set (its name, then short labels: H03 = Hype_03, H↑01 = HypeUp_01), then STOP.
  const padButton = id => {
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.command = id; b.textContent = id === 'STOP' ? id : shortLabel(id); b.className = id === 'STOP' ? 'danger-soft' : '';
    b.onclick = () => { setManual(false); cancelSequence(); execute(id, '仮入力'); };
    return b;
  };
  $('commandPad').replaceChildren(...COMMAND_SETS.map(set => {
    const row = document.createElement('div');
    row.className = 'pad-set';
    const label = document.createElement('span');
    label.className = 'cmd-set'; label.dataset.prefix = set.prefix; label.textContent = set.prefix;
    row.append(label, ...setCommands(set.id).map(padButton));
    return row;
  }), padButton('STOP'));

  // "Hype_03 2 Chill_01 1.5 STOP": command (any case), then seconds (default 2). The last command keeps running.
  function parseSequence(text) {
    const tokens = text.trim().split(/[\s,、]+/).filter(Boolean), steps = [];
    for (let i = 0; i < tokens.length; i++) {
      const command = tokens[i].toUpperCase() === 'STOP' ? 'STOP' : findCommand(tokens[i]);
      if (!command) throw new Error(`「${tokens[i]}」はコマンドではありません（${COMMAND_SETS.map(s => `${s.prefix}_01`).join('・')} など・STOP）`);
      let seconds = 2;
      if (i + 1 < tokens.length && /^\d+(\.\d+)?$/.test(tokens[i + 1])) seconds = Number(tokens[++i]);
      if (seconds <= 0 || seconds > 60) throw new Error('秒数は0〜60秒です');
      steps.push({command, seconds});
    }
    if (!steps.length) throw new Error('コマンドを入力してください');
    return steps;
  }
  function cancelSequence() { clearTimeout(sequenceTimer); sequenceTimer = null; $('sequenceRun').textContent = '連続実行'; }
  // Runs [{command, seconds}] one after another (the 連続入力 box and the 演奏 test button); the last command keeps running.
  function runSequence(steps, source) {
    setManual(false); cancelSequence();
    $('sequenceRun').textContent = '中止';
    const next = i => {
      if (i >= steps.length) { cancelSequence(); $('sequenceStatus').textContent = `${source}が終わりました（最後のコマンドを継続中）。`; return; }
      $('sequenceStatus').textContent = `${source} ${i + 1} / ${steps.length}：${steps[i].command}（${steps[i].seconds} 秒）`;
      if (!execute(steps[i].command, source)) { cancelSequence(); return; }
      sequenceTimer = setTimeout(() => next(i + 1), steps[i].seconds * 1000);
    };
    next(0);
  }
  $('sequenceRun').onclick = () => {
    if (sequenceTimer) { cancelSequence(); execute('STOP', '連続入力を中止'); return; }
    let steps;
    try { steps = parseSequence($('sequence').value); } catch (error) { $('sequenceStatus').textContent = error.message; return; }
    runSequence(steps, '連続入力');
  };
  $('sequence').onkeydown = e => { if (e.key === 'Enter') $('sequenceRun').click(); };
  window.addEventListener('keydown', e => { if (e.key === 'Escape') { cancelSequence(); releaseManual(); execute('STOP', 'Escキー'); } });

  // ---------- 手動操作 (WASD) ----------
  const KEY_OF = {KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd'};
  const typing = target => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) && target.type !== 'checkbox' && target.type !== 'range');
  function manualSpeed() { return Number($('manualSpeed').value); }
  // Sends the drive for the held keys when it changed (the heartbeat keeps the link alive while a key is held).
  function sendManual() {
    const line = driveLine(manual.keys, manualSpeed());
    for (const b of $('manualPad').querySelectorAll('[data-key]')) b.setAttribute('aria-pressed', String(manual.keys.has(b.dataset.key)));
    if (line === manual.sent) return;
    manual.sent = line;
    if (serial.writer && !canDrive(serial.firmware, serial.version)) { renderManual(); return; }
    send(line);
    renderManual();
  }
  function releaseManual() { if (!manual.keys.size) return; manual.keys.clear(); sendManual(); }
  function renderManual() {
    $('manualToggle').textContent = manual.on ? '手動操作をやめる' : '手動操作を始める';
    $('manualToggle').setAttribute('aria-pressed', String(manual.on));
    $('manualPad').dataset.on = String(manual.on);
    for (const b of $('manualPad').querySelectorAll('button')) b.disabled = !manual.on;
    const old = serial.writer && serial.firmware && !canDrive(serial.firmware, serial.version);
    const [, forward, turn] = manual.sent.split(' ').map(Number);
    $('manualStatus').textContent = old ? `この ${serial.firmware}（版 ${serial.version ?? '不明'}）は手動操作に対応していません。python firmware/check_sketch.py --upload で書き込み直してください`
      : !manual.on ? 'オンにすると W A S D（または下のボタン）で走ります。キーを離すと止まります。'
      : !forward && !turn ? '手動操作中：W 前進 ・ S 後退 ・ A 左回り ・ D 右回り（W＋A などで曲がる）。Esc で停止'
      : `走行中：${forward > 0 ? '前進' : forward < 0 ? '後退' : 'その場で'}${turn > 0 ? '・右回り' : turn < 0 ? '・左回り' : ''}（${manual.sent}）`;
    $('manualStatus').dataset.warn = String(!!old);
  }
  function setManual(on) {
    if (on === manual.on) return;
    manual.on = on; manual.keys.clear(); manual.sent = 'DRIVE 0 0';
    if (on) { cancelSequence(); lastGuitar = lastPlay = null; execute('STOP', '手動操作を開始'); log('手動操作：オン（W A S D で走る。ギター判定は送らない）'); }
    else { execute('STOP', '手動操作を終了'); log('手動操作：オフ'); }
    renderManual(); renderLink();
  }
  $('manualToggle').onclick = () => setManual(!manual.on);
  $('manualSpeed').oninput = () => { $('manualSpeedValue').textContent = `${manualSpeed()}%`; if (manual.keys.size) sendManual(); };
  window.addEventListener('keydown', e => {
    const key = KEY_OF[e.code];
    if (!manual.on || !key || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
    e.preventDefault();
    if (e.repeat || manual.keys.has(key)) return;
    manual.keys.add(key); sendManual();
  });
  window.addEventListener('keyup', e => {
    const key = KEY_OF[e.code];
    if (!key || !manual.keys.has(key)) return;
    manual.keys.delete(key); sendManual();
  });
  // A key released while the page had no focus never sends keyup: stop instead of driving on.
  window.addEventListener('blur', releaseManual);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseManual(); });
  // On-screen pad: hold a button to drive (mouse or touch).
  for (const b of $('manualPad').querySelectorAll('[data-key]')) {
    const key = b.dataset.key;
    b.onpointerdown = e => { if (!manual.on) return; b.setPointerCapture(e.pointerId); manual.keys.add(key); sendManual(); };
    b.onpointerup = b.onpointercancel = b.onlostpointercapture = () => { if (manual.keys.delete(key)) sendManual(); };
  }
  $('manualSpeedValue').textContent = `${manualSpeed()}%`;
  renderManual();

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
    const mode = PLAY_MODES[playMode];
    $('linkStatus').textContent = (manual.on ? '手動操作中：判定は送りません' : mode ? `${mode.name}中：03 の判定は送らず、${mode.section} の${mode.what}の判定を送ります → ${lastPlay ?? '待機'}` : !on ? '送信オフ（チェックで05のサーボへ送信）' : !connected ? '送信オン・Arduino未接続' : `送信中 → ${lastGuitar ?? '待機'}（${$('arduinoAck').textContent}）`)
      + (blocked.length ? ` ／ ⚠ ${blocked.map(id => `${id}（${labels[id]}）`).join('・')}は ${serial.firmware} で動きません（代わりにSTOP）` : '');
    $('linkStatus').dataset.on = String(on && connected);
    $('linkStatus').dataset.warn = String(blocked.length > 0);
    if (randomReady) renderRandom();
  }
  $('guitarLink03').onchange = () => { $('guitarLink').checked = $('guitarLink03').checked; $('guitarLink').onchange(); };
  $('guitarLink').onchange = () => {
    const on = $('guitarLink').checked;
    log(on ? 'ギター判定の自動送信：オン' : 'ギター判定の自動送信：オフ');
    // Turning the link off must not leave the last guitar command looping on the robot.
    if (!on && current.source === 'ギター判定' && current.command !== 'STOP') execute('STOP', '自動送信オフ');
    lastGuitar = lastPlay = null; renderLink();
  };
  function setSerialState(text, active) {
    $('serialBadge').textContent = text; $('serialBadge').classList.toggle('active', active);
    $('serialConnect').disabled = active || !('serial' in navigator); $('serialDisconnect').disabled = !serial.port;
    $('bleConnect').disabled = active || !('bluetooth' in navigator);
    renderLink();
  }
  async function write(line) {
    if (!serial.writer) return;
    try { await serial.writer.write(line + '\n'); } catch (error) { log(`送信エラー：${error.message}`, 'error'); disconnect(); }
  }
  function send(line) {
    if (!serial.writer) { log(`(未接続・送信なし) ${line}`); return; }
    write(line); log(`→ ${line}`, 'out');
    if (serial.ready) setAck(`${line === 'STOP' ? 'STOP' : line.startsWith('DRIVE ') ? '手動操作' : line.split(' ')[1]} を送信・応答待ち`);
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
          const [word, kind, letter] = line.split(' ');
          if (word === 'OK' && kind === 'DEF') { defined(letter); continue; } // summarized once all have arrived
          if (word === 'OK' && kind === 'DRIVE') { setAck(manual.sent === 'DRIVE 0 0' ? '停止（手動操作・受信確認）' : '走行中（手動操作・受信確認）', 'ok'); continue; }
          log(`← ${line}`, line.startsWith('ERR') || line.startsWith('WD') ? 'error' : 'in');
          // A short RUN the board no longer knows (it lost what it kept): teach it again and resend the full line.
          if (word === 'ERR' && kind === 'RUN' && letter === 'not' && current.command !== 'STOP') {
            forgetDefinitions(); const again = current; execute(again.command, again.source); syncDefinitions();
          }
          if (word === 'OK' && kind === 'RUN') setAck(`${letter} を実行中（受信確認）`, 'ok');
          else if (word === 'OK' && kind === 'STOP') setAck('停止（受信確認）', 'ok');
          else if (word === 'WD' || word === 'BT') { manual.keys.clear(); manual.sent = 'DRIVE 0 0'; renderManual(); setAck('1秒間通信が途切れたため自動停止', 'error'); current = {command: 'STOP', source: 'Arduinoの自動停止'}; idle.down = false; lastGuitar = lastPlay = null; renderStatus(); }
          else if (word === 'ERR') setAck(`エラー ${line.slice(4)}`, 'error');
          else if (word === 'READY' && serial.ready) { setAck('再起動しました（電源不足の可能性）', 'error'); current = {command: 'STOP', source: 'Arduino再起動'}; renderStatus(); forgetDefinitions(); syncDefinitions(); }
          renderLink();
          if (line.startsWith('READY') && !serial.ready) {
            serial.ready = true; serial.firmware = kind || null; serial.version = letter ?? null;
            setAck('待機中（STOP）', 'ok'); setSerialState(`${serial.firmware ?? 'ARDUINO'} 接続中`, true);
            $('serialStatus').textContent = `Arduinoの準備ができました（スケッチ：${serial.firmware ?? '不明'}）。コマンドを実行するとサーボが動きます。`;
            firmwareChanged();
            syncDefinitions();
            renderManual();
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
    const blocked = COMMAND_IDS.filter(id => !empty(id) && unsupported(id));
    log(blocked.length ? `スケッチ ${serial.firmware}：${blocked.join(', ')} はこのスケッチでは実行できません（05のタブに「非対応」と表示）` : `スケッチ ${serial.firmware}：設定済みのコマンドをすべて実行できます`);
  }
  // ---------- 動作コードを覚えさせる (DEF) ----------
  // The 角度・車輪・待つ programs as the board should keep them: letter -> "DEF <letter> <loop> <tokens>".
  function definitions() {
    if (!serial.writer || !storesPrograms(serial.firmware, serial.version)) return {};
    const out = {};
    for (const id of COMMAND_IDS) {
      const program = compile(id);
      if (program.mode || empty(id) || program.errors.length || unsupported(id)) continue;
      try { out[id] = toWire(id, program); } catch {}
    }
    return out;
  }
  // Sends DEF for every program the board does not keep yet (on READY, and shortly after an edit).
  function syncDefinitions() {
    clearTimeout(defineTimer); defineTimer = null;
    const wanted = definitions(), letters = Object.keys(wanted).filter(id => stored[id] !== wanted[id] && defining[id] !== wanted[id]);
    if (!letters.length) return;
    for (const id of letters) { defining[id] = wanted[id]; write(wanted[id].replace(/^RUN /, 'DEF ')); }
    log(`動作コードを覚えさせています（${letters.length}個）`);
  }
  function defineSoon() { clearTimeout(defineTimer); defineTimer = setTimeout(syncDefinitions, 600); }
  // OK DEF <letter>: the board keeps what was sent for that letter.
  function defined(letter) {
    if (defining[letter] === undefined) return;
    stored[letter] = defining[letter]; delete defining[letter];
    if (!Object.keys(defining).length) log(`動作コードを覚えました（${Object.keys(stored).sort().join(', ')}）。これらは短い RUN だけで動きます`, 'in');
  }
  const forgetDefinitions = () => { stored = {}; defining = {}; clearTimeout(defineTimer); defineTimer = null; };

  // USB (Web Serial): Uno/Nano reboot when the port opens.
  async function openSerial() {
    const port = await navigator.serial.requestPort();
    await port.open({baudRate: 115200});
    const encoder = new TextEncoderStream(), decoder = new TextDecoderStream();
    const closed = [encoder.readable.pipeTo(port.writable).catch(() => {}), port.readable.pipeTo(decoder.writable).catch(() => {})];
    return {port, writer: encoder.writable.getWriter(), reader: decoder.readable.getReader(), closed, helloAfter: 2000};
  }
  // Bluetooth (Web Bluetooth, Nordic UART service of firmware/axle_ver2/z7_link.h on an ESP32).
  // The same text lines as USB; writes go out in 20-byte pieces so they fit the default BLE packet.
  async function openBluetooth() {
    const device = await navigator.bluetooth.requestDevice({filters: [{services: [NUS.service]}]});
    $('serialStatus').textContent = `${device.name ?? 'ESP32'} に接続しています…`;
    const service = await (await device.gatt.connect()).getPrimaryService(NUS.service);
    const rx = await service.getCharacteristic(NUS.rx), tx = await service.getCharacteristic(NUS.tx);
    const decoder = new TextDecoder(), encoder = new TextEncoder();
    let onValue;
    const readable = new ReadableStream({
      start(controller) {
        onValue = e => controller.enqueue(decoder.decode(e.target.value, {stream: true}));
        tx.addEventListener('characteristicvaluechanged', onValue);
        // stop listening first: a reply that arrives after the link drops must not go into the closed stream
        device.addEventListener('gattserverdisconnected', () => { tx.removeEventListener('characteristicvaluechanged', onValue); try { controller.close(); } catch {} }, {once: true});
      },
      cancel() { tx.removeEventListener('characteristicvaluechanged', onValue); }
    });
    await tx.startNotifications();
    const writable = new WritableStream({async write(text) {
      const bytes = encoder.encode(text);
      for (let at = 0; at < bytes.length; at += 20) await rx.writeValueWithoutResponse(bytes.slice(at, at + 20));
    }});
    device.addEventListener('gattserverdisconnected', () => {
      if (serial.port?.device === device) { log('Bluetoothが切れました', 'error'); disconnect(); }
    });
    const port = {device, close: async () => { if (device.gatt.connected) device.gatt.disconnect(); }};
    return {port, writer: writable.getWriter(), reader: readable.getReader(), closed: [], helloAfter: 200};
  }
  async function connect(kind) {
    if (serial.port) return;
    try {
      const link = kind === 'ble' ? await openBluetooth() : await openSerial();
      Object.assign(serial, {port: link.port, writer: link.writer, reader: link.reader, closed: link.closed, ready: false});
      setSerialState('起動待ち', true);
      $('serialStatus').textContent = kind === 'ble' ? '接続しました。応答を待っています…' : '接続しました。Arduinoの再起動を待っています…';
      readLoop();
      // Ask again in case the boot banner was missed (or, over Bluetooth, the board was already running).
      setTimeout(() => { if (serial.port && !serial.ready) write('HELLO'); }, link.helloAfter);
      setTimeout(() => { if (serial.port && !serial.ready) $('serialStatus').textContent = '応答がありません。servo_runner か axle_ver2 を書き込んだか、ボーレート115200か確認してください。'; }, link.helloAfter + 2000);
      serial.heartbeat = every(HEARTBEAT_MS, () => write('HB')); // keeps its rate while the page is hidden
    } catch (error) {
      if (error.name !== 'NotFoundError') $('serialStatus').textContent = `接続できませんでした：${error.message}`;
      await disconnect();
    }
  }
  async function disconnect() {
    const {port, writer, reader, closed, heartbeat} = serial;
    heartbeat?.();
    Object.assign(serial, {port: null, writer: null, reader: null, closed: null, heartbeat: null, ready: false, firmware: null, version: null});
    forgetDefinitions();
    try { if (writer) { await writer.write('STOP\n'); } } catch {}
    try { await reader?.cancel(); } catch {}
    try { await writer?.close(); } catch {}
    await Promise.all(closed ?? []);
    try { await port?.close(); } catch {}
    setSerialState('未接続', false); setAck('未接続'); firmwareChanged();
    manual.keys.clear(); manual.sent = 'DRIVE 0 0'; renderManual();
    $('serialStatus').textContent = port ? '切断しました（切断前にSTOPを送信）。' : $('serialStatus').textContent;
  }
  $('serialConnect').onclick = () => connect('usb');
  $('bleConnect').onclick = () => connect('ble');
  $('serialDisconnect').onclick = disconnect;
  if ('serial' in navigator) navigator.serial.addEventListener('disconnect', e => { if (e.target === serial.port) { log('USBが外れました', 'error'); disconnect(); } });
  if ('serial' in navigator || 'bluetooth' in navigator) {
    setSerialState('未接続', false);
    $('serialStatus').textContent = 'Arduinoは USB で、ESP32（axle_ver2）は USB か Bluetooth で接続してください。';
  } else {
    setSerialState('非対応', false);
    $('serialStatus').textContent = 'このブラウザはWeb Serial・Web Bluetoothに対応していません。ChromeまたはEdgeで開いてください。';
  }
  window.addEventListener('pagehide', () => { if (serial.writer) serial.writer.write('STOP\n').catch(() => {}); });

  showEditor(); renderStatus();
  const api = {
    // assignments: style -> command; bodyAssignments: the same style while built up (body swing).
    // colors: style -> colour, for tinting the commands the styles send.
    // The 演奏 icons. list: the playing styles [{id, name, color, hint}]; normal / body: style -> command
    // (body = while built up, with the body swing). assign(style, body, command) is called when an icon's command changes.
    setStyles(list, normal, body, assign) {
      styles = list; assignments = {...normal}; bodyAssignments = {...body}; if (assign) onAssign = assign;
      relabel(); renderTabs(); renderStatus();
    },
    // The playing style judged now (03), lit on its icon; null or 'silence' = none.
    showStyle(id, body = false) {
      const next = id && styles.some(g => g.id === id) ? {id, body: !!body} : null;
      if (next?.id === activeStyle?.id && next?.body === activeStyle?.body) return;
      activeStyle = next;
      for (const row of $('styleRows').children) {
        const group = MOTION_GROUPS.find(g => g.id === row.dataset.group); // none for the idle row
        const on = row.dataset.group ? !!group?.styles.includes(activeStyle?.id) : row.dataset.style === activeStyle?.id;
        row.dataset.active = String(on);
        row.dataset.body = String(on && activeStyle.body);
      }
    },
    // The motion to send for a judged style (03): with grouping on, a style of a motion group sends a motion picked
    // at random from the group's pool, kept while the group (and ふつう / 盛り上がり) goes on, for 3 loops of the motion, 1 of a
    // long one (then another from the same pool: motion-groups.js repickAfterMs); any other style, silence,
    // or a group with nothing runnable sends its own command. Called once per analysis frame (app.js).
    motionFor(style, body, command) {
      const from = poolFor(groups, style, body, runnable), before = picker.key === null ? null : picker.motion;
      const motion = picker.next(from?.key ?? null, from?.pool, performance.now());
      if ((picker.key === null ? null : picker.motion) !== before) markRunning();
      return motion ?? command;
    },
    // {on, pools}: a copy of the motion groups; onGroups(fn) calls fn with it after each change.
    groups() { return {on: groups.on, pools: Object.fromEntries(MOTION_GROUPS.map(g => [g.id, {normal: [...groups.pools[g.id].normal], body: [...groups.pools[g.id].body]}])), idle: [...groups.idle]}; },
    onGroups(fn) { groupListeners.push(fn); },
    // Called with every live decision; sends only on change and only when linked.
    // silent: the input is silent (idle above: a head shake now and then while STOP).
    fromGuitar(command, {silent = false} = {}) {
      if (manual.on) { lastGuitar = null; return; } // manual drive has the robot
      if (playMode) { lastGuitar = null; return; } // 06 has the robot
      if (!$('guitarLink').checked) { lastGuitar = null; noteIdle(false); return; }
      noteIdle(silent && command === 'STOP', '03 奏法');
      if (command === lastGuitar) return;
      lastGuitar = command; cancelSequence();
      const motion = randomFor(command, '03 奏法');
      // A command that cannot run (an error in its code, or not supported by the connected sketch)
      // must not leave the previous motion running on the robot.
      if (!execute(motion, 'ギター判定')) execute('STOP', `ギター判定 ${motion} は実行できないため停止`);
      renderLink();
    },
    // 06 (id 'chord'): the command of the chord being played; sent on change while that
    // play mode is on.
    // exact: as it is, never swapped for a random motion (the game's motions); again: run it again even if it is the
    // one running (a new wrong chord while sitting as low as it goes).
    // idle: the input is silent and STOP is in effect (true), or a pose the game keeps ('keep'): idle motions now and then.
    fromPlayMode(id, command, {exact = false, again = false, idle: quiet = false} = {}) {
      if (playMode !== id) return;
      if (manual.on) { lastPlay = null; return; }
      noteIdle(quiet, PLAY_MODES[id].source);
      if (command === lastPlay && !again) return;
      lastPlay = command; cancelSequence();
      const source = PLAY_MODES[id].source, motion = exact ? command : randomFor(command, `${PLAY_MODES[id].section} ${PLAY_MODES[id].what}`);
      if (!execute(motion, source)) execute('STOP', `${source} ${motion} は実行できないため停止`);
      renderLink();
    },
    stop(source) { cancelSequence(); lastGuitar = lastPlay = null; renderLink(); if (current.command !== 'STOP') execute('STOP', source); },
    // Why this command cannot run now (unset, or not on the connected sketch), or null.
    problem(command) { return command === 'STOP' ? null : unsupported(command); },
    // Play mode `id` on or off; turning one on turns the other off. The command the previous owner of the robot
    // (03, or the other mode) left running stops, and the new owner sends its own on its next frame (the 03 link,
    // if on, sends its judgement again when no mode is left).
    setPlayMode(id, on) {
      const before = playMode, next = on ? id : playMode === id ? null : playMode;
      if (next === before) return;
      playMode = next; lastGuitar = lastPlay = null;
      const leftBy = before ? PLAY_MODES[before].source : 'ギター判定';
      if (current.command !== 'STOP' && current.source === leftBy) execute('STOP', next ? `${PLAY_MODES[next].name}開始` : `${PLAY_MODES[before].name}終了`);
      if (before && next) log(`${PLAY_MODES[before].name}：オフ`);
      log(next ? `${PLAY_MODES[next].name}：オン（03 の判定は送らず、${PLAY_MODES[next].section} の${PLAY_MODES[next].what}の判定を送る）` : `${PLAY_MODES[before].name}：オフ`);
      renderLink();
      playModeListeners.forEach(fn => fn(playMode));
    },
    // Called with the play mode on now ('chord' or null) whenever it changes.
    onPlayMode(fn) { playModeListeners.push(fn); },
    // The parsed program of a command (for the motion diagrams of 06), or null for STOP.
    program(command) { return command === 'STOP' ? null : compile(command); },
    // The motion's name (its first comment), as on the 05 tabs.
    caption(command) { return command === 'STOP' ? '停止' : caption(command); },
    onPrograms(fn) { programListeners.push(fn); },
  };

  // ---------- random motion (01) ----------
  // While on, a command judged from the playing (03 with its link on, or 06 in chord mode) is swapped for a
  // motion of 05 picked at random (any the connected sketch can run, not the one running now when there is a choice):
  // the playing still decides when the motion changes, but nobody knows which motion comes. Silence stays STOP.
  // Only the motion running now is shown.
  function renderRandom() {
    const command = random.on && current.command !== 'STOP' && random.sent === current.command ? current.command : null, count = randomPool().length;
    $('randomToggle').textContent = random.on ? 'ランダム動作をやめる' : 'ランダム動作を始める';
    $('randomToggle').setAttribute('aria-pressed', String(random.on));
    $('randomNow').dataset.on = String(!!command);
    $('randomLetter').textContent = command ?? '?';
    $('randomLetter').dataset.long = String((command ?? '').length > 4);
    $('randomLabel').textContent = command ? `いま実行中（${random.from}の判定 ${random.judged} の代わり）` : 'いま実行中';
    $('randomName').textContent = command ? caption(command) : !random.on ? '止まっています' : manual.on ? '手動操作中は動きません' : '演奏を待っています';
    const source = playMode ? `${PLAY_MODES[playMode].section} の${PLAY_MODES[playMode].what}` : '03 の奏法';
    $('randomStatus').textContent = !count ? '動かせる動きがありません（05 の動作コードと接続中のスケッチを確認してください）'
      : random.on ? `${source}の判定が変わるたびに、05 の ${count} 個の動きからランダムに選んで送ります（無音は STOP）。${serial.writer ? '' : '（未接続：送信はしません）'}`
      : `オンにすると、演奏で判定されたコマンドの代わりに、05 の ${count} 個の動きからランダムに選んだ動きを送ります。`;
    $('randomStatus').dataset.warn = String(!count);
  }
  $('randomToggle').onclick = () => {
    random.on = !random.on; random.judged = random.sent = null;
    // The playing must reach the robot: with no play mode on, the 03 link is turned on.
    if (random.on && !playMode && !$('guitarLink').checked) { $('guitarLink').checked = true; $('guitarLink').onchange(); }
    lastGuitar = lastPlay = null; // the next judgement is sent again, now picked at random (or as judged)
    log(random.on ? 'ランダム動作：オン（判定されたコマンドの代わりにランダムな動きを送る）' : 'ランダム動作：オフ');
    if (!random.on && current.command !== 'STOP') execute('STOP', 'ランダム動作を終了');
    renderLink();
  };
  api.onPrograms(renderRandom);
  randomReady = true; renderRandom();
  // Grouping on / off (05 「演奏と動き」). Off: every style sends its own command again, as chosen in 03.
  $('groupOn').checked = groups.on;
  $('groupOn').onchange = () => {
    groups.on = $('groupOn').checked;
    log(groups.on ? '演奏の3分類：オン（激しい・落ち着いた・カッティングは分類の動きからランダム）' : '演奏の3分類：オフ（奏法ごとのコマンドを送る）');
    saveGroups();
  };
  return api;
}
