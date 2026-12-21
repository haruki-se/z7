// 06 コードで動かす: shows the chord being strummed and the 12 notes heard, edits the chord list and its commands,
// and (in chord mode) sends the command to the robot (robot-ui.js fromPlayMode). The judging itself is chord.js.
import {COMMAND_IDS} from './motion.js';
import {motionDiagram} from './diagram.js';
import {CHORD_TYPES, ChordClassifier, DEFAULT_CHORD_CONFIG, MAX_CHORDS, PROGRESSIONS, ROOT_NAMES, TYPE_IDS, chordName, chordNotes, copyChordConfig, progressionChords, renewChordCommands, sameChord, upgradeChordConfig, validateChordConfig} from './chord.js';
import {CHORD_SECONDS, makeChordDemo} from './chord-demo.js';
import {chordDiagram} from './chord-shapes.js';
import {initChordGame} from './chord-game-ui.js';

const $ = id => document.getElementById(id);
const STORAGE_KEY = 'guitar-motion-lab/chord/v2';
// v1 = commands of the motion set before 2026-12-18: moved over with renewChordCommands (chord.js).
const V1_STORAGE_KEY = 'guitar-motion-lab/chord/v1';
const FOLD_KEY = 'guitar-motion-lab/chord/folds'; // which of the two drawers (progressions / chord list) are open
const TYPE = Object.fromEntries(CHORD_TYPES.map(t => [t.id, t]));
const NONE_COLOR = '#8d8b85';
// Offered first when a chord is added: common open and barre chords, the first one not in the list yet.
const SUGGESTED = [[5, 'maj'], [11, 'min'], [7, '7'], [9, '7'], [4, '7'], [2, '7'], [11, '7'], [9, 'm7'], [4, 'm7'], [5, 'min'], [4, '5'], [9, '5']];
// The demo without any chord in the list.
const DEMO_FALLBACK = [{root: 0, type: 'maj'}, {root: 7, type: 'maj'}, {root: 9, type: 'min'}, {root: 5, type: 'maj'}];
const FALLBACKS = [
  {id: 'other', name: 'そのほかのコード', hint: '一覧にないコードを弾いたとき'},
  {id: 'none', name: 'コードなし', hint: '単音やはっきりしない音のとき（無音のときはいつも STOP）'}
];
const esc = text => String(text).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const pct = v => `${Math.round(v * 100)}%`;
const listOf = chords => chords.map(({root, type}) => ({root, type}));

// robot: initRobot()'s API; playDemo({make, label, monitor}) / stopDemo(): play a synthesized demo through the
// analysis (app.js).
export function initChord({robot, playDemo, stopDemo}) {
  let config = load(), result = {chord: null, command: 'STOP', heard: null, candidate: null, silent: true}, chroma = null;
  let demo = null;      // the chords the demo strums now ([{root, type}]), or null
  let demoSource = null; // 'list' (the chord list) or the index of the progression it strums
  let gameTurnedOn = false; // chord mode was turned on by the practice game (see onPlay)
  let shown = '', frame = 0;
  const classifier = new ChordClassifier(config);

  function load() {
    try {
      const current = localStorage.getItem(STORAGE_KEY);
      const saved = current !== null ? JSON.parse(current) : renewChordCommands(upgradeChordConfig(JSON.parse(localStorage.getItem(V1_STORAGE_KEY) || 'null')));
      if (validateChordConfig(saved)) return saved;
    } catch {}
    return copyChordConfig(DEFAULT_CHORD_CONFIG);
  }
  // Every edit goes through here: kept only when the whole setup is valid.
  function commit(next) {
    if (!validateChordConfig(next)) return false;
    config = next; classifier.config = config;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(config)); } catch {}
    renderEditor(); shown = ''; schedule();
    followDemo();
    return true;
  }
  const edit = change => { const next = copyChordConfig(config); change(next); return commit(next); };
  const note = text => { $('chordEditStatus').textContent = text; };

  // ---------- editor ----------
  const commandOptions = selected => ['STOP', ...COMMAND_IDS].map(id =>
    `<option value="${id}"${id === selected ? ' selected' : ''}>${id === 'STOP' ? 'STOP　止まる' : `${id}　${esc(robot.caption(id))}`}</option>`).join('');
  const rootOptions = selected => ROOT_NAMES.map((name, i) => `<option value="${i}"${i === selected ? ' selected' : ''}>${name}</option>`).join('');
  const typeOptions = selected => CHORD_TYPES.map(t => `<option value="${t.id}"${t.id === selected ? ' selected' : ''}>${t.name}</option>`).join('');
  const chart = (command, color) => `<span class="scale-row-chart" title="${esc(`${command}　${robot.caption(command)}`)}">${motionDiagram(robot.program(command), color)}</span>`;
  function renderEditor() {
    $('chordTypes').innerHTML = CHORD_TYPES.map(t => `<label class="accept-chip" style="--chip:${t.color}"><input type="checkbox" value="${t.id}"
      ${config.types.includes(t.id) ? 'checked' : ''} ${config.types.length === 1 && config.types.includes(t.id) ? 'disabled' : ''}><b>${esc(chordName(0, t.id))}</b><span>${t.name}</span></label>`).join('');
    $('chordRows').innerHTML = config.chords.map((k, i) => {
      const t = TYPE[k.type], name = chordName(k.root, k.type), off = !config.types.includes(k.type);
      return `<div class="chord-row${off ? ' warn' : ''}" data-i="${i}" style="--mood:${t.color}">
        <div class="chord-row-head"><b>${esc(name)}</b><span class="chord-row-notes">${chordNotes(k.root, k.type).map(pc => `<i>${ROOT_NAMES[pc]}</i>`).join('')}</span></div>
        <span class="chord-row-shape">${chordDiagram(k.root, k.type, {width: 54})}</span>
        <label class="chord-row-pick"><span>コード</span><span class="chord-row-chord">
          <select data-act="root" aria-label="${i + 1}番目のコードの根音">${rootOptions(k.root)}</select>
          <select data-act="type" aria-label="${i + 1}番目のコードの種類">${typeOptions(k.type)}</select></span></label>
        <label class="chord-row-pick"><span>コマンド</span><select data-act="command" aria-label="${esc(name)}のときに送るコマンド">${commandOptions(k.command)}</select></label>
        ${chart(k.command, t.color)}
        <button type="button" class="ghost chord-row-x" data-act="delete" aria-label="${esc(name)}を一覧から外す" title="一覧から外す">×</button>
        ${off ? `<p class="chord-row-warn">⚠ ${t.name}を判定していないので、このコードは送られません（上の「判定するコードの種類」でオンにします）</p>` : ''}
      </div>`;
    }).join('') || '<p class="small">一覧にコードがありません。「＋ コードを追加」で足します。</p>';
    $('chordAdd').disabled = config.chords.length >= MAX_CHORDS;
    $('chordFallbacks').innerHTML = FALLBACKS.map(f => `<div class="chord-row fallback" data-fallback="${f.id}" style="--mood:${NONE_COLOR}">
        <div class="chord-row-head"><b>${f.name}</b><small>${f.hint}</small></div>
        <label class="chord-row-pick"><span>コマンド</span><select data-act="${f.id}" aria-label="${f.name}のときに送るコマンド">${commandOptions(config[f.id])}</select></label>
        ${chart(config[f.id], NONE_COLOR)}
      </div>`).join('');
    $('chordHold').value = config.hold;
    $('chordRelease').value = config.releaseHold;
    $('chordMinScore').value = config.minScore;
    for (const id of ['chordHold', 'chordRelease', 'chordMinScore']) $(id).removeAttribute('aria-invalid');
    renderProgressions();
  }

  // ---------- well-known progressions: what each chord would send with the list now ----------
  // A chord sends its row's command when it is in the list and its type is judged, otherwise the "other" command.
  const rowFor = chord => config.chords.find(k => sameChord(k, chord) && config.types.includes(k.type));
  const missing = chords => chords.filter((k, i) => !config.chords.some(row => sameChord(row, k)) && chords.findIndex(o => sameChord(o, k)) === i);
  function renderProgressions() {
    $('chordProgs').innerHTML = PROGRESSIONS.map((prog, pi) => {
      const chords = progressionChords(prog), lack = missing(chords);
      const seq = chords.map(k => {
        const row = rowFor(k), command = row ? row.command : config.other, name = chordName(k.root, k.type);
        return `<li class="${row ? '' : 'unlisted'}" style="--mood:${TYPE[k.type].color}" title="${esc(`${name} → ${command}${command === 'STOP' ? '' : `　${robot.caption(command)}`}${row ? '' : '（一覧にない）'}`)}"><b>${esc(name)}</b>${chordDiagram(k.root, k.type, {width: 44})}<span>${command}</span></li>`;
      }).join('');
      const room = config.chords.length + lack.length <= MAX_CHORDS;
      return `<div class="chord-prog${demoSource === pi ? ' playing' : ''}" data-prog="${pi}">
        <div class="chord-prog-head"><b>${esc(prog.name)}</b><small>キー ${prog.key} · ${esc(prog.note)}</small></div>
        <div class="chord-prog-buttons">
          ${demoSource === pi ? `<button type="button" class="ghost" data-act="stop" aria-label="${esc(prog.name)}を止める">止める</button>`
            : `<button type="button" class="ghost" data-act="play" aria-label="${esc(prog.name)}を鳴らす">鳴らす</button>`}
          <button type="button" class="ghost" data-act="game" aria-label="${esc(prog.name)}で遊ぶ">遊ぶ</button>
          <button type="button" class="ghost" data-act="add" ${lack.length && room ? '' : 'disabled'} title="${lack.length ? (room ? `${lack.map(k => chordName(k.root, k.type)).join(' ')} を一覧に足す（コマンドは STOP）` : `一覧は ${MAX_CHORDS} 個までです`) : 'どのコードも一覧にあります'}">足りないコードを追加</button>
        </div>
        <ol class="chord-prog-seq" aria-label="${esc(prog.name)}のコードと送るコマンド">${seq}</ol>
        <p class="chord-prog-songs"><span>使われている曲</span>${prog.songs.map(esc).join('　')}</p>
      </div>`;
    }).join('');
  }
  $('chordProgs').onclick = e => {
    const button = e.target.closest('[data-act]'), card = e.target.closest('[data-prog]');
    if (!button || !card) return;
    const pi = Number(card.dataset.prog), prog = PROGRESSIONS[pi], chords = progressionChords(prog);
    if (button.dataset.act === 'play') startDemo(chords, pi);
    if (button.dataset.act === 'stop') stopDemo();
    if (button.dataset.act === 'game') game.open(pi);
    if (button.dataset.act === 'add') {
      const lack = missing(chords);
      if (lack.length && edit(c => { c.types = TYPE_IDS.filter(t => c.types.includes(t) || lack.some(k => k.type === t)); c.chords.push(...lack.map(k => ({...k, command: 'STOP'}))); }))
        $('chordProgStatus').textContent = `${lack.map(k => chordName(k.root, k.type)).join(' ')} を一覧に足しました（コマンドは STOP。下の「コードとコマンド」で選びます）。`;
      else $('chordProgStatus').textContent = `一覧は ${MAX_CHORDS} 個までです。使わないコードを外してから足してください。`;
    }
  };

  // ---------- drawers: remember which are open ----------
  try {
    const folds = JSON.parse(localStorage.getItem(FOLD_KEY) || '{}');
    for (const id of ['chordProgFold', 'chordListFold']) if (typeof folds[id] === 'boolean') $(id).open = folds[id];
  } catch {}
  for (const id of ['chordProgFold', 'chordListFold']) $(id).addEventListener('toggle', () => {
    try { localStorage.setItem(FOLD_KEY, JSON.stringify({chordProgFold: $('chordProgFold').open, chordListFold: $('chordListFold').open})); } catch {}
  });
  $('chordTypes').onchange = e => {
    const id = e.target.value, on = e.target.checked;
    if (edit(c => { c.types = TYPE_IDS.filter(t => t === id ? on : c.types.includes(t)); }))
      note(`${TYPE[id].name}を${on ? '判定する' : '判定しない'}ようにしました。${on ? '' : '近い種類のコードとして判定します。'}`);
  };
  $('chordRows').onchange = e => {
    const row = e.target.closest('[data-i]'), act = e.target.dataset.act;
    if (!row || !act) return;
    const i = Number(row.dataset.i), next = copyChordConfig(config), chord = next.chords[i];
    if (act === 'root') chord.root = Number(e.target.value);
    if (act === 'type') chord.type = e.target.value;
    if (act === 'command') chord.command = e.target.value;
    if (commit(next)) note(act === 'command' ? `${chordName(chord.root, chord.type)} → コマンド ${chord.command}` : '');
    else { note(`${chordName(chord.root, chord.type)} はすでに一覧にあります。`); renderEditor(); }
  };
  $('chordRows').onclick = e => {
    const button = e.target.closest('[data-act="delete"]');
    if (!button) return;
    const i = Number(button.closest('[data-i]').dataset.i), {root, type} = config.chords[i];
    if (edit(c => { c.chords.splice(i, 1); })) note(`${chordName(root, type)} を一覧から外しました。`);
  };
  $('chordAdd').onclick = () => {
    const free = ([root, type]) => !config.chords.some(k => k.root === root && k.type === type);
    const pick = SUGGESTED.find(free) ?? TYPE_IDS.flatMap(type => ROOT_NAMES.map((_, root) => [root, type])).find(free);
    if (pick && edit(c => { c.chords.push({root: pick[0], type: pick[1], command: 'STOP'}); }))
      note(`${chordName(pick[0], pick[1])} を足しました。コードとコマンドを選んでください。`);
  };
  $('chordFallbacks').onchange = e => {
    const act = e.target.dataset.act;
    if (act === 'other' || act === 'none') edit(c => { c[act] = e.target.value; });
  };
  const field = (id, key) => {
    $(id).onchange = e => { if (!commit({...copyChordConfig(config), [key]: Number(e.target.value)})) e.target.setAttribute('aria-invalid', 'true'); };
  };
  field('chordHold', 'hold'); field('chordRelease', 'releaseHold'); field('chordMinScore', 'minScore');
  $('chordReset').onclick = () => { if (commit(copyChordConfig(DEFAULT_CHORD_CONFIG))) note('06 の設定を初期値に戻しました。'); };

  // ---------- mode ----------
  $('chordOn').onchange = () => {
    robot.setPlayMode('chord', $('chordOn').checked);
    robot.fromPlayMode('chord', result.command);
  };
  robot.onPlayMode(mode => { $('chordOn').checked = mode === 'chord'; if (mode !== 'chord') gameTurnedOn = false; shown = ''; schedule(); });

  // ---------- demo: strum the chords of the list in order ----------
  const listChords = () => config.chords.length ? listOf(config.chords) : DEMO_FALLBACK;
  // source: 'list' or the index of a progression (PROGRESSIONS).
  function startDemo(chords = listChords(), source = 'list') {
    const names = chords.map(k => chordName(k.root, k.type)).join(' → ');
    const what = source === 'list' ? names : `${PROGRESSIONS[source].name}（${names}）`;
    // playDemo restarts the audio, which first resets 06 (and clears `demo`), so the new demo is set after it
    playDemo({make: rate => makeChordDemo(rate, chords).samples, label: `合成デモ音源（${what} をストローク）`, monitor: true});
    demo = chords; demoSource = source;
    const status = `${what} を ${CHORD_SECONDS} 秒ずつストロークしています（くり返し・音量は 01 の出力音量）。`;
    $('chordDemoStatus').textContent = status;
    $('chordProgStatus').textContent = source === 'list' ? '' : status;
    $('chordDemoStop').disabled = false;
    renderProgressions();
  }
  // The list changed while the list demo plays: strum the new list (a new command alone needs no restart).
  function followDemo() {
    if (demo && demoSource === 'list' && JSON.stringify(listChords()) !== JSON.stringify(demo)) startDemo();
  }
  $('chordDemo').onclick = () => startDemo();
  $('chordDemoStop').onclick = () => stopDemo();

  // ---------- stage ----------
  // Drawn on the next animation frame, not on every analysis frame (about 47 a second); the robot is told at once.
  function schedule() { if (!frame) frame = requestAnimationFrame(renderStage); }
  $('chordChroma').innerHTML = ROOT_NAMES.map(name => `<li><i></i><span>${name}</span></li>`).join('');
  function why() {
    const h = result.heard;
    if (result.silent) return '<span>コードをストロークすると判定を始めます。</span>';
    const parts = [];
    if (!h) parts.push('<span>はっきりしません</span>');
    else if (h.type === 'note') parts.push('<span>単音（コードではありません）</span>');
    else if (h.score < config.minScore) parts.push(`<span>はっきりしません（${esc(chordName(h.root, h.type))} に ${pct(h.score)}）</span>`);
    else parts.push(`<span>聞こえている和音：<b>${esc(chordName(h.root, h.type))}</b> ${pct(h.score)}</span>`);
    const c = result.candidate;
    if (c) parts.push(`<span class="chord-switch">→ ${c.root === null ? 'コードなし' : esc(chordName(c.root, c.type))}に切り替え中</span>`);
    return parts.join('');
  }
  function renderStage() {
    frame = 0;
    const on = $('chordOn').checked, chord = result.chord, type = chord ? TYPE[chord.type] : null;
    // the bars every time (they move with the sound); the chord tones (of the chord, else of the one heard) lit
    const lit = chord ? chordNotes(chord.root, chord.type)
      : result.heard && result.heard.type !== 'note' && result.heard.score >= config.minScore ? chordNotes(result.heard.root, result.heard.type) : [];
    const top = chroma ? Math.max(...chroma) : 0;
    [...$('chordChroma').children].forEach((li, pc) => {
      li.firstChild.style.height = `${top > 0 ? Math.round(chroma[pc] / top * 100) : 0}%`;
      li.dataset.on = String(lit.includes(pc));
    });
    const listed = chord && config.chords.findIndex(k => sameChord(k, chord));
    const key = [chord && chordName(chord.root, chord.type), result.command, result.silent, on, why(), listed].join('|');
    if (key === shown) return;
    shown = key;
    const stage = $('chordStage');
    stage.style.setProperty('--mood', type?.color ?? NONE_COLOR);
    stage.dataset.active = String(!!chord);
    $('chordName').textContent = chord ? chordName(chord.root, chord.type) : '—';
    $('chordType').textContent = chord ? `${type.name} · ${chordNotes(chord.root, chord.type).map(pc => ROOT_NAMES[pc]).join(' ')}${listed >= 0 ? '' : ' · 一覧にないコード'}`
      : result.silent ? '無音' : 'コードなし';
    $('chordCommand').textContent = result.command;
    $('chordCommand').title = robot.caption(result.command);
    $('chordWhy').innerHTML = why();
    // the row that is sending now
    for (const row of $('chordRows').querySelectorAll('[data-i]')) row.classList.toggle('active', !result.silent && Number(row.dataset.i) === listed);
    for (const row of $('chordFallbacks').children)
      row.classList.toggle('active', !result.silent && (row.dataset.fallback === 'other' ? !!chord && listed < 0 : !chord));
    $('chordBadge').textContent = on ? (result.command === 'STOP' ? 'コードモード' : `送信中 ${result.command}`) : '待機中';
    $('chordBadge').classList.toggle('active', on && result.command !== 'STOP');
  }

  // While a game is played the robot moves too: chord mode is turned on (the commands of the chord list above, sent
  // from 06's own judging), and off again after the game if the game turned it on (gameTurnedOn).
  function onPlay(running, withRobot) {
    if (running && withRobot && !$('chordOn').checked) {
      robot.setPlayMode('chord', true); robot.fromPlayMode('chord', result.command); gameTurnedOn = true;
    } else if (!running && gameTurnedOn) {
      gameTurnedOn = false;
      if ($('chordOn').checked) robot.setPlayMode('chord', false);
    }
  }
  const game = initChordGame({config: () => config, startDemo: (chords, pi) => startDemo(chords, pi), stopDemo: () => stopDemo(), onPlay});
  renderEditor(); renderStage();
  return {
    // Every analysis frame, with 03's silence judgement (its gate and hold).
    feed(f, silent) {
      result = classifier.step(f, silent);
      game.feed(f, silent);
      chroma = silent ? null : f.chroma;
      robot.fromPlayMode('chord', result.command);
      schedule();
    },
    reset() {
      game.reset();
      const progression = demoSource !== null && demoSource !== 'list';
      demo = null; demoSource = null; $('chordDemoStatus').textContent = ''; $('chordDemoStop').disabled = true;
      if (progression) { $('chordProgStatus').textContent = ''; renderProgressions(); }
      classifier.reset(); result = {chord: null, command: 'STOP', heard: null, candidate: null, silent: true}; chroma = null;
      robot.fromPlayMode('chord', 'STOP');
      shown = ''; schedule();
    },
    // The 05 programs changed (names / diagrams of the commands).
    refresh() { renderEditor(); shown = ''; schedule(); }
  };
}
