// Optional: run server.py on port 18765 before this smoke test.
import assert from 'node:assert/strict';
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({headless: true, executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']});
try {
  const context = await browser.newContext({viewport: {width: 1280, height: 900}}), page = await context.newPage();
  // Fake Web Serial port that answers like firmware/servo_runner, so the serial path is testable without hardware.
  await page.addInitScript(() => {
    window.__sent = [];
    const NL = String.fromCharCode(10);
    let push;
    const readable = new ReadableStream({start(c) { push = text => c.enqueue(new TextEncoder().encode(text)); }});
    let buffer = '';
    const writable = new WritableStream({write(chunk) {
      buffer += new TextDecoder().decode(chunk);
      for (let i; (i = buffer.indexOf(NL)) >= 0;) {
        const line = buffer.slice(0, i); buffer = buffer.slice(i + 1);
        if (line === 'HB') continue;
        window.__sent.push(line);
        if (line.startsWith('RUN ')) push(`OK RUN ${line.split(' ')[1]} ${line.split(' ').length - 3}` + NL);
        if (line === 'STOP') push('OK STOP' + NL);
      }
    }});
    // An old axle_ver2 (version 2): it runs the modes with the body swing (A az, D ab) but neither mode a (B) nor
    // 動作コード (C, E-Z), so the page must not send those to it.
    const port = {open: async () => setTimeout(() => push('READY axle_ver2 2' + NL), 100), close: async () => {}, readable, writable};
    Object.defineProperty(navigator, 'serial', {value: {requestPort: async () => port, addEventListener() {}}});

    // Fake ESP32 over Web Bluetooth (Nordic UART of z7_link.h), current axle_ver2 (version 10: body swing, 動作コード kept with DEF, manual DRIVE, 揺らし in 動作コード):
    // answers HELLO only, like a board that was already running.
    window.__ble = {sent: [], chunks: []};
    const tx = new EventTarget(), device = new EventTarget();
    const notify = text => { tx.value = new DataView(new TextEncoder().encode(text).buffer); tx.dispatchEvent(new Event('characteristicvaluechanged')); };
    let bleBuffer = '';
    const rx = {async writeValueWithoutResponse(bytes) {
      window.__ble.chunks.push(bytes.length);
      bleBuffer += new TextDecoder().decode(bytes);
      for (let i; (i = bleBuffer.indexOf(NL)) >= 0;) {
        const line = bleBuffer.slice(0, i); bleBuffer = bleBuffer.slice(i + 1);
        if (line === 'HB') continue;
        window.__ble.sent.push(line);
        if (line === 'HELLO') notify('READY axle_ver2 10' + NL);
        if (line.startsWith('DRIVE ')) notify('OK DRIVE' + NL);
        if (line.startsWith('DEF ')) notify(`OK DEF ${line.split(' ')[1]} ${line.split(' ').length - 3}` + NL);
        if (line.startsWith('RUN ')) notify(`OK RUN ${line.split(' ')[1]} 1` + NL);
        if (line === 'STOP') notify('OK STOP' + NL);
      }
    }};
    tx.startNotifications = async () => tx;
    const service = {getCharacteristic: async uuid => uuid.startsWith('6e400002') ? rx : tx};
    device.name = 'Z7-axle';
    device.gatt = {connected: false,
      async connect() { this.connected = true; return {getPrimaryService: async () => service}; },
      disconnect() { this.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); }};
    window.__ble.drop = () => device.gatt.disconnect();
    Object.defineProperty(navigator, 'bluetooth', {value: {requestDevice: async () => device}});
  });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:18765');
  assert.equal(await page.locator('main section').count(), 7);
  assert.equal(await page.textContent('#commandLetter'), 'STOP');
  // 05 motion groups are on by default; the checks below use each style's own command (grouping off) until the
  // motion group section near the end.
  assert(await page.isChecked('#groupOn'));
  assert.equal(await page.locator('#styleRows details.group-row').count(), 3);
  await page.uncheck('#groupOn');
  assert(await page.isHidden('#groupNote'));

  // 05: manual input selects the command (05 has no simulator); a broken program cannot be sent.
  assert.equal(await page.locator('#robotSim, #servoReadout, #simReset').count(), 0);
  await page.click('#commandPad button[data-command="A"]');
  assert.equal(await page.textContent('#runCommand'), 'A');
  await page.click('#cmdTabs button[data-command="F"]');
  await page.fill('#motionCode', '角度 9 90');
  assert(await page.isDisabled('#motionRun'));
  assert.match(await page.textContent('#motionStatus'), /1行目/);
  await page.click('#motionReset');
  assert(await page.isEnabled('#motionRun'));
  await page.click('#serialConnect');
  await page.waitForFunction(() => document.querySelector('#serialBadge').textContent === 'axle_ver2 接続中');
  // Commands the sketch cannot run are marked and never sent: version 2 has no 動作コード (C, E-Z) and no mode a (B).
  assert.match(await page.textContent('#cmdTabs button[data-command="E"]'), /非対応/);
  assert.doesNotMatch(await page.textContent('#cmdTabs button[data-command="A"]'), /非対応/);
  await page.click('#commandPad button[data-command="E"]');
  await page.waitForFunction(() => document.querySelector('#serialLog').textContent.includes('× E'));
  assert.match(await page.textContent('#serialLog'), /check_sketch\.py --upload/);
  assert(!(await page.evaluate(() => window.__sent.some(l => l.startsWith('RUN E')))), 'E is not sent to an old axle_ver2');
  await page.click('#commandPad button[data-command="D"]');
  await page.waitForFunction(() => window.__sent.includes('RUN D 1 Mab'));
  await page.waitForFunction(() => document.querySelector('#serialLog').textContent.includes('OK RUN D'));
  await page.waitForFunction(() => document.querySelector('#arduinoAck').textContent.includes('D を実行中'));
  // (B, C and E-Z do not run on this version-2 sketch and would end the sequence, so it uses D and A)
  await page.fill('#sequence', 'D 0.3 A 0.3 STOP');
  await page.press('#sequence', 'Enter');
  await page.waitForFunction(() => window.__sent.at(-1) === 'STOP' && window.__sent.some(l => l.startsWith('RUN A')));
  await page.check('#guitarLink03');
  assert(await page.isChecked('#guitarLink'), '03 and 05 toggles stay in sync');
  assert.match(await page.textContent('#linkStatus'), /送信中/);

  // Live: the 16 s demo walks through every playing style.
  const demoFrom = await page.evaluate(() => window.__sent.length);
  await page.click('#demo');
  await page.waitForFunction(() => Number(document.querySelector('#attacks').textContent) >= 3);
  for (const name of ['落ち着いた演奏1', '激しい演奏', 'カッティング', '落ち着いた演奏2'])
    await page.waitForFunction(text => document.querySelector('#commandLog').textContent.includes(text), name, {timeout: 25000});
  assert.match(await page.textContent('#commandLetter'), /^[A-Z]$/);
  const guitarSent = await page.evaluate(n => window.__sent.slice(n).filter(l => l.startsWith('RUN')).map(l => l.split(' ')[1]), demoFrom);
  // Of the commands the playing sends, only D (intense, built up) and A (calm, built up) run on this version-2 sketch:
  // STOP for the rest. The demo's intense section builds up.
  assert(guitarSent.includes('D'), `guitar link sent ${guitarSent}`);
  await page.waitForFunction(() => /[A-D] を実行中/.test(document.querySelector('#arduinoAck').textContent));
  await page.uncheck('#guitarLink03');
  await page.waitForFunction(() => window.__sent.at(-1) === 'STOP', null, {timeout: 3000}).catch(async () => {
    // the demo may already be in silence (STOP sent) — either way the robot must end stopped
    assert.equal(await page.textContent('#runCommand'), 'STOP');
  });
  assert.equal(await page.textContent('#runCommand'), 'STOP', 'link off stops the guitar command');

  // Judgement map tab (the demo is still playing): dragging the intense threshold line outward raises
  // intenseThreshold on this page, in its input and in the saved settings.
  const map = await context.newPage();
  await map.goto(new URL('judge-map.html', page.url()).href);
  await map.waitForFunction(() => document.body.dataset.live === 'true');
  // 盛り上がり meter beside the map follows the tempo (attacks per second) the main page sends.
  await map.waitForFunction(() => Number(document.querySelector('#jmMeterValue').textContent) > 0);
  assert.match(await map.textContent('#jmMeterState'), /ふつう|あと [\d.]+ 秒|ボディ揺らし中/);
  // The つまみ under the meter sets 強く弾いた音 on the main page.
  await map.locator('#jmKnob').fill('-25');
  await page.waitForFunction(() => document.querySelector('#fullDb').value === '-25');
  await map.locator('#jmKnob').fill('-15');
  await page.waitForFunction(() => document.querySelector('#fullDb').value === '-15');
  const canvasBox = await map.locator('#jmCanvas').boundingBox(), cx = canvasBox.x + canvasBox.width / 2;
  let grabY = null; // the intense axis points straight up: find its line by the grab cursor
  for (let y = canvasBox.y + canvasBox.height / 2 - 30; y > canvasBox.y && grabY === null; y -= 3) {
    await map.mouse.move(cx, y);
    if (await map.evaluate(() => document.querySelector('#jmCanvas').style.cursor) === 'grab') grabY = y;
  }
  assert(grabY !== null, 'the intense threshold line can be grabbed');
  await map.mouse.down(); await map.mouse.move(cx, grabY - 40, {steps: 5}); await map.mouse.up();
  await page.waitForFunction(() => Number(document.querySelector('#intenseThreshold').value) > .8);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('guitar-motion-lab/gesture-config/v3')).intenseThreshold);
  assert(saved > .8 && saved <= .95, `saved intenseThreshold ${saved}`);
  await map.close();
  await page.evaluate(() => { const input = document.querySelector('#intenseThreshold'); input.value = '0.8'; input.dispatchEvent(new Event('change')); });

  // Re-assigning a command is reflected immediately and persisted.
  await page.selectOption('#assign-calm', 'E');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('guitar-motion-lab/gesture-config/v3')).assignments.calm), 'E');
  // (version 2: every assigned command but A and D is listed: B is mode a, the rest are 動作コード)
  assert.match(await page.textContent('#linkStatus'), /⚠ B（落ち着いた演奏1・落ち着いた演奏1＋揺らし）.*E（落ち着いた演奏2）.*X（カッティング＋揺らし）は axle_ver2 で動きません/);
  await page.selectOption('#assign-calm', 'I');
  await page.selectOption('#assign-body-cutting', 'D');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('guitar-motion-lab/gesture-config/v3')).bodyAssignments.cutting), 'D');
  await page.selectOption('#assign-body-cutting', 'X');

  // 思い切り弾いて測る (the demo is still playing, looped): 5 s of playing sets 強く弾いた音 from its loudness.
  await page.evaluate(() => document.querySelector('#measureFull').click());
  assert(await page.isDisabled('#measureFull'), 'one measurement at a time');
  await page.waitForFunction(() => /強く弾いた音を -?\d+ dBFS にしました/.test(document.querySelector('#tuningStatus').textContent), null, {timeout: 9000});
  const calibrated = Number(await page.inputValue('#fullDb'));
  assert(calibrated < -15 && calibrated > -40, `calibrated fullDb ${calibrated}`);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('guitar-motion-lab/gesture-config/v3')).fullDb), calibrated);
  assert(!(await page.isDisabled('#measureFull')));
  // 02's つまみ sets the same value by hand.
  await page.locator('#fullKnob').fill('-30');
  assert.equal(Number(await page.inputValue('#fullDb')), -30);
  assert.match(await page.textContent('#fullKnobValue'), /−30 dBFS/);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('guitar-motion-lab/gesture-config/v3')).fullDb), -30);
  await page.evaluate(() => { const input = document.querySelector('#fullDb'); input.value = '-15'; input.dispatchEvent(new Event('change')); });
  assert.equal(await page.inputValue('#fullKnob'), '-15', 'the number input moves the つまみ');

  // Record a short take and analyze it offline.
  // 録音 and 演奏を通して確認 are two tabs of one card (04).
  await page.click('#tabRec');
  await page.click('#record'); await page.waitForTimeout(1500); await page.click('#recordStop');
  await page.click('#tabTake');
  assert.equal(await page.isVisible('#record'), false);
  await page.waitForFunction(() => !document.querySelector('#analyzeRecording').disabled);
  await page.click('#analyzeRecording');
  await page.waitForFunction(() => document.querySelector('#takeBadge').textContent === '解析済み');

  // Demo take: each of the four styles takes up time (4 s sections).
  await page.click('#analyzeDemo');
  await page.waitForFunction(() => document.querySelector('#takeFacts').textContent.startsWith('デモ音源'));
  const shares = await page.$$eval('#takeSummary tr', rows => rows.map(r => Number(r.children[2].textContent)));
  assert.equal(shares.length, 5, 'four styles and silence');
  assert(shares.slice(0, 4).every(v => v > 1), `summary: ${shares}`);
  const box = await page.locator('#takeTimeline').boundingBox();
  // 7 s: the fast intense section has built up -> D; 11 s: fast cutting is built up -> X; 15 s: calm stage 2 -> I.
  const at = seconds => ({x: 74 + (box.width - 84) * (seconds / 16), y: 100});
  await page.locator('#takeTimeline').click({position: at(7)});
  await page.waitForFunction(() => document.querySelector('#takeName').textContent === '激しい演奏＋ボディ揺らし' && document.querySelector('#takeLetter').textContent === 'D');
  await page.locator('#takeTimeline').click({position: at(11)});
  await page.waitForFunction(() => document.querySelector('#takeName').textContent === 'カッティング＋ボディ揺らし' && document.querySelector('#takeLetter').textContent === 'X');
  await page.locator('#takeTimeline').click({position: at(15)});
  await page.waitForFunction(() => document.querySelector('#takeName').textContent === '落ち着いた演奏2' && document.querySelector('#takeLetter').textContent === 'I');
  assert(await page.getAttribute('#takeCsv', 'download'));
  if (process.env.SCREENSHOT) await page.screenshot({path: process.env.SCREENSHOT, fullPage: true});

  await page.click('#commandPad button[data-command="C"]');
  await page.keyboard.press('Escape');
  assert.equal(await page.textContent('#connection'), '停止中');
  assert.equal(await page.textContent('#runCommand'), 'STOP');
  assert.equal(await page.evaluate(() => window.__sent.at(-1)), 'STOP');
  await page.click('#start');
  await page.waitForFunction(() => document.querySelector('#connection').textContent === 'LIVE INPUT');
  await page.click('#stop');

  // Bluetooth (ESP32): same lines as USB, in pieces of at most 20 bytes; a dropped link shows 未接続.
  await page.click('#serialDisconnect');
  await page.waitForFunction(() => document.querySelector('#serialBadge').textContent === '未接続');
  await page.click('#bleConnect');
  await page.waitForFunction(() => document.querySelector('#serialBadge').textContent === 'axle_ver2 接続中');
  await page.click('#commandPad button[data-command="A"]');
  await page.waitForFunction(() => window.__ble.sent.includes('RUN A 1 Maz'));
  await page.waitForFunction(() => document.querySelector('#arduinoAck').textContent.includes('A を実行中'));
  // The sketch runs D = mode ab (all four legs up and down + body swing).
  assert.doesNotMatch(await page.textContent('#cmdTabs button[data-command="D"]'), /非対応/);
  await page.click('#commandPad button[data-command="D"]');
  await page.waitForFunction(() => window.__ble.sent.includes('RUN D 1 Mab'));
  assert(await page.evaluate(() => window.__ble.chunks.every(n => n <= 20)));
  // Version 7 keeps the 動作コード of C and E-Z (DEF on connect), so Q goes out as the short "RUN Q".
  await page.waitForFunction(() => 'CEFGHIJKLMNOPQRSTUVWXYZ'.split('').every(id => window.__ble.sent.some(l => l.startsWith(`DEF ${id} `))));
  await page.waitForFunction(() => document.querySelector('#serialLog').textContent.includes('動作コードを覚えました'));
  assert(!(await page.evaluate(() => window.__ble.sent.some(l => /^DEF [ABD] /.test(l)))), 'modes are not sent as DEF');
  await page.click('#commandPad button[data-command="Q"]');
  await page.waitForFunction(() => window.__ble.sent.at(-1) === 'RUN Q');
  // Editing Q sends its new code again; until the board confirms, Q goes out as the full line.
  await page.click('#cmdTabs button[data-command="Q"]');
  await page.fill('#motionCode', '角度 全部 90 300\n待つ 400');
  await page.click('#commandPad button[data-command="Q"]');
  await page.waitForFunction(() => window.__ble.sent.at(-1) === 'RUN Q 1 A*:90:300 D400');
  await page.waitForFunction(() => window.__ble.sent.includes('DEF Q 1 A*:90:300 D400'));
  await page.click('#motionReset');
  // Manual drive (WASD): only while it is on; keys held = DRIVE, released = DRIVE 0 0.
  await page.click('#manualToggle');
  await page.keyboard.down('KeyW'); await page.keyboard.down('KeyD');
  await page.waitForFunction(() => window.__ble.sent.at(-1) === 'DRIVE 60 21');
  await page.keyboard.up('KeyW'); await page.keyboard.up('KeyD');
  await page.waitForFunction(() => window.__ble.sent.at(-1) === 'DRIVE 0 0');
  await page.click('#manualToggle');
  await page.click('#commandPad button[data-command="STOP"]');
  await page.waitForFunction(() => window.__ble.sent.at(-1) === 'STOP');

  // 05: commands are motions (named after the motion); the 演奏 rows say which playing style sends which command.
  assert.match(await page.textContent('#cmdTabs button[data-command="A"]'), /伸び/);
  assert.equal(await page.locator('#cmdTabs button[data-command="A"] .dots i').count(), 1);
  assert.equal(await page.locator('#styleRows details').count(), 4);
  await page.click('#styleRows details[data-style="calm"] summary');
  await page.selectOption('#styleRows details[data-style="calm"] select[data-body="false"]', 'Q');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('guitar-motion-lab/gesture-config/v3')).assignments.calm), 'Q');
  assert.equal(await page.inputValue('#assign-calm'), 'Q');
  await page.selectOption('#styleRows details[data-style="calm"] select[data-body="false"]', 'I');
  // コード入力モード (06): while the 06 demo strums the list (C, G, ...) with the guitar link on, the chord's command
  // goes to the robot instead of the 03 judgement. The mode switch shows 06 and hides 03.
  await page.check('#guitarLink');
  await page.click('#modeSwitch [data-mode="chord"]');
  assert.equal(await page.isVisible('#chord'), true);
  assert.equal(await page.isVisible('#judge'), false);
  assert.match(await page.textContent('#linkStatus'), /コード入力モード中/);
  const chordFrom = await page.evaluate(() => window.__ble.sent.length);
  await page.click('#chordDemo');
  await page.waitForFunction(() => document.querySelector('#chordName').textContent === 'C');
  // C sends X (じゃれる), kept on the board with DEF: the short line
  await page.waitForFunction(n => window.__ble.sent.slice(n).includes('RUN X'), chordFrom);
  assert.match(await page.textContent('#runSource'), /コード判定/);
  assert(await page.evaluate(() => document.querySelector('#chordRows .chord-row[data-i="0"]').classList.contains('active')));
  await page.waitForFunction(() => document.querySelector('#chordName').textContent === 'G', null, {timeout: 5000});
  await page.waitForFunction(n => window.__ble.sent.slice(n).some(l => l.startsWith('RUN Q')), chordFrom);
  assert.match(await page.textContent('#linkStatus'), /コード入力モード中/);
  await page.click('#modeSwitch [data-mode="play"]');
  assert.equal(await page.isVisible('#judge'), true);
  assert.equal(await page.isVisible('#chord'), false);
  await page.click('#stop');
  await page.uncheck('#guitarLink');
  assert.doesNotMatch(await page.textContent('#linkStatus'), /モード中/);
  await page.click('#modeSwitch [data-mode="chord"]');
  // Editing the list: saved at once; a chord already in the list is refused; the reset restores the defaults.
  const chordSaved = () => page.evaluate(() => JSON.parse(localStorage.getItem('guitar-motion-lab/chord/v2')));
  await page.selectOption('#chordRows .chord-row[data-i="0"] select[data-act="command"]', 'P');
  assert.equal((await chordSaved()).chords[0].command, 'P');
  await page.selectOption('#chordRows .chord-row[data-i="0"] select[data-act="root"]', '7'); // C -> G, already listed
  assert.match(await page.textContent('#chordEditStatus'), /すでに一覧にあります/);
  assert.equal((await chordSaved()).chords[0].root, 0);
  assert.equal(await page.inputValue('#chordRows .chord-row[data-i="0"] select[data-act="root"]'), '0');
  // The list holds 12 by default (the most it takes): the four added last (FM7 Asus4 Dsus4 Bdim) go first, to make room.
  for (let i = 0; i < 4; i++) await page.click('#chordRows .chord-row[data-i="8"] [data-act="delete"]');
  assert.equal((await chordSaved()).chords.length, 8);
  await page.click('#chordAdd');
  assert.equal(await page.locator('#chordRows .chord-row').count(), 9);
  assert.equal(await page.textContent('#chordRows .chord-row[data-i="8"] .chord-row-head b'), 'F');
  await page.click('#chordRows .chord-row[data-i="8"] [data-act="delete"]');
  assert.equal((await chordSaved()).chords.length, 8);
  // A chord type switched off: its chords are flagged (they can no longer be sent).
  await page.click('#chordTypes label:has(input[value="min"])');
  assert.deepEqual((await chordSaved()).types, ['maj', '7', 'm7', '5', 'M7', 'sus4', 'dim']);
  assert.match(await page.textContent('#chordRows .chord-row[data-i="5"]'), /判定していない/);
  // Well-known progressions (a drawer above the list): what each chord sends now, playing one, adding its missing chords.
  assert.equal(await page.isVisible('#chordProgs'), false);
  await page.click('#chordProgFold summary');
  assert.equal(await page.locator('#chordProgs .chord-prog').count(), 9);
  assert.equal(await page.textContent('#chordProgs .chord-prog[data-prog="0"] .chord-prog-seq li:first-child b'), 'C');
  assert.equal(await page.textContent('#chordProgs .chord-prog[data-prog="0"] .chord-prog-seq li:first-child span'), 'P'); // C was set to P above
  assert.equal(await page.locator('#chordProgs .chord-prog[data-prog="0"] .chord-prog-seq li:first-child svg.chord-diagram').getAttribute('aria-label'), 'C の押さえ方');
  assert.equal(await page.locator('#chordRows .chord-row svg.chord-diagram').count(), await page.locator('#chordRows .chord-row').count());
  const ohdo = '#chordProgs .chord-prog[data-prog="1"]'; // 王道進行 F G Em Am: F is not in the list
  assert(await page.evaluate(sel => document.querySelector(`${sel} .chord-prog-seq li`).classList.contains('unlisted'), ohdo));
  await page.click(`${ohdo} [data-act="play"]`);
  await page.waitForSelector(`${ohdo}.playing [data-act="stop"]`);
  assert.match(await page.textContent('#chordProgStatus'), /王道進行/);
  await page.click(`${ohdo} [data-act="stop"]`);
  await page.waitForSelector(`${ohdo}:not(.playing) [data-act="play"]`);
  await page.click(`${ohdo} [data-act="add"]`);
  assert.equal((await chordSaved()).chords.length, 9);
  assert(await page.isDisabled(`${ohdo} [data-act="add"]`));
  // The practice game: 王道進行 with the demo, at its own pace and then in time; each chord lights up and is rated.
  await page.click('#chordProgs .chord-prog[data-prog="1"] [data-act="game"]');
  assert(await page.evaluate(() => document.getElementById('chordGameFold').open));
  assert.equal(await page.inputValue('#cgProg'), '1');
  assert.equal(await page.locator('#cgLane .cg-chord').count(), 4);
  await page.check('#cgDemo');
  assert(await page.isChecked('#cgRobot'));
  const gameFrom = await page.evaluate(() => window.__ble.sent.length);
  await page.click('#cgStart');
  await page.waitForSelector('#cgLane .cg-chord.now');
  // The robot moves while playing: chord mode is on and the list's commands are sent (G -> Q とことこ行ったり来たり).
  assert.equal(await page.evaluate(() => document.body.dataset.mode), 'chord');
  await page.waitForFunction(n => window.__ble.sent.slice(n).some(l => l.startsWith('RUN Q')), gameFrom, {timeout: 15000});
  assert(await page.isDisabled('#cgStart'));
  await page.waitForSelector('#cgStage[data-state="done"]', {timeout: 30000});
  assert.equal(await page.locator('#cgLane .cg-chord.done').count(), 4);
  assert.match(await page.textContent('#cgNow'), /クリア/);
  assert.equal(Object.keys(await page.evaluate(() => JSON.parse(localStorage.getItem('guitar-motion-lab/chord/game-best')))).length, 1);
  assert(await page.isEnabled('#cgStart'));
  assert.equal(await page.evaluate(() => document.body.dataset.mode), 'chord'); // it was on before the game: it stays
  await page.selectOption('#cgMode', 'tempo');
  assert(await page.isDisabled('#cgBpm')); // the demo sets the tempo
  assert(await page.isVisible('#cgMetro'));
  assert.equal(await page.textContent('#cgBpmShow'), '120');
  assert.equal(await page.locator('#cgBeatDots i').count(), 4);
  await page.click('#cgStart');
  await page.waitForSelector('#cgStage[data-state="done"]', {timeout: 30000});
  const tempoRatings = await page.$$eval('#cgLane .cg-chord .cg-rating', els => els.map(e => e.textContent));
  assert(tempoRatings.every(r => r === 'Perfect' || r === 'Good'), tempoRatings.join(' '));
  assert.match(await page.textContent('#cgNow'), /拍に合ったストローク/);
  // Self-paced mode hides the metronome; the tempo slider works with − / ＋ when there is no demo.
  await page.uncheck('#cgDemo');
  await page.click('#cgBpmUp');
  assert.equal(await page.textContent('#cgBpmShow'), '81');
  await page.selectOption('#cgMode', 'wait');
  assert.equal(await page.isVisible('#cgMetro'), false);
  // The chord list folds away, and the drawers stay as they were after a reload.
  await page.click('#chordListFold summary');
  assert.equal(await page.isVisible('#chordRows'), false);
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('guitar-motion-lab/chord/folds') || '{}').chordListFold === false); // saved on the toggle event
  await page.click('#chordListFold summary');
  await page.click('#chord .scale-drawer summary'); // the reset is in the 判定の調整 drawer
  await page.click('#chordReset');
  assert.equal((await chordSaved()).chords[0].command, 'X');
  assert.equal((await chordSaved()).types.length, 8);

  // 01 random motion: the commands judged from the playing are swapped for random motions of 05 (here 06's chords
  // from its demo); only the motion running now is shown; it changes when the judgement changes; off stops the robot.
  await page.click('#modeSwitch [data-mode="play"]');
  await page.uncheck('#guitarLink');
  await page.click('#randomToggle');
  assert(await page.isChecked('#guitarLink'), 'random motion turns the 03 link on');
  await page.click('#modeSwitch [data-mode="chord"]');
  const randomFrom = await page.evaluate(() => window.__ble.sent.length);
  await page.click('#chordDemo');
  await page.waitForFunction(() => document.querySelector('#chordName').textContent === 'C');
  await page.waitForFunction(() => /^[A-Z]$/.test(document.querySelector('#randomLetter').textContent));
  const first = await page.textContent('#randomLetter');
  assert.match(await page.textContent('#randomLabel'), /06 コードの判定 X の代わり/);
  assert.notEqual(await page.textContent('#randomName'), '止まっています');
  await page.waitForFunction(([n, id]) => window.__ble.sent.slice(n).some(l => l.split(' ')[1] === id), [randomFrom, first]);
  await page.waitForFunction(() => document.querySelector('#chordName').textContent === 'G', null, {timeout: 5000});
  await page.waitForFunction(id => /^[A-Z]$/.test(document.querySelector('#randomLetter').textContent) && document.querySelector('#randomLetter').textContent !== id, first);
  const second = await page.textContent('#randomLetter');
  assert.match(await page.textContent('#randomLabel'), /06 コードの判定 Q の代わり/);
  await page.waitForFunction(([n, id]) => window.__ble.sent.slice(n).some(l => l.split(' ')[1] === id), [randomFrom, second]);
  await page.click('#randomToggle');
  await page.waitForFunction(() => window.__ble.sent.at(-1) === 'STOP' || document.querySelector('#randomLetter').textContent === '?');
  assert.equal(await page.textContent('#randomLetter'), '?');
  assert.equal(await page.textContent('#randomName'), '止まっています');
  await page.click('#stop');
  await page.click('#modeSwitch [data-mode="play"]');
  await page.uncheck('#guitarLink');

  // 05 motion groups: 激しい・落ち着いた（1・2）・カッティング each send a motion picked at random from their pool;
  // the other styles keep a row and a command of their own.
  const groupsSaved = () => page.evaluate(() => JSON.parse(localStorage.getItem('guitar-motion-lab/motion-groups/v2')));
  await page.check('#groupOn');
  assert.equal((await groupsSaved()).on, true);
  assert.equal(await page.locator('#styleRows details.group-row').count(), 3);
  assert.equal(await page.locator('#styleRows details').count(), 3, 'the 3 groups cover every style');
  assert.match(await page.textContent('#groupNote'), /激しい演奏は C F J O R W／盛り上がり D G N/);
  assert(await page.evaluate(() => document.querySelector('#assign-intense').closest('tr').classList.contains('grouped')));
  await page.click('#styleRows details[data-group="intense"] summary');
  const wChip = '#styleRows details[data-group="intense"] .pool-box[data-kind="normal"] .pool-chip[data-id="W"]';
  await page.click(wChip);
  assert.deepEqual((await groupsSaved()).pools.intense.normal, ['C', 'F', 'J', 'O', 'R']);
  assert.equal(await page.getAttribute(wChip, 'aria-pressed'), 'false');
  await page.click(wChip);
  assert.deepEqual((await groupsSaved()).pools.intense.normal, ['C', 'F', 'J', 'O', 'R', 'W']);
  // Live demo with the link on: the soft opening sends a calm motion, the intense section an intense one.
  await page.check('#guitarLink');
  const groupFrom = await page.evaluate(() => window.__ble.sent.length);
  await page.click('#demo');
  const sentLetter = async (name, pool) => {
    await page.waitForFunction(text => document.querySelector('#commandName').textContent.startsWith(text), name, {timeout: 15000});
    const letter = await page.textContent('#commandLetter');
    assert(pool.includes(letter), `${name}: ${letter}`);
    await page.waitForFunction(([n, id]) => window.__ble.sent.slice(n).some(l => l.split(' ')[1] === id), [groupFrom, letter]);
    return letter;
  };
  await sentLetter('落ち着いた演奏', [...'BEIKPSTY', ...'ALZ']);
  await sentLetter('激しい演奏', [...'CFJORW', ...'DGN']);
  assert(await page.evaluate(() => document.querySelector('#styleRows details[data-group="intense"]').dataset.active === 'true'));
  await page.click('#stop');
  await page.uncheck('#guitarLink');

  await page.evaluate(() => window.__ble.drop());
  await page.waitForFunction(() => document.querySelector('#serialBadge').textContent === '未接続');
  assert(await page.isEnabled('#bleConnect'));

  await page.setViewportSize({width: 390, height: 844});
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);

  // Settings saved with the motion set before 2026-12-18: the kept motions (K T Z D) move to A-D with the code saved
  // for them, the rest is dropped; the styles' commands follow (a removed motion takes the style's new default).
  const old = await browser.newContext(), oldPage = await old.newPage();
  await oldPage.addInitScript(() => {
    if (localStorage.getItem('seeded')) return;
    localStorage.setItem('seeded', '1');
    localStorage.setItem('guitar-motion-lab/gesture-config/v2', JSON.stringify({gateDb: -55, startDb: -45, fullDb: -15,
      assignments: {intense: 'A', quiet: 'T', calm: 'M', cutting: 'C'}, bodyAssignments: {intense: 'D', quiet: 'T', calm: 'K', cutting: 'G'}}));
    localStorage.setItem('guitar-motion-lab/programs/v4', JSON.stringify({K: {code: '# 自作の伸び：y\n角度 1 30 200\n待つ 300', loop: true},
      M: {code: '# 消えた動き：x\n待つ 100', loop: true}, T: {code: '# ボディ揺らしだけ：古いコメント\nモード a', loop: true}}));
  });
  const oldErrors = []; oldPage.on('pageerror', e => oldErrors.push(e.message));
  await oldPage.goto(process.env.TEST_URL || 'http://127.0.0.1:18765');
  const moved = await oldPage.evaluate(() => ['assign-intense', 'assign-quiet', 'assign-calm', 'assign-cutting', 'assign-body-intense', 'assign-body-calm', 'assign-body-cutting']
    .map(id => document.getElementById(id).value));
  assert.deepEqual(moved, ['J', 'B', 'I', 'M', 'D', 'A', 'X'], `assignments ${moved}`);
  await oldPage.click('#cmdTabs button[data-command="A"]');
  assert.equal(await oldPage.inputValue('#motionCode'), '# 自作の伸び：y\n角度 1 30 200\n待つ 300', 'own program of K moved to A');
  await oldPage.click('#cmdTabs button[data-command="B"]');
  assert.match(await oldPage.inputValue('#motionCode'), /^# ボディ揺らしだけ：脚は初期姿勢のまま/, 'same motion as the default: the new default');
  await oldPage.click('#cmdTabs button[data-command="M"]');
  assert.match(await oldPage.inputValue('#motionCode'), /^# お尻ふりふり：/, 'removed motion: the new M has its default');
  assert.deepEqual(oldErrors, []);
  await old.close();
  console.log('browser smoke test passed');
} finally { await browser.close(); }
