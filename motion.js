// 動作コード (per-command servo script) -> validated program -> serial line for firmware/servo_runner and
// firmware/axle_ver2 (version 7 and later; it also keeps them: DEF <command> ... once, then RUN <command>).
// The same program also drives the in-browser simulator (MotionPlayer) with the firmware's semantics.
//
// Syntax (one instruction per line, '#' starts a comment; Japanese or English keywords):
//   角度 <サーボ> <角度0-180> [ミリ秒]   / angle ...   angle servo(s) -> target, ramped over ms (does not wait)
//   車輪 <サーボ> <速度-100〜100>        / wheel ...   continuous servo(s) speed, + = forward
//   待つ <ミリ秒>                         / wait ...
//   ボディ <角度> [ミリ秒]                / body ...    the body-swing servo -> angle (BODY.minus〜BODY.plus), ramped over
//                                                       ms (does not wait). axle_ver2 version 12; not with 揺らし.
//   モード <キー> [速さ%]                 / mode ...    hand the command to a mode built into the sketch
//                                                       (firmware/axle_ver2: b w s z k j v h, ab aw ... = the same
//                                                       with the body-swing servo, a = the body swing alone).
//                                                       Must be the only instruction. 速さ: 25-300, 100 = as the
//                                                       sketch has it, 150 = 1.5 times as fast (axle_ver2 11).
// <サーボ> = 1-4, a list like 1,4, or 全部/all.  Servo 1 左前, 2 右前, 3 左後, 4 右後.

export const SERVO_COUNT = 4, MAX_OPS = 24, MAX_LINE = 300, MIN_LOOP_WAIT = 50;
export const TEMPO_MIN = 25, TEMPO_MAX = 300;
// Commands (since 2026-12-21): named by the playing style they are made for and a number. Hype = 激しい演奏,
// Chill = 落ち着いた演奏, Groove = カッティング; ...Up = the same style built up (盛り上がり: they all swing the body).
// Until then they were the letters A-Z (LETTERS, renamedCommand). Default motions: DEFAULT_PROGRAMS (which playing style
// sends which: gestures.js and motion-groups.js).
export const COMMAND_SETS = Object.freeze([
  Object.freeze({id: 'hype', prefix: 'Hype', group: 'intense', kind: 'normal', name: '激しい演奏'}),
  Object.freeze({id: 'hypeUp', prefix: 'HypeUp', group: 'intense', kind: 'body', name: '激しい演奏の盛り上がり'}),
  Object.freeze({id: 'chill', prefix: 'Chill', group: 'calm', kind: 'normal', name: '落ち着いた演奏'}),
  Object.freeze({id: 'chillUp', prefix: 'ChillUp', group: 'calm', kind: 'body', name: '落ち着いた演奏の盛り上がり'}),
  Object.freeze({id: 'groove', prefix: 'Groove', group: 'cutting', kind: 'normal', name: 'カッティング'}),
  Object.freeze({id: 'grooveUp', prefix: 'GrooveUp', group: 'cutting', kind: 'body', name: 'カッティングの盛り上がり'}),
  // Not for a playing style: the 06 practice game's reactions (chord-game.js). short: its label in small boxes.
  Object.freeze({id: 'game', prefix: 'Game', group: null, kind: 'game', name: 'コードで遊ぶ（ゲームの反応）', short: 'Gm'}),
  // Not for a playing style either: played now and then while the input is silent (robot-ui.js idle), to look like a cat.
  Object.freeze({id: 'idle', prefix: 'Idle', group: null, kind: 'idle', name: '入力がないとき（ときどき）', short: 'Id'})
]);
const pad = n => String(n).padStart(2, '0');
export const commandId = (set, number) => `${COMMAND_SETS.find(s => s.id === set).prefix}_${pad(number)}`;
// The letters the motions had until 2026-12-21.
export const LETTERS = Object.freeze([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']);
export const SERVO_NAMES = ['左前', '右前', '左後', '右後'];
const KEYWORDS = {
  angle: 'angle', '角度': 'angle', a: 'angle',
  wheel: 'wheel', '車輪': 'wheel', w: 'wheel',
  wait: 'wait', '待つ': 'wait', '待機': 'wait', d: 'wait',
  mode: 'mode', 'モード': 'mode', m: 'mode',
  swing: 'swing', '揺らし': 'swing', 'ボディ揺らし': 'swing',
  body: 'body', 'ボディ': 'body'
};
// Modes of firmware/axle_ver2 (same keys as its keyboard operation). To add one, add it here and in the sketch.
// preview: an approximation in 動作コード for the simulator only (angles from the sketch's settings, servo order 左前/右前/左後/右後).
const LEAN_PREVIEW = '角度 1 0 1750\n角度 2 130 1750\n角度 3 50 1750\n角度 4 180 1750\n待つ 2050\n角度 1 130 1750\n角度 2 0 1750\n角度 3 180 1750\n角度 4 50 1750\n待つ 2050';
// pose: how often the sketch switches pose and how long one move takes (ms), for the body-swing preview.
const BASE_MODES = {
  b: {name: '4本同時に上下', preview: '角度 1 0 250\n角度 2 150 250\n角度 3 180 250\n角度 4 30 250\n待つ 300\n角度 1,2 60 250\n角度 3,4 120 250\n待つ 300', pose: {interval: 300, move: 250}},
  w: {name: '対角ペアで前後', preview: '角度 全部 90 300\n待つ 350\n角度 1,2 30 300\n角度 3,4 150 300\n待つ 350', pose: {interval: 350, move: 300}},
  s: {name: '前傾・後傾（タイヤ同期）', preview: LEAN_PREVIEW, pose: {interval: 2050, move: 1750}},
  z: {name: '前傾・後傾（車軸だけ）', preview: LEAN_PREVIEW, pose: {interval: 2050, move: 1750}},
  // k: w's diagonal walk with half the swing (kWalkAngle), rolling the tires kStepMm (10 mm) further forward each step.
  // Its tires are capped at 0.9x the usual speed, so the sketch stretches the 300 ms step to ~330 ms, then holds 150 ms.
  // The simulator shows the legs only.
  k: {name: '対角ペアで歩いて前進', preview: '角度 全部 90 330\n待つ 480\n角度 1,2 60 330\n角度 3,4 120 330\n待つ 480', pose: {interval: 480, move: 330}},
  // j: k with quicker legs (~295 ms a step) and gentler tires (5 mm a step, tires capped at 0.85x).
  j: {name: '対角ペアで歩いて前進（速い脚・控えめなタイヤ）', preview: '角度 全部 90 295\n待つ 445\n角度 1,2 60 295\n角度 3,4 120 295\n待つ 445', pose: {interval: 445, move: 295}},
  // v: k stepping backward (same legs and timing, the tires roll 10 mm backward each step).
  v: {name: '対角ペアで歩いて後退', preview: '角度 全部 90 330\n待つ 480\n角度 1,2 60 330\n角度 3,4 120 330\n待つ 480', pose: {interval: 480, move: 330}},
  // h: raise the right-front leg forward 80° at 120°/s (~670 ms), hold 500 ms, lower, hold. Simulator servo 2 = 右前.
  // Before the first raise the right-rear leg (servo 4) steps 20° forward so the robot does not tip over; it stays there
  // until the mode stops (axle_ver2 balanceLeg / balanceAngle).
  h: {name: '右前の脚を挙げる', preview: '角度 1,2,3 90 670\n角度 4 110 670\n待つ 1170\n角度 2 170 670\n待つ 1170', pose: {interval: 1170, move: 670}}
};
// Body-swing servo of firmware/axle_ver2 (bodyInitial / bodySwingPlus / bodySwingMinus / bodySpeed). plus = the robot's
// right, minus = its left (2026-12-18: 60 / 21 -> 65 / 26 -> 60 / 16 -> 50 / 6, more and more to the left;
// 2026-12-21: 70 / 26 -> 80 / 36 -> 80 / 26, more to the right).
export const BODY = Object.freeze({initial: 45, plus: 80, minus: 26, speed: 60});
// a + key: the same mode with the body-swing servo (PCA9685 ch8) following each pose, as the sketch's keys ab / aw / as / az.
// a alone (axle_ver2 version 9): the legs stay in the stance and only the body swings, plus end -> minus end and back
// at bodySpeed, like the sketch's a key (80° -> 26° is 54° at 60°/s, 900 ms).
const BODY_ONLY_MS = Math.round((BODY.plus - BODY.minus) / BODY.speed * 1000);
export const MODES = Object.freeze(Object.fromEntries([
  ...Object.entries(BASE_MODES).map(([key, m]) => [key, Object.freeze({...m, body: false})]),
  ...Object.entries(BASE_MODES).map(([key, m]) => [`a${key}`, Object.freeze({...m, name: `${m.name}＋ボディ揺らし`, body: true, base: key})]),
  ['a', Object.freeze({name: 'ボディ揺らしだけ', preview: '角度 全部 90 300\n待つ 1000', pose: {interval: BODY_ONLY_MS, move: BODY_ONLY_MS}, body: true})]
]));
// The swing of a 動作コード with 揺らし (axle_ver2 version 10): plus and minus end in turn at a steady beat, as the
// sketch's af / ar keys (bodyDriveInterval / bodyDriveMoveTime), whatever the legs and tires do.
export const BODY_DRIVE = Object.freeze({interval: 350, move: 300});
// What each sketch can run, by the name and version in its READY line. servo_runner interprets 角度 / 車輪 / 待つ;
// axle_ver2 only starts its built-in modes (z7_link.h accepts exactly one M<key> token); body swing from version 2,
// mode k from version 3, mode j and commands I-Z from version 4, mode v from version 5, mode h from version 6,
// 角度 / 車輪 / 待つ from version 7 (opsFrom), which it also keeps per letter (storeFrom: DEF once, then a short RUN),
// the manual drive "DRIVE <forward> <turn>" (WASD in 05) from version 8 (driveFrom), mode a (body swing alone) from 9,
// 揺らし in 動作コード (the token S: the body swings while the program runs) from 10 (bodyOpsFrom), commands by name
// (Hype_01 ..., up to 96 kept) and the speed of a mode (M<key>:<percent>) from 11 (namesFrom). servo_runner takes names
// from version 2.
export const FIRMWARE = Object.freeze({
  servo_runner: Object.freeze({modes: false, ops: true, bodyOps: false, namesFrom: 2}),
  axle_ver2: Object.freeze({modes: true, ops: false, opsFrom: 7, storeFrom: 7, driveFrom: 8, bodyFrom: 2, bodyOpsFrom: 10, bodyAngleFrom: 12, startPoseFrom: 13, modeFrom: Object.freeze({k: 3, j: 4, v: 5, h: 6, a: 9}), namesFrom: 11})
});
// Whether this sketch (name and version from READY) keeps 動作コード sent with DEF, so RUN <letter> alone starts it.
export const canDrive = (firmware, version) => !!FIRMWARE[firmware]?.driveFrom && Number(version) >= FIRMWARE[firmware].driveFrom;
// The manual drive line for the held keys (WASD) at speed 0-100: W/S forward/back, A/D turn left/right; both = a curve.
// Turning runs a little slower than driving straight (turnShare), so a spin in place stays controllable.
export function driveLine(keys, speed, turnShare = .7) {
  const forward = (keys.has('w') ? 1 : 0) - (keys.has('s') ? 1 : 0), turn = (keys.has('d') ? 1 : 0) - (keys.has('a') ? 1 : 0);
  const v = Math.round(Math.max(0, Math.min(100, speed)));
  return `DRIVE ${forward * v} ${Math.round(turn * v * (forward ? turnShare / 2 : turnShare))}`;
}
export const storesPrograms = (firmware, version) => !!FIRMWARE[firmware]?.storeFrom && Number(version) >= FIRMWARE[firmware].storeFrom;
// Why the connected sketch cannot run this program, or null. Unknown sketches and broken programs are not judged here.
// command: the name it is sent as (names need namesFrom); omit to check the program only.
export function firmwareProblem(program, firmware, version = null, command = null) {
  const can = FIRMWARE[firmware];
  if (!can || program.errors.length) return null;
  if (program.mode && !can.modes) return `${firmware} はモードを実行できません（モードは axle_ver2 用）。角度・車輪・待つで書いてください`;
  if (!program.mode && !can.ops && !(can.opsFrom && Number(version) >= can.opsFrom))
    return can.opsFrom
      ? `この ${firmware}（版 ${version ?? '不明'}）は角度・車輪・待つの動作コードに対応していません。python firmware/check_sketch.py --upload で書き込み直してください`
      : `${firmware} が実行できるのは「モード ${Object.keys(MODES).join(' / ')}」の1行だけです`;
  if (program.ops.some(o => o.type === 'body') && !(can.bodyAngleFrom && Number(version) >= can.bodyAngleFrom))
    return can.bodyAngleFrom
      ? `この ${firmware}（版 ${version ?? '不明'}）は動作コードの「ボディ」に対応していません。python firmware/check_sketch.py --upload で書き込み直してください`
      : `${firmware} はボディを動かせません（「ボディ」の行を消してください）`;
  if (program.body && !(can.bodyOpsFrom && Number(version) >= can.bodyOpsFrom))
    return can.bodyOpsFrom
      ? `この ${firmware}（版 ${version ?? '不明'}）は動作コードの「揺らし」に対応していません。python firmware/check_sketch.py --upload で書き込み直してください`
      : `${firmware} はボディを揺らせません（「揺らし」の行を消してください）`;
  if (program.mode && MODES[program.mode].body && !(Number(version) >= can.bodyFrom))
    return `この ${firmware}（版 ${version ?? '不明'}）はボディ揺らしに対応していません。python firmware/check_sketch.py --upload で書き込み直してください`;
  const key = program.mode && (MODES[program.mode].base ?? program.mode), need = key && can.modeFrom?.[key];
  if (need && !(Number(version) >= need))
    return `この ${firmware}（版 ${version ?? '不明'}）はモード ${key} に対応していません。python firmware/check_sketch.py --upload で書き込み直してください`;
  if ((command || program.tempo !== 100) && can.namesFrom && !(Number(version) >= can.namesFrom))
    return `この ${firmware}（版 ${version ?? '不明'}）は名前のコマンド（Hype_01 など）と速さ付きのモードを受け付けません。python firmware/check_sketch.py --upload で書き込み直してください`;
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

// Returns {ops, errors, loop, totalWait, mode, tempo, body}; ops are per-servo after expansion (what the firmware stores).
// tempo: the speed of a mode in percent (100 when not given, or for a program without a mode).
// body: a 揺らし line (no arguments, anywhere): the body swings while the program runs (BODY_DRIVE). Not an op: it
// goes out as the token S before them and does not count towards MAX_OPS.
export function parseMotionCode(text, {loop = true} = {}) {
  const ops = [], errors = [];
  let body = false, tempo = 100;
  String(text ?? '').split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/[#＃].*$/, '').replace(/　/g, ' ').trim();
    if (!line) return;
    const [word, ...args] = line.split(/\s+/), kind = KEYWORDS[word.toLowerCase()];
    const fail = message => errors.push({line: index + 1, message});
    if (!kind) return fail(`「${word}」は使えません（角度 / 車輪 / 待つ / ボディ / モード / 揺らし）`);
    if (kind === 'body') {
      const deg = integer(args[0], BODY.minus, BODY.plus), ms = args[1] === undefined ? 0 : integer(args[1], 0, 5000);
      if (args.length > 2 || deg === null || ms === null) return fail(`ボディ <${BODY.minus}〜${BODY.plus}（初期 ${BODY.initial}、大きいほど右）> [0〜5000ミリ秒]`);
      ops.push({type: 'body', deg, ms});
      return;
    }
    if (kind === 'swing') {
      if (args.length) return fail('揺らし は1語だけで書きます（動きの間ずっとボディを揺らす）');
      body = true;
      return;
    }
    if (kind === 'mode') {
      const key = args.length === 1 || args.length === 2 ? args[0].toLowerCase() : null;
      const speed = args.length === 2 ? integer(args[1].replace(/[%％]$/, ''), TEMPO_MIN, TEMPO_MAX) : 100;
      if (!MODES[key] || speed === null) return fail(`モード <${Object.keys(MODES).join(' / ')}> [速さ ${TEMPO_MIN}〜${TEMPO_MAX}%]`);
      ops.push({type: 'mode', key});
      tempo = speed;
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
  if (body && ops.some(o => o.type === 'body')) errors.push({line: 0, message: 'ボディ（角度）は 揺らし と一緒には使えません'});
  if (body && mode) errors.push({line: 0, message: '揺らし はモードと一緒には使えません（揺らし付きのモードは ab のように a を付けたキー）'});
  else if (body && !ops.length) errors.push({line: 0, message: 'ボディを揺らすだけなら「モード a」を使ってください'});
  if (ops.length > MAX_OPS) errors.push({line: 0, message: `命令が多すぎます（展開後 ${ops.length} / 最大 ${MAX_OPS}）`});
  const totalWait = ops.filter(o => o.type === 'wait').reduce((sum, o) => sum + o.ms, 0);
  if (loop && !mode && ops.length && totalWait < MIN_LOOP_WAIT) errors.push({line: 0, message: `繰り返す場合は「待つ」を合計${MIN_LOOP_WAIT}ミリ秒以上入れてください`});
  return {ops, errors, loop, totalWait, mode, tempo: mode ? tempo : 100, body};
}

const target = servo => servo < 0 ? '*' : String(servo + 1);
export function opToken(op, tempo = 100) {
  if (op.type === 'wait') return `D${op.ms}`;
  if (op.type === 'mode') return `M${op.key}${tempo !== 100 ? `:${tempo}` : ''}`;
  if (op.type === 'wheel') return `W${target(op.servo)}:${op.speed}`;
  if (op.type === 'body') return `B${op.deg}${op.ms ? `:${op.ms}` : ''}`;
  return `A${target(op.servo)}:${op.deg}${op.ms ? `:${op.ms}` : ''}`;
}
// Serial protocol line (see firmware/servo_runner): RUN <command> <loop 0|1> <tokens...>
export function toWire(command, program) {
  if (!COMMAND_IDS.includes(command)) throw new Error(`「${command}」はコマンドではありません（${COMMAND_SETS.map(s => `${s.prefix}_01`).join('・')} など）`);
  if (program.errors.length) throw new Error('動作コードにエラーがあります');
  const line = ['RUN', command, program.loop ? 1 : 0, ...(program.body ? ['S'] : []), ...program.ops.map(op => opToken(op, program.tempo))].join(' ');
  if (line.length > MAX_LINE) throw new Error(`送信データが長すぎます（${line.length} / ${MAX_LINE}文字）`);
  return line;
}

// The motion set of 2026-12-18 (the one before it was cut down to the four liked best, which moved to A-D:
// KEPT_MOTIONS). A, B and D use modes built into firmware/axle_ver2 (az: lean forward and back, a: the body swing alone,
// ab: all four legs up and down, each with the body swing); C and E-Z are written in 角度 / 車輪 / 待つ (axle_ver2
// version 7, or servo_runner). E-Z take cats as their motif and use the tires: creeping, pouncing, spinning after the tail,
// turning to look around, backing away. Every one that drives comes back to where it started, facing the same way, at
// the end of each loop: each drive or turn is undone by the same one reversed (same speed and time, the other way), so
// it comes back however far a turn actually goes on the robot.
// Their angles follow axle_ver2's stance (initialAngle / forwardSign, in the page's servo order):
//   1 左前 60°, 2 右前 60°, 3 左後 120°, 4 右後 120°; a leg swings forward by - (1, 3) or + (2, 4).
//   Low (crouched): front legs forward and rear legs back (1 35, 2 85, 3 145, 4 95). Arched (tall): the other way
//   (1 80, 2 40, 3 100, 4 140). Lifting one front leg: the rear leg on the same side first steps 20° forward to hold
//   the robot up (左後 120 -> 100, 右後 120 -> 140), as the sketch's mode h does.
//   Turning on the spot: 車輪 1,3 + / 2,4 - turns right, the other way left. How far a turn goes for a given time was
//   not measured on the robot (G S: about one turn); change the 待つ of both turns alike to keep it coming back.
// A command is a motion only: which playing style sends which command is chosen separately (gestures.js assignments /
// bodyAssignments, motion-groups.js pools, chord.js chords). The first comment, up to '：', is the motion's name in 05.
// Since 2026-12-21 these 26 are commands by name (LETTER_NAMES) among the others of NEW_PROGRAMS.
export const LETTER_PROGRAMS = Object.freeze({
  A: {loop: true, code: "# 伸び：猫が伸びをするように、ゆっくり前傾・後傾をくり返す＋ボディ揺らし（スケッチの az キー）\nモード az"},
  B: {loop: true, code: "# ボディ揺らしだけ：脚は初期姿勢のまま、ボディだけをゆっくり往復させる（スケッチの a キー）\nモード a"},
  C: {loop: true, code: "# 前へ出て伸び：タイヤで少し前へ出て、前脚を2本とも左右そろえて前へ 60° 伸ばし、下ろして戻る\n車輪 全部 60\n待つ 500\n車輪 全部 0\n角度 1 0 450\n角度 2 120 450\n待つ 950\n角度 1 60 450\n角度 2 60 450\n待つ 450\n車輪 全部 -60\n待つ 500\n車輪 全部 0\n待つ 300"},
  D: {loop: true, code: "# 4本同時に上下＋揺らし：4本の脚をそろえて振る、いちばん活発な動き＋ボディ揺らし（スケッチの ab キー）\nモード ab"},
  E: {loop: true, code: "# 忍び足：低く構えて、そろりそろりと2回前へ忍び寄り、様子をうかがって低いまま元の場所まで下がる\n角度 1 35 600\n角度 2 85 600\n角度 3 145 600\n角度 4 95 600\n待つ 700\n車輪 全部 25\n待つ 800\n車輪 全部 0\n待つ 600\n車輪 全部 25\n待つ 800\n車輪 全部 0\n待つ 900\n車輪 全部 -25\n待つ 1600\n車輪 全部 0\n待つ 700"},
  F: {loop: true, code: "# 飛びかかる：低く構えて少し後ろへためてから、前脚を伸ばして勢いよく前へ飛び出し、ゆっくり元の場所へ戻る\n角度 1 35 400\n角度 2 85 400\n角度 3 145 400\n角度 4 95 400\n車輪 全部 -40\n待つ 500\n車輪 全部 0\n待つ 500\n車輪 全部 100\n角度 1 0 300\n角度 2 120 300\n待つ 450\n車輪 全部 0\n待つ 500\n角度 1 60 500\n角度 2 60 500\n角度 3,4 120 500\n車輪 全部 -25\n待つ 1000\n車輪 全部 0\n待つ 600"},
  G: {loop: true, code: "# しっぽを追ってくるくる：その場で右へくるくる回り、止まって前脚でちょいちょいしてから、左へ回り直す（ボディを揺らしながら）\n揺らし\n車輪 1,3 70\n車輪 2,4 -70\n待つ 1600\n車輪 全部 0\n角度 1 30 250\n角度 2 90 250\n待つ 350\n角度 1 60 250\n角度 2 60 250\n待つ 350\n車輪 1,3 -70\n車輪 2,4 70\n待つ 1600\n車輪 全部 0\n待つ 500"},
  H: {loop: true, code: "# 顔を洗う：右後ろの脚で支えて右前の脚を挙げ、顔をこするように小刻みに上下させてから下ろす\n角度 4 140 250\n待つ 300\n角度 2 140 500\n待つ 550\n角度 2 115 180\n待つ 200\n角度 2 140 180\n待つ 200\n角度 2 115 180\n待つ 200\n角度 2 140 180\n待つ 200\n角度 2 115 180\n待つ 200\n角度 2 140 180\n待つ 300\n角度 2 60 500\n待つ 500\n角度 4 120 250\n待つ 400"},
  I: {loop: true, code: "# ふみふみ：毛布をこねる子猫のように、前脚を左右交互に小さく踏みしめる\n角度 1 45 250\n角度 2 60 250\n待つ 350\n角度 1 60 250\n角度 2 75 250\n待つ 350"},
  J: {loop: true, code: "# 爪とぎ：前脚を2本とも前へ高く挙げ、左右交互にカリカリと引っかいてから下ろす\n角度 1 0 450\n角度 2 120 450\n待つ 550\n角度 1 20 160\n待つ 200\n角度 1 0 160\n角度 2 100 160\n待つ 200\n角度 2 120 160\n角度 1 20 160\n待つ 200\n角度 1 0 160\n角度 2 100 160\n待つ 200\n角度 2 120 160\n待つ 300\n角度 1 60 450\n角度 2 60 450\n待つ 700"},
  K: {loop: true, code: "# 香箱座り：ゆっくり低く伏せて、しばらくじっと休み、また起き上がる\n角度 1 30 1500\n角度 2 90 1500\n角度 3 150 1500\n角度 4 90 1500\n待つ 3500\n角度 1 60 1500\n角度 2 60 1500\n角度 3 120 1500\n角度 4 120 1500\n待つ 2500"},
  L: {loop: true, code: "# キョロキョロ：その場で少し左を向いて止まり、少し右を向いて止まり、正面に戻る（ボディを揺らしながら）\n揺らし\n車輪 1,3 -50\n車輪 2,4 50\n待つ 400\n車輪 全部 0\n待つ 700\n車輪 1,3 50\n車輪 2,4 -50\n待つ 800\n車輪 全部 0\n待つ 700\n車輪 1,3 -50\n車輪 2,4 50\n待つ 400\n車輪 全部 0\n待つ 900"},
  M: {loop: true, code: "# お尻ふりふり：前脚を低く構えたまま、飛びかかる前のように後ろ脚を左右交互に小刻みに振ってから、ひと息ためる\n角度 1 35 300\n角度 2 85 300\n待つ 350\n角度 3,4 105 140\n待つ 170\n角度 3,4 135 140\n待つ 170\n角度 3,4 105 140\n待つ 170\n角度 3,4 135 140\n待つ 170\n角度 3,4 120 140\n待つ 600"},
  N: {loop: true, code: "# やんのかステップ：背中を丸めて伸び上がり、右前・左後ろ・左前・右後ろへと、横歩きのように小刻みに跳ねる（ボディを揺らしながら）\n揺らし\n角度 1 80 350\n角度 2 40 350\n角度 3 100 350\n角度 4 140 350\n車輪 1,3 70\n車輪 2,4 10\n待つ 300\n車輪 1,3 -70\n車輪 2,4 -10\n待つ 300\n車輪 1,3 10\n車輪 2,4 70\n待つ 300\n車輪 1,3 -10\n車輪 2,4 -70\n待つ 300"},
  O: {loop: true, code: "# ネコパンチ：右、左の順に前脚を素早く突き出して引っ込め、少し前へ詰め寄って両手でパンチし、下がる\n角度 4 140 200\n待つ 220\n角度 2 130 150\n待つ 200\n角度 2 60 150\n角度 4 120 200\n角度 3 100 200\n待つ 250\n角度 1 0 150\n待つ 200\n角度 1 60 150\n角度 3 120 200\n待つ 300\n車輪 全部 60\n待つ 300\n車輪 全部 0\n角度 1 10 150\n角度 2 110 150\n待つ 220\n角度 1 60 150\n角度 2 60 150\n車輪 全部 -40\n待つ 450\n車輪 全部 0"},
  P: {loop: true, code: "# すり寄る：甘えるように、左へ弧を描いて近づいて右へ切り返し、同じ道をたどって下がる\n車輪 1,3 20\n車輪 2,4 50\n待つ 1200\n車輪 1,3 50\n車輪 2,4 20\n待つ 1200\n車輪 全部 0\n待つ 400\n車輪 1,3 -50\n車輪 2,4 -20\n待つ 1200\n車輪 1,3 -20\n車輪 2,4 -50\n待つ 1200\n車輪 全部 0\n待つ 400"},
  Q: {loop: true, code: "# とことこ行ったり来たり：脚を対角に動かしてとことこ前へ歩き、同じ足取りで後ろ歩きして元の場所へ戻り、ひと休みする（ボディを揺らしながら）\n揺らし\n車輪 全部 60\n角度 1 45 300\n角度 4 135 300\n角度 2 45 300\n角度 3 135 300\n待つ 500\n角度 1 75 300\n角度 4 105 300\n角度 2 75 300\n角度 3 105 300\n待つ 500\n車輪 全部 -60\n角度 1 45 300\n角度 4 135 300\n角度 2 45 300\n角度 3 135 300\n待つ 500\n角度 1 75 300\n角度 4 105 300\n角度 2 75 300\n角度 3 105 300\n待つ 500\n車輪 全部 0\n待つ 700"},
  R: {loop: true, code: "# びっくり：急に背中を丸めて後ろへ跳びのき、固まってから、そろそろと元の場所へ戻る\n角度 1 80 150\n角度 2 40 150\n角度 3 100 150\n角度 4 140 150\n車輪 全部 -100\n待つ 400\n車輪 全部 0\n待つ 1200\n角度 1 60 800\n角度 2 60 800\n角度 3 120 800\n角度 4 120 800\n車輪 全部 25\n待つ 1600\n車輪 全部 0\n待つ 800"},
  S: {loop: true, code: "# くるっと回って伏せる：寝床を決めるように右へくるりと回って低く伏せ、ひと休みしたら起きて左へ回り、元の向きに戻る\n車輪 1,3 50\n車輪 2,4 -50\n待つ 3000\n車輪 全部 0\n角度 1 30 1000\n角度 2 90 1000\n角度 3 150 1000\n角度 4 90 1000\n待つ 2500\n角度 1 60 1000\n角度 2 60 1000\n角度 3 120 1000\n角度 4 120 1000\n待つ 1200\n車輪 1,3 -50\n車輪 2,4 50\n待つ 3000\n車輪 全部 0\n待つ 500"},
  T: {loop: true, code: "# 後ろ脚をぐーっと伸ばす：左後ろ、右後ろの順に、片方ずつ後ろへゆっくり伸ばして止め、戻す\n角度 3 170 700\n待つ 1200\n角度 3 120 600\n待つ 500\n角度 4 70 700\n待つ 1200\n角度 4 120 600\n待つ 800"},
  U: {loop: true, code: "# そわそわ：落ち着きなく、前へちょこっ、後ろへちょこっと動きながら、前脚で足踏みする\n車輪 全部 60\n角度 1 45 150\n待つ 200\n車輪 全部 -60\n角度 1 60 150\n角度 2 75 150\n待つ 200\n車輪 全部 0\n角度 2 60 150\n待つ 250"},
  V: {loop: true, code: "# 獲物を目で追う：低く構えたまま、虫を目で追うように左へ、右へと素早く向きを変えて止まる\n角度 1 35 300\n角度 2 85 300\n角度 3 145 300\n角度 4 95 300\n車輪 1,3 -70\n車輪 2,4 70\n待つ 200\n車輪 全部 0\n待つ 450\n車輪 1,3 70\n車輪 2,4 -70\n待つ 200\n車輪 全部 0\n待つ 450"},
  W: {loop: true, code: "# 毛を逆立てて後ずさり：背中を丸めて伸び上がったまま、じりじり後ろへ下がり、落ち着くと元の場所へ戻る\n角度 1 80 400\n角度 2 40 400\n角度 3 100 400\n角度 4 140 400\n待つ 500\n車輪 全部 -30\n待つ 1500\n車輪 全部 0\n待つ 800\n角度 1 60 700\n角度 2 60 700\n角度 3 120 700\n角度 4 120 700\n車輪 全部 30\n待つ 1500\n車輪 全部 0\n待つ 600"},
  X: {loop: true, code: "# じゃれる：右へくるっと向いて右前脚でちょいちょい、左へ向いて左前脚でちょいちょい（ボディを揺らしながら）\n揺らし\n車輪 1,3 80\n車輪 2,4 -80\n待つ 250\n車輪 全部 0\n角度 4 140 150\n角度 2 130 180\n待つ 220\n角度 2 60 180\n角度 4 120 150\n待つ 200\n車輪 1,3 -80\n車輪 2,4 80\n待つ 250\n車輪 全部 0\n角度 3 100 150\n角度 1 0 180\n待つ 220\n角度 1 60 180\n角度 3 120 150\n待つ 200"},
  Y: {loop: true, code: "# ごろん：寝転がって甘えるように、体を左へ、右へとゆっくり傾けて揺れる\n角度 1 30 900\n角度 3 150 900\n待つ 1300\n角度 1 60 900\n角度 3 120 900\n角度 2 90 900\n角度 4 90 900\n待つ 1300\n角度 2 60 900\n角度 4 120 900\n待つ 600"},
  Z: {loop: true, code: "# 見回り：なわばりを見回るように、左前へ弧を描いて出て立ち止まり、同じ道をバックで戻る。右前へも同じように出て戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 30\n車輪 2,4 60\n待つ 1500\n車輪 全部 0\n待つ 700\n車輪 全部 -30\n車輪 2,4 -60\n待つ 1500\n車輪 全部 0\n待つ 300\n車輪 全部 60\n車輪 2,4 30\n待つ 1500\n車輪 全部 0\n待つ 700\n車輪 全部 -60\n車輪 2,4 -30\n待つ 1500\n車輪 全部 0\n待つ 500"}
});
// HypeUp (激しい演奏の盛り上がり) since 2026-12-22, all nine made again to travel more (on request), then five more that go
// farther (HypeUp_10-14): each drives out at full speed (or near it) for 6-16 cm, turning or not, and comes back the same way reversed, swinging the body (揺らし).
// The ones before mostly stayed in place (OLD_HYPE_UP); three of them stay as the practice game's rewards, which must
// not leave the robot somewhere else when cut short (GAME_REWARD_PROGRAMS: Game_08-10).
export const HYPE_UP_PROGRAMS = Object.freeze([
  "# 全力疾走：低く構えて全速で前へ長く駆け、急ブレーキで伸び上がってから、全速のバックで元の場所へ戻る（ボディを揺らしながら）\n揺らし\n角度 1 35 200\n角度 2 85 200\n角度 3 145 200\n角度 4 95 200\n待つ 250\n車輪 全部 100\n待つ 1200\n車輪 全部 0\n角度 1 80 150\n角度 2 40 150\n角度 3 100 150\n角度 4 140 150\n待つ 500\n車輪 全部 -100\n待つ 1200\n車輪 全部 0\n角度 1 60 200\n角度 2 60 200\n角度 3 120 200\n角度 4 120 200\n待つ 400",
  "# しっぽ追いダッシュ：前へ駆け出して右へくるくる回り、前脚でちょいちょいしてから、左へ回り戻してバックで元の場所へ戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 100\n待つ 900\n車輪 2,4 -100\n待つ 1300\n車輪 全部 0\n角度 1 30 200\n角度 2 90 200\n待つ 300\n角度 1 60 200\n角度 2 60 200\n待つ 300\n車輪 全部 -100\n車輪 2,4 100\n待つ 1300\n車輪 2,4 -100\n待つ 900\n車輪 全部 0\n待つ 300",
  "# やんのか跳び：背中を丸めて伸び上がり、右前、左前へとジグザグに跳ねて詰め寄り、同じ跳び方で後ろへ下がる（ボディを揺らしながら）\n揺らし\n角度 1 80 300\n角度 2 40 300\n角度 3 100 300\n角度 4 140 300\n待つ 300\n車輪 全部 100\n車輪 2,4 25\n待つ 500\n車輪 全部 25\n車輪 2,4 100\n待つ 500\n車輪 全部 -25\n車輪 2,4 -100\n待つ 500\n車輪 全部 -100\n車輪 2,4 -25\n待つ 500\n車輪 全部 0\n待つ 300",
  "# 駆け回る：右へ大きく弧を描いて全速で駆けてはバックで戻り、左へも同じように駆けて戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 100\n車輪 2,4 35\n待つ 1400\n車輪 全部 0\n待つ 200\n車輪 全部 -100\n車輪 2,4 -35\n待つ 1400\n車輪 全部 0\n待つ 200\n車輪 全部 100\n車輪 1,3 35\n待つ 1400\n車輪 全部 0\n待つ 200\n車輪 全部 -100\n車輪 1,3 -35\n待つ 1400\n車輪 全部 0\n待つ 300",
  "# 跳ねて進んでくるり：前脚で弾みながら前へ進み、その場で右へくるっと回って左へ回り戻し、すーっとバックで元の場所へ戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 90\n角度 1 35 120\n角度 2 85 120\n待つ 250\n角度 1 80 120\n角度 2 40 120\n待つ 250\n角度 1 35 120\n角度 2 85 120\n待つ 250\n角度 1 60 120\n角度 2 60 120\n待つ 250\n車輪 2,4 -90\n待つ 700\n車輪 全部 -90\n車輪 2,4 90\n待つ 700\n車輪 2,4 -90\n待つ 1000\n車輪 全部 0",
  "# ロデオ旋回：4本の脚を大きく振って木馬のように体をゆさぶりながら、右へ弧を描いて突進し、同じ弧をバックで戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 100\n車輪 2,4 30\n角度 1 20 220\n角度 2 100 220\n角度 3 100 220\n角度 4 140 220\n待つ 550\n角度 1 80 220\n角度 2 40 220\n角度 3 150 220\n角度 4 90 220\n待つ 550\n車輪 全部 -100\n車輪 2,4 -30\n角度 1 20 220\n角度 2 100 220\n待つ 550\n角度 1 80 220\n角度 2 40 220\n待つ 550\n車輪 全部 0",
  "# くるっとハイタッチ：前へ駆け寄って右へくるっと向きを変え、右後ろの脚で支えて右前の脚を高く挙げて下ろし、向きを戻してバックで戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 100\n待つ 900\n車輪 2,4 -100\n待つ 600\n車輪 全部 0\n角度 4 140 200\n待つ 250\n角度 2 170 300\n待つ 450\n角度 2 60 300\n待つ 350\n角度 4 120 200\n車輪 全部 -100\n車輪 2,4 100\n待つ 600\n車輪 2,4 -100\n待つ 900\n車輪 全部 0\n待つ 300",
  "# ブレイクダンス：対角の脚を振り回しながら、右へ円を描いて回り進み、同じ円を逆にたどって戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 100\n車輪 2,4 10\n角度 1 30 200\n角度 4 150 200\n待つ 400\n角度 1 60 200\n角度 4 120 200\n角度 2 90 200\n角度 3 90 200\n待つ 400\n角度 2 60 200\n角度 3 120 200\n待つ 400\n車輪 全部 -100\n車輪 2,4 -10\n角度 1 30 200\n角度 4 150 200\n待つ 600\n角度 1 60 200\n角度 4 120 200\n待つ 600\n車輪 全部 0",
  "# 暴れ馬：前脚で低く踏んばり、後ろ脚を蹴り上げながら右へ振り回すように跳ねて向きを変え、蹴り上げながら跳ね戻る（ボディを揺らしながら）\n揺らし\n角度 1 35 150\n角度 2 85 150\n待つ 200\n車輪 全部 100\n車輪 2,4 20\n角度 3 165 120\n角度 4 75 120\n待つ 550\n角度 3 120 120\n角度 4 120 120\n待つ 550\n車輪 全部 -100\n車輪 2,4 -20\n角度 3 165 120\n角度 4 75 120\n待つ 550\n角度 3 120 120\n角度 4 120 120\n待つ 550\n車輪 全部 0\n角度 1 60 200\n角度 2 60 200",
  // HypeUp_10-14 (2026-12-22, on request): about 1.5 times as far again (14-16 cm). 10 spins fast on the spot (about a
  // turn each way), 11 walks forward on the diagonal gait while the tires roll.
  "# 高速スピン：全速で前へ駆け出し、脚を広げてその場で右へ素早く1回転ほど回り、左へ素早く回り戻してから、全速のバックで元の場所へ戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 100\n待つ 1400\n車輪 2,4 -100\n角度 1 35 150\n角度 2 85 150\n角度 3 145 150\n角度 4 95 150\n待つ 1500\n車輪 全部 -100\n車輪 2,4 100\n待つ 1500\n車輪 2,4 -100\n角度 1 60 150\n角度 2 60 150\n角度 3 120 150\n角度 4 120 150\n待つ 1400\n車輪 全部 0\n待つ 300",
  "# 歩いて前進：対角の脚を交互に大きく踏み出して、歩くように全速で前へ進み、そのまま全速のバックで元の場所へ戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 100\n角度 1 40 250\n角度 4 140 250\n角度 2 40 250\n角度 3 140 250\n待つ 350\n角度 1 80 250\n角度 4 100 250\n角度 2 80 250\n角度 3 100 250\n待つ 350\n角度 1 40 250\n角度 4 140 250\n角度 2 40 250\n角度 3 140 250\n待つ 350\n角度 1 80 250\n角度 4 100 250\n角度 2 80 250\n角度 3 100 250\n待つ 350\n車輪 全部 -100\n待つ 1400\n車輪 全部 0",
  "# ジグザグ大行進：右へ、左へと大きな弧をつないで全速で遠くまで進み、同じ道を逆にたどって元の場所へ戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 100\n車輪 2,4 45\n待つ 1000\n車輪 全部 45\n車輪 2,4 100\n待つ 1000\n車輪 全部 0\n待つ 300\n車輪 全部 -45\n車輪 2,4 -100\n待つ 1000\n車輪 全部 -100\n車輪 2,4 -45\n待つ 1000\n車輪 全部 0\n待つ 300",
  "# 二段ダッシュ：低く構えて全速で飛び出し、伸び上がって右へくるっと向きを変えてから、さらに駆け、同じ道をバックで戻る（ボディを揺らしながら）\n揺らし\n角度 1 35 150\n角度 2 85 150\n車輪 全部 100\n待つ 800\n車輪 2,4 -100\n角度 1 80 150\n角度 2 40 150\n待つ 500\n車輪 2,4 100\n待つ 800\n車輪 全部 -100\n角度 1 60 200\n角度 2 60 200\n待つ 800\n車輪 2,4 100\n待つ 500\n車輪 2,4 -100\n待つ 800\n車輪 全部 0\n待つ 300",
  "# 大回りドリフト：脚を振り上げて右へ大きな弧を描いて全速で駆け抜け、同じ弧を逆にたどって戻る。左へも同じように駆けて戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 100\n車輪 2,4 55\n角度 1 30 200\n角度 4 150 200\n待つ 1800\n車輪 全部 -100\n車輪 2,4 -55\n待つ 1800\n車輪 全部 55\n車輪 2,4 100\n角度 1 60 200\n角度 4 120 200\n待つ 1800\n車輪 全部 -55\n車輪 2,4 -100\n待つ 1800\n車輪 全部 0\n待つ 300"
]);
// Later the same day (on request) turning went into the ones that only went forward and back (05 06 07 09 13; 01 and
// 11 stay straight). What they were before that: a saved copy of one takes the default of now (REPLACED_PROGRAMS).
const STRAIGHT_HYPE_UP = {
  HypeUp_05: "# 跳ねて進む：前脚で弾むように縮んでは伸び上がりながら前へ進み、すーっとバックで元の場所へ戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 90\n角度 1 35 120\n角度 2 85 120\n待つ 250\n角度 1 80 120\n角度 2 40 120\n待つ 250\n角度 1 35 120\n角度 2 85 120\n待つ 250\n角度 1 80 120\n角度 2 40 120\n待つ 250\n車輪 全部 -90\n角度 1 60 200\n角度 2 60 200\n待つ 1000\n車輪 全部 0\n待つ 300",
  HypeUp_06: "# ロデオ突進：4本の脚を大きく前へ、後ろへと振って木馬のように体をゆさぶりながら、前へ突進してバックで戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 100\n角度 1 20 220\n角度 2 100 220\n角度 3 100 220\n角度 4 140 220\n待つ 400\n角度 1 80 220\n角度 2 40 220\n角度 3 150 220\n角度 4 90 220\n待つ 400\n車輪 全部 -100\n角度 1 20 220\n角度 2 100 220\n角度 3 100 220\n角度 4 140 220\n待つ 400\n角度 1 80 220\n角度 2 40 220\n角度 3 150 220\n角度 4 90 220\n待つ 400\n車輪 全部 0\n待つ 200",
  HypeUp_07: "# ハイタッチ行進：前へ駆け寄って止まり、右後ろの脚で支えて右前の脚を高く挙げて振り、下ろしてバックで戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 100\n待つ 900\n車輪 全部 0\n角度 4 140 200\n待つ 250\n角度 2 170 300\n待つ 350\n角度 2 130 150\n待つ 200\n角度 2 170 150\n待つ 300\n角度 2 60 300\n待つ 350\n角度 4 120 200\n車輪 全部 -100\n待つ 900\n車輪 全部 0\n待つ 300",
  HypeUp_09: "# 暴れ馬：前脚で低く踏んばり、後ろ脚を蹴り上げながら全速で前へ跳ね、蹴り上げながら全速で後ろへ跳ね戻る（ボディを揺らしながら）\n揺らし\n角度 1 35 150\n角度 2 85 150\n待つ 200\n車輪 全部 100\n角度 3 165 120\n角度 4 75 120\n待つ 400\n角度 3 120 120\n角度 4 120 120\n待つ 400\n車輪 全部 -100\n角度 3 165 120\n角度 4 75 120\n待つ 400\n角度 3 120 120\n角度 4 120 120\n待つ 400\n車輪 全部 0\n角度 1 60 200\n角度 2 60 200\n待つ 300",
  HypeUp_13: "# 二段ダッシュ：低く構えて全速で前へ飛び出し、一瞬前脚で伸び上がってから、もう一度低く構えてさらに前へ駆け、全速のバックで元の場所へ戻る（ボディを揺らしながら）\n揺らし\n角度 1 35 200\n角度 2 85 200\n角度 3 145 200\n角度 4 95 200\n待つ 200\n車輪 全部 100\n待つ 800\n車輪 全部 0\n角度 1 80 150\n角度 2 40 150\n待つ 350\n角度 1 35 150\n角度 2 85 150\n車輪 全部 100\n待つ 800\n車輪 全部 -100\n角度 1 60 200\n角度 2 60 200\n角度 3 120 200\n角度 4 120 200\n待つ 1600\n車輪 全部 0\n待つ 300",
};
// HypeUp_01-09 until 2026-12-22: the letters D G N, then the six of 2026-12-21. Code saved as one of them takes the
// default of now (REPLACED_PROGRAMS, robot-ui.js loadPrograms).
const OLD_NEW_HYPE_UP = [
    "# 駆け回る：右へ大きく弧を描いて駆けてはバックで戻り、左へも同じように駆けて戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 90\n車輪 2,4 40\n待つ 900\n車輪 全部 0\n待つ 200\n車輪 全部 -90\n車輪 2,4 -40\n待つ 900\n車輪 全部 0\n待つ 200\n車輪 全部 90\n車輪 1,3 40\n待つ 900\n車輪 全部 0\n待つ 200\n車輪 全部 -90\n車輪 1,3 -40\n待つ 900\n車輪 全部 0\n待つ 300",
    "# 跳ねる：低く縮んではぐっと伸び上がるのを、弾むようにくり返す（ボディを揺らしながら）\n揺らし\n角度 1 35 150\n角度 2 85 150\n角度 3 145 150\n角度 4 95 150\n待つ 220\n角度 1 80 120\n角度 2 40 120\n角度 3 100 120\n角度 4 140 120\n待つ 260",
    "# ロデオ：4本の脚を大きく前へ、後ろへと振って、木馬のように体を前後にゆさぶる（ボディを揺らしながら）\n揺らし\n角度 1 20 220\n角度 2 100 220\n角度 3 100 220\n角度 4 140 220\n待つ 300\n角度 1 80 220\n角度 2 40 220\n角度 3 150 220\n角度 4 90 220\n待つ 300",
    "# ハイタッチ：右後ろの脚で支えて、右前の脚を高く挙げては下ろすのをくり返す（ボディを揺らしながら・スケッチの ah キー）\nモード ah",
    "# ブレイクダンス：対角の脚を大きく振り回しながら、その場で右へ回り、左へ回って戻る（ボディを揺らしながら）\n揺らし\n車輪 1,3 70\n車輪 2,4 -70\n角度 1 30 200\n角度 4 150 200\n角度 2 30 200\n角度 3 150 200\n待つ 300\n角度 全部 90 200\n待つ 300\n車輪 1,3 -70\n車輪 2,4 70\n角度 1 30 200\n角度 4 150 200\n角度 2 30 200\n角度 3 150 200\n待つ 300\n角度 全部 90 200\n待つ 300\n車輪 全部 0\n待つ 200",
    "# 暴れ馬：後ろ脚で蹴り上げながら前へ跳ね、もう一度蹴り上げながら後ろへ跳ね戻る（ボディを揺らしながら）\n揺らし\n角度 1 35 150\n角度 2 85 150\n待つ 200\n車輪 全部 80\n角度 3 165 120\n角度 4 75 120\n待つ 250\n車輪 全部 0\n角度 3 120 150\n角度 4 120 150\n待つ 250\n車輪 全部 -80\n角度 3 165 120\n角度 4 75 120\n待つ 250\n車輪 全部 0\n角度 3 120 150\n角度 4 120 150\n待つ 250\n角度 1 60 200\n角度 2 60 200\n待つ 300"
];
const OLD_HYPE_UP = () => [LETTER_PROGRAMS.D.code, LETTER_PROGRAMS.G.code, LETTER_PROGRAMS.N.code, ...OLD_NEW_HYPE_UP];
// The practice game's rewards for combos and a clear (chord-game.js DEFAULT_REWARDS): HypeUp_05 跳ねる, 06 ロデオ and
// 01 4本同時に上下＋揺らし until 2026-12-22, in place (no tires). They loop, unlike the game's other reactions.
const GAME_REWARD_PROGRAMS = () => [OLD_NEW_HYPE_UP[1], OLD_NEW_HYPE_UP[2], LETTER_PROGRAMS.D.code];
// The motions added on 2026-12-21, per set (COMMAND_SETS): after the old ones of each set. 3 more for each style
// and 6 more for each style built up. Made like those before: Hype fast and big (full-speed tires, quick legs), Chill
// slow (leg moves of 1 s and more, tires at 30-35), Groove on a beat (short quick moves, about 150-250 ms); every ...Up
// swings the body (揺らし or a sketch mode with a). Every drive or turn is undone by the same one reversed, so each comes
// back to where it started (a pivot turn on one side comes back too: the other side does not move).
export const NEW_PROGRAMS = Object.freeze({
  hype: Object.freeze([
    "# ダッシュ：低く構えて全速で前へ飛び出し、急ブレーキで伸び上がってから、全速で元の場所へ戻る\n角度 1 35 200\n角度 2 85 200\n角度 3 145 200\n角度 4 95 200\n待つ 250\n車輪 全部 100\n待つ 350\n車輪 全部 0\n角度 1 80 150\n角度 2 40 150\n角度 3 100 150\n角度 4 140 150\n待つ 400\n車輪 全部 -100\n待つ 350\n車輪 全部 0\n角度 1 60 200\n角度 2 60 200\n角度 3 120 200\n角度 4 120 200\n待つ 400",
    "# ジグザグ：右へ、左へと弧を描きながら全速で前へ駆け、同じ道を逆にたどって元の場所へ戻る\n車輪 全部 100\n車輪 2,4 40\n待つ 350\n車輪 全部 100\n車輪 1,3 40\n待つ 350\n車輪 全部 0\n待つ 300\n車輪 全部 -100\n車輪 1,3 -40\n待つ 350\n車輪 全部 -100\n車輪 2,4 -40\n待つ 350\n車輪 全部 0\n待つ 400",
    "# 後ろ脚キック：前脚で低く踏んばり、両方の後ろ脚で後ろへ素早く3回蹴り上げる\n角度 1 35 200\n角度 2 85 200\n待つ 250\n角度 3 165 120\n角度 4 75 120\n待つ 180\n角度 3 120 120\n角度 4 120 120\n待つ 180\n角度 3 165 120\n角度 4 75 120\n待つ 180\n角度 3 120 120\n角度 4 120 120\n待つ 180\n角度 3 165 120\n角度 4 75 120\n待つ 180\n角度 3 120 120\n角度 4 120 120\n待つ 250\n角度 1 60 250\n角度 2 60 250\n待つ 450"
  ]),
  hypeUp: Object.freeze(HYPE_UP_PROGRAMS.slice(3)),  // since 2026-12-22: eleven (HYPE_UP_PROGRAMS); the six of 2026-12-21: OLD_HYPE_UP
  chill: Object.freeze([
    "# あくび：前脚をゆっくり前へ投げ出して腰を高く上げ、大きく伸びをしてから、ゆっくり戻る\n角度 1 25 1400\n角度 2 95 1400\n角度 3 100 1400\n角度 4 140 1400\n待つ 2200\n角度 1 60 1400\n角度 2 60 1400\n角度 3 120 1400\n角度 4 120 1400\n待つ 2000",
    "# 毛づくろい：左後ろの脚で支えて左前の脚をゆっくり挙げ、なめるように小さく上下させてから下ろす\n角度 3 100 400\n待つ 450\n角度 1 5 900\n待つ 1000\n角度 1 25 600\n待つ 700\n角度 1 5 600\n待つ 700\n角度 1 25 600\n待つ 700\n角度 1 5 600\n待つ 900\n角度 1 60 900\n待つ 900\n角度 3 120 400\n待つ 600",
    "# 見上げる：後ろを低くして前脚で体の前をゆっくり持ち上げ、上を見上げるようにしばらく止まり、ゆっくり戻る\n角度 3 145 1200\n角度 4 95 1200\n角度 1 90 1200\n角度 2 30 1200\n待つ 2500\n角度 1 60 1200\n角度 2 60 1200\n角度 3 120 1200\n角度 4 120 1200\n待つ 2000"
  ]),
  chillUp: Object.freeze([
    "# ゆったりワルツ：ゆっくり右へ半分ほど回って止まり、左へ回って元の向きに戻って止まる（ボディを揺らしながら）\n揺らし\n車輪 1,3 35\n車輪 2,4 -35\n待つ 1500\n車輪 全部 0\n待つ 800\n車輪 1,3 -35\n車輪 2,4 35\n待つ 1500\n車輪 全部 0\n待つ 800",
    "# 深呼吸：ゆっくり大きく伸び上がって止まり、ゆっくり低く沈んで止まる（ボディを揺らしながら）\n揺らし\n角度 1 80 1300\n角度 2 40 1300\n角度 3 100 1300\n角度 4 140 1300\n待つ 2000\n角度 1 35 1300\n角度 2 85 1300\n角度 3 145 1300\n角度 4 95 1300\n待つ 2000",
    "# ごろごろ甘える：体を左へ傾けながらゆっくり左を向き、右へ傾けながら正面に戻る（ボディを揺らしながら）\n揺らし\n角度 1 30 1000\n角度 3 150 1000\n車輪 1,3 -30\n待つ 1000\n車輪 全部 0\n角度 1 60 1000\n角度 3 120 1000\n角度 2 90 1000\n角度 4 90 1000\n車輪 1,3 30\n待つ 1000\n車輪 全部 0\n角度 2 60 1000\n角度 4 120 1000\n待つ 1100",
    "# なみなみ：4本の脚を左前・右前・右後ろ・左後ろの順にゆっくり前へ出しては戻し、波のようにうねる（ボディを揺らしながら）\n揺らし\n角度 1 35 600\n待つ 400\n角度 2 85 600\n角度 1 60 600\n待つ 400\n角度 4 145 600\n角度 2 60 600\n待つ 400\n角度 3 95 600\n角度 4 120 600\n待つ 400\n角度 3 120 600\n待つ 600",
    "# ゆらゆら後ろ脚：後ろ脚を片方ずつゆっくり前へ踏み出しては戻し、ゆらゆら揺れる（ボディを揺らしながら）\n揺らし\n角度 3 95 900\n待つ 1100\n角度 3 120 900\n角度 4 145 900\n待つ 1100\n角度 4 120 900\n待つ 1100",
    "# 寄り道：ゆっくり前へ出て、左、右、左とゆっくり見回してから、バックで元の場所へ戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 30\n待つ 1200\n車輪 全部 0\n待つ 400\n車輪 1,3 -35\n待つ 600\n車輪 1,3 35\n待つ 1200\n車輪 1,3 -35\n待つ 600\n車輪 全部 0\n待つ 500\n車輪 全部 -30\n待つ 1200\n車輪 全部 0\n待つ 500"
  ]),
  groove: Object.freeze([
    "# 対角ステップ：対角の脚どうしを素早く交互に踏み替えて、その場で小気味よく足踏みする\n角度 1 45 130\n角度 4 135 130\n待つ 170\n角度 1 60 130\n角度 4 120 130\n角度 2 75 130\n角度 3 105 130\n待つ 170\n角度 2 60 130\n角度 3 120 130\n待つ 170",
    "# うなずき：前脚を2本そろえて小さく素早く曲げ伸ばしし、リズムに合わせてうなずくように体の前を上下させる\n角度 1 40 140\n角度 2 80 140\n待つ 180\n角度 1 60 140\n角度 2 60 140\n待つ 180",
    "# 前後シェイク：前脚と後ろ脚を交互に素早く縮めて、体を前へ後ろへと小刻みにゆする\n角度 1 45 150\n角度 2 75 150\n角度 3 120 150\n角度 4 120 150\n待つ 190\n角度 1 60 150\n角度 2 60 150\n角度 3 135 150\n角度 4 105 150\n待つ 190"
  ]),
  grooveUp: Object.freeze([
    "# ツイスト：拍に合わせて右へ左へと小刻みに向きを変えながら、対角の脚を踏み替える（ボディを揺らしながら）\n揺らし\n車輪 1,3 70\n車輪 2,4 -70\n角度 1 45 200\n角度 4 135 200\n角度 2 45 200\n角度 3 135 200\n待つ 250\n車輪 1,3 -70\n車輪 2,4 70\n角度 1 75 200\n角度 4 105 200\n角度 2 75 200\n角度 3 105 200\n待つ 250\n車輪 全部 0\n待つ 100",
    "# 対角ダンス：対角の脚どうしをそろえて、前へ後ろへリズムよく大きく振る（ボディを揺らしながら・スケッチの aw キー）\nモード aw",
    "# カクカクターン：拍に合わせて右へカクッ、カクッと向きを変え、同じように左へ戻る（ボディを揺らしながら）\n揺らし\n車輪 1,3 70\n待つ 150\n車輪 全部 0\n待つ 150\n車輪 1,3 70\n待つ 150\n車輪 全部 0\n待つ 150\n車輪 1,3 -70\n待つ 150\n車輪 全部 0\n待つ 150\n車輪 1,3 -70\n待つ 150\n車輪 全部 0\n待つ 150",
    "# ノリノリ：拍に合わせて前脚で小さく弾みながら、左へ、右へとちょっとずつ向きを変える（ボディを揺らしながら）\n揺らし\n車輪 1,3 -50\n車輪 2,4 50\n角度 1 45 120\n角度 2 75 120\n待つ 180\n車輪 全部 0\n角度 1 60 120\n角度 2 60 120\n待つ 180\n車輪 1,3 50\n車輪 2,4 -50\n角度 1 45 120\n角度 2 75 120\n待つ 180\n車輪 全部 0\n角度 1 60 120\n角度 2 60 120\n待つ 180",
    "# 足踏みダンス：左前・右後ろ・右前・左後ろの順に、4本の脚で素早く足踏みする（ボディを揺らしながら）\n揺らし\n角度 1 40 120\n待つ 150\n角度 1 60 120\n角度 4 140 120\n待つ 150\n角度 4 120 120\n角度 2 80 120\n待つ 150\n角度 2 60 120\n角度 3 100 120\n待つ 150\n角度 3 120 120\n待つ 150",
    "# ムーンウォーク：前脚を交互に前へ踏み出しながら後ろへすべっていき、同じ足取りで前へ進んで元の場所へ戻る（ボディを揺らしながら）\n揺らし\n車輪 全部 -40\n角度 1 40 250\n角度 2 60 250\n待つ 350\n角度 1 60 250\n角度 2 80 250\n待つ 350\n車輪 全部 40\n角度 1 40 250\n角度 2 60 250\n待つ 350\n角度 1 60 250\n角度 2 80 250\n待つ 350\n車輪 全部 0\n角度 2 60 250\n待つ 400"
  ])
});
// The letters of until 2026-12-21 in each set, in order: the set's first numbers (Hype_01 = C ...).
const LETTERS_BY_SET = Object.freeze({"hype": "CFJORW", "hypeUp": "DGN", "chill": "BEIKPSTY", "chillUp": "ALZ", "groove": "HMUV", "grooveUp": "QX", "game": "", "idle": ""});
// The 06 practice game's reactions (since 2026-12-21; chord-game.js): played once, not looped. A wrong chord tilts the
// body for a moment, like a cat tilting its head (Game_01); while the misses go on, each one also sits a step lower on
// legs spread forward and back (Game_02-06), and stays so; a chord played right afterwards stands it up (Game_07).
// The game's reactions (06): a tilt that comes back (one wrong chord), and sitting lower with each wrong chord in a row.
// The tilt moves the body-swing servo only (ボディ: the legs stay): to the right, then back to BODY.initial.
// Sitting: legs swing forward/back, so a few degrees hardly change the height: 10° a step. Lower = front legs forward
// (1 down, 2 up), back legs back (3 up, 4 down). Step k: all four legs 10k° lower (k = 1〜5).
const SIT_STEP = 10, TILT_DEG = 70;
const sitPose = k => [60 - SIT_STEP * k, 60 + SIT_STEP * k, 120 + SIT_STEP * k, 120 - SIT_STEP * k];
const moveTo = (pose, ms) => pose.map((deg, i) => `角度 ${i + 1} ${deg} ${ms}`).join('\n');
const tilt = `ボディ ${TILT_DEG} 300\n待つ 900\nボディ ${BODY.initial} 300\n待つ 350`;
export const GAME_PROGRAMS = Object.freeze([
  `# 首をかしげる：脚はそのままで、ボディ揺らしのサーボだけで体を右へ少し傾け、1秒ほどで戻す（ゲームの不正解）\n${tilt}`,
  ...[1, 2, 3, 4, 5].map(k => `# 座りこむ ${k}：ミスが続いて、4本の脚を前後に開いて ${k} 段目（${SIT_STEP * k}°）まで腰を落とし、ボディで首をかしげる（ゲームの不正解・${k + 1} 回続けて${k === 5 ? '以上' : ''}）。終わっても座ったまま\n${moveTo(sitPose(k), 400)}\n待つ 450\n${tilt}`),
  `# 立ち上がる：座りこんだ姿勢から、4本の脚を初期姿勢に戻して立ち上がる（ゲームでミスのあと正しく弾けたとき）\n${moveTo(sitPose(0), 600)}\n待つ 700`
]);
// Idle (入力なし, robot-ui.js): motions played once now and then while the input is silent, drawn from the idle pool
// (motion-groups.js idle). idleRole says what each may do: 01 and 02 move the body-swing servo only (also while lying
// down), 03 lies down and stays so (legs spread forward and back, slowly), 04 gets up again, 05 stretches the front legs.
export const IDLE_PROGRAMS = Object.freeze([
  `# 首を振る：入力がないとき、ときどき猫が頭をぷるぷる振るように、ボディ揺らしのサーボだけを左右に小刻みに振る（脚はそのまま）\nボディ 62 160\n待つ 180\nボディ 30 240\n待つ 260\nボディ 58 220\n待つ 240\nボディ 36 200\n待つ 220\nボディ ${BODY.initial} 180\n待つ 300`,
  `# ボディ揺らし：脚はそのままで、ボディ揺らしのサーボだけを右・左・右とゆったり2往復弱させて、初期角度に戻す\nボディ ${BODY.plus} 500\n待つ 550\nボディ ${BODY.minus} 750\n待つ 800\nボディ ${BODY.plus} 750\n待つ 800\nボディ ${BODY.minus} 750\n待つ 800\nボディ ${BODY.initial} 400\n待つ 450`,
  "# 這いつくばる：前脚を前へ、後ろ脚を後ろへ、ゆっくり前後に開脚して低く這いつくばり、そのまま（起き上がる動きが選ばれるまで立たない）\n角度 1 5 2500\n角度 2 115 2500\n角度 3 175 2500\n角度 4 65 2500\n待つ 2800",
  "# 起き上がる：這いつくばった姿勢から、4本の脚をゆっくり初期姿勢に戻して立ち上がる\n角度 1 60 1500\n角度 2 60 1500\n角度 3 120 1500\n角度 4 120 1500\n待つ 1700",
  "# 前脚を伸ばす：猫が伸びをするように、前脚を前へぐーっと伸ばして胸を下げ、後ろ脚でお尻を上げて少し止まり、元に戻る\n角度 1 15 900\n角度 2 105 900\n角度 3 105 900\n角度 4 135 900\n待つ 2100\n角度 1 60 800\n角度 2 60 800\n角度 3 120 800\n角度 4 120 800\n待つ 900"
]);
// The stance of axle_ver2 (initialAngle, in the page's servo order 1 左前 2 右前 3 左後 4 右後).
export const STANCE = Object.freeze([60, 60, 120, 120]);
// What an idle motion does to the pose (robot-ui.js idle): 'body' moves no legs or tires and ends by itself (it can
// play while lying down or sitting), 'down' ends with the legs away from the stance (lying down: it stays so until an
// 'up' is drawn), 'up' only brings all four legs back to the stance (getting up), 'other' anything else (a mode, a loop,
// tires, legs that move and come back). null: a program that cannot run.
export function idleRole(program) {
  if (program.errors.length || isEmptyProgram(program)) return null;
  if (program.mode || program.body || (program.loop && program.totalWait >= MIN_LOOP_WAIT)) return 'other';
  const legs = program.ops.filter(o => o.type === 'angle');
  if (program.ops.some(o => o.type === 'wheel')) return 'other';
  if (!legs.length) return 'body';
  const end = [...STANCE];
  for (const op of legs) for (const i of op.servo < 0 ? [0, 1, 2, 3] : [op.servo]) end[i] = op.deg;
  if (end.some((deg, i) => deg !== STANCE[i])) return 'down';
  const moved = new Set(legs.flatMap(op => op.servo < 0 ? [0, 1, 2, 3] : [op.servo]));
  return moved.size === 4 && legs.every(op => op.servo < 0 ? STANCE.every(d => d === op.deg) : op.deg === STANCE[op.servo]) ? 'up' : 'other';
}
// The game's reactions as made before (2026-12-21): first 6° steps and a 10〜14° tilt of the front legs (too small to
// see), then 10° steps with the tilt done by the legs. Code saved as one of them takes the default now (robot-ui.js).
const oldSit = (step, k) => [60 - step * k, 60 + step * k, 120 + step * k, 120 - step * k];
const oldTilt1 = ([a, b]) => `角度 1 ${a - 14} 300\n角度 2 ${b - 10} 300\n待つ 900\n角度 1 ${a} 300\n角度 2 ${b} 300\n待つ 300`;
const clampDeg = deg => Math.min(180, Math.max(0, deg));
const oldMoveTo = (pose, ms, from = null) => pose.map((deg, i) => from && from[i] === deg ? '' : `角度 ${i + 1} ${deg} ${ms}`).filter(Boolean).join('\n');
function oldTilt2(pose, k) {
  const up = Math.min(15, 10 * k), [a, b, c, d] = pose, leaned = [clampDeg(a - 30), clampDeg(b - up), clampDeg(c + 20), clampDeg(d + up)];
  return `${oldMoveTo(leaned, 250, pose)}\n待つ 900\n${oldMoveTo(pose, 300, leaned)}\n待つ 350`;
}
const OLD_GAME = [
  [oldTilt1(oldSit(6, 0)),
    ...[1, 2, 3, 4, 5].map(k => `${oldSit(6, k).map((deg, i) => `角度 ${i + 1} ${deg} 400`).join('\n')}\n待つ 450\n${oldTilt1(oldSit(6, k))}`),
    `${oldSit(6, 0).map((deg, i) => `角度 ${i + 1} ${deg} 500`).join('\n')}\n待つ 600`],
  [oldTilt2(oldSit(10, 0), 0),
    ...[1, 2, 3, 4, 5].map(k => `${oldMoveTo(oldSit(10, k), 400)}\n待つ 450\n${oldTilt2(oldSit(10, k), k)}`),
    null]  // standing up did not change
];
export const REPLACED_GAME_PROGRAMS = Object.freeze(Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((n, i) =>
  [`Game_0${n}`, Object.freeze(OLD_GAME.map(set => set[i]).filter(Boolean))])));
// Letter -> its name now (the same motion; for D G N, HypeUp_01-03, the motion until 2026-12-22).
export const LETTER_NAMES = Object.freeze(Object.fromEntries(COMMAND_SETS.flatMap(set => [...LETTERS_BY_SET[set.id]].map((letter, i) => [letter, commandId(set.id, i + 1)]))));
// The default programs: per set, the old motions (by their letters), then the new ones.
// HypeUp: all nine of HYPE_UP_PROGRAMS since 2026-12-22 (its letters D G N name what HypeUp_01-03 were).
export const DEFAULT_PROGRAMS = Object.freeze(Object.fromEntries(COMMAND_SETS.flatMap(set => [
  ...(set.id === 'hypeUp' ? HYPE_UP_PROGRAMS.slice(0, 3).map(code => ({loop: true, code}))
    : [...LETTERS_BY_SET[set.id]].map(letter => LETTER_PROGRAMS[letter])),
  ...(set.id === 'game' ? [...GAME_PROGRAMS.map(code => ({loop: false, code})), ...GAME_REWARD_PROGRAMS().map(code => ({loop: true, code}))]
    : set.id === 'idle' ? IDLE_PROGRAMS.map(code => ({loop: false, code}))
    : NEW_PROGRAMS[set.id].map(code => ({loop: true, code})))
].map((program, i) => [commandId(set.id, i + 1), Object.freeze({...program})]))));
export const COMMAND_IDS = Object.freeze(Object.keys(DEFAULT_PROGRAMS));
// Defaults replaced since, per command: code saved equal to one of them (whatever its comments) takes the default of now.
export const REPLACED_PROGRAMS = Object.freeze({...REPLACED_GAME_PROGRAMS,
  ...Object.fromEntries(HYPE_UP_PROGRAMS.map((_, i) => commandId('hypeUp', i + 1)).map((id, i) => [id, Object.freeze([OLD_HYPE_UP()[i], STRAIGHT_HYPE_UP[id]].filter(Boolean))])
    .filter(([, codes]) => codes.length))});
// {set, number} of a command name, or null.
export function commandParts(id) {
  const m = /^([A-Za-z]+)_(\d\d)$/.exec(id ?? ''), set = m && COMMAND_SETS.find(s => s.prefix === m[1]);
  return set && COMMAND_IDS.includes(id) ? {set: set.id, number: Number(m[2])} : null;
}
export const commandSet = id => COMMAND_SETS.find(s => s.id === commandParts(id)?.set) ?? null;
// The commands of one set, in order.
export const setCommands = setId => COMMAND_IDS.filter(id => commandParts(id).set === setId);
// The short label of a command for small boxes: the style's initial, ↑ when built up, and the number
// (Hype_03 -> H03, ChillUp_01 -> C↑01). STOP and unknown ids stay as they are.
export const shortLabel = id => {
  const set = commandSet(id);
  return set ? `${set.short ?? set.prefix[0]}${set.kind === 'body' ? '↑' : ''}${pad(commandParts(id).number)}` : id;
};
// The command for a typed name, whatever its case (hype_03 -> Hype_03), or null.
export const findCommand = text => COMMAND_IDS.find(id => id.toLowerCase() === String(text).toLowerCase()) ?? null;
// Defaults replaced since they came out, per letter (2026-12-18: F drifted 7 mm a loop; Q, S and Z did not come back to
// where they started; then G L N Q X Z, the 盛り上がり motions, got 揺らし). Code saved under a letter that is still
// equal to one of them is not kept as the player's own (robot-ui.js loadPrograms).
export const REPLACED_DEFAULTS = Object.freeze({
  F: Object.freeze(["# 飛びかかる：低く構えて少し後ろへためてから、前脚を伸ばして勢いよく前へ飛び出し、ゆっくり戻る\n角度 1 35 400\n角度 2 85 400\n角度 3 145 400\n角度 4 95 400\n車輪 全部 -40\n待つ 500\n車輪 全部 0\n待つ 500\n車輪 全部 100\n角度 1 0 300\n角度 2 120 300\n待つ 450\n車輪 全部 0\n待つ 500\n角度 1 60 500\n角度 2 60 500\n角度 3,4 120 500\n車輪 全部 -35\n待つ 900\n車輪 全部 0\n待つ 600"]),
  G: Object.freeze(["# しっぽを追ってくるくる：その場で右へくるくる回り、止まって前脚でちょいちょいしてから、左へ回り直す\n車輪 1,3 70\n車輪 2,4 -70\n待つ 1600\n車輪 全部 0\n角度 1 30 250\n角度 2 90 250\n待つ 350\n角度 1 60 250\n角度 2 60 250\n待つ 350\n車輪 1,3 -70\n車輪 2,4 70\n待つ 1600\n車輪 全部 0\n待つ 500"]),
  L: Object.freeze(["# キョロキョロ：その場で少し左を向いて止まり、少し右を向いて止まり、正面に戻る\n車輪 1,3 -50\n車輪 2,4 50\n待つ 400\n車輪 全部 0\n待つ 700\n車輪 1,3 50\n車輪 2,4 -50\n待つ 800\n車輪 全部 0\n待つ 700\n車輪 1,3 -50\n車輪 2,4 50\n待つ 400\n車輪 全部 0\n待つ 900"]),
  N: Object.freeze(["# やんのかステップ：背中を丸めて伸び上がり、右前・左後ろ・左前・右後ろへと、横歩きのように小刻みに跳ねる\n角度 1 80 350\n角度 2 40 350\n角度 3 100 350\n角度 4 140 350\n車輪 1,3 70\n車輪 2,4 10\n待つ 300\n車輪 1,3 -70\n車輪 2,4 -10\n待つ 300\n車輪 1,3 10\n車輪 2,4 70\n待つ 300\n車輪 1,3 -10\n車輪 2,4 -70\n待つ 300"]),
  Q: Object.freeze(["# とことこ歩いて引き返す：脚を対角に動かしてとことこ前へ歩き、その場で向きを変えてまた歩く\n車輪 全部 40\n角度 1 45 300\n角度 4 135 300\n角度 2 45 300\n角度 3 135 300\n待つ 450\n角度 1 75 300\n角度 4 105 300\n角度 2 75 300\n角度 3 105 300\n待つ 450\n角度 1 45 300\n角度 4 135 300\n角度 2 45 300\n角度 3 135 300\n待つ 450\n車輪 1,3 60\n車輪 2,4 -60\n待つ 2600", "# とことこ行ったり来たり：脚を対角に動かしてとことこ前へ歩き、同じ足取りで後ろ歩きして元の場所へ戻り、ひと休みする\n車輪 全部 60\n角度 1 45 300\n角度 4 135 300\n角度 2 45 300\n角度 3 135 300\n待つ 500\n角度 1 75 300\n角度 4 105 300\n角度 2 75 300\n角度 3 105 300\n待つ 500\n車輪 全部 -60\n角度 1 45 300\n角度 4 135 300\n角度 2 45 300\n角度 3 135 300\n待つ 500\n角度 1 75 300\n角度 4 105 300\n角度 2 75 300\n角度 3 105 300\n待つ 500\n車輪 全部 0\n待つ 700"]),
  S: Object.freeze(["# くるっと回って伏せる：寝床を決めるように、その場でくるりと1周してから低く伏せてひと休みする\n車輪 1,3 50\n車輪 2,4 -50\n待つ 3000\n車輪 全部 0\n角度 1 30 1000\n角度 2 90 1000\n角度 3 150 1000\n角度 4 90 1000\n待つ 2500\n角度 1 60 1000\n角度 2 60 1000\n角度 3 120 1000\n角度 4 120 1000\n待つ 1200"]),
  X: Object.freeze(["# じゃれる：右へくるっと向いて右前脚でちょいちょい、左へ向いて左前脚でちょいちょい\n車輪 1,3 80\n車輪 2,4 -80\n待つ 250\n車輪 全部 0\n角度 4 140 150\n角度 2 130 180\n待つ 220\n角度 2 60 180\n角度 4 120 150\n待つ 200\n車輪 1,3 -80\n車輪 2,4 80\n待つ 250\n車輪 全部 0\n角度 3 100 150\n角度 1 0 180\n待つ 220\n角度 1 60 180\n角度 3 120 150\n待つ 200"]),
  Z: Object.freeze(["# 見回り：なわばりを見回るように、左回りと右回りの弧をつなげて8の字を描いて歩き回る\n車輪 1,3 25\n車輪 2,4 60\n待つ 3500\n車輪 1,3 60\n車輪 2,4 25\n待つ 3500", "# 見回り：なわばりを見回るように、左前へ弧を描いて出て立ち止まり、同じ道をバックで戻る。右前へも同じように出て戻る\n車輪 全部 30\n車輪 2,4 60\n待つ 1500\n車輪 全部 0\n待つ 700\n車輪 全部 -30\n車輪 2,4 -60\n待つ 1500\n車輪 全部 0\n待つ 300\n車輪 全部 60\n車輪 2,4 30\n待つ 1500\n車輪 全部 0\n待つ 700\n車輪 全部 -60\n車輪 2,4 -30\n待つ 1500\n車輪 全部 0\n待つ 500"])
});
// 2026-12-18: the motions kept from the set before (its letter -> the letter now). All others were removed.
export const KEPT_MOTIONS = Object.freeze({K: 'A', T: 'B', Z: 'C', D: 'D'});
// A command letter from the set before 2026-12-18, as the letter it had until 2026-12-21: the kept ones move, the
// removed ones give null. STOP stays.
export const keptCommand = old => old === 'STOP' ? 'STOP' : KEPT_MOTIONS[old] ?? null;
// A command letter saved until 2026-12-21, as its name now (the same motion). STOP stays; anything else gives null.
export const renamedCommand = letter => letter === 'STOP' ? 'STOP' : LETTER_NAMES[letter] ?? null;
// An empty program (no モード, no ops): a free slot, never sent.
export const isEmptyProgram = program => !program.errors.length && !program.mode && !program.ops.length;
// One loop of a program in ms: the sum of its waits, or for a sketch mode two poses (there and back, at its tempo).
// 0 when unknown.
export const loopMs = program => program.errors.length ? 0
  : program.mode ? Math.round(2 * (MODES[program.mode]?.pose?.interval ?? 0) * 100 / (program.tempo ?? 100)) : program.totalWait;
// The same code at speed times the speed: every 角度 time and 待つ shorter (longer when speed < 1), every 車輪 faster.
// Used for the preview of a mode run at another 速さ.
function scaleMotionCode(code, speed) {
  return String(code).split('\n').map(line => {
    const [word, ...args] = line.trim().split(/\s+/), kind = KEYWORDS[word?.toLowerCase()];
    if (kind === 'wait' && args.length === 1) args[0] = String(Math.max(10, Math.round(Number(args[0]) / speed)));
    else if (kind === 'angle' && args.length === 3) args[2] = String(Math.round(Number(args[2]) / speed));
    else return line;
    return [word, ...args].join(' ');
  }).join('\n');
}

// Mirrors the firmware interpreter: angle ops start a linear ramp and continue; wait blocks;
// a looping program restarts after its last op; a finished one-shot program keeps the servo state.
// body: the body-swing servo. A body mode swings it to plus / minus with each pose, a program with 揺らし at the beat of
// BODY_DRIVE; anything else returns it to initial.
// The legs a looping program brings into place as it starts (axle_ver2 version 13, startProgramPose; the simulator
// too): each leg it does not set before its first 待つ goes to the angle it has at the end of a loop (its last 角度,
// or the stance if it never sets it), in START_POSE_MS. So the pose the command before left (legs drawn in, arched up)
// does not carry over, and the first loop starts as the next ones do. Once-only programs (the game's sitting steps,
// the idle ones) go on from where the legs are; modes have their own poses. Returns [{servo, deg}] (servo 0-3).
export const START_POSE_MS = 250;
export function startPose(program) {
  if (!program || program.mode || !program.loop || program.errors?.length) return [];
  const early = new Set(), end = [...STANCE];
  let waited = false;
  for (const op of program.ops) {
    if (op.type === 'wait') waited = true;
    if (op.type !== 'angle') continue;
    for (const s of op.servo < 0 ? [0, 1, 2, 3] : [op.servo]) { if (!waited) early.add(s); end[s] = op.deg; }
  }
  return [0, 1, 2, 3].filter(s => !early.has(s)).map(s => ({servo: s, deg: end[s]}));
}
export class MotionPlayer {
  constructor() {
    this.angles = Array(SERVO_COUNT).fill(90); this.wheels = Array(SERVO_COUNT).fill(0); this.ramps = [];
    this.body = BODY.initial; this.bodyFrom = BODY.initial; this.bodyTo = BODY.initial; this.bodyStart = 0; this.bodyMs = 0; this.bodySwing = null;
    this.stop(0);
  }
  stop(now) {
    this.program = null; this.command = 'STOP'; this.pc = 0; this.waitUntil = now;
    this.wheels.fill(0);
    this.update(now); this.bodySwing = null; this.moveBody(BODY.initial, now);
  }
  run(command, program, now) {
    this.update(now);
    const mode = program.mode ? MODES[program.mode] : null, k = 100 / (program.tempo ?? 100);
    const swing = mode ? (mode.body ? {interval: mode.pose.interval * k, move: mode.pose.move * k} : null) : program.body ? BODY_DRIVE : null;
    for (const {servo, deg} of startPose(program))  // as the sketch (version 13): no pose carried over
      if (Math.abs(this.angles[servo] - deg) >= .5) this.ramps[servo] = {from: this.angles[servo], to: deg, start: now, ms: START_POSE_MS};
    if (mode) program = parseMotionCode(scaleMotionCode(mode.preview, 1 / k), {loop: true});
    if (swing) {
      // Swinging already (the same mode with the body added, or another program with 揺らし): it keeps its rhythm, as in the sketch.
      if (!this.bodySwing) this.bodySwing = {...swing, start: now, poses: -1};
    } else if (this.bodySwing || this.bodyTo !== BODY.initial) { this.bodySwing = null; this.moveBody(BODY.initial, now); }
    this.program = program; this.command = command; this.pc = 0; this.waitUntil = now;
    this.update(now);
  }
  moveBody(to, now, ms = Math.abs(to - this.body) / BODY.speed * 1000) {
    this.bodyFrom = this.body; this.bodyTo = to; this.bodyStart = now; this.bodyMs = ms;
  }
  update(now) {
    const swing = this.bodySwing;
    if (swing) {
      const poses = Math.floor((now - swing.start) / swing.interval);
      if (poses !== swing.poses) {
        swing.poses = poses;
        this.moveBody(poses % 2 ? BODY.minus : BODY.plus, swing.start + poses * swing.interval, swing.move);
      }
    }
    const p = this.bodyMs ? Math.min(1, Math.max(0, (now - this.bodyStart) / this.bodyMs)) : 1;
    this.body = this.bodyFrom + (this.bodyTo - this.bodyFrom) * p;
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
      else if (op.type === 'body') { if (!this.bodySwing) this.moveBody(op.deg, this.waitUntil, op.ms); }
      else for (const s of servos) {
        this.ramps[s] = {from: this.angles[s], to: op.deg, start: this.waitUntil, ms: op.ms};
        if (!op.ms) { this.angles[s] = op.deg; this.ramps[s] = null; }
      }
    }
    return {angles: [...this.angles], wheels: [...this.wheels], body: this.body, command: this.command, running: !!this.program};
  }
}

// Top-down kinematics for the preview only (uncalibrated): left side = servos 1,3, right side = 2,4.
export function stepPose(pose, wheels, dt, {speedScale = 1.2, track = .5} = {}) {
  const left = (wheels[0] + wheels[2]) / 200 * speedScale, right = (wheels[1] + wheels[3]) / 200 * speedScale;
  const v = (left + right) / 2, omega = (left - right) / track; // + omega = clockwise on screen (y down)
  const heading = pose.heading + omega * dt;
  return {x: pose.x + Math.cos(heading) * v * dt, y: pose.y + Math.sin(heading) * v * dt, heading};
}
