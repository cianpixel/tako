async page => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const passed = [];
  for (const mobile of [false, true]) {
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1280, height: 800 });
    await page.goto('http://127.0.0.1:5184/tests/fixtures/terminal-control.html?controller&truncated');
    await page.waitForFunction(() => window.controlTest?.generated.includes('\x1b[1;1R'));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.evaluate(async () => {
      const { term } = window.controlTest;
      if (term.buffer.active.type !== 'alternate' || term.modes.mouseTrackingMode !== 'any') {
        throw Error('Truncated replay did not restore application screen/mouse modes');
      }
      if (!term.element.querySelector('.xterm-rows')) throw Error('Remote browser did not use DOM renderer');
      if (term.element.querySelector('.xterm-screen > canvas')) throw Error('Remote browser allocated a WebGL text canvas');
      await new Promise(resolve => term.write('\x1b[?1003l\x1b[?1000h\x1b[?1006l', resolve));
    });
    const screen = page.locator('.xterm-screen');
    const bounds = await screen.boundingBox();
    const x = Math.round(bounds.x + Math.min(100, bounds.width / 2));
    const y = Math.round(bounds.y + Math.min(200, bounds.height / 2));
    for (const sgr of [false, true]) {
      await page.evaluate(async sgr => {
        const state = window.controlTest;
        await new Promise(resolve => state.term.write(sgr ? '\x1b[?1006h' : '\x1b[?1006l', resolve));
        state.sent.length = 0;
      }, sgr);
      if (mobile) {
        await screen.evaluate((el, { x, y }) => {
          for (const [type, pos] of [['touchstart', y], ['touchmove', y + 80], ['touchend', y + 80]]) {
            const e = new Event(type, { bubbles: true, cancelable: true });
            Object.defineProperty(e, 'touches', { value: type === 'touchend' ? [] : [{ clientX: x, clientY: pos }] });
            el.dispatchEvent(e);
          }
        }, { x, y });
      } else {
        await page.mouse.move(x, y);
        await page.mouse.wheel(0, -120);
      }
      await page.waitForFunction(sgr => window.controlTest.sent.some(data => data.startsWith(sgr ? '\x1b[<64;' : '\x1b[M`')), sgr);
      passed.push(`${mobile ? 'touch' : 'wheel'} ${sgr ? 'SGR' : 'legacy'} application scrolling`);
    }
    await page.evaluate(async () => {
      const { term } = window.controlTest;
      await new Promise(resolve => term.write('\x1b[?1000l\x1b[?1049l' + Array.from({ length: 2000 }, (_, i) => `history ${i}\r\n`).join(''), resolve));
      term.scrollToBottom();
      if (term.element.querySelector('.xterm-rows').children.length > term.rows) {
        throw Error('Scrollback expanded the rendered DOM beyond the visible grid');
      }
    });
    await page.mouse.move(x, y);
    await page.mouse.wheel(0, -400);
    await page.waitForFunction(() => window.controlTest.term.buffer.active.viewportY < window.controlTest.term.buffer.active.baseY);
    passed.push(`${mobile ? 'mobile' : 'desktop'} long scrollback`);
  }
  await page.goto('http://127.0.0.1:5184/tests/fixtures/terminal-control.html?controller&native');
  await page.waitForFunction(() => window.controlTest?.term?.element?.querySelector('.xterm-screen > canvas'));
  passed.push('native app keeps WebGL renderer');
  if (errors.length) throw Error(errors.join('\n'));
  return { passed };
}
