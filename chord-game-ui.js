// 06 「コード進行で遊ぶ」: the practice game's screen. The chord to play lights up (with where to press), the next one
// glows faintly, and each chord gets its rating as it is heard. The rules are chord-game.js; the chords come from the
// same audio analysis as 06 (its own ChordClassifier, judging only the chord types of the progression plus major and
// minor, so a wrong chord is still recognized), the strums from StrumDetector.
// Tempo mode shows a metronome (beat number, four beat dots, tempo slider) and can click the beats.
import {CHORD_TYPES, ChordClassifier, PROGRESSIONS, chordName, progressionChords} from './chord.js';
import {chordDiagram} from './chord-shapes.js';
import {CHORD_SECONDS} from './chord-demo.js';
import {ChordGame, RATINGS, StrumDetector} from './chord-game.js';

const $ = id => document.getElementById(id);
const BEST_KEY = 'guitar-motion-lab/chord/game-best';
const TYPE = Object.fromEntries(CHORD_TYPES.map(t => [t.id, t]));
const esc = text => String(text).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const DEMO_BPM = 4 * 60 / CHORD_SECONDS; // the demo strums a chord every CHORD_SECONDS: 4 beats at this tempo
const BPM_MIN = 40, BPM_MAX = 200;
const ms = seconds => `${seconds > 0 ? '+' : ''}${Math.round(seconds * 1000)}ms`;
const BEAT_WORD = {perfect: 'ぴったり', good: 'おしい', miss: 'ずれ'};

// config(): 06's current setup (its hold / releaseHold / minScore are used here too).
// startDemo(chords, progressionIndex) / stopDemo(): 06's synthesized strumming (it restarts the audio).
// onPlay(running, robot): a game starts (robot = 「ラジコンも動かす」 is on) or ends; 06 then sends its commands.
export function initChordGame({config, startDemo, stopDemo, onPlay = () => {}}) {
  let game = null, classifier = null, strums = null, prog = 0, withDemo = false, flash = null, frame = 0, note = '';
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
    flash = null; note = withDemo ? '' : '音を待っています。01 で G3 入力を開始してください（ギターなしなら「お手本の音を鳴らす」をオン）。';
    onPlay(true, $('cgRobot').checked);
    syncControls(); render();
  }
  function stop(why) {
    if (!game || game.phase === 'done') return;
    game = null; note = why; onPlay(false); syncControls(); render();
  }
  $('cgStart').onclick = start;
  $('cgStop').onclick = () => { const demo = withDemo; stop('やめました。'); if (demo) stopDemo(); };

  function finish() {
    const s = game.summary(), key = bestKey(), all = best(), before = all[key];
    if (before === undefined || s.score > before) { all[key] = s.score; try { localStorage.setItem(BEST_KEY, JSON.stringify(all)); } catch {} }
    note = '';
    onPlay(false);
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
      <b>${esc(chordName(k.root, k.type))}</b>${chordDiagram(k.root, k.type, {width: 46})}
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
      put('now', 'cgNow', `<div class="cg-target"><b>${esc(chordName(target.root, target.type))}</b>${chordDiagram(target.root, target.type, {width: 110})}</div>
        <p class="cg-sub">${why}</p>`);
      put('score', 'cgScore', `<b>${game.score}</b><span>点</span><small>${game.combo > 1 ? `${game.combo} コンボ` : '&nbsp;'}</small>
        <em class="cg-flash ${showFlash ? flash.rating : ''}">${showFlash ? RATINGS[flash.rating].name : ''}</em>`);
    } else {
      put('now', 'cgNow', `<p class="cg-sub">${game ? '' : '「スタート」で始めます。光ったコードを弾くと、次のコードが光ります。'}</p>`);
      put('score', 'cgScore', game ? `<b>${game.score}</b><span>点</span>` : `<span>ベスト ${best()[bestKey()] ?? '—'}</span>`);
    }
    renderMetronome(v);
    $('cgStatus').textContent = game?.phase === 'ready' || !playing ? note : '';
  }

  syncControls(); render();
  return {
    // Every analysis frame (from 06's feed).
    feed(f, silent) {
      if (!game || game.phase === 'done') return;
      offset = Math.min(offset, performance.now() / 1000 - f.time);
      const {chord} = classifier.step(f, silent);
      const events = game.step(f.time, chord, strums.step(f));
      if (events.length) flash = {rating: events.at(-1).rating, at: performance.now()};
      scheduleClicks();
      if (game.phase === 'done') finish();
      schedule();
    },
    // The audio stopped (06 reset): a game being played ends.
    reset() { if (game && game.phase !== 'done') stop('音が止まったので終了しました。'); },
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
