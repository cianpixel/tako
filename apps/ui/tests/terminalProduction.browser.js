async page => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.goto('http://127.0.0.1:5186/tests/fixtures/terminal-startup.html');
  await page.waitForFunction(() => window.startupTest?.requests.length === 1);
  await page.evaluate(() => window.startupTest.show('second'));
  await page.waitForFunction(() => {
    const term = window.startupTest?.term;
    if (!term) return false;
    return Array.from({ length: term.buffer.active.length }, (_, i) =>
      term.buffer.active.getLine(i)?.translateToString(true),
    ).join('\n').includes('Ready for input');
  });
  // A subsequent write must still be parsed, rather than leaving the write
  // callback / input buffer stuck after the first DECRQM exception.
  await page.evaluate(() => new Promise(resolve => {
    window.startupTest.term.write('\x1b[?2026$p\r\nAGY-PRODUCTION-LIVE', resolve);
  }));
  await page.waitForTimeout(100);
  const state = await page.evaluate(() => {
    const term = window.startupTest.term;
    return {
      text: Array.from({ length: term.buffer.active.length }, (_, i) =>
        term.buffer.active.getLine(i)?.translateToString(true),
      ).join('\n'),
      paused: term._core._renderService._isPaused,
    };
  });
  if (errors.length) throw new Error(errors.join('\n'));
  if (!state.text.includes('Antigravity CLI') || !state.text.includes('AGY-PRODUCTION-LIVE'))
    throw new Error('Production terminal stopped parsing after agy mode queries');
  if (state.paused) throw new Error('Production terminal renderer stayed paused');
  await page.screenshot({ path: 'output/playwright/agy-production-startup.png' });
  return 'Release-minified TerminalView parses agy private/ANSI mode queries, renders startup and continues live output without parser errors.';
}
