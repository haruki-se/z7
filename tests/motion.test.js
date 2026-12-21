import test from 'node:test';
import assert from 'node:assert/strict';
import {BODY, BODY_DRIVE, COMMAND_IDS, DEFAULT_PROGRAMS, KEPT_MOTIONS, keptCommand, MAX_LINE, MODES, REPLACED_DEFAULTS, MotionPlayer, firmwareProblem, isEmptyProgram, parseMotionCode, stepPose, storesPrograms, toWire, canDrive, driveLine} from '../motion.js';
import {DEFAULT_GROUP_POOLS} from '../motion-groups.js';

// Mirrors parseToken() in firmware/servo_runner/servo_runner.ino (and z7ParseOp() in firmware/axle_ver2/z7_link.h).
const FIRMWARE_TOKEN = /^(D(\d+)|A([1-4]|\*):(\d+)(:(\d+))?|W([1-4]|\*):(-?\d+))$/;
const firmwareAccepts = line => {
  const [run, letter, loop, ...tokens] = line.split(' ');
  return run === 'RUN' && /^[A-Z]$/.test(letter) && /^[01]$/.test(loop) && tokens.length <= 24 && line.length <= MAX_LINE &&
    tokens.every(t => { const m = FIRMWARE_TOKEN.exec(t); if (!m) return false;
      if (m[2]) return +m[2] >= 10 && +m[2] <= 10000;
      if (m[4]) return +m[4] <= 180 && (m[6] === undefined || +m[6] <= 5000);
      return Math.abs(+m[8]) <= 100; });
};

test('Japanese and English keywords, servo lists, all, comments', () => {
  const p = parseMotionCode('# 歩く\n角度 1,4 60 200\nangle all 90\n車輪 全部 -50 # 後退\nwheel 2 30\n待つ 300', {loop: true});
  assert.deepEqual(p.errors, []);
  assert.equal(toWire('A', p), 'RUN A 1 A1:60:200 A4:60:200 A*:90 W*:-50 W2:30 D300');
  assert.equal(p.totalWait, 300);
});
test('errors name the line and the expected form', () => {
  const p = parseMotionCode('角度 5 90\n車輪 1 150\n待つ\nジャンプ', {loop: false});
  assert.deepEqual(p.errors.map(e => e.line), [1, 2, 3, 4]);
  assert.throws(() => toWire('A', p));
  assert(parseMotionCode('車輪 全部 50', {loop: true}).errors.some(e => e.message.includes('待つ')), 'loop without wait would spin');
  assert.equal(parseMotionCode('車輪 全部 50', {loop: false}).errors.length, 0);
  assert(parseMotionCode(Array(25).fill('待つ 10').join('\n')).errors.length);
  assert.throws(() => toWire('AA', parseMotionCode('待つ 100')));
});
// Mirrors z7HandleRun() in firmware/axle_ver2/z7_link.h: exactly one M<key> or Ma<key> token
// (a = body swing from version 2, key k from version 3, key j and letters I-Z from version 4, key v from version 5, key h from version 6,
// Ma alone = the body swing only from version 9), or from version 7 角度 / 車輪 / 待つ tokens as servo_runner reads them.
// axle_ver2 from version 10 also takes the token S (揺らし) right after the loop flag; servo_runner never does.
const axleAccepts = (line, version = 10) => {
  if (version >= 10) line = line.replace(/^(RUN [A-Z] [01]) S /, '$1 ');
  if (version >= 7 && !/ Ma?[a-z]?$/.test(line) && line.split(' ').length > 3) return firmwareAccepts(line);
  const only = /^RUN ([A-Z]) [01] Ma$/.exec(line);
  if (only) return version >= 9 && (only[1] <= 'H' || version >= 4);
  const m = /^RUN ([A-Z]) [01] M(a?)([bwszkjvh])$/.exec(line);
  return !!m && (m[1] <= 'H' || version >= 4) && (!m[2] || version >= 2) && (m[3] !== 'k' || version >= 3) &&
    (m[3] !== 'j' || version >= 4) && (m[3] !== 'v' || version >= 5) && (m[3] !== 'h' || version >= 6) && Object.hasOwn(MODES, m[2] + m[3]);
};

test('every default program compiles to a line its firmware accepts', () => {
  for (const id of COMMAND_IDS) {
    const program = parseMotionCode(DEFAULT_PROGRAMS[id].code, {loop: DEFAULT_PROGRAMS[id].loop});
    if (isEmptyProgram(program)) continue;  // free slot: never sent
    const line = toWire(id, program);
    assert(program.mode || program.body ? axleAccepts(line) : firmwareAccepts(line) && axleAccepts(line), `${id}: ${line}`);
  }
});
test('sketch check agrees with what each firmware accepts; unknown sketches are not checked', () => {
  const programs = [...COMMAND_IDS.map(id => DEFAULT_PROGRAMS[id]), {code: 'モード z', loop: false}, {code: 'モード w', loop: true}, {code: 'モード az', loop: true}, {code: '角度 1,4 60 200\n待つ 300', loop: true}, {code: '', loop: false}];
  for (const {code, loop} of programs) {
    const program = parseMotionCode(code, {loop}), line = toWire('A', program);
    assert.equal(firmwareProblem(program, 'servo_runner') === null, firmwareAccepts(line), `servo_runner: ${line}`);
    // An empty program is never sent (05 shows it as 未設定), and axle_ver2 7 answers ERR empty program.
    for (const version of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']) if (!(Number(version) >= 7 && isEmptyProgram(program))) assert.equal(firmwareProblem(program, 'axle_ver2', version) === null, axleAccepts(line, Number(version)), `axle_ver2 ${version}: ${line}`);
  }
  for (const version of ['3', '4']) for (const id of ['H', 'I', 'Z']) {
    const program = parseMotionCode('モード w');
    assert.equal(firmwareProblem(program, 'axle_ver2', version, id) === null, axleAccepts(toWire(id, program), Number(version)), `axle_ver2 ${version}: ${id}`);
  }
  assert.match(firmwareProblem(parseMotionCode('モード w'), 'axle_ver2', '3', 'I'), /I〜Z.*check_sketch\.py --upload/);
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
  for (const id of ['H', 'O', 'X']) {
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
// The motion set of 2026-12-18: the four motions kept from the set before, then 22 new ones.
test('motion set of 2026-12-18: the kept motions on A-D, then 22 new ones written in 動作コード', () => {
  assert.equal(COMMAND_IDS.length, 26);
  assert.deepEqual(Object.keys(DEFAULT_PROGRAMS), [...COMMAND_IDS]);
  assert.deepEqual(KEPT_MOTIONS, {K: 'A', T: 'B', Z: 'C', D: 'D'});
  assert.equal(keptCommand('K'), 'A'); assert.equal(keptCommand('M'), null); assert.equal(keptCommand('STOP'), 'STOP');
  const modes = COMMAND_IDS.map(id => parseMotionCode(DEFAULT_PROGRAMS[id].code).mode);
  // A 伸び (az), B ボディ揺らしだけ (a), D 4本同時に上下＋揺らし (ab): sketch modes; C and E-Z 動作コード.
  assert.deepEqual(modes, ['az', 'a', null, 'ab', ...Array(22).fill(null)]);
  // C 前へ出て伸び: both front legs 60° forward (左前 60 -> 0, 右前 60 -> 120), the same on both sides.
  const c = parseMotionCode(DEFAULT_PROGRAMS.C.code).ops;
  assert(c.some(o => o.servo === 0 && o.deg === 0) && c.some(o => o.servo === 1 && o.deg === 120));
  for (const id of COMMAND_IDS.filter((id, i) => !modes[i])) {
    const program = parseMotionCode(DEFAULT_PROGRAMS[id].code, {loop: DEFAULT_PROGRAMS[id].loop});
    assert(!isEmptyProgram(program) && !program.errors.length && program.loop, id);
    assert(/^# [^：\n]+：/.test(DEFAULT_PROGRAMS[id].code), `${id}: starts with "# <name>：" (its name in 05)`);
    // 揺らし (the 盛り上がり ones) from version 10, the others from 7.
    assert.equal(firmwareProblem(program, 'axle_ver2', program.body ? '10' : '7', id), null, id);
    if (program.body) assert.match(firmwareProblem(program, 'axle_ver2', '9', id), /揺らし.*--upload/, id);
    assert.match(firmwareProblem(program, 'axle_ver2', '6', id), /角度・車輪・待つ.*check_sketch\.py --upload/, id);
    for (const op of program.ops) if (op.type === 'angle') assert(op.deg >= 0 && op.deg <= 180, id);
  }
  assert.equal(new Set(COMMAND_IDS.map(id => DEFAULT_PROGRAMS[id].code.split('：')[0])).size, 26, 'twenty-six different names');
  assert.throws(() => toWire('a', parseMotionCode('モード b')));
  assert.equal(toWire('Z', parseMotionCode('モード b')), 'RUN Z 1 Mb');
  assert.equal(toWire('D', parseMotionCode(DEFAULT_PROGRAMS.D.code)), 'RUN D 1 Mab');
  for (const key of ['ab', 'aw', 'as', 'az', 'ak', 'aj', 'av', 'ah']) assert(MODES[key].body && MODES[key].preview === MODES[key.slice(1)].preview, key);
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
  assert(driving.length >= 14, `${driving.length} use the tires`);
  for (const id of driving) {
    for (const track of [80, 120, 180]) {
      const {mm, degrees} = endPose(id, track);
      assert(mm < 1 && Math.abs(degrees) < 1, `${id} (track ${track} mm): ends ${mm.toFixed(1)} mm away, turned ${degrees.toFixed(1)}°`);
    }
    // N's four hops follow each other without a stop (its last hop runs into the first of the next loop).
    if (id !== 'N') assert.deepEqual(endPose(id, 120).wheels, [0, 0, 0, 0], `${id}: the tires stop at the end of the loop`);
  }
  // Q S Z drive or turn, but come back: Q walks forward and back, S turns right and back left, Z goes out on arcs and back.
  for (const id of 'QSZ') assert(driving.includes(id), id);
  // The defaults they replaced (a saved copy of one takes the default of now, robot-ui.js) did not come back.
  assert.deepEqual(Object.keys(REPLACED_DEFAULTS), [...'FGLNQSXZ']);
  for (const [id, codes] of Object.entries(REPLACED_DEFAULTS)) for (const code of codes) {
    assert.equal(parseMotionCode(code).errors.length, 0, id);
    assert.notEqual(code, DEFAULT_PROGRAMS[id].code, id);
  }
  for (const id of 'FQSZ') {
    const {mm, degrees} = endPose(id, 120, REPLACED_DEFAULTS[id][0]);
    assert(mm > 5 || Math.abs(degrees) > 5, `${id}: the old default moved away (${mm.toFixed(0)} mm, ${degrees.toFixed(0)}°)`);
  }
  // Turning on the spot: G and X turn right and back left; L and V look left and right.
  for (const id of 'GLVX') assert(parseMotionCode(DEFAULT_PROGRAMS[id].code).ops.some(o => o.type === 'wheel' && o.servo === 0 && o.speed > 0) &&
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
  assert.equal(toWire('C', p), 'RUN C 1 Ms');
  assert.equal(parseMotionCode('mode z').mode, 'z');
  assert(parseMotionCode('モード q').errors.length, 'unknown key');
  assert(parseMotionCode('モード').errors.length, 'missing key');
  assert(parseMotionCode('モード b\n待つ 100').errors.some(e => e.message.includes('1行')), 'cannot mix');
  for (const key of Object.keys(MODES)) assert.deepEqual(parseMotionCode(MODES[key].preview, {loop: true}).errors, [], key);
  const player = new MotionPlayer();
  player.run('A', parseMotionCode('モード b'), 0);
  const s = player.update(250);
  assert.equal(s.running, true); assert.equal(s.command, 'A'); assert.equal(s.angles[1], 150);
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

test('axle_ver2 version 7 keeps 動作コード (DEF once, then RUN <letter>); other sketches do not', () => {
  assert(storesPrograms('axle_ver2', '7'));
  for (const [firmware, version] of [['axle_ver2', '6'], ['axle_ver2', null], ['servo_runner', '1'], ['pendulum', '9'], [null, null]])
    assert(!storesPrograms(firmware, version), `${firmware} ${version}`);
  // The DEF line is the RUN line with another first word: z7HandleDef() reads the same "<letter> <loop> <tokens>".
  const line = toWire('I', parseMotionCode(DEFAULT_PROGRAMS.I.code));
  assert(line.replace(/^RUN /, 'DEF ').startsWith('DEF I 1 A1:45:250 '));
  assert(line.length + 1 < 240, 'fits the sketch line buffer (z7_link.h Z7Input.line) with its newline');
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
  player.run('B', parseMotionCode(DEFAULT_PROGRAMS.B.code), 0);
  const seen = new Set();
  for (let t = 0; t <= 3000; t += 10) { const s = player.update(t); seen.add(Math.round(s.body)); assert.deepEqual(s.angles, [90, 90, 90, 90]); }
  assert(Math.max(...seen) >= BODY.plus - 1 && Math.min(...seen) <= BODY.minus + 1, [...seen].join(' '));
  player.stop(3000);
  assert.equal(player.update(6000).body, BODY.initial);
});

test('揺らし: the body swings while a 動作コード runs (axle_ver2 10, token S); every 盛り上がり motion swings', () => {
  const p = parseMotionCode('# x\n揺らし\n車輪 全部 30\n待つ 500\n車輪 全部 0\n待つ 200');
  assert.equal(p.body, true); assert.equal(p.ops.length, 4, '揺らし is not an op');
  assert.equal(toWire('G', p), 'RUN G 1 S W*:30 D500 W*:0 D200');
  assert.equal(parseMotionCode('車輪 全部 30\n待つ 500').body, false);
  assert.match(parseMotionCode('揺らし 1\n待つ 100').errors[0].message, /1語だけ/);
  assert.match(parseMotionCode('揺らし\nモード b').errors.at(-1).message, /モードと一緒には/);
  assert.match(parseMotionCode('揺らし').errors[0].message, /モード a/);
  // Only axle_ver2 from version 10 runs it.
  assert.equal(firmwareProblem(p, 'axle_ver2', 10, 'G'), null);
  assert.match(firmwareProblem(p, 'axle_ver2', 9, 'G'), /揺らし.*--upload/);
  assert.match(firmwareProblem(p, 'servo_runner', 1, 'G'), /ボディを揺らせません/);
  assert.equal(firmwareProblem(parseMotionCode('待つ 100'), 'axle_ver2', 9, 'G'), null);
  // Every motion of a 盛り上がり pool swings the body: a body mode (A az, D ab) or 揺らし.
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
