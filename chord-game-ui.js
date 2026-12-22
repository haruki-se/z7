// 06 「コード進行で遊ぶ」: the practice game's screen. The chord to play lights up (with where to press), the next one
// glows faintly, and each chord gets its rating as it is heard. The rules are chord-game.js; the chords come from the
// same audio analysis as 06 (its own ChordClassifier, judging only the chord types of the progression plus major and
// minor, so a wrong chord is still recognized), the strums from StrumDetector.
// Tempo mode shows a metronome (beat number, four beat dots, tempo slider) and can click the beats.
// While the robot moves with the game, it gets ゲームの動き only: correct / incorrect chords, combos and the clear
// (chord-game.js rewardFor), not 06's chord list.
// The same screen runs in 06 (index.html) and in its own tab (chord-play.html, see CHORD_CHANNEL): gameMarkup is
// put into the page by initChordGame.
import {CHORD_TYPES, ChordClassifier, PROGRESSIONS, chordName, progressionChords} from './chord.js';
import {chordDiagram} from './chord-shapes.js';
import {CHORD_SECONDS} from './chord-demo.js';
import {ChordGame, RATINGS, REWARD_EVERY, REWARD_KINDS, StrumDetector, gameMotion, normalizeRewards, replacesReward, rewardFor} from './chord-game.js';
import {COMMAND_IDS, COMMAND_SETS, setCommands} from './motion.js';

// 「コードで遊ぶ」 tab (chord-play.html) <-> the main page (chord-ui.js), which has the audio and the robot.
// main -> tab: {type: 'state', config, chordMode, captions} (on hello and on every change),
//              {type: 'frame', mode, f: {time, db, chroma, flux, onset}, silent, chord, command, reward} (every analysis frame),
//              {type: 'stop'} (the audio stopped), {type: 'demo-started'} (after a demo asked for by the tab).
// tab -> main: {type: 'hello'}, {type: 'chordMode', on}, {type: 'demo', chords, prog}, {type: 'demoStop'},
//              {type: 'play', running, robot, finished}, {type: 'reward', kind, command, ms, hold} (command '' = STOP;
//              hold: no STOP after it, the pose it ends in stays).
export const CHORD_CHANNEL = 'z7-chord-play';
const REWARD_KEY = 'guitar-motion-lab/chord/game-rewards';

const $ = id => document.getElementById(id);
const BEST_KEY = 'guitar-motion-lab/chord/game-best';
const TYPE = Object.fromEntries(CHORD_TYPES.map(t => [t.id, t]));
const esc = text => String(text).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const DEMO_BPM = 4 * 60 / CHORD_SECONDS; // the demo strums a chord every CHORD_SECONDS: 4 beats at this tempo
const BPM_MIN = 40, BPM_MAX = 200;
const ms = seconds => `${seconds > 0 ? '+' : ''}${Math.round(seconds * 1000)}ms`;
const BEAT_WORD = {perfect: 'ぴったり', good: 'おしい', miss: 'ずれ'};

// The game's controls and screen (put into root by initChordGame). where: 'page' (06) or 'tab' (chord-play.html).
const secs = n => `${n / 1000} 秒`;
function gameMarkup(where) {
  return `<p class="small">コード進行を選んで「スタート」。弾くコードが押さえる場所と一緒に光り、次のコードがうっすら光ります。弾けたコードには評価が付きます。「自分のペース」は弾けたら次へ進み、「テンポに合わせる」は1小節（4拍）ごとに次のコードへ進み、拍にどれだけ合わせてストロークできたかで点数が決まります（違うコードの小節は0点）。</p>
  <div class="cg-controls">
    <label>コード進行<select id="cgProg"></select></label>
    <label>遊び方<select id="cgMode"><option value="wait">自分のペース（弾けたら次へ）</option><option value="tempo">テンポに合わせる（1コード4拍）</option></select></label>
    <label class="check"><input id="cgDemo" type="checkbox"> お手本の音を鳴らす（ギターなしで試す）</label>
    <label class="check"><input id="cgRobot" type="checkbox" checked> 遊んでいる間ラジコンも動かす（正解・不正解・${REWARD_EVERY}コンボごと・クリアで動く）</label>
    <label class="check" id="cgClickWrap" hidden><input id="cgClick" type="checkbox" checked> クリック音</label>
    <div class="cg-buttons"><button id="cgStart" type="button" class="primary">スタート</button><button id="cgStop" type="button" class="ghost" disabled>やめる</button></div>
  </div>
  <div class="cg-play">
  <div class="cg-stage" id="cgStage" data-state="idle">
    <div class="cg-now" id="cgNow" aria-live="polite"></div>
    <div class="cg-score" id="cgScore"></div>
    <p class="cg-reward" id="cgRewardShow" data-kind="" aria-live="polite"></p>
  </div>
  <div class="cg-metro" id="cgMetro" data-state="idle" hidden>
    <p class="cg-metro-label" id="cgMetroLabel"></p>
    <div class="cg-metro-num" id="cgBeatNum" aria-live="off">1</div>
    <div class="cg-metro-dots" id="cgBeatDots" aria-hidden="true"></div>
    <p class="cg-metro-hit" id="cgHit" aria-live="polite"></p>
    <div class="cg-metro-tempo">
      <button type="button" class="cg-round" id="cgBpmDown" aria-label="テンポを1下げる">−</button>
      <input id="cgBpm" type="range" min="40" max="200" step="1" value="80" aria-label="テンポ（BPM）">
      <button type="button" class="cg-round" id="cgBpmUp" aria-label="テンポを1上げる">＋</button>
    </div>
    <p class="cg-metro-bpm"><b id="cgBpmShow">80</b> BPM</p>
    <p class="cg-metro-note" id="cgBpmNote"></p>
  </div>
  </div>
  <ol class="cg-lane" id="cgLane" aria-label="コード進行（光っているコードを弾きます）"></ol>
  <p id="cgStatus" class="small" role="status"></p>
  <details class="drawer cg-rewards"><summary>ゲームの動きを選ぶ<span class="subhead-note">motions</span></summary>
    <p class="small">ゲームでラジコンを動かしている間は、コードとコマンドの一覧の代わりに、ここの動きだけを送ります。正しく弾けたとき（テンポに合わせるでは Perfect・Good の小節）は正解の動きを ${secs(REWARD_KINDS[0].ms)}、間違えたとき（違うコード・Miss の小節）は不正解の動きを ${secs(REWARD_KINDS[1].ms)}、コンボが ${REWARD_EVERY} 回続くたびにごほうびの動きを ${secs(REWARD_KINDS[2].ms)}（${REWARD_EVERY * 2}・${REWARD_EVERY * 3} コンボではもっと大きな動き）、クリアしたら ${secs(REWARD_KINDS[5].ms)} 送り、そのあとは次に弾くまで止まります（「なし」は止まったまま）。不正解が続くと、2回目からはミスのたびに脚を開いて1段ずつ腰を落とし（Game_02〜06。5段目まで）、座ったまま次を待ちます。座っているときに正しく弾けると、正解の動きの代わりに立ち上がります（Game_07。やめたときも立ち上がります）。コンボとクリアの動きは、次のコードが弾けても最後まで続きます。初期値は車輪を使わない、その場の動きです。</p>
    <div class="cg-reward-rows" id="cgRewardRows"></div>
  </details>`;
}

// root: the element the game goes into. where: 'page' or 'tab' (gameMarkup).
// config(): 06's current setup (its hold / releaseHold / minScore are used here too).
// caption(command): the motion's name (05). startDemo(chords, progressionIndex) / stopDemo(): 06's synthesized
// strumming (it restarts the audio). inputHint: what to do when no sound comes.
// onPlay(running, robot, finished): a game starts (robot = 「ラジコンも動かす」 is on) or ends (finished = cleared, so a
// victory motion may still be playing); 06 then sends its commands.
// reward({kind, command, ms, hold}): a ゲームの動き to send for ms (command '': STOP), then STOP until the next one
// (hold: it stays, for sitting after misses in a row).
export function initChordGame({root, where = 'page', config, caption = id => id, startDemo, stopDemo, inputHint, onPlay = () => {}, reward = () => {}}) {
  root.innerHTML = gameMarkup(where);
  let game = null, classifier = null, strums = null, prog = 0, withDemo = false, flash = null, frame = 0, note = '';
  let withRobot = false, shownReward = null, rewardTimer = 0; // shownReward: {kind, text, until} on the stage
  let missStreak = 0; // wrong chords in a row: the robot sits lower with each (chord-game.js gameMotion)
  let drawn = {lane: '', now: '', score: '', dots: ''}, shownLit = null; // what is on screen, to redraw only what changed
  // Metronome click: its own AudioContext; frame time -> page time by the smallest delay seen (offset).
  let click = null, offset = Infinity, clicked = -Infinity;

  $('cgProg').innerHTML = PROGRESSIONS.map((p, i) => `<option value="${i}">${esc(p.name)}（${esc(p.chords)}）</option>`).join('');
  const best = () => { try { return JSON.parse(localStorage.getItem(BEST_KEY) || '{}'); } catch { return {}; } };
  const bestKey = () => `${PROGRESSIONS[prog].name}|${game?.mode ?? $('cgMode').value}`;
  const bpm = () => $('cgDemo').checked ? DEMO_BPM : Math.min(Math.max(Math.round(Number($('cgBpm').value)) || 80, BPM_MIN), BPM_MAX);
  function syncControls() {
    const tempo = $('cgMode').value === 'tempo', running = game && game.phase !== 'done', fixed = $('cgDemo').checked;
    $('cgMetro').hidden = !tempo; $('cgClickWrap').hidden = !tempo;
    $('cgStage').parentElement.classList.toggle('tempo', tempo);
    for (const id of ['cgBpm', 'cgBpmDown', 'cgBpmUp']) $(id).disabled = fixed || running;
    $('cgBpmShow').textContent = running ? game.bpm : bpm();
    $('cgBpmNote').textContent = fixed ? `お手本に合わせて ${DEMO_BPM} BPM（1コード ${CHORD_SECONDS} 秒）` : '1コード4拍。拍に合わせてストローク';
    for (const id of ['cgProg', 'cgMode', 'cgDemo', 'cgRobot']) $(id).disabled = running;
    $('cgStart').disabled = running; $('cgStop').disabled = !running;
  }
  $('cgMode').onchange = $('cgDemo').onchange = () => { syncControls(); render(); };
  $('cgProg').onchange = () => { prog = Number($('cgProg').value); game = null; note = ''; render(); };
  const setBpm = value => { $('cgBpm').value = Math.min(Math.max(value, BPM_MIN), BPM_MAX); syncControls(); };
  $('cgBpm').oninput = () => syncControls();
  $('cgBpmDown').onclick = () => setBpm(Number($('cgBpm').value) - 1);
  $('cgBpmUp').onclick = () => setBpm(Number($('cgBpm').value) + 1);

  // ---------- ゲームの動き: settings (saved, shared with the other tab) ----------
  const rewards = () => { try { return normalizeRewards(JSON.parse(localStorage.getItem(REWARD_KEY) || 'null'), COMMAND_IDS); } catch { return normalizeRewards(null, COMMAND_IDS); } };
  const saveRewards = r => { try { localStorage.setItem(REWARD_KEY, JSON.stringify(r)); } catch {} };
  const option = (id, selected) => `<option value="${id}"${id === selected ? ' selected' : ''}>${id}　${esc(caption(id))}</option>`;
  function renderRewards() {
    const r = rewards();
    $('cgRewardRows').innerHTML = REWARD_KINDS.map(k => `<label class="cg-reward-row"><span>${k.name}</span>
      <select data-kind="${k.id}" aria-label="${k.name}の動き"><option value=""${r[k.id] === '' ? ' selected' : ''}>なし</option>
      ${COMMAND_SETS.map(set => `<optgroup label="${set.prefix}">${setCommands(set.id).map(id => option(id, r[k.id])).join('')}</optgroup>`).join('')}</select></label>`).join('');
  }
  $('cgRewardRows').onchange = e => { const kind = e.target.dataset.kind; if (kind) saveRewards({...rewards(), [kind]: e.target.value}); };
  addEventListener('storage', e => { if (e.key === REWARD_KEY) renderRewards(); });
  const REWARD_WORD = {correct: '正解！', miss: '不正解…', combo1: 'ごほうび！', combo2: 'ごほうび！', combo3: 'ごほうび！', clear: 'クリアのダンス！'};
  // One step's motion: shown on the stage (combos, the clear and wrong chords; a correct chord already shows its
  // rating), and sent to the robot while the game moves it. '' = none: the robot stops.
  function earn(r) {
    if (!r) return;
    // The misses in a row count even while a combo or clear motion plays; the stand-up comes with the next right chord.
    const before = missStreak;
    missStreak = r.kind === 'miss' ? missStreak + 1 : 0;
    const playing = shownReward && performance.now() < shownReward.until ? shownReward.kind : null;
    if (!replacesReward(playing, r.kind)) return;
    const command = gameMotion(r.kind, r.kind === 'miss' ? missStreak : before, rewards()), kind = REWARD_KINDS.find(k => k.id === r.kind);
    // Sitting (misses in a row) stays after its time: the main page sends no STOP after it.
    if (withRobot) reward({kind: r.kind, command, ms: kind.ms, hold: r.kind === 'miss' && missStreak >= 2});
    const what = r.kind.startsWith('combo') ? `${r.combo} コンボ ` : r.kind === 'miss' && missStreak > 1 ? `${missStreak} 回連続 ` : '';
    const text = r.kind === 'correct' ? (before > 0 && command ? `立ち直った！　${caption(command)}` : '')
      : `${what}${REWARD_WORD[r.kind]}${command ? `　${caption(command)}` : ''}`;
    shownReward = {kind: r.kind, text, until: performance.now() + kind.ms, robot: withRobot};
    clearTimeout(rewardTimer); rewardTimer = setTimeout(schedule, kind.ms + 50);
  }

  function start() {
    prog = Number($('cgProg').value);
    const chords = progressionChords(PROGRESSIONS[prog]), mode = $('cgMode').value;
    withDemo = $('cgDemo').checked;
    // The demo restarts the audio, which resets 06 and this game, so it starts first.
    if (withDemo) startDemo(chords, prog);
    // With the demo the beats are its strums, from the start of the first analysis window (2048 samples, ~43 ms).
    game = new ChordGame(chords, {mode, bpm: bpm(), beats: 4, countIn: withDemo ? 0 : 1, lead: withDemo ? 2048 / 48000 : 0});
    const c = config(), types = [...new Set([...chords.map(k => k.type), 'maj', 'min'])];
    classifier = new ChordClassifier({...c, types: CHORD_TYPES.map(t => t.id).filter(t => types.includes(t)), chords: []});
    strums = new StrumDetector();
    // The click needs a user gesture to start its audio: this one.
    if (mode === 'tempo' && $('cgClick').checked) { try { click ??= new AudioContext(); click.resume(); } catch { click = null; } }
    offset = Infinity; clicked = -Infinity;
    flash = null; shownReward = null; missStreak = 0; note = withDemo ? '' : inputHint ?? '音を待っています。01 で G3 入力を開始してください（ギターなしなら「お手本の音を鳴らす」をオン）。';
    withRobot = $('cgRobot').checked;
    onPlay(true, withRobot);
    syncControls(); render();
  }
  function stop(why) {
    if (!game || game.phase === 'done') return;
    // Sitting after misses: it stands up before the robot is left alone (finished: let that motion play out).
    const sitting = withRobot && missStreak > 0;
    if (sitting) reward({kind: 'stand', command: gameMotion('correct', missStreak, rewards()), ms: REWARD_KINDS[0].ms});
    game = null; note = why; shownReward = null; missStreak = 0; onPlay(false, withRobot, sitting); syncControls(); render();
  }
  $('cgStart').onclick = start;
  $('cgStop').onclick = () => { const demo = withDemo; stop('やめました。'); if (demo) stopDemo(); };

  function finish() {
    const s = game.summary(), key = bestKey(), all = best(), before = all[key];
    if (before === undefined || s.score > before) { all[key] = s.score; try { localStorage.setItem(BEST_KEY, JSON.stringify(all)); } catch {} }
    note = '';
    onPlay(false, withRobot, true);
    syncControls();
    // Not inside this analysis frame: stopping the audio clears what the rest of the frame's handling reads (app.js).
    if (withDemo) setTimeout(stopDemo, 0);
  }

  // ---------- metronome click ----------
  // Beats due in the next 0.25 s are scheduled on the click's own clock, so they sound on the beat the game judges
  // (the beat's frame time + the smallest frame delay seen = page time; minus the output latency).
  function scheduleClicks() {
    if (!click || !game || game.mode !== 'tempo' || game.phase !== 'play' || !$('cgClick').checked || !Number.isFinite(offset)) return;
    const now = performance.now() / 1000, last = game.chords.length * game.beats - 1, latency = click.outputLatency || click.baseLatency || 0;
    for (let k = Math.max(clicked + 1, -game.countIn * game.beats); k <= last; k++) {
      const at = game.beatTime(k) + offset;
      if (at > now + .25) break;
      clicked = k;
      if (at < now - .02) continue; // too late to sound on time
      const when = click.currentTime + Math.max(at - now - latency, 0), accent = ((k % game.beats) + game.beats) % game.beats === 0;
      const osc = click.createOscillator(), gain = click.createGain();
      osc.frequency.value = accent ? 1500 : 1000;
      gain.gain.setValueAtTime(accent ? .3 : .18, when);
      gain.gain.exponentialRampToValueAtTime(.001, when + .05);
      osc.connect(gain).connect(click.destination);
      osc.start(when); osc.stop(when + .06);
    }
  }

  // ---------- drawing ----------
  function schedule() { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); }
  const put = (id, el, html) => { if (drawn[id] !== html) { drawn[id] = html; $(el).innerHTML = html; } };
  const chip = (k, cls, rating = null) => `<li class="cg-chord ${cls}" style="--mood:${TYPE[k.type].color}">
      <b>${esc(chordName(k.root, k.type))}</b>${chordDiagram(k.root, k.type, {width: 56})}
      <span class="cg-rating">${rating ? RATINGS[rating].name : ''}</span></li>`;
  function renderMetronome(v) {
    const tempo = game?.mode === 'tempo' && game.phase === 'play';
    const beat = tempo && v.beat !== null ? v.beat : 0, active = tempo && v.beat !== null;
    $('cgBeatNum').textContent = beat + 1;
    $('cgMetro').dataset.state = !game ? 'idle' : v.countdown ? 'count' : game.phase;
    $('cgMetroLabel').textContent = game?.mode !== 'tempo' ? '' : game.phase === 'ready' ? '音を待っています' : v.countdown ? 'カウント' : '';
    // Dots: this beat lit; the beats already played show how close the strum was.
    put('dots', 'cgBeatDots', Array.from({length: 4}, (_, b) => {
      const result = active ? v.beats?.[b] : null;
      return `<i class="${b === beat ? 'on' : ''} ${result ?? ''}"></i>`;
    }).join(''));
    const s = game?.strum, fresh = tempo && s && game.time - s.time < .6;
    $('cgHit').className = `cg-metro-hit ${fresh && s.rating ? s.rating : ''}`;
    $('cgHit').textContent = fresh ? (s.rating ? `${BEAT_WORD[s.rating]}  ${ms(s.err)}` : '拍の間') : '';
  }
  function render() {
    const chords = game?.chords ?? progressionChords(PROGRESSIONS[Number($('cgProg').value)]);
    const v = game ? game.view() : {now: -1, next: -1, beat: null, countdown: null, beats: null};
    const playing = game?.phase === 'play', done = game?.phase === 'done';
    // The lane: done chords show their rating, the one to play now is lit, the next one glows.
    put('lane', 'cgLane', chords.map((k, i) => {
      const r = game?.results[i]?.rating;
      return chip(k, r ? `done ${r}` : i === v.now ? 'now' : i === v.next ? 'next' : '', r);
    }).join(''));
    // Keep the chord to play in view when the lane is wider than the screen.
    const lit = $('cgLane').querySelector('.cg-chord.now') ?? $('cgLane').querySelector('.cg-chord.next');
    if (lit && lit !== shownLit) { shownLit = lit; const lane = $('cgLane'); lane.scrollTo({left: lit.offsetLeft - lane.clientWidth / 2 + lit.clientWidth / 2, behavior: 'smooth'}); }
    // The big card: the chord to play (in the count-in, the first one with the beats left).
    const target = v.now >= 0 ? chords[v.now] : v.next >= 0 && playing ? chords[v.next] : null;
    const stage = $('cgStage'), showFlash = !!flash && performance.now() - flash.at < 900;
    stage.dataset.state = done ? 'done' : !game ? 'idle' : game.phase === 'ready' ? 'ready' : v.countdown ? 'count' : 'play';
    stage.style.setProperty('--mood', target ? TYPE[target.type].color : '#8d8b85');
    if (done) {
      const s = game.summary(), b = best()[bestKey()];
      const detail = game.mode === 'wait' ? ` · ${s.seconds.toFixed(1)} 秒 · ミス ${s.mistakes}`
        : ` · 拍に合ったストローク ${Math.round(s.beatsHit * 100)}%${s.meanOffset === null ? '' : ` · 平均 ${ms(s.meanOffset)}（${Math.abs(s.meanOffset) < .02 ? 'ちょうど' : s.meanOffset > 0 ? '遅め' : '早め'}）`}`;
      put('now', 'cgNow', `<p class="cg-big">クリア！</p>
        <p class="cg-sub">${game.mode === 'tempo' ? 'タイミング' : '正確さ'} ${Math.round(s.accuracy * 100)}% · ${Object.entries(s.counts).filter(([, n]) => n).map(([k, n]) => `${RATINGS[k].name} ${n}`).join(' · ')}${detail}</p>`);
      put('score', 'cgScore', `<b>${s.score}</b><span>点${s.score >= b ? '（ベスト）' : `　ベスト ${b}`}</span><small>最大コンボ ${s.maxCombo}</small>`);
    } else if (target && game) {
      const why = v.countdown ? `${v.countdown}…　最初は ${chordName(target.root, target.type)}` : game.mode === 'wait' ? 'このコードを弾いてください' : '拍に合わせてストローク';
      put('now', 'cgNow', `<div class="cg-target"><b>${esc(chordName(target.root, target.type))}</b>${chordDiagram(target.root, target.type, {width: 240})}</div>
        <p class="cg-sub">${why}</p>`);
      put('score', 'cgScore', `<b>${game.score}</b><span>点</span><small>${game.combo > 1 ? `${game.combo} コンボ` : '&nbsp;'}</small>
        <em class="cg-flash ${showFlash ? flash.rating : ''}">${showFlash ? RATINGS[flash.rating].name : ''}</em>`);
    } else {
      put('now', 'cgNow', `<p class="cg-sub">${game ? '' : '「スタート」で始めます。光ったコードを弾くと、次のコードが光ります。'}</p>`);
      put('score', 'cgScore', game ? `<b>${game.score}</b><span>点</span>` : `<span>ベスト ${best()[bestKey()] ?? '—'}</span>`);
    }
    renderMetronome(v);
    const showReward = shownReward && performance.now() < shownReward.until ? shownReward : null;
    $('cgRewardShow').dataset.kind = showReward?.kind ?? '';
    $('cgRewardShow').textContent = showReward?.text ? showReward.text + (showReward.robot ? '' : '（ラジコンは動かしていません）') : '';
    $('cgStatus').textContent = game?.phase === 'ready' || !playing ? note : '';
  }

  syncControls(); renderRewards(); render();
  return {
    // The motions' names changed (05), or arrived (the tab gets them from the main page).
    refresh() { renderRewards(); },
    // Every analysis frame (from 06's feed).
    feed(f, silent) {
      if (!game || game.phase === 'done') return;
      offset = Math.min(offset, performance.now() / 1000 - f.time);
      const {chord} = classifier.step(f, silent);
      const before = {combo: game.combo, mistakes: game.mistakes};
      const events = game.step(f.time, chord, strums.step(f));
      if (events.length) flash = {rating: events.at(-1).rating, at: performance.now()};
      earn(rewardFor(before, game, events));
      scheduleClicks();
      if (game.phase === 'done') finish();
      schedule();
    },
    // The audio stopped (06 reset): a game being played ends.
    reset() { if (game && game.phase !== 'done') stop('音が止まったので終了しました。'); },
    // End a game being played as 「やめる」 does (its demo stops too), with why on the screen.
    quit(why) { if (!game || game.phase === 'done') return; const demo = withDemo; stop(why); if (demo) stopDemo(); },
    // Choose a progression (from its card) and show the game.
    open(index) {
      if (game && game.phase !== 'done') return;
      $('cgProg').value = String(index); prog = index; game = null; note = '';
      $('chordGameFold').open = true; syncControls(); render();
      $('chordGameFold').scrollIntoView({behavior: 'smooth', block: 'start'});
      $('cgStart').focus({preventScroll: true});
    }
  };
}
