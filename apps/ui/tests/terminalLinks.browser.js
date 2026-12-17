async (page) => {
  const assert = (value, message) => {
    if (!value) throw new Error(message);
  };
  await page.setViewportSize({ width: 1000, height: 760 });
  await page.goto('http://127.0.0.1:5184/tests/fixtures/terminal-links.html');
  await page.waitForFunction(() => window.linkTest?.term?.element);
  await page.waitForTimeout(250);
  const write = async (text) => {
    await page.evaluate(
      (text) =>
        new Promise((resolve) => {
          window.linkTest.term.reset();
          window.linkTest.term.write(text, resolve);
        }),
      text,
    );
    await page.waitForTimeout(150);
  };
  const point = async (x, y = 1) =>
    page.evaluate(
      ({ x, y }) => {
        const t = window.linkTest.term,
          r = t.element.querySelector('.xterm-screen').getBoundingClientRect();
        return {
          x: r.left + ((x - 0.5) * r.width) / t.cols,
          y: r.top + ((y - 0.5) * r.height) / t.rows,
        };
      },
      { x, y },
    );
  const click = async (x, y = 1, options = {}) => {
    const p = await point(x, y);
    await page.mouse.move(p.x, p.y);
    await page.waitForTimeout(120);
    await page.mouse.click(p.x, p.y, options);
  };
  const dismiss = async () => {
    await page.keyboard.press('Escape');
    await page
      .getByRole('menu', { name: 'Terminal link actions' })
      .waitFor({ state: 'hidden', timeout: 3000 });
  };
  await write('https://example.com/docs\r\nsrc/app.ts:12:4\r\nmissing.ts');
  await click(6);
  await page.getByRole('menu', { name: 'Terminal link actions' }).waitFor();
  await page.getByRole('menuitem', { name: /^Open in browser/ }).click();
  assert(
    await page.evaluate(() => window.linkTest.opens.length === 1),
    'URL must open exactly once',
  );
  await click(5, 2);
  await page.getByRole('menuitem', { name: /^Open file/ }).click();
  assert(
    await page.evaluate(() => {
      const f = window.linkTest.files;
      return (
        f.length === 1 &&
        f[0][0] === 'C:\\repo' &&
        f[0][1] === 'src/app.ts' &&
        f[0][2].line === 12 &&
        f[0][2].column === 4
      );
    }),
    'file location must reach editor callback',
  );
  await page.keyboard.down('Control');
  await click(5, 2);
  await page.keyboard.up('Control');
  assert(
    await page.evaluate(() => window.linkTest.files.length === 2),
    'Ctrl-click must open directly once',
  );
  await click(5, 3);
  assert(
    (await page.getByRole('menu', { name: 'Terminal link actions' }).count()) === 0,
    'missing paths must not be linked',
  );
  const from = await point(1),
    to = await point(16);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
  assert(
    (await page.getByRole('menu', { name: 'Terminal link actions' }).count()) === 0,
    'dragging must not open menu',
  );
  await page.evaluate(() => window.linkTest.term.clearSelection());
  await write('https://example.com/ç•Œ');
  await click(22);
  await page.getByRole('menu', { name: 'Terminal link actions' }).waitFor({ timeout: 3000 });
  await dismiss();
  await write('\x1b[?1000h\x1b[?1006hhttps://example.com/docs');
  await click(5);
  await page.getByRole('menu', { name: 'Terminal link actions' }).waitFor();
  await dismiss();
  assert(
    await page.evaluate(() => window.linkTest.claims === 0),
    'link click must not steal phone control',
  );
  await write('\x1b]8;;https://example.com/osc\x07label\x1b]8;;\x07');
  await click(3);
  await page.getByRole('menu', { name: 'Terminal link actions' }).waitFor();
  await dismiss();
  await write('ç•Œç•Œ https://example.com/' + 'a'.repeat(110));
  await click(5, 2);
  await page.getByRole('menu', { name: 'Terminal link actions' }).waitFor({ timeout: 3000 });
  await dismiss();
  await click(8, 1, { button: 'middle' });
  assert(
    await page.evaluate(() => window.linkTest.opens.length === 2),
    'middle click must open URL directly',
  );
  await write('\x1b]7;file:///C:/repo/subdir\x07README.md');
  await click(4);
  await page.getByRole('menu', { name: 'Terminal link actions' }).waitFor({ timeout: 3000 });
  assert(
    await page.evaluate(() =>
      window.linkTest.lookups.some((x) => x.cwd === 'file:///C:/repo/subdir'),
    ),
    'path lookup must use OSC 7 shell cwd',
  );
  await page.getByLabel('Terminal link click behavior').selectOption('none');
  await dismiss();
  await click(4);
  assert(
    (await page.getByRole('menu', { name: 'Terminal link actions' }).count()) === 0,
    'disabled plain click must leave terminal in control',
  );
  await page.evaluate(async () => {
    const { saveSettings } = await import('/src/utils/settings.ts');
    saveSettings({ terminalLinkClickBehavior: 'actions' });
    window.linkTest.lookupDelay = 250;
  });
  await write('src/app.ts:23:7');
  const firstTap = await point(4);
  await page.mouse.move(firstTap.x, firstTap.y);
  await page.mouse.click(firstTap.x, firstTap.y);
  await page.getByRole('menu', { name: 'Terminal link actions' }).waitFor({ timeout: 3000 });
  await dismiss();
  await page.evaluate(() => (window.linkTest.lookupDelay = 0));
  await write('src/');
  await click(2);
  await page.getByRole('menuitem', { name: /^Open in Tako Explorer/ }).click();
  await page.getByRole('menu', {name:'Terminal link actions',exact:true}).waitFor({state:'detached'});
  assert(
    await page.evaluate(() => window.linkTest.folders.length === 1),
    'directory link must reach Explorer callback',
  );
  await page.keyboard.down('Control');
  await click(35, 3, { button: 'right' });
  await page.keyboard.up('Control');
  await page
    .getByRole('menu', { name: 'Terminal actions', exact: true })
    .waitFor({ timeout: 3000 });
  await page.getByRole('menuitem', { name: 'Split Terminal Right' }).click();
  assert(
    await page.evaluate(() => window.linkTest.splits[0] === 'vertical'),
    'context split must reach pane layout',
  );
  await page.goto('http://127.0.0.1:5184/tests/fixtures/terminal-links.html?controller');
  await page.waitForFunction(() => window.linkTest?.term?.element);
  await page.waitForTimeout(250);
  await page.evaluate(() => (window.linkTest.lookupDelay = 250));
  await write('\x1b[?1000h\x1b[?1006hREADME.md');
  const controllerTap = await point(4);
  await page.mouse.move(controllerTap.x, controllerTap.y);
  await page.mouse.click(controllerTap.x, controllerTap.y);
  await page.getByRole('menu', { name: 'Terminal link actions' }).waitFor({ timeout: 3000 });
  assert(
    await page.evaluate(() => !window.linkTest.sent.some((x) => x.includes('\x1b[<'))),
    'link click must consume application mouse reports',
  );
  await dismiss();
  await click(40, 4);
  assert(
    await page.evaluate(() => window.linkTest.sent.some((x) => x.includes('\x1b[<'))),
    'ordinary application clicks must still reach PTY',
  );
  await page.evaluate(() => (window.linkTest.lookupDelay = 0));
  await page.setViewportSize({ width: 390, height: 740 });
  await write('https://example.com/docs');
  await click(5);
  const box = await page.getByRole('menu', { name: 'Terminal link actions' }).boundingBox();
  assert(
    box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 740,
    'mobile menu must stay inside viewport',
  );
  await page.screenshot({ path: 'output/playwright/terminal-links-mobile.png' });
  const mobileContext = await page
    .context()
    .browser()
    .newContext({ viewport: { width: 390, height: 740 }, isMobile: true, hasTouch: true });
  try {
    const phone = await mobileContext.newPage();
    await phone.goto('http://127.0.0.1:5184/tests/fixtures/terminal-links.html');
    await phone.waitForFunction(() => window.linkTest?.term?.element);
    await phone.waitForTimeout(250);
    await phone.evaluate(
      () =>
        new Promise((resolve) => window.linkTest.term.write('https://example.com/docs', resolve)),
    );
    const target = await phone.evaluate(() => {
      const t = window.linkTest.term,
        r = t.element.querySelector('.xterm-screen').getBoundingClientRect();
      return { x: r.left + (4.5 * r.width) / t.cols, y: r.top + (0.5 * r.height) / t.rows };
    });
    await phone.touchscreen.tap(target.x, target.y);
    await phone.getByRole('menu', { name: 'Terminal link actions' }).waitFor({ timeout: 3000 });
  } finally {
    await mobileContext.close();
  }
  return 'Terminal links: URL/file actions, line/column, modifiers, missing paths, selection, application mouse mode, OSC 8, remote ownership and mobile bounds passed.';
}
