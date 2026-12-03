// 動作コード (per-command servo script) -> validated program -> serial line for firmware/servo_runner.
// The same program also drives the in-browser simulator (MotionPlayer) with the firmware's semantics.
//
// Syntax (one instruction per line, '#' starts a comment; Japanese or English keywords):
//   角度 <サーボ> <角度0-180> [ミリ秒]   / angle ...   angle servo(s) -> target, ramped over ms (does not wait)
//   車輪 <サーボ> <速度-100〜100>        / wheel ...   continuous servo(s) speed, + = forward
//   待つ <ミリ秒>                         / wait ...
//   モード <キー>                         / mode ...    hand the command to a mode built into the sketch
//                                                       (firmware/axle_ver2: b w s z). Must be the only instruction.
// <サーボ> = 1-4, a list like 1,4, or 全部/all.  Servo 1 左前, 2 右前, 3 左後, 4 右後.

export const SERVO_COUNT = 4, MAX_OPS = 24, MAX_LINE = 220, MIN_LOOP_WAIT = 50;
export const COMMAND_IDS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
export const SERVO_NAMES = ['左前', '右前', '左後', '右後'];
const KEYWORDS = {
  angle: 'angle', '角度': 'angle', a: 'angle',
  wheel: 'wheel', '車輪': 'wheel', w: 'wheel',
  wait: 'wait', '待つ': 'wait', '待機': 'wait', d: 'wait',
  mode: 'mode', 'モード': 'mode', m: 'mode'
};
// Modes of firmware/axle_ver2 (same keys as its keyboard operation). To add one, add it here and in the sketch.
// preview: an approximation in 動作コード for the simulator only (angles from the sketch's settings, servo order 左前/右前/左後/右後).
const LEAN_PREVIEW = '角度 1 0 1750\n角度 2 130 1750\n角度 3 50 1750\n角度 4 180 1750\n待つ 2050\n角度 1 130 1750\n角度 2 0 1750\n角度 3 180 1750\n角度 4 50 1750\n待つ 2050';
export const MODES = Object.freeze({
  b: {name: '4本同時に上下', preview: '角度 1 0 250\n角度 2 150 250\n角度 3 180 250\n角度 4 30 250\n待つ 300\n角度 1,2 60 250\n角度 3,4 120 250\n待つ 300'},
  w: {name: '対角ペアで前後', preview: '角度 全部 90 300\n待つ 350\n角度 1,2 30 300\n角度 3,4 150 300\n待つ 350'},
  s: {name: '前傾・後傾（タイヤ同期）', preview: LEAN_PREVIEW},
  z: {name: '前傾・後傾（車軸だけ）', preview: LEAN_PREVIEW}
});
// What each sketch can run, by the name in its READY line. servo_runner interprets 角度 / 車輪 / 待つ;
// axle_ver2 only starts its built-in modes (z7_link.h accepts exactly one M<key> token).
export const FIRMWARE = Object.freeze({
  servo_runner: Object.freeze({modes: false, ops: true}),
  axle_ver2: Object.freeze({modes: true, ops: false})
});
// Why the connected sketch cannot run this program, or null. Unknown sketches and broken programs are not judged here.
export function firmwareProblem(program, firmware) {
  const can = FIRMWARE[firmware];
  if (!can || program.errors.length) return null;
  if (program.mode && !can.modes) return `${firmware} はモードを実行できません（モードは axle_ver2 用）。角度・車輪・待つで書いてください`;
  if (!program.mode && !can.ops) return `${firmware} が実行できるのは「モード ${Object.keys(MODES).join(' / ')}」の1行だけです`;
  return null;
}
const ALL = new Set(['all', '全部', '全て', 'すべて', '*']);

function parseServos(token) {
  if (ALL.has(token)) return [0, 1, 2, 3];
  const list = token.split(/[,、]/).map(Number);
  if (!list.length || list.some(n => !Number.isInteger(n) || n < 1 || n > SERVO_COUNT)) return null;
  return [...new Set(list)].map(n => n - 1);
}
const integer = (token, lo, hi) => {
  const n = Number(token);
  return Number.isInteger(n) && n >= lo && n <= hi ? n : null;
};

// Returns {ops, errors, wire}; ops are per-servo after expansion (what the firmware stores).
export function parseMotionCode(text, {loop = true} = {}) {
  const ops = [], errors = [];
  String(text ?? '').split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/[#＃].*$/, '').replace(/　/g, ' ').trim();
    if (!line) return;
    const [word, ...args] = line.split(/\s+/), kind = KEYWORDS[word.toLowerCase()];
    const fail = message => errors.push({line: index + 1, message});
    if (!kind) return fail(`「${word}」は使えません（角度 / 車輪 / 待つ / モード）`);
    if (kind === 'mode') {
      const key = args.length === 1 ? args[0].toLowerCase() : null;
      if (!MODES[key]) return fail(`モード <${Object.keys(MODES).join(' / ')}>`);
      ops.push({type: 'mode', key});
      return;
    }
    if (kind === 'wait') {
      const ms = args.length === 1 ? integer(args[0], 10, 10000) : null;
      if (ms === null) return fail('待つ <10〜10000ミリ秒>');
      ops.push({type: 'wait', ms});
      return;
    }
    const servos = args[0] ? parseServos(args[0]) : null;
    if (!servos) return fail('サーボ番号は 1〜4、1,4 のような並び、または 全部');
    const grouped = servos.length === SERVO_COUNT ? [-1] : servos;
    if (kind === 'angle') {
      const deg = integer(args[1], 0, 180), ms = args[2] === undefined ? 0 : integer(args[2], 0, 5000);
      if (args.length > 3 || deg === null || ms === null) return fail('角度 <サーボ> <0〜180> [0〜5000ミリ秒]');
      for (const servo of grouped) ops.push({type: 'angle', servo, deg, ms});
    } else {
      const speed = integer(args[1], -100, 100);
      if (args.length !== 2 || speed === null) return fail('車輪 <サーボ> <-100〜100>');
      for (const servo of grouped) ops.push({type: 'wheel', servo, speed});
    }
  });
  const mode = ops.find(o => o.type === 'mode')?.key ?? null;
  if (mode && ops.length > 1) errors.push({line: 0, message: 'モードは1行だけで、角度・車輪・待つと一緒には使えません'});
  if (ops.length > MAX_OPS) errors.push({line: 0, message: `命令が多すぎます（展開後 ${ops.length} / 最大 ${MAX_OPS}）`});
  const totalWait = ops.filter(o => o.type === 'wait').reduce((sum, o) => sum + o.ms, 0);
  if (loop && !mode && ops.length && totalWait < MIN_LOOP_WAIT) errors.push({line: 0, message: `繰り返す場合は「待つ」を合計${MIN_LOOP_WAIT}ミリ秒以上入れてください`});
  return {ops, errors, loop, totalWait, mode};
}

const target = servo => servo < 0 ? '*' : String(servo + 1);
export function opToken(op) {
  if (op.type === 'wait') return `D${op.ms}`;
  if (op.type === 'mode') return `M${op.key}`;
  if (op.type === 'wheel') return `W${target(op.servo)}:${op.speed}`;
  return `A${target(op.servo)}:${op.deg}${op.ms ? `:${op.ms}` : ''}`;
}
// Serial protocol line (see firmware/servo_runner): RUN <letter> <loop 0|1> <tokens...>
export function toWire(command, program) {
  if (!COMMAND_IDS.includes(command)) throw new Error('コマンドは A〜H です');
  if (program.errors.length) throw new Error('動作コードにエラーがあります');
  const line = ['RUN', command, program.loop ? 1 : 0, ...program.ops.map(opToken)].join(' ');
  if (line.length > MAX_LINE) throw new Error(`送信データが長すぎます（${line.length} / ${MAX_LINE}文字）`);
  return line;
}

// A-D use the modes built into firmware/axle_ver2. Change the key after モード to swap motions.
export const DEFAULT_PROGRAMS = Object.freeze({
  A: {loop: true, code: '# 激しい演奏：4本同時に上下（スケッチの b キー）\nモード b'},
  B: {loop: true, code: '# チョーキング：対角ペアで前後（スケッチの w キー）\nモード w'},
  C: {loop: true, code: '# 落ち着いた演奏：ゆっくり前傾・後傾、タイヤ同期（スケッチの s キー）\nモード s'},
  D: {loop: true, code: '# カッティング：前傾・後傾を車軸だけで（スケッチの z キー）\nモード z'},
  E: {loop: false, code: '# 基本姿勢に戻す\n車輪 全部 0\n角度 全部 90 300'},
  F: {loop: true, code: '# 脚1（左前）の単体テスト：30°と150°を往復\n角度 1 30 600\n待つ 900\n角度 1 150 600\n待つ 900'},
  G: {loop: false, code: '車輪 全部 0'}, H: {loop: false, code: '車輪 全部 0'}
});

// Mirrors the firmware interpreter: angle ops start a linear ramp and continue; wait blocks;
// a looping program restarts after its last op; a finished one-shot program keeps the servo state.
export class MotionPlayer {
  constructor() { this.angles = Array(SERVO_COUNT).fill(90); this.wheels = Array(SERVO_COUNT).fill(0); this.ramps = []; this.stop(0); }
  stop(now) {
    this.program = null; this.command = 'STOP'; this.pc = 0; this.waitUntil = now;
    this.wheels.fill(0);
  }
  run(command, program, now) {
    this.update(now);
    if (program.mode) program = parseMotionCode(MODES[program.mode].preview, {loop: true});
    this.program = program; this.command = command; this.pc = 0; this.waitUntil = now;
    this.update(now);
  }
  update(now) {
    for (let i = 0; i < SERVO_COUNT; i++) {
      const r = this.ramps[i];
      if (!r) continue;
      const p = r.ms ? Math.min(1, (now - r.start) / r.ms) : 1;
      this.angles[i] = r.from + (r.to - r.from) * p;
      if (p >= 1) this.ramps[i] = null;
    }
    const program = this.program;
    for (let guard = 0; program && guard < MAX_OPS * 2 && now >= this.waitUntil; guard++) {
      if (this.pc >= program.ops.length) {
        if (!program.loop || program.totalWait < MIN_LOOP_WAIT) { this.program = null; break; }
        this.pc = 0;
      }
      const op = program.ops[this.pc++];
      const servos = op.servo < 0 ? [0, 1, 2, 3] : [op.servo];
      if (op.type === 'wait') { this.waitUntil += op.ms; if (this.waitUntil < now - 1000) this.waitUntil = now; }
      else if (op.type === 'wheel') for (const s of servos) this.wheels[s] = op.speed;
      else for (const s of servos) {
        this.ramps[s] = {from: this.angles[s], to: op.deg, start: this.waitUntil, ms: op.ms};
        if (!op.ms) { this.angles[s] = op.deg; this.ramps[s] = null; }
      }
    }
    return {angles: [...this.angles], wheels: [...this.wheels], command: this.command, running: !!this.program};
  }
}

// Top-down kinematics for the preview only (uncalibrated): left side = servos 1,3, right side = 2,4.
export function stepPose(pose, wheels, dt, {speedScale = 1.2, track = .5} = {}) {
  const left = (wheels[0] + wheels[2]) / 200 * speedScale, right = (wheels[1] + wheels[3]) / 200 * speedScale;
  const v = (left + right) / 2, omega = (left - right) / track; // + omega = clockwise on screen (y down)
  const heading = pose.heading + omega * dt;
  return {x: pose.x + Math.cos(heading) * v * dt, y: pose.y + Math.sin(heading) * v * dt, heading};
}
