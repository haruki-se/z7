// 動作コード (per-command servo script) -> validated program -> serial line for firmware/servo_runner and
// firmware/axle_ver2 (version 7 and later; it also keeps them: DEF <letter> ... once, then RUN <letter>).
// The same program also drives the in-browser simulator (MotionPlayer) with the firmware's semantics.
//
// Syntax (one instruction per line, '#' starts a comment; Japanese or English keywords):
//   角度 <サーボ> <角度0-180> [ミリ秒]   / angle ...   angle servo(s) -> target, ramped over ms (does not wait)
//   車輪 <サーボ> <速度-100〜100>        / wheel ...   continuous servo(s) speed, + = forward
//   待つ <ミリ秒>                         / wait ...
//   モード <キー>                         / mode ...    hand the command to a mode built into the sketch
//                                                       (firmware/axle_ver2: b w s z k j v h, ab aw ... = the same
//                                                       with the body-swing servo, a = the body swing alone).
//                                                       Must be the only instruction.
// <サーボ> = 1-4, a list like 1,4, or 全部/all.  Servo 1 左前, 2 右前, 3 左後, 4 右後.

export const SERVO_COUNT = 4, MAX_OPS = 24, MAX_LINE = 220, MIN_LOOP_WAIT = 50;
// Default motions: see DEFAULT_PROGRAMS (which playing style sends which is in gestures.js).
export const COMMAND_IDS = Object.freeze([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']);
export const SERVO_NAMES = ['左前', '右前', '左後', '右後'];
const KEYWORDS = {
  angle: 'angle', '角度': 'angle', a: 'angle',
  wheel: 'wheel', '車輪': 'wheel', w: 'wheel',
  wait: 'wait', '待つ': 'wait', '待機': 'wait', d: 'wait',
  mode: 'mode', 'モード': 'mode', m: 'mode',
  swing: 'swing', '揺らし': 'swing', 'ボディ揺らし': 'swing'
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
// 揺らし in 動作コード (the token S: the body swings while the program runs) from 10 (bodyOpsFrom).
export const FIRMWARE = Object.freeze({
  servo_runner: Object.freeze({modes: false, ops: true, bodyOps: false}),
  axle_ver2: Object.freeze({modes: true, ops: false, opsFrom: 7, storeFrom: 7, driveFrom: 8, bodyFrom: 2, bodyOpsFrom: 10, modeFrom: Object.freeze({k: 3, j: 4, v: 5, h: 6, a: 9}), lettersAfterHFrom: 4})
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
// command: the letter it is sent as (letters after H need lettersAfterHFrom); omit to check the program only.
export function firmwareProblem(program, firmware, version = null, command = null) {
  const can = FIRMWARE[firmware];
  if (!can || program.errors.length) return null;
  if (program.mode && !can.modes) return `${firmware} はモードを実行できません（モードは axle_ver2 用）。角度・車輪・待つで書いてください`;
  if (!program.mode && !can.ops && !(can.opsFrom && Number(version) >= can.opsFrom))
    return can.opsFrom
      ? `この ${firmware}（版 ${version ?? '不明'}）は角度・車輪・待つの動作コードに対応していません。python firmware/check_sketch.py --upload で書き込み直してください`
      : `${firmware} が実行できるのは「モード ${Object.keys(MODES).join(' / ')}」の1行だけです`;
  if (program.body && !(can.bodyOpsFrom && Number(version) >= can.bodyOpsFrom))
    return can.bodyOpsFrom
      ? `この ${firmware}（版 ${version ?? '不明'}）は動作コードの「揺らし」に対応していません。python firmware/check_sketch.py --upload で書き込み直してください`
      : `${firmware} はボディを揺らせません（「揺らし」の行を消してください）`;
  if (program.mode && MODES[program.mode].body && !(Number(version) >= can.bodyFrom))
    return `この ${firmware}（版 ${version ?? '不明'}）はボディ揺らしに対応していません。python firmware/check_sketch.py --upload で書き込み直してください`;
  const key = program.mode && (MODES[program.mode].base ?? program.mode), need = key && can.modeFrom?.[key];
  if (need && !(Number(version) >= need))
    return `この ${firmware}（版 ${version ?? '不明'}）はモード ${key} に対応していません。python firmware/check_sketch.py --upload で書き込み直してください`;
  if (command > 'H' && can.lettersAfterHFrom && !(Number(version) >= can.lettersAfterHFrom))
    return `この ${firmware}（版 ${version ?? '不明'}）はコマンド I〜Z を受け付けません。python firmware/check_sketch.py --upload で書き込み直してください`;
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

// Returns {ops, errors, loop, totalWait, mode, body}; ops are per-servo after expansion (what the firmware stores).
// body: a 揺らし line (no arguments, anywhere): the body swings while the program runs (BODY_DRIVE). Not an op: it
// goes out as the token S before them and does not count towards MAX_OPS.
export function parseMotionCode(text, {loop = true} = {}) {
  const ops = [], errors = [];
  let body = false;
  String(text ?? '').split(/\r?\n/).forEach((raw, index) => {
    const line = raw.replace(/[#＃].*$/, '').replace(/　/g, ' ').trim();
    if (!line) return;
    const [word, ...args] = line.split(/\s+/), kind = KEYWORDS[word.toLowerCase()];
    const fail = message => errors.push({line: index + 1, message});
    if (!kind) return fail(`「${word}」は使えません（角度 / 車輪 / 待つ / モード / 揺らし）`);
    if (kind === 'swing') {
      if (args.length) return fail('揺らし は1語だけで書きます（動きの間ずっとボディを揺らす）');
      body = true;
      return;
    }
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
  if (body && mode) errors.push({line: 0, message: '揺らし はモードと一緒には使えません（揺らし付きのモードは ab のように a を付けたキー）'});
  else if (body && !ops.length) errors.push({line: 0, message: 'ボディを揺らすだけなら「モード a」を使ってください'});
  if (ops.length > MAX_OPS) errors.push({line: 0, message: `命令が多すぎます（展開後 ${ops.length} / 最大 ${MAX_OPS}）`});
  const totalWait = ops.filter(o => o.type === 'wait').reduce((sum, o) => sum + o.ms, 0);
  if (loop && !mode && ops.length && totalWait < MIN_LOOP_WAIT) errors.push({line: 0, message: `繰り返す場合は「待つ」を合計${MIN_LOOP_WAIT}ミリ秒以上入れてください`});
  return {ops, errors, loop, totalWait, mode, body};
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
  if (!COMMAND_IDS.includes(command)) throw new Error('コマンドは A〜Z です');
  if (program.errors.length) throw new Error('動作コードにエラーがあります');
  const line = ['RUN', command, program.loop ? 1 : 0, ...(program.body ? ['S'] : []), ...program.ops.map(opToken)].join(' ');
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
export const DEFAULT_PROGRAMS = Object.freeze({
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
// Defaults replaced since they came out, per letter (2026-12-18: F drifted 7 mm a loop; Q, S and Z did not come back to
// where they started; then G L N Q X Z, the 盛り上がり motions, got 揺らし). Saved code still equal to one of them takes
// the default of now (robot-ui.js loadPrograms).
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
// A command letter from the set before, as it is now: the kept ones move, the removed ones give null. STOP stays.
export const keptCommand = old => old === 'STOP' ? 'STOP' : KEPT_MOTIONS[old] ?? null;
// An empty program (no モード, no ops): a free slot, never sent.
export const isEmptyProgram = program => !program.errors.length && !program.mode && !program.ops.length;
// One loop of a program in ms: the sum of its waits, or for a sketch mode two poses (there and back). 0 when unknown.
export const loopMs = program => program.errors.length ? 0 : program.mode ? 2 * (MODES[program.mode]?.pose?.interval ?? 0) : program.totalWait;

// Mirrors the firmware interpreter: angle ops start a linear ramp and continue; wait blocks;
// a looping program restarts after its last op; a finished one-shot program keeps the servo state.
// body: the body-swing servo. A body mode swings it to plus / minus with each pose, a program with 揺らし at the beat of
// BODY_DRIVE; anything else returns it to initial.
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
    const mode = program.mode ? MODES[program.mode] : null, swing = mode ? (mode.body ? mode.pose : null) : program.body ? BODY_DRIVE : null;
    if (mode) program = parseMotionCode(mode.preview, {loop: true});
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
