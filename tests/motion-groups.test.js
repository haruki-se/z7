import test from 'node:test';
import assert from 'node:assert/strict';
import {DEFAULT_GESTURE_CONFIG, makeGestureDemo} from '../gestures.js';
import {DEFAULT_PROGRAMS, isEmptyProgram, loopMs, parseMotionCode} from '../motion.js';
import {DEFAULT_GROUP_POOLS, MOTION_GROUPS, LONG_LOOP_MS, MotionPicker, REPICK_LOOPS, groupOf, repickAfterMs, normalizeMotionGroups, poolFor} from '../motion-groups.js';
import {analyzeTake} from '../take.js';

// A seeded random source, so the picks are repeatable.
const seeded = (seed = 1) => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;

test('three groups: intense, calm (both stages), cutting; silence (and any unknown id) is in none', () => {
  assert.deepEqual(MOTION_GROUPS.map(g => g.id), ['intense', 'calm', 'cutting']);
  assert.equal(groupOf('quiet').id, 'calm');
  assert.equal(groupOf('calm').id, 'calm');
  for (const style of ['silence', 'bend', 'vibrato']) assert.equal(groupOf(style), null, style);
});
test('default pools hold set motions only, and no motion is in two groups', () => {
  const seen = new Set();
  for (const g of MOTION_GROUPS) {
    const {normal, body} = DEFAULT_GROUP_POOLS[g.id];
    assert(normal.length >= 3 && body.length >= 1, g.id);
    for (const id of [...normal, ...body]) {
      const program = parseMotionCode(DEFAULT_PROGRAMS[id].code);
      assert(!program.errors.length && !isEmptyProgram(program), `${g.id}: ${id}`);
      assert(!seen.has(id), `${id} is in two groups`); seen.add(id);
    }
  }
});
test('saved groups: unknown letters and repeats dropped, A-Z order, missing pools take defaults, empty pools stay empty', () => {
  const fresh = normalizeMotionGroups(null);
  assert.equal(fresh.on, true);
  assert.deepEqual(fresh.pools.intense, {normal: [...DEFAULT_GROUP_POOLS.intense.normal], body: [...DEFAULT_GROUP_POOLS.intense.body]});
  const saved = normalizeMotionGroups({on: false, pools: {intense: {normal: ['Z', 'A', 'A', 'STOP', 7], body: []}, calm: {normal: 'M'}}});
  assert.equal(saved.on, false);
  assert.deepEqual(saved.pools.intense, {normal: ['A', 'Z'], body: []});
  assert.deepEqual(saved.pools.calm.normal, [...DEFAULT_GROUP_POOLS.calm.normal], 'not a list: default');
  assert.deepEqual(saved.pools.cutting.body, [...DEFAULT_GROUP_POOLS.cutting.body]);
});
test('pool for a style: off or ungrouped -> none; built up uses the 盛り上がり pool, else falls back to ふつう', () => {
  const groups = normalizeMotionGroups({pools: {intense: {normal: ['A', 'B'], body: ['D']}, calm: {normal: ['M'], body: []}, cutting: {normal: ['C'], body: ['G']}}});
  assert.equal(poolFor({...groups, on: false}, 'intense', false), null);
  assert.equal(poolFor(groups, 'bend', false), null);
  assert.deepEqual(poolFor(groups, 'intense', false).pool, ['A', 'B']);
  assert.deepEqual(poolFor(groups, 'intense', true).pool, ['D']);
  assert.equal(poolFor(groups, 'quiet', false).key, poolFor(groups, 'calm', false).key, 'calm stages 1 and 2 share the pool');
  assert.equal(poolFor(groups, 'calm', true).key, 'calm:normal', 'empty 盛り上がり pool: the ふつう one, under its key');
  assert.deepEqual(poolFor(groups, 'intense', false, id => id !== 'A').pool, ['B'], 'motions that cannot run are skipped');
  assert.equal(poolFor(groups, 'intense', true, id => id !== 'D').key, 'intense:normal');
  assert.equal(poolFor(groups, 'cutting', false, () => false), null, 'nothing runnable: the style sends its own command');
});
test('picker: after 3 loops of its motion (1 of a long one), the same stretch picks another from its pool', () => {
  assert.equal(REPICK_LOOPS, 3); assert.equal(LONG_LOOP_MS, 3000);
  assert.deepEqual([700, 2999, 3000, 3700, 0].map(repickAfterMs), [2100, 8997, 3000, 3700, 0]);
  const loops = {I: 700, K: 6000, B: 1300};
  const picker = new MotionPicker(seeded(5), id => loops[id]), pool = ['I', 'K', 'B'];
  let now = 0, motion = picker.next('calm:normal', pool, now);
  const seen = new Set([motion]);
  for (let round = 0; round < 12; round++) {
    const plays = (loops[motion] >= 3000 ? 1 : 3) * loops[motion], picked = now;
    for (now = picked; now < picked + plays - 20; now += 20) assert.equal(picker.next('calm:normal', pool, now), motion, `${motion} plays ${plays} ms`);
    now = picked + plays;
    const next = picker.next('calm:normal', pool, now);
    assert.notEqual(next, motion, `after ${plays} ms of ${motion} another one`); motion = next; seen.add(motion);
  }
  assert.equal(seen.size, pool.length, 'the whole pool comes up while the playing goes on');
  // A pool of one keeps its motion; a motion with no known loop is kept for the stretch.
  const one = new MotionPicker(seeded(1), () => 500);
  assert.equal(one.next('k', ['M'], 0), 'M'); assert.equal(one.next('k', ['M'], 10000), 'M');
  const unknown = new MotionPicker(seeded(1), () => 0), first = unknown.next('k', pool, 0);
  assert.equal(unknown.next('k', pool, 1e6), first);
  // loopMs: the waits of a program, two poses of a sketch mode.
  assert.equal(loopMs(parseMotionCode('角度 1 30 200\n待つ 300\n待つ 400')), 700);
  assert.equal(loopMs(parseMotionCode('モード a')), 2 * 900, 'mode a: 80° -> 26° at 60°/s, there and back');
  assert.equal(loopMs(parseMotionCode('モード az')), 4100);
  assert.equal(loopMs(parseMotionCode('角度 9 90')), 0);
});
test('picker: one motion per stretch, a new one (not the last) when the stretch changes', () => {
  const picker = new MotionPicker(seeded(3)), pool = ['A', 'B', 'L', 'S', 'Z'];
  const first = picker.next('intense:normal', pool);
  assert(pool.includes(first));
  for (let i = 0; i < 20; i++) assert.equal(picker.next('intense:normal', pool), first, 'kept while the group goes on');
  let last = first;
  for (let i = 0; i < 30; i++) {
    assert.equal(picker.next(null), null, 'silence ends the stretch');
    const next = picker.next('intense:normal', pool);
    assert.notEqual(next, last, 'the next stretch avoids the motion just run'); last = next;
  }
  assert.notEqual(picker.next('intense:body', ['D', 'E']), undefined);
  assert.equal(picker.next('calm:normal', ['M']), 'M', 'a pool of one repeats its motion');
  assert.equal(picker.next('calm:normal', ['M']), 'M');
  picker.next('cutting:normal', ['C', 'U']);
  const kept = picker.motion, other = kept === 'C' ? 'U' : 'C';
  assert.equal(picker.next('cutting:normal', [other]), other, 'a motion taken out of the pool is replaced at once');
  const spread = new Set(); const p = new MotionPicker(seeded(9));
  for (let i = 0; i < 200; i++) { spread.add(p.next(`k${i % 2}`, pool)); }
  assert.equal(spread.size, pool.length, 'every motion of the pool comes up');
});
// The demo through the classifier, then the picker as app.js uses it: every grouped stretch sends one motion of its
// group's pool; the other styles send their own command.
test('demo: each judged stretch of a group sends one motion of that group', async () => {
  const {rows} = await analyzeTake(makeGestureDemo(48000), 48000, DEFAULT_GESTURE_CONFIG);
  const groups = normalizeMotionGroups(null), picker = new MotionPicker(seeded(5));
  const sent = rows.map(r => {
    const from = poolFor(groups, r.state, r.body);
    return {...r, motion: picker.next(from?.key ?? null, from?.pool) ?? r.command, key: from?.key ?? null};
  });
  for (let i = 1; i < sent.length; i++) {
    const r = sent[i], group = groupOf(r.state);
    if (!group) { assert.equal(r.motion, r.command, `${r.time.toFixed(2)} s ${r.state}`); continue; }
    assert(groups.pools[group.id][r.body ? 'body' : 'normal'].includes(r.motion), `${r.time.toFixed(2)} s ${r.state}: ${r.motion}`);
    if (sent[i - 1].key === r.key) assert.equal(r.motion, sent[i - 1].motion, `${r.time.toFixed(2)} s: same stretch, same motion`);
  }
  const motionsOf = (from, to) => new Set(sent.filter(r => r.time >= from && r.time < to).map(r => r.motion));
  assert.equal(motionsOf(9.2, 12).size, 1, 'the cutting section is one stretch: one motion');
  assert([...motionsOf(9.2, 12)].every(id => groups.pools.cutting.body.includes(id)), 'fast cutting after intense is built up');
  assert([...motionsOf(.5, 4)].every(id => groups.pools.calm.normal.includes(id)), 'calm stage 1 picks from the calm group');
});
