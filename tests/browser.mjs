// Optional: run server.py on port 18765 before this smoke test.
import assert from 'node:assert/strict';
const {chromium} = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const browser = await chromium.launch({headless: true, executablePath: process.env.CHROMIUM_PATH || undefined,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required']});
try {
  const page = await browser.newPage({viewport: {width: 1280, height: 900}});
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
    // axle_ver2: the default A-D are its modes. It rejects anything else, so the page must not send E-H to it.
    const port = {open: async () => setTimeout(() => push('READY axle_ver2 1' + NL), 100), close: async () => {}, readable, writable};
    Object.defineProperty(navigator, 'serial', {value: {requestPort: async () => port, addEventListener() {}}});
  });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(process.env.TEST_URL || 'http://127.0.0.1:18765');
  assert.equal(await page.locator('main section').count(), 6);
  assert.equal(await page.textContent('#commandLetter'), 'STOP');

  // 05: manual input drives the simulator; a broken program cannot be sent.
  await page.click('#commandPad button[data-command="A"]');
  assert.equal(await page.textContent('#runCommand'), 'A');
  // A = モード b (the sketch's 4-leg bounce): the simulator previews it, 右前 goes to 150°.
  await page.waitForFunction(() => document.querySelector('#simAngle1').textContent === '150°');
  await page.click('#cmdTabs button[data-command="F"]');
  await page.fill('#motionCode', '角度 9 90');
  assert(await page.isDisabled('#motionRun'));
  assert.match(await page.textContent('#motionStatus'), /1行目/);
  await page.click('#motionReset');
  assert(await page.isEnabled('#motionRun'));
  await page.click('#serialConnect');
  await page.waitForFunction(() => document.querySelector('#serialBadge').textContent === 'axle_ver2 接続中');
  // Commands the sketch cannot run are marked and never sent.
  assert.match(await page.textContent('#cmdTabs button[data-command="E"]'), /非対応/);
  assert.doesNotMatch(await page.textContent('#cmdTabs button[data-command="A"]'), /非対応/);
  await page.click('#commandPad button[data-command="E"]');
  await page.waitForFunction(() => document.querySelector('#serialLog').textContent.includes('× E'));
  assert(!(await page.evaluate(() => window.__sent.some(l => l.startsWith('RUN E')))), 'E is not sent to axle_ver2');
  await page.click('#commandPad button[data-command="B"]');
  await page.waitForFunction(() => window.__sent.includes('RUN B 1 Mw'));
  await page.waitForFunction(() => document.querySelector('#serialLog').textContent.includes('OK RUN B'));
  await page.waitForFunction(() => document.querySelector('#arduinoAck').textContent.includes('B を実行中'));
  await page.fill('#sequence', 'C 0.3 D 0.3 STOP');
  await page.press('#sequence', 'Enter');
  await page.waitForFunction(() => window.__sent.at(-1) === 'STOP' && window.__sent.some(l => l.startsWith('RUN D')));
  await page.check('#guitarLink03');
  assert(await page.isChecked('#guitarLink'), '03 and 05 toggles stay in sync');
  assert.match(await page.textContent('#linkStatus'), /送信中/);

  // Live: the 16 s demo walks through every playing style.
  await page.click('#demo');
  await page.waitForFunction(() => Number(document.querySelector('#attacks').textContent) >= 3);
  for (const name of ['落ち着いた演奏', '激しい演奏', 'チョーキング', 'カッティング'])
    await page.waitForFunction(text => document.querySelector('#commandLog').textContent.includes(text), name, {timeout: 25000});
  assert.match(await page.textContent('#commandLetter'), /^[A-H]$/);
  const guitarSent = await page.evaluate(() => window.__sent.slice(-12).filter(l => l.startsWith('RUN')).map(l => l.split(' ')[1]));
  for (const letter of ['A', 'B', 'D']) assert(guitarSent.includes(letter), `guitar link sent ${guitarSent}`);
  await page.waitForFunction(() => /[A-D] を実行中/.test(document.querySelector('#arduinoAck').textContent));
  await page.uncheck('#guitarLink03');
  await page.waitForFunction(() => window.__sent.at(-1) === 'STOP', null, {timeout: 3000}).catch(async () => {
    // the demo may already be in silence (STOP sent) — either way the robot must end stopped
    assert.equal(await page.textContent('#runCommand'), 'STOP');
  });
  assert.equal(await page.textContent('#runCommand'), 'STOP', 'link off stops the guitar command');

  // Re-assigning a command is reflected immediately and persisted.
  await page.selectOption('#assign-calm', 'E');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('guitar-motion-lab/gesture-config/v1')).assignments.calm), 'E');
  assert.match(await page.textContent('#linkStatus'), /⚠ E（落ち着いた演奏）は axle_ver2 で動きません/);
  await page.selectOption('#assign-calm', 'C');

  // Record a short take and analyze it offline.
  await page.click('#record'); await page.waitForTimeout(1500); await page.click('#recordStop');
  await page.waitForFunction(() => !document.querySelector('#analyzeRecording').disabled);
  await page.click('#analyzeRecording');
  await page.waitForFunction(() => document.querySelector('#takeBadge').textContent === '解析済み');

  // Demo take: all four styles must take up time in the summary.
  await page.click('#analyzeDemo');
  await page.waitForFunction(() => document.querySelector('#takeFacts').textContent.startsWith('デモ音源'));
  const shares = await page.$$eval('#takeSummary tr', rows => rows.map(r => Number(r.children[2].textContent)));
  assert(shares.slice(0, 4).every(v => v > 1), `summary: ${shares}`);
  const box = await page.locator('#takeTimeline').boundingBox();
  await page.locator('#takeTimeline').click({position: {x: 74 + (box.width - 84) * (9 / 16), y: 100}});
  await page.waitForFunction(() => document.querySelector('#takeName').textContent === 'チョーキング');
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
  await page.setViewportSize({width: 390, height: 844});
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log('browser smoke test passed');
} finally { await browser.close(); }
