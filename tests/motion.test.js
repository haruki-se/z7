import test from 'node:test';
import assert from 'node:assert/strict';
import {COMMAND_IDS, DEFAULT_PROGRAMS, MAX_LINE, MODES, MotionPlayer, firmwareProblem, parseMotionCode, stepPose, toWire} from '../motion.js';

// Mirrors parseToken() in firmware/servo_runner/servo_runner.ino.
const FIRMWARE_TOKEN = /^(D(\d+)|A([1-4]|\*):(\d+)(:(\d+))?|W([1-4]|\*):(-?\d+))$/;
const firmwareAccepts = line => {
  const [run, letter, loop, ...tokens] = line.split(' ');
  return run === 'RUN' && /^[A-H]$/.test(letter) && /^[01]$/.test(loop) && tokens.length <= 24 && line.length <= MAX_LINE &&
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
  assert.throws(() => toWire('Z', parseMotionCode('待つ 100')));
});
// Mirrors z7HandleRun() in firmware/axle_ver2/z7_link.h: exactly one M<key> token.
const axleAccepts = line => /^RUN [A-H] [01] M[a-z]$/.test(line) && Object.hasOwn(MODES, line.at(-1));

test('every default program compiles to a line its firmware accepts', () => {
  for (const id of COMMAND_IDS) {
    const program = parseMotionCode(DEFAULT_PROGRAMS[id].code, {loop: DEFAULT_PROGRAMS[id].loop});
    const line = toWire(id, program);
    assert(program.mode ? axleAccepts(line) : firmwareAccepts(line), `${id}: ${line}`);
  }
});
test('sketch check agrees with what each firmware accepts; unknown sketches are not checked', () => {
  const programs = [...COMMAND_IDS.map(id => DEFAULT_PROGRAMS[id]), {code: 'モード z', loop: false}, {code: '角度 1,4 60 200\n待つ 300', loop: true}, {code: '', loop: false}];
  for (const {code, loop} of programs) {
    const program = parseMotionCode(code, {loop}), line = toWire('A', program);
    assert.equal(firmwareProblem(program, 'servo_runner') === null, firmwareAccepts(line), `servo_runner: ${line}`);
    assert.equal(firmwareProblem(program, 'axle_ver2') === null, axleAccepts(line), `axle_ver2: ${line}`);
  }
  assert.match(firmwareProblem(parseMotionCode('モード b'), 'servo_runner'), /axle_ver2/);
  assert.match(firmwareProblem(parseMotionCode('車輪 全部 0', {loop: false}), 'axle_ver2'), /モード b \/ w \/ s \/ z/);
  for (const firmware of ['pendulum', null, undefined]) assert.equal(firmwareProblem(parseMotionCode('モード b'), firmware), null, String(firmware));
  assert.equal(firmwareProblem(parseMotionCode('角度 9 90'), 'axle_ver2'), null, 'code errors are reported by the parser, not here');
});
test('default assignment: A-D run the sketch modes b / w / s / z', () => {
  const modes = ['A', 'B', 'C', 'D'].map(id => parseMotionCode(DEFAULT_PROGRAMS[id].code).mode);
  assert.deepEqual(modes, ['b', 'w', 's', 'z']);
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
