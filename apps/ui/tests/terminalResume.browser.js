async page => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:5184/tests/fixtures/terminal-control.html');
  await page.getByText('View only', { exact: true }).waitFor();
  await page.waitForFunction(() => !document.body.textContent.includes('Connecting to terminal'));
  await page.evaluate(() => {
    window.setVisibility = value => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    window.controlTest.pongDelay = 400;
    window.setVisibility('hidden');
    window.setVisibility('visible');
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    window.dispatchEvent(new Event('online'));
    window.controlTest.socket.onmessage({ data: new TextEncoder().encode('\r\nLIVE-ANSWER-AFTER-RESUME').buffer });
  });
  await page.waitForFunction(() => {
    const term = window.controlTest.term;
    for (let i = 0; i < term.buffer.active.length; i++) {
      if (term.buffer.active.getLine(i)?.translateToString().includes('LIVE-ANSWER-AFTER-RESUME')) return true;
    }
    return false;
  });
  await page.waitForTimeout(650);
  await page.evaluate(() => {
    const s = window.controlTest;
    if (s.connections !== 1 || s.pings !== 1) throw Error('healthy resume reopened the stream or duplicated probes');
    if (document.body.textContent.includes('Reconnecting to terminal')) throw Error('healthy stream showed reconnecting');
    s.dropPongs = true;
    const oldProbe = s.lastProbe;
    window.setVisibility('hidden');
    window.setVisibility('visible');
    s.socket.onmessage({ data: JSON.stringify({ type: 'pong', probe: oldProbe }) });
  });
  await page.waitForFunction(() => window.controlTest.connections === 2, { timeout: 5000 });
  await page.waitForFunction(() => !document.body.textContent.includes('Reconnecting to terminal'));
  await page.evaluate(() => {
    const s = window.controlTest;
    if (s.claims !== 0) throw Error('liveness checks reclaimed control');
    if (s.sent.length !== 0) throw Error('liveness probes reached CLI input');
    s.dropPongs = false;
    s.pongDelay = 0;
    s.outputGap = true;
    window.setVisibility('hidden');
    window.setVisibility('visible');
  });
  await page.waitForFunction(() => window.controlTest.connections === 3);
  await page.waitForFunction(() => !document.body.textContent.includes('Reconnecting to terminal'));
  return 'Healthy resume keeps live output; duplicate events coalesce; silent and gapped streams replay; probes never enter CLI input.';
}
