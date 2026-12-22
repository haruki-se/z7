import test from 'node:test';
import assert from 'node:assert/strict';
import {BODY, BODY_DRIVE, COMMAND_IDS, COMMAND_SETS, DEFAULT_PROGRAMS, KEPT_MOTIONS, LETTERS, LETTER_NAMES, LETTER_PROGRAMS, NEW_PROGRAMS, keptCommand, MAX_LINE, MODES, REPLACED_DEFAULTS, MotionPlayer, commandParts, commandSet, findCommand, firmwareProblem, isEmptyProgram, loopMs, parseMotionCode, renamedCommand, setCommands, shortLabel, stepPose, storesPrograms, toWire, canDrive, driveLine, REPLACED_GAME_PROGRAMS, idleRole, STANCE} from '../motion.js';
import {DEFAULT_GROUP_POOLS} from '../motion-groups.js';

// Mirrors parseToken() in firmware/servo_runner/servo_runner.ino (and z7ParseOp() in firmware/axle_ver2/z7_link.h).
const FIRMWARE_TOKEN = /^(D(\d+)|A([1-4]|\*):(\d+)(:(\d+))?|W([1-4]|\*):(-?\d+))$/;
// The command: a name of letters, digits and _ (up to 15; servo_runner version 2, axle_ver2 version 11).
const NAME = /^[A-Za-z0-9_]{1,15}$/;
const firmwareAccepts = line => {
  const [run, name, loop, ...tokens] = line.split(' ');
  return run === 'RUN' && NAME.test(name) && /^[01]$/.test(loop) && tokens.length <= 24 && line.length <= MAX_LINE &&
    tokens.every(t => { const m = FIRMWARE_TOKEN.exec(t); if (!m) return false;
      if (m[2]) return +m[2] >= 10 && +m[2] <= 10000;
      if (m[4]) return +m[4] <= 180 && (m[6] === undefined || +m[6] <= 5000);
      return Math.abs(+m[8]) <= 100; });
};

test('Japanese and English keywords, servo lists, all, comments', () => {
  const p = parseMotionCode('# 歩く\n角度 1,4 60 200\nangle all 90\n車輪 全部 -50 # 後退\nwheel 2 30\n待つ 300', {loop: true});
  assert.deepEqual(p.errors, []);
  assert.equal(toWire('Groove_01', p), 'RUN Groove_01 1 A1:60:200 A4:60:200 A*:90 W*:-50 W2:30 D300');
  assert.equal(p.totalWait, 300);
});
test('errors name the line and the expected form', () => {
  const p = parseMotionCode('角度 5 90\n車輪 1 150\n待つ\nジャンプ', {loop: false});
  assert.deepEqual(p.errors.map(e => e.line), [1, 2, 3, 4]);
  assert.throws(() => toWire('Groove_01', p));
  assert(parseMotionCode('車輪 全部 50', {loop: true}).errors.some(e => e.message.includes('待つ')), 'loop without wait would spin');
  assert.equal(parseMotionCode('車輪 全部 50', {loop: false}).errors.length, 0);
  assert(parseMotionCode(Array(25).fill('待つ 10').join('\n')).errors.length);
  for (const id of ['AA', 'A', 'Hype_27', 'hype_01']) assert.throws(() => toWire(id, parseMotionCode('待つ 100')), id);
});
// Mirrors z7HandleRun() in firmware/axle_ver2/z7_link.h: exactly one M<key> or Ma<key> token
// (a = body swing from version 2, key k from version 3, key j and letters I-Z from version 4, key v from version 5, key h from version 6,
// Ma alone = the body swing only from version 9), or from version 7 角度 / 車輪 / 待つ tokens as servo_runner reads them.
// axle_ver2 from version 10 also takes the token S (揺らし) right after the loop flag; servo_runner never does.
// Until version 10 the command is one letter A-Z; from version 11 a name (NAME), and a mode may end in :<speed 25-300>.
const axleAccepts = (line, version = 12) => {
  const name = line.split(' ')[1];
  // B<0-180>[:<0-5000>] (ボディ, version 12): checked here, then read like a wait (D10) by the servo_runner rules below.
  if (/ B/.test(line)) {
    if (version < 12) return false;
    let ok = true;
    line = line.replace(/ B(\d+)(?::(\d+))?(?= |$)/g, (_, deg, ms) => { ok &&= +deg <= 180 && (ms === undefined || +ms <= 5000); return ' D10'; });
    if (!ok || / B/.test(line)) return false;
  }
  if (version >= 11 ? !NAME.test(name) : !/^[A-Z]$/.test(name)) return false;
  line = line.replace(/^RUN \S+ /, 'RUN X ');
  if (version >= 10) line = line.replace(/^(RUN X [01]) S /, '$1 ');
  if (version >= 7 && !/ Ma?[a-z]?(:\d+)?$/.test(line) && line.split(' ').length > 3) return firmwareAccepts(line);
  const speed = / M[a-z]*:(\d+)$/.exec(line);
  if (speed && !(version >= 11 && +speed[1] >= 25 && +speed[1] <= 300)) return false;
  line = line.replace(/:\d+$/, '');
  const letter = name <= 'H' || version >= 4;
  if (/^RUN X [01] Ma$/.test(line)) return version >= 9 && letter;
  const m = /^RUN X [01] M(a?)([bwszkjvh])$/.exec(line);
  return !!m && letter && (!m[1] || version >= 2) && (m[2] !== 'k' || version >= 3) &&
    (m[2] !== 'j' || version >= 4) && (m[2] !== 'v' || version >= 5) && (m[2] !== 'h' || version >= 6) && Object.hasOwn(MODES, m[1] + m[2]);
};

test('every default program compiles to a line its firmware accepts', () => {
  for (const id of COMMAND_IDS) {
    const program = parseMotionCode(DEFAULT_PROGRAMS[id].code, {loop: DEFAULT_PROGRAMS[id].loop});
    if (isEmptyProgram(program)) continue;  // free slot: never sent
    const line = toWire(id, program);
    const bodyAngle = program.ops.some(o => o.type === 'body');
    assert(program.mode || program.body || bodyAngle ? axleAccepts(line) : firmwareAccepts(line) && axleAccepts(line), `${id}: ${line}`);
  }
});
test('sketch check agrees with what each firmware accepts; unknown sketches are not checked', () => {
  const programs = [...COMMAND_IDS.map(id => DEFAULT_PROGRAMS[id]), {code: 'モード z', loop: false}, {code: 'モード w', loop: true}, {code: 'モード az', loop: true}, {code: 'モード ab 150', loop: true}, {code: '角度 1,4 60 200\n待つ 300', loop: true}, {code: '', loop: false}];
  for (const {code, loop} of programs) {
    const program = parseMotionCode(code, {loop}), line = toWire('Groove_01', program);
    assert.equal(firmwareProblem(program, 'servo_runner', '2', 'Groove_01') === null, firmwareAccepts(line), `servo_runner: ${line}`);
    // An empty program is never sent (05 shows it as 未設定), and axle_ver2 7 answers ERR empty program.
    for (const version of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12']) if (!(Number(version) >= 7 && isEmptyProgram(program))) assert.equal(firmwareProblem(program, 'axle_ver2', version, 'Groove_01') === null, axleAccepts(line, Number(version)), `axle_ver2 ${version}: ${line}`);
  }
  // Commands by name need axle_ver2 11 (servo_runner 2); so does the speed of a mode.
  assert.match(firmwareProblem(parseMotionCode('モード w'), 'axle_ver2', '10', 'Hype_01'), /名前のコマンド.*check_sketch\.py --upload/);
  assert.equal(firmwareProblem(parseMotionCode('モード w'), 'axle_ver2', '11', 'Hype_01'), null);
  assert.match(firmwareProblem(parseMotionCode('待つ 100'), 'servo_runner', '1', 'Hype_01'), /名前のコマンド/);
  assert.equal(firmwareProblem(parseMotionCode('待つ 100'), 'servo_runner', '2', 'Hype_01'), null);
  assert.match(firmwareProblem(parseMotionCode('モード ab 150'), 'axle_ver2', '10'), /速さ付きのモード/);
  assert.match(firmwareProblem(parseMotionCode('モード j'), 'axle_ver2', '3'), /モード j に対応していません/);
  assert.match(firmwareProblem(parseMotionCode('モード av'), 'axle_ver2', '4'), /モード v に対応していません/);
  assert.match(firmwareProblem(parseMotionCode('モード h'), 'axle_ver2', '5'), /モード h に対応していません/);
  assert.match(firmwareProblem(parseMotionCode('モード a'), 'axle_ver2', '8'), /モード a に対応していません.*check_sketch\.py --upload/);
  assert.equal(firmwareProblem(parseMotionCode('モード a'), 'axle_ver2', '9'), null);
  assert.match(firmwareProblem(parseMotionCode('モード ab'), 'axle_ver2', '1'), /check_sketch\.py --upload/, 'old sketch: rewrite it');
  assert.match(firmwareProblem(parseMotionCode('モード ab'), 'axle_ver2', null), /版 不明/);
  assert.match(firmwareProblem(parseMotionCode('モード k'), 'axle_ver2', '2'), /モード k に対応していません.*check_sketch\.py --upload/);
  assert.match(firmwareProblem(parseMotionCode('モード ak'), 'axle_ver2', '2'), /モード k/);
  assert.match(firmwareProblem(parseMotionCode('モード b'), 'servo_runner'), /axle_ver2/);
  assert.match(firmwareProblem(parseMotionCode('車輪 全部 0', {loop: false}), 'axle_ver2'), /角度・車輪・待つ.*check_sketch\.py --upload/);
  assert.equal(firmwareProblem(parseMotionCode('車輪 全部 0', {loop: false}), 'axle_ver2', '7'), null);
  for (const firmware of ['pendulum', null, undefined]) assert.equal(firmwareProblem(parseMotionCode('モード b'), firmware), null, String(firmware));
  assert.equal(firmwareProblem(parseMotionCode('角度 9 90'), 'axle_ver2'), null, 'code errors are reported by the parser, not here');
});
test('lifting one front leg, the rear leg on that side steps forward first so the robot does not tip over', () => {
  // [front servo, rear servo on the same side, the rear leg's forward direction] (page order 1 左前 2 右前 3 左後 4 右後, stance 60/60/120/120)
  const sides = [[0, 2, -1], [1, 3, 1]];
  for (const id of [LETTER_NAMES.H, LETTER_NAMES.O, LETTER_NAMES.X, 'Chill_10']) {  // 顔を洗う, ネコパンチ, じゃれる, 毛づくろい
    const ops = parseMotionCode(DEFAULT_PROGRAMS[id].code).ops.filter(o => o.type === 'angle');
    let lifts = 0;
    for (const [front, rear, forward] of sides) {
      const lift = ops.findIndex(o => o.servo === front && o.deg !== 60);
      if (lift < 0) continue;
      lifts++;
      const brace = ops.findIndex(o => o.servo === rear && Math.sign(o.deg - 120) === forward);
      assert(brace >= 0 && brace < lift, `${id}: servo ${rear + 1} steps forward before servo ${front + 1} lifts`);
      assert.equal(Math.abs(ops[brace].deg - 120), 20, `${id}: a 20° step, as the sketch's balanceAngle`);
    }
    assert(lifts, id);
  }
  // The simulator's preview of mode h steps 右後 (servo 4) forward with 右前 (servo 2) raised.
  const h = parseMotionCode(MODES.h.preview).ops;
  assert(h.some(o => o.servo === 3 && o.deg > 90) && h.some(o => o.servo === 1 && o.deg > 90));
});
// The motion set of 2026-12-18 (26 motions, letters A-Z until 2026-12-21): the four motions kept from the set before,
// then 22 new ones. Since 2026-12-21 they are commands by name among 27 more (the next test).
test('motion set of 2026-12-18: the kept motions on A-D, then 22 new ones written in 動作コード', () => {
  assert.equal(LETTERS.length, 26);
  assert.deepEqual(Object.keys(LETTER_PROGRAMS), [...LETTERS]);
  assert.deepEqual(KEPT_MOTIONS, {K: 'A', T: 'B', Z: 'C', D: 'D'});
  assert.equal(keptCommand('K'), 'A'); assert.equal(keptCommand('M'), null); assert.equal(keptCommand('STOP'), 'STOP');
  const modes = LETTERS.map(letter => parseMotionCode(LETTER_PROGRAMS[letter].code).mode);
  // A 伸び (az), B ボディ揺らしだけ (a), D 4本同時に上下＋揺らし (ab): sketch modes; C and E-Z 動作コード.
  assert.deepEqual(modes, ['az', 'a', null, 'ab', ...Array(22).fill(null)]);
  // C 前へ出て伸び: both front legs 60° forward (左前 60 -> 0, 右前 60 -> 120), the same on both sides.
  const c = parseMotionCode(LETTER_PROGRAMS.C.code).ops;
  assert(c.some(o => o.servo === 0 && o.deg === 0) && c.some(o => o.servo === 1 && o.deg === 120));
  for (const letter of LETTERS.filter((id, i) => !modes[i])) {
    const program = parseMotionCode(LETTER_PROGRAMS[letter].code, {loop: LETTER_PROGRAMS[letter].loop});
    assert(!isEmptyProgram(program) && !program.errors.length && program.loop, letter);
    assert(/^# [^：\n]+：/.test(LETTER_PROGRAMS[letter].code), `${letter}: starts with "# <name>：" (its name in 05)`);
    for (const op of program.ops) if (op.type === 'angle') assert(op.deg >= 0 && op.deg <= 180, letter);
  }
  assert.equal(new Set(LETTERS.map(letter => LETTER_PROGRAMS[letter].code.split('：')[0])).size, 26, 'twenty-six different names');
  for (const key of ['ab', 'aw', 'as', 'az', 'ak', 'aj', 'av', 'ah']) assert(MODES[key].body && MODES[key].preview === MODES[key.slice(1)].preview, key);
});
// Since 2026-12-21: commands named by the playing they are made for (Hype 激しい, Chill 落ち着いた, Groove カッティング;
// ...Up = built up, swinging the body), the 26 motions of before first in their set, then 27 new ones.
const legDps = code => {
  const at = [60, 60, 120, 120]; let max = 0;
  for (const op of parseMotionCode(code).ops) if (op.type === 'angle') for (const i of op.servo < 0 ? [0, 1, 2, 3] : [op.servo]) {
    if (op.ms) max = Math.max(max, Math.abs(op.deg - at[i]) / op.ms * 1000);
    at[i] = op.deg;
  }
  return max;
};
const maxWheel = code => Math.max(0, ...parseMotionCode(code).ops.filter(o => o.type === 'wheel').map(o => Math.abs(o.speed)));
test('commands by name: six sets, the motions of before first, 3 new for each style and 6 new for each style built up', () => {
  assert.deepEqual(COMMAND_SETS.map(s => s.prefix), ['Hype', 'HypeUp', 'Chill', 'ChillUp', 'Groove', 'GrooveUp', 'Game', 'Idle']);
  assert.deepEqual(COMMAND_SETS.map(s => setCommands(s.id).length), [9, 9, 11, 9, 7, 8, 7, 5]);
  assert.equal(COMMAND_IDS.length, 65);
  assert.deepEqual(Object.keys(DEFAULT_PROGRAMS), [...COMMAND_IDS]);
  assert.deepEqual(COMMAND_SETS.filter(s => s.group).map(s => NEW_PROGRAMS[s.id].length), [3, 6, 3, 6, 3, 6]);
  assert.deepEqual(commandParts('HypeUp_09'), {set: 'hypeUp', number: 9});
  for (const bad of ['Hype_10', 'Hype_1', 'Chill_12', 'A', 'STOP', null]) assert.equal(commandParts(bad), null, String(bad));
  assert.equal(commandSet('GrooveUp_02').name, 'カッティングの盛り上がり');
  assert.equal(shortLabel('Hype_03'), 'H03'); assert.equal(shortLabel('ChillUp_01'), 'C↑01'); assert.equal(shortLabel('STOP'), 'STOP');
  assert.equal(shortLabel('Game_01'), 'Gm01'); assert.equal(shortLabel('Idle_01'), 'Id01');
  assert.equal(findCommand('hypeup_01'), 'HypeUp_01'); assert.equal(findCommand('hype01'), null);
  // The letters of before: each is its old motion under a name of the set it was in (the pools of 2026-12-18).
  assert.deepEqual(Object.keys(LETTER_NAMES).sort(), [...LETTERS]);
  assert.equal(new Set(Object.values(LETTER_NAMES)).size, 26);
  for (const letter of LETTERS) assert.equal(DEFAULT_PROGRAMS[LETTER_NAMES[letter]].code, LETTER_PROGRAMS[letter].code, letter);
  assert.equal(renamedCommand('J'), 'Hype_03'); assert.equal(renamedCommand('A'), 'ChillUp_01'); assert.equal(renamedCommand('X'), 'GrooveUp_02');
  assert.equal(renamedCommand('STOP'), 'STOP'); assert.equal(renamedCommand('?'), null);
  assert.equal(new Set(COMMAND_IDS.map(id => DEFAULT_PROGRAMS[id].code.split('：')[0])).size, 65, 'all different names');
  for (const set of COMMAND_SETS) for (const id of setCommands(set.id)) {
    const {code, loop} = DEFAULT_PROGRAMS[id], program = parseMotionCode(code, {loop});
    assert.deepEqual(program.errors, [], id);
    assert((set.group ? program.loop : !program.loop) && !isEmptyProgram(program), id); // the game's and the idle one: once
    assert(/^# [^：\n]+：/.test(code), `${id}: starts with "# <name>：" (its name in 05)`);
    // Every ...Up command swings the body (揺らし, or a mode with a); the new ones of the other sets do not.
    const swings = program.body || !!MODES[program.mode]?.body;
    if (set.kind === 'body') assert(swings, `${id} swings the body`);
    for (const op of program.ops) if (op.type === 'angle') assert(op.deg >= 0 && op.deg <= 180, id);
    assert(legDps(code) <= 480, `${id}: legs at most 480°/s (${legDps(code).toFixed(0)})`);
    // Commands by name: axle_ver2 from version 11 (ボディ: 12).
    const need = program.ops.some(o => o.type === 'body') ? 12 : 11;
    assert.equal(firmwareProblem(program, 'axle_ver2', String(need), id), null, id);
    assert.match(firmwareProblem(program, 'axle_ver2', String(need - 1), id), /check_sketch\.py --upload/, id);
    assert(toWire(id, program).length <= MAX_LINE, id);
  }
  // The new ones, made for their playing: Hype fast and big (quick legs or tires near full speed), Chill slow (legs at most
  // 100°/s, tires at most 35), Groove on a beat (a loop under 2 s, moves of 250 ms at most).
  const fresh = set => setCommands(set).slice(-NEW_PROGRAMS[set].length);
  for (const set of ['hype', 'hypeUp']) for (const id of fresh(set)) {
    const code = DEFAULT_PROGRAMS[id].code, program = parseMotionCode(code);
    if (!program.mode) assert(legDps(code) >= 250 || maxWheel(code) >= 90, `${id} is fast`);
  }
  for (const set of ['chill', 'chillUp']) for (const id of fresh(set)) {
    const code = DEFAULT_PROGRAMS[id].code;
    assert(legDps(code) <= 100 && maxWheel(code) <= 35, `${id} is slow`);
  }
  for (const set of ['groove', 'grooveUp']) for (const id of fresh(set)) {
    const program = parseMotionCode(DEFAULT_PROGRAMS[id].code);
    assert(loopMs(program) > 0 && loopMs(program) <= 2000, `${id}: a loop of ${loopMs(program)} ms`);
    for (const op of program.ops) if (op.type === 'angle') assert(op.ms <= 250, id);
  }
  for (const id of [...fresh('hype'), ...fresh('chill'), ...fresh('groove')]) assert(!parseMotionCode(DEFAULT_PROGRAMS[id].code).body, `${id}: no swing (ふつう)`);
});
// The new motions use the tires (driving and turning). Every one comes back to where it started, facing the same way,
// at the end of each loop (on request, 2026-12-18: Q S Z used to walk off, turn round or draw a figure eight). The
// track width was not measured, so the path is followed for several: a motion comes back only if its turns are undone
// by the same turns the other way, whatever angle they make on the robot.
test('motion set of 2026-12-18: many use the tires, and every one comes back where it started', () => {
  // Differential drive: left = tires 1 and 3, right = 2 and 4; 車輪 100 = 100 mm/s (axle_ver2 programWheelMmS).
  const endPose = (id, track, code = DEFAULT_PROGRAMS[id].code) => {
    const speed = [0, 0, 0, 0];
    let x = 0, y = 0, heading = 0;
    for (const op of parseMotionCode(code).ops) {
      if (op.type === 'wheel') for (const s of op.servo < 0 ? [0, 1, 2, 3] : [op.servo]) speed[s] = op.speed;
      if (op.type === 'wait') for (let t = 0; t < op.ms; t += 5) {
        const left = (speed[0] + speed[2]) / 2, right = (speed[1] + speed[3]) / 2, dt = Math.min(5, op.ms - t) / 1000;
        x += Math.cos(heading) * (left + right) / 2 * dt; y += Math.sin(heading) * (left + right) / 2 * dt;
        heading += (left - right) / track * dt;
      }
    }
    return {mm: Math.hypot(x, y), degrees: heading * 180 / Math.PI, wheels: speed};
  };
  const driving = COMMAND_IDS.filter(id => parseMotionCode(DEFAULT_PROGRAMS[id].code).ops.some(o => o.type === 'wheel'));
  assert(driving.length >= 24, `${driving.length} use the tires`);
  for (const id of driving) {
    for (const track of [80, 120, 180]) {
      const {mm, degrees} = endPose(id, track);
      assert(mm < 1 && Math.abs(degrees) < 1, `${id} (track ${track} mm): ends ${mm.toFixed(1)} mm away, turned ${degrees.toFixed(1)}°`);
    }
    // やんのかステップ's four hops follow each other without a stop (its last hop runs into the first of the next loop).
    if (id !== LETTER_NAMES.N) assert.deepEqual(endPose(id, 120).wheels, [0, 0, 0, 0], `${id}: the tires stop at the end of the loop`);
  }
  // Q S Z (until 2026-12-21) drive or turn, but come back: とことこ walks forward and back, くるっと turns right and back
  // left, 見回り goes out on arcs and back.
  for (const letter of 'QSZ') assert(driving.includes(LETTER_NAMES[letter]), letter);
  // The defaults they replaced (a saved copy of one takes the default of now, robot-ui.js) did not come back.
  assert.deepEqual(Object.keys(REPLACED_DEFAULTS), [...'FGLNQSXZ']);
  for (const [id, codes] of Object.entries(REPLACED_DEFAULTS)) for (const code of codes) {
    assert.equal(parseMotionCode(code).errors.length, 0, id);
    assert.notEqual(code, LETTER_PROGRAMS[id].code, id);
  }
  for (const id of 'FQSZ') {
    const {mm, degrees} = endPose(null, 120, REPLACED_DEFAULTS[id][0]);
    assert(mm > 5 || Math.abs(degrees) > 5, `${id}: the old default moved away (${mm.toFixed(0)} mm, ${degrees.toFixed(0)}°)`);
  }
  // Turning on the spot: G and X turn right and back left; L and V look left and right (letters until 2026-12-21).
  for (const id of [...'GLVX'].map(letter => LETTER_NAMES[letter]))
    assert(parseMotionCode(DEFAULT_PROGRAMS[id].code).ops.some(o => o.type === 'wheel' && o.servo === 0 && o.speed > 0) &&
      parseMotionCode(DEFAULT_PROGRAMS[id].code).ops.some(o => o.type === 'wheel' && o.servo === 0 && o.speed < 0), id);
});
test('simulator: a body mode swings the body servo with each pose; other commands return it to the initial angle', () => {
  const player = new MotionPlayer();
  assert.equal(player.update(0).body, BODY.initial);
  player.run('E', parseMotionCode('モード ab'), 1000);
  assert.equal(player.update(1250).body, BODY.plus, 'first pose: plus end, in the same time as the legs (250 ms)');
  assert.equal(player.update(1550).body, BODY.minus, 'second pose: minus end');
  const legs = player.update(1600).angles;
  player.run('A', parseMotionCode('モード b'), 1600);
  assert.deepEqual(player.update(1600).angles, legs, 'switching E -> A keeps the legs where they are');
  assert(Math.abs(player.update(1600 + (BODY.initial - BODY.minus) / BODY.speed * 1000).body - BODY.initial) < 1e-9, 'back at bodySpeed');
  player.run('E', parseMotionCode('モード ab'), 3000);
  player.stop(3100);
  assert.equal(player.update(10000).body, BODY.initial, 'STOP returns the body');
});
test('モード: one line, known keys only, needs no wait, previews in the simulator', () => {
  const p = parseMotionCode('# メモ\nモード S', {loop: true});
  assert.deepEqual(p.errors, []);
  assert.equal(toWire('Groove_03', p), 'RUN Groove_03 1 Ms');
  // A speed (25-300%, % optional): the sketch runs the mode that much faster or slower (axle_ver2 11).
  const fast = parseMotionCode('モード ab 150');
  assert.deepEqual([fast.mode, fast.tempo], ['ab', 150]);
  assert.equal(toWire('Hype_04', fast), 'RUN Hype_04 1 Mab:150');
  assert.equal(parseMotionCode('モード ab 50%').tempo, 50);
  assert.equal(parseMotionCode('モード ab').tempo, 100);
  assert.equal(parseMotionCode('待つ 100').tempo, 100);
  for (const bad of ['モード ab 20', 'モード ab 301', 'モード ab fast', 'モード ab 100 1']) assert(parseMotionCode(bad).errors.length, bad);
  assert.equal(loopMs(parseMotionCode('モード ab 50')), 2 * 2 * MODES.ab.pose.interval, 'half the speed: twice the time');
  assert.equal(loopMs(parseMotionCode('モード ab 200')), MODES.ab.pose.interval);
  assert.equal(parseMotionCode('mode z').mode, 'z');
  assert(parseMotionCode('モード q').errors.length, 'unknown key');
  assert(parseMotionCode('モード').errors.length, 'missing key');
  assert(parseMotionCode('モード b\n待つ 100').errors.some(e => e.message.includes('1行')), 'cannot mix');
  for (const key of Object.keys(MODES)) assert.deepEqual(parseMotionCode(MODES[key].preview, {loop: true}).errors, [], key);
  const player = new MotionPlayer();
  player.run('A', parseMotionCode('モード b'), 0);
  const s = player.update(250);
  assert.equal(s.running, true); assert.equal(s.command, 'A'); assert.equal(s.angles[1], 150);
  // At half the speed the same pose takes twice as long, body swing included.
  player.run('A', parseMotionCode('モード ab 50'), 1000);
  assert.equal(player.update(1250).angles[1] < 150, true, 'not there yet at 250 ms');
  assert.equal(player.update(1500).angles[1], 150);
  assert.equal(player.update(1500).body, BODY.plus);
});
test('player: ramps angles without blocking, waits, loops, and stops wheels on STOP', () => {
  const player = new MotionPlayer();
  player.run('A', parseMotionCode('車輪 全部 60\n角度 1 0 1000\n待つ 500\n車輪 全部 -20\n待つ 500', {loop: true}), 0);
  let s = player.update(250);
  assert.deepEqual(s.wheels, [60, 60, 60, 60]);
  assert(Math.abs(s.angles[0] - 67.5) < 1e-9, 'quarter of the ramp');
  s = player.update(600); assert.equal(s.wheels[0], -20);
  s = player.update(1050); assert.equal(s.wheels[0], 60, 'looped'); assert.equal(s.angles[0], 0);
  player.stop(1100); s = player.update(1200);
  assert.deepEqual(s.wheels, [0, 0, 0, 0]); assert.equal(s.angles[0], 0, 'STOP keeps leg angles');
  player.run('B', parseMotionCode('角度 全部 120', {loop: false}), 1300);
  s = player.update(1400); assert.equal(s.running, false); assert.deepEqual(s.angles, [120, 120, 120, 120]);
});
test('preview kinematics: equal wheels go straight, opposite wheels spin in place', () => {
  let pose = {x: 0, y: 0, heading: 0};
  for (let i = 0; i < 10; i++) pose = stepPose(pose, [50, 50, 50, 50], .1);
  assert(pose.x > 0 && Math.abs(pose.y) < 1e-9 && pose.heading === 0);
  pose = stepPose({x: 0, y: 0, heading: 0}, [50, -50, 50, -50], .1);
  assert(Math.abs(pose.x) < 1e-9 && pose.heading > 0);
});

test('axle_ver2 version 7 keeps 動作コード (DEF once, then RUN <command>); other sketches do not', () => {
  assert(storesPrograms('axle_ver2', '7'));
  for (const [firmware, version] of [['axle_ver2', '6'], ['axle_ver2', null], ['servo_runner', '1'], ['pendulum', '9'], [null, null]])
    assert(!storesPrograms(firmware, version), `${firmware} ${version}`);
  // The DEF line is the RUN line with another first word: z7HandleDef() reads the same "<command> <loop> <tokens>".
  const line = toWire('Chill_03', parseMotionCode(DEFAULT_PROGRAMS.Chill_03.code));
  assert(line.replace(/^RUN /, 'DEF ').startsWith('DEF Chill_03 1 A1:45:250 '));
  assert(MAX_LINE + 1 < 320, 'fits the sketch line buffer (z7_link.h Z7Input.line) with its newline');
  // The sketch keeps up to Z7_MAX_PROGRAMS (96) programs: every command fits.
  assert(COMMAND_IDS.length <= 96);
});

test('manual drive (WASD): axle_ver2 from version 8; the DRIVE line the sketch reads (z7HandleDrive)', () => {
  assert(canDrive('axle_ver2', '8'));
  for (const [firmware, version] of [['axle_ver2', '7'], ['servo_runner', '1'], [null, null]]) assert(!canDrive(firmware, version));
  const line = keys => driveLine(new Set(keys), 60);
  assert.equal(line(''), 'DRIVE 0 0');
  assert.equal(line('w'), 'DRIVE 60 0');
  assert.equal(line('s'), 'DRIVE -60 0');
  assert.equal(line('a'), 'DRIVE 0 -42');
  assert.equal(line('d'), 'DRIVE 0 42');
  assert.equal(line('wd'), 'DRIVE 60 21', 'W + D: forward, curving right');
  assert.equal(line('ws'), 'DRIVE 0 0', 'opposite keys cancel');
  for (const keys of ['', 'w', 'a', 'wd', 'sa']) for (const speed of [0, 20, 100, 150])
    assert.match(driveLine(new Set(keys), speed), /^DRIVE (0|-?[1-9]\d?|-?100) (0|-?[1-9]\d?|-?100)$/);
});

test('mode a (axle_ver2 9): the legs keep the stance and only the body swings between its ends', () => {
  const player = new MotionPlayer();
  player.run('Chill_01', parseMotionCode(DEFAULT_PROGRAMS.Chill_01.code), 0);
  const seen = new Set();
  for (let t = 0; t <= 3000; t += 10) { const s = player.update(t); seen.add(Math.round(s.body)); assert.deepEqual(s.angles, [90, 90, 90, 90]); }
  assert(Math.max(...seen) >= BODY.plus - 1 && Math.min(...seen) <= BODY.minus + 1, [...seen].join(' '));
  player.stop(3000);
  assert.equal(player.update(6000).body, BODY.initial);
});

test('揺らし: the body swings while a 動作コード runs (axle_ver2 10, token S); every 盛り上がり motion swings', () => {
  const p = parseMotionCode('# x\n揺らし\n車輪 全部 30\n待つ 500\n車輪 全部 0\n待つ 200');
  assert.equal(p.body, true); assert.equal(p.ops.length, 4, '揺らし is not an op');
  assert.equal(toWire('Groove_07', p), 'RUN Groove_07 1 S W*:30 D500 W*:0 D200');
  assert.equal(parseMotionCode('車輪 全部 30\n待つ 500').body, false);
  assert.match(parseMotionCode('揺らし 1\n待つ 100').errors[0].message, /1語だけ/);
  assert.match(parseMotionCode('揺らし\nモード b').errors.at(-1).message, /モードと一緒には/);
  assert.match(parseMotionCode('揺らし').errors[0].message, /モード a/);
  // Only axle_ver2 from version 10 runs it (from 11 by name).
  assert.equal(firmwareProblem(p, 'axle_ver2', 11, 'Groove_07'), null);
  assert.equal(firmwareProblem(p, 'axle_ver2', 10), null);
  assert.match(firmwareProblem(p, 'axle_ver2', 9), /揺らし.*--upload/);
  assert.match(firmwareProblem(p, 'servo_runner', 2, 'Groove_07'), /ボディを揺らせません/);
  assert.equal(firmwareProblem(parseMotionCode('待つ 100'), 'axle_ver2', 9), null);
  // Every motion of a 盛り上がり pool swings the body: a body mode (ab az ah aw) or 揺らし.
  for (const {body} of Object.values(DEFAULT_GROUP_POOLS)) for (const id of body) {
    const q = parseMotionCode(DEFAULT_PROGRAMS[id].code);
    assert(q.body || MODES[q.mode]?.body, `${id} swings the body`);
    assert(toWire(id, q).length <= MAX_LINE, id);
  }
  // The player swings it at the sketch's af / ar beat while the program runs, and brings it back for one without.
  const player = new MotionPlayer();
  player.run('G', p, 0);
  const ends = [0, 1, 2, 3].map(i => player.update(i * BODY_DRIVE.interval + BODY_DRIVE.move).body);
  assert.deepEqual(ends, [BODY.plus, BODY.minus, BODY.plus, BODY.minus]);
  player.run('C', parseMotionCode('待つ 500'), 2000);
  assert.equal(player.update(4000).body, BODY.initial);
});

// The 06 game's reactions (Game, played once): a wrong chord tilts the front to the left and back (Game_01); misses in a
// row sit a step lower each (Game_02-06), legs spread forward and back, tilting from there and staying there; Game_07
// stands up. No tires.
test('ボディ: the body-swing servo to an angle (axle_ver2 12), in the simulator too', () => {
  const p = parseMotionCode('ボディ 70 300\n待つ 500\nbody 45', {loop: false});
  assert.equal(p.errors.length, 0);
  assert.deepEqual(p.ops, [{type: 'body', deg: 70, ms: 300}, {type: 'wait', ms: 500}, {type: 'body', deg: 45, ms: 0}]);
  assert.equal(toWire('Game_01', p), 'RUN Game_01 0 B70:300 D500 B45');
  assert(parseMotionCode(`ボディ ${BODY.plus + 1}`, {loop: false}).errors.length, 'beyond the swing range');
  assert(parseMotionCode(`ボディ ${BODY.minus - 1}`, {loop: false}).errors.length, 'beyond the swing range');
  assert(parseMotionCode('揺らし\nボディ 60\n待つ 100', {loop: false}).errors.length, 'not with 揺らし');
  assert.match(firmwareProblem(p, 'axle_ver2', 11, 'Game_01'), /版 11/);
  assert.equal(firmwareProblem(p, 'axle_ver2', 12, 'Game_01'), null);
  assert(firmwareProblem(p, 'servo_runner', 2, 'Game_01'));
  const player = new MotionPlayer();
  player.run('Game_01', p, 0);
  assert.equal(Math.round(player.update(300).body), 70);
  assert.deepEqual(player.update(300).angles, [90, 90, 90, 90], 'the legs stay');
  player.update(800);
  assert.equal(Math.round(player.update(810).body), 45);
});

test('idle: a head shake with the body-swing servo only, back to its first angle, once', () => {
  assert.deepEqual(setCommands('idle'), ['Idle_01', 'Idle_02', 'Idle_03', 'Idle_04', 'Idle_05']);
  const {code, loop} = DEFAULT_PROGRAMS.Idle_01, p = parseMotionCode(code, {loop});
  assert(!loop && !p.errors.length);
  assert(p.ops.every(o => o.type === 'body' || o.type === 'wait'), 'no legs, no tires');
  const body = p.ops.filter(o => o.type === 'body').map(o => o.deg);
  assert(body.some(d => d > BODY.initial) && body.some(d => d < BODY.initial), 'both ways');
  assert.equal(body.at(-1), BODY.initial, 'back to the first angle');
  assert(p.totalWait <= 1500, 'a short shake');
});

test('idle motions: what each may do to the pose (idleRole)', () => {
  const role = id => idleRole(parseMotionCode(DEFAULT_PROGRAMS[id].code, {loop: DEFAULT_PROGRAMS[id].loop}));
  assert.deepEqual(setCommands('idle').map(role), ['body', 'body', 'down', 'up', 'other'], '首を振る・ボディ揺らし・這いつくばる・起き上がる・前脚を伸ばす');
  for (const id of setCommands('idle')) assert(!DEFAULT_PROGRAMS[id].loop, `${id} plays once`);
  // lying down: slowly (2 s or more), front legs forward and back legs back (lower), and it stays there
  const down = parseMotionCode(DEFAULT_PROGRAMS.Idle_03.code, {loop: false}).ops.filter(o => o.type === 'angle');
  assert(down.every(o => o.ms >= 2000), 'slowly');
  const at = Object.fromEntries(down.map(o => [o.servo, o.deg]));
  assert(at[0] < STANCE[0] - 40 && at[1] > STANCE[1] + 40 && at[2] > STANCE[2] + 40 && at[3] < STANCE[3] - 40, 'spread forward and back');
  // the front legs stretch forward and come back
  const stretch = parseMotionCode(DEFAULT_PROGRAMS.Idle_05.code, {loop: false}).ops.filter(o => o.type === 'angle');
  assert(stretch[0].servo === 0 && stretch[0].deg < STANCE[0] && stretch[1].servo === 1 && stretch[1].deg > STANCE[1], 'front legs forward');
  // other programs
  const of = (code, loop = false) => idleRole(parseMotionCode(code, {loop}));
  assert.equal(of('モード a', true), 'other', 'a mode (mode a stands the legs up first)');
  assert.equal(of('ボディ 60 300\n待つ 300', true), 'other', 'a loop needs STOP to end');
  assert.equal(of('車輪 全部 30\n待つ 300\n車輪 全部 0'), 'other');
  assert.equal(of('角度 1 30 300\n待つ 300'), 'down');
  assert.equal(of('角度 1,2 60 300\n待つ 300'), 'other', 'back to the stance, but not all four legs');
  assert.equal(of('角度 全部 90 300\n角度 1,2 60 300\n角度 3,4 120 300'), 'other', 'moves through another pose');
  assert.equal(of('角度 1,2 60 300\n角度 3,4 120 300'), 'up');
  assert.equal(of(DEFAULT_PROGRAMS.Game_07.code), 'up');
  assert.equal(of(''), null);
});

test('game reactions: a short tilt, five sitting steps that stay, and standing up', () => {
  const end = code => { const at = [60, 60, 120, 120]; for (const op of parseMotionCode(code, {loop: false}).ops) if (op.type === 'angle') for (const i of op.servo < 0 ? [0, 1, 2, 3] : [op.servo]) at[i] = op.deg; return at; };
  const game = setCommands('game');
  assert.deepEqual(game, ['Game_01', 'Game_02', 'Game_03', 'Game_04', 'Game_05', 'Game_06', 'Game_07']);
  for (const id of game) assert(!/車輪/.test(DEFAULT_PROGRAMS[id].code) && !DEFAULT_PROGRAMS[id].loop, id);
  assert.deepEqual(end(DEFAULT_PROGRAMS.Game_01.code), [60, 60, 120, 120], 'the tilt is over in a moment');
  // The tilt: the body-swing servo only (the legs stay), to the right and back to its first angle.
  const ops = id => parseMotionCode(DEFAULT_PROGRAMS[id].code, {loop: false}).ops;
  const bodyOps = id => ops(id).filter(o => o.type === 'body').map(o => o.deg);
  assert.deepEqual(ops('Game_01').filter(o => o.type === 'angle'), [], 'the tilt does not move the legs');
  assert.deepEqual(bodyOps('Game_01'), [70, BODY.initial], 'body to the right, then back');
  const spread = [2, 3, 4, 5, 6].map(n => end(DEFAULT_PROGRAMS[`Game_0${n}`].code));
  spread.forEach((pose, k) => assert.deepEqual(pose, [60 - 10 * (k + 1), 60 + 10 * (k + 1), 120 + 10 * (k + 1), 120 - 10 * (k + 1)], `step ${k + 1} stays, 10° a step`));
  for (const n of [2, 3, 4, 5, 6]) {
    const id = `Game_0${n}`, list = ops(id), firstBody = list.findIndex(o => o.type === 'body');
    assert.deepEqual(bodyOps(id), [70, BODY.initial], `${id}: tilts with the body`);
    assert(list.slice(firstBody).every(o => o.type !== 'angle'), `${id}: the legs stay while it tilts`);
  }
  assert.deepEqual(bodyOps('Game_07'), []);
  assert.deepEqual(end(DEFAULT_PROGRAMS.Game_07.code), [60, 60, 120, 120], 'stands up');
  // The first, too small versions: saved copies of them take the defaults now (robot-ui.js loadPrograms).
  assert.deepEqual(Object.keys(REPLACED_GAME_PROGRAMS), game);
  for (const id of game) for (const old of REPLACED_GAME_PROGRAMS[id]) {
    assert.equal(parseMotionCode(old, {loop: false}).errors.length, 0, id);
    assert.notEqual(JSON.stringify(parseMotionCode(old).ops), JSON.stringify(parseMotionCode(DEFAULT_PROGRAMS[id].code).ops), id);
  }
});
