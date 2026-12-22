// 「コードで遊ぶ」 tab (chord-play.html): 06's chord judging, chord mode switch and practice game on their own page.
// The main page (chord-ui.js) has the audio and the robot: it sends its analysis frames and what it sends to the
// robot over CHORD_CHANNEL; the game here judges the chords from those frames and asks the main page to switch chord
// mode on, play the demo and send ゲームの動き (correct / incorrect, combos, the clear).
import {CHORD_TYPES, DEFAULT_CHORD_CONFIG, ROOT_NAMES, chordName, chordNotes, sameChord} from './chord.js';
import {CHORD_CHANNEL, initChordGame} from './chord-game-ui.js';

const $ = id => document.getElementById(id);
const STALE_MS = 600; // no frame for this long = the main page stopped or was closed
const TYPE = Object.fromEntries(CHORD_TYPES.map(t => [t.id, t]));
const NONE_COLOR = '#8d8b85';
const channel = new BroadcastChannel(CHORD_CHANNEL);
let state = null, last = null, receivedAt = 0, queued = false, waitingDemo = false, playing = false;
const post = message => channel.postMessage(message);
const caption = id => id === 'STOP' ? '停止' : state?.captions?.[id] ?? id;

const game = initChordGame({root: $('cgRoot'), where: 'tab', caption,
  // Before the main page answers: 06's defaults.
  config: () => state?.config ?? DEFAULT_CHORD_CONFIG,
  startDemo: (chords, prog) => { waitingDemo = true; post({type: 'demo', chords, prog}); },
  stopDemo: () => post({type: 'demoStop'}),
  inputHint: '音を待っています。元のタブの 01 で G3 入力を開始してください（ギターなしなら「お手本の音を鳴らす」をオン）。',
  onPlay: (running, robot, finished) => { playing = running; post({type: 'play', running, robot, finished}); },
  reward: r => post({type: 'reward', ...r})});
// The tab's layout: the game's parts go into their places on this page (their handlers come along): the controls
// in the top row (with the chord mode switch), the game's stage next to the chord stage and the metronome (tempo mode)
// in one row of equal height, the lane under them, the description and the motions drawer at the bottom.
const root = $('cgRoot'), part = selector => root.querySelector(selector);
$('cpControls').prepend(part('.cg-controls'));
$('cpStages').prepend(part('#cgStage'));
$('cpStages').append(part('#cgMetro'));
$('cpLane').append(part('#cgLane'), part('#cgStatus'));
$('cpNotes').prepend(part('p.small'));
$('cpMore').append(part('.cg-rewards'));
// Leaving the tab mid-game: the main page turns chord mode off again (if the game turned it on).
addEventListener('pagehide', () => { if (playing) post({type: 'play', running: false}); });

$('chordChroma').innerHTML = ROOT_NAMES.map(name => `<li><i></i><span>${name}</span></li>`).join('');
$('chordOn').onchange = () => post({type: 'chordMode', on: $('chordOn').checked});

channel.onmessage = ({data}) => {
  if (data?.type === 'state') {
    const renamed = JSON.stringify(state?.captions) !== JSON.stringify(data.captions);
    state = data; $('chordOn').disabled = false; $('chordOn').checked = !!data.chordMode;
    if (renamed) game.refresh(); // the reward lists show the motions' names
  }
  if (data?.type === 'frame') {
    last = data; receivedAt = performance.now();
    if (!state) post({type: 'hello'});
    game.feed(data.f, data.silent);
  }
  if (data?.type === 'demo-started') waitingDemo = false;
  // Asking for the demo restarts the main page's audio: its stop is not the end of the game.
  if (data?.type === 'stop') { last = null; if (!waitingDemo) game.reset(); }
  schedule();
};
post({type: 'hello'});

function schedule() { if (!queued) { queued = true; requestAnimationFrame(render); } }
function render() {
  queued = false;
  const live = !!last && performance.now() - receivedAt < STALE_MS;
  document.body.dataset.live = String(live);
  $('cpStatus').textContent = live ? (last.mode === 'live' ? 'LIVE' : 'DEMO') : state ? '停止中' : '元のタブなし';
  $('cpStatus').classList.toggle('live', live);
  const d = live ? last : null, chord = d?.chord ?? null, type = chord ? TYPE[chord.type] : null;
  const stage = $('chordStage');
  stage.style.setProperty('--mood', type?.color ?? NONE_COLOR);
  stage.dataset.active = String(!!chord);
  $('chordName').textContent = chord ? chordName(chord.root, chord.type) : '—';
  const listed = chord && state ? state.config.chords.some(k => sameChord(k, chord)) : true;
  $('chordType').textContent = chord ? `${type.name} · ${chordNotes(chord.root, chord.type).map(pc => ROOT_NAMES[pc]).join(' ')}${listed ? '' : ' · 一覧にないコード'}`
    : !d || d.silent ? '無音' : 'コードなし';
  const command = d?.command ?? 'STOP', on = !!state?.chordMode;
  $('chordCommand').textContent = command;
  $('chordCommand').dataset.long = String(command.length > 6);
  $('chordSend').innerHTML = !d ? '' : `<span>${on ? 'ラジコンへ送信中' : '送信オフ（通常演奏モード）'}：<b>${command === 'STOP' ? '停止' : `${command} ${caption(command)}`}</b>${d.reward ? '（ゲームの動き）' : ''}</span>`;
  // the bars move with the sound; the chord tones lit
  const chroma = d && !d.silent ? d.f.chroma : null, top = chroma ? Math.max(...chroma) : 0, lit = chord ? chordNotes(chord.root, chord.type) : [];
  [...$('chordChroma').children].forEach((li, pc) => {
    li.firstChild.style.height = `${top > 0 ? Math.round(chroma[pc] / top * 100) : 0}%`;
    li.dataset.on = String(lit.includes(pc));
  });
}
setInterval(schedule, 250); // notice when frames stop arriving
render();
