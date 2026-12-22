// Motion groups (05 「演奏と動き」): the robot's motions split into three groups by the playing that sends them.
// While grouping is on, a judged style of a group sends one motion picked at random from that group's pool
// (ふつう, or 盛り上がり while built up) instead of the style's own command (gestures.js assignments). The pick is kept
// while the group goes on, for REPICK_LOOPS loops of the motion, or one loop of a long one (then another of the same
// pool: repickAfterMs), and made again when the
// group or ふつう / 盛り上がり changes. Since 2026-12-18 these are the only
// styles judged (gestures.js); with grouping off each sends its own command. Pure logic: robot-ui.js keeps the pools
// and the picker, app.js asks for the motion.
import {COMMAND_IDS, COMMAND_SETS, setCommands} from './motion.js';

// Both calm stages (落ち着いた演奏1 / 2) are one group: switching between them keeps the motion.
export const MOTION_GROUPS = Object.freeze([
  {id: 'intense', name: '激しい演奏', styles: Object.freeze(['intense']), hint: '大きく速い動き'},
  {id: 'calm', name: '落ち着いた演奏', styles: Object.freeze(['quiet', 'calm']), hint: 'ゆっくり・小さな動き（落ち着いた演奏1・2）'},
  {id: 'cutting', name: 'カッティング', styles: Object.freeze(['cutting']), hint: '細かく刻む・歩く動き'}
]);
export const groupOf = style => MOTION_GROUPS.find(g => g.styles.includes(style)) ?? null;

// Default pools: the commands are named by the pool they are made for (motion.js COMMAND_SETS: Hype / HypeUp for
// 激しい, Chill / ChillUp for 落ち着いた, Groove / GrooveUp for カッティング), so every command is in its own pool.
export const DEFAULT_GROUP_POOLS = Object.freeze(Object.fromEntries(MOTION_GROUPS.map(g => [g.id, Object.freeze(Object.fromEntries(
  ['normal', 'body'].map(kind => [kind, Object.freeze(setCommands(COMMAND_SETS.find(s => s.group === g.id && s.kind === kind).id))])))])));
// The idle pool (入力待ち): motions played now and then while the input is silent (robot-ui.js idle); every motion of
// set Idle by default. It works whether the three groups are on or not.
export const DEFAULT_IDLE_POOL = Object.freeze(setCommands('idle'));
export const DEFAULT_MOTION_GROUPS = Object.freeze({on: true, pools: DEFAULT_GROUP_POOLS, idle: DEFAULT_IDLE_POOL});

// Saved groups (any shape) -> {on, pools, idle} with every group and both pools: commands only, each once, in
// command order (COMMAND_IDS). A missing pool takes its default; a pool saved empty stays empty.
const OLD_DEFAULT_POOLS = Object.freeze({'intense:body': Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `HypeUp_0${n}`))});
export function normalizeMotionGroups(saved) {
  const clean = list => COMMAND_IDS.filter(id => list.includes(id));
  const pools = {};
  for (const g of MOTION_GROUPS) {
    pools[g.id] = {};
    for (const kind of ['normal', 'body']) {
      const list = saved?.pools?.[g.id]?.[kind];
      // A saved pool still equal to a default of before takes the default of now (HypeUp_10-14 came on 2026-12-22).
      const before = OLD_DEFAULT_POOLS[`${g.id}:${kind}`];
      pools[g.id][kind] = Array.isArray(list) && !(before && list.join() === before.join()) ? clean(list) : [...DEFAULT_GROUP_POOLS[g.id][kind]];
    }
  }
  const idle = Array.isArray(saved?.idle) ? clean(saved.idle) : [...DEFAULT_IDLE_POOL];
  return {on: typeof saved?.on === 'boolean' ? saved.on : DEFAULT_MOTION_GROUPS.on, pools, idle};
}

// The pool a judged style draws from: {key, pool} (pool = the motions that can run now), or null for silence, when
// grouping is off, or when no motion of the group can run. While built up with no runnable 盛り上がり
// motion, the ふつう pool is used under the ふつう key (so the motion does not change when the level does).
export function poolFor(groups, style, body, canRun = () => true) {
  const group = groups.on ? groupOf(style) : null;
  if (!group) return null;
  const runnable = kind => groups.pools[group.id][kind].filter(canRun);
  if (body && runnable('body').length) return {key: `${group.id}:body`, pool: runnable('body'), group};
  const pool = runnable('normal');
  return pool.length ? {key: `${group.id}:normal`, pool, group} : null;
}

// How many loops of a picked motion play before the same stretch of playing picks another (2026-12-18: kept for the
// whole stretch before, so long calm playing showed one motion only).
export const REPICK_LOOPS = 3;
// A motion whose loop takes this long or more (ms) is picked again after one loop (on request: T and L, about 4 s a
// loop, went on for over 10 s; letters of then).
export const LONG_LOOP_MS = 3000;
// How long (ms) a motion with loops of loopMs plays before the stretch picks again; 0 = no known loop, kept.
export const repickAfterMs = loopMs => loopMs > 0 ? (loopMs >= LONG_LOOP_MS ? 1 : REPICK_LOOPS) * loopMs : 0;
// Keeps the motion picked for the stretch of playing going on. next(key, pool, now) returns the motion for that key:
// the same one while the key stays and the motion is still in the pool, otherwise a new random one, not the one
// picked last when the pool has others. Once the motion has played repickAfterMs (loopMs(id): one loop of it in ms;
// from the time it was picked, now in ms), the same key picks again from its pool, another motion when there is one.
// next(null) ends the stretch (silence or a style outside the groups), so the group's next stretch picks again.
export class MotionPicker {
  constructor(random = Math.random, loopMs = () => 0) { this.random = random; this.loopMs = loopMs; this.key = null; this.motion = null; this.since = 0; }
  next(key, pool = [], now = 0) {
    if (key === null || !pool.length) { this.key = null; return null; }
    if (key === this.key && pool.includes(this.motion)) {
      const after = repickAfterMs(this.loopMs(this.motion));
      if (!(after > 0 && now - this.since >= after && pool.some(id => id !== this.motion))) return this.motion;
    }
    const others = pool.filter(id => id !== this.motion), choices = others.length ? others : pool;
    this.key = key; this.since = now;
    this.motion = choices[Math.min(choices.length - 1, Math.floor(this.random() * choices.length))];
    return this.motion;
  }
}
