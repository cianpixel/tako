async (page) => {
  const assert = (value, message) => {
    if (!value) throw new Error(message);
  };
  const build = 'progress-' + Date.now();
  const url =
    'http://127.0.0.1:5185/tests/fixtures/host-ui.html?pc=progress-pc&build=' +
    build +
    '&shell&hold';
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url);
  const bar = page.getByRole('progressbar');
  await bar.waitFor();
  await page.waitForFunction(
    () => Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')) > 0,
  );
  const value = Number(await bar.getAttribute('aria-valuenow'));
  assert(value > 0 && value < 100, 'partial body must produce actual intermediate percentage');
  await page.getByText(/From progress-pc/).waitFor();
  await page.screenshot({ path: 'output/playwright/hub-download-progress.png' });
  // Retrying an asset cannot count its already received bytes twice.
  await page.evaluate(() => {
    window.dispatchEvent(
      new CustomEvent('tako:host-ui-progress', {
        detail: {
          root: window.hostFixture.url.replace(/index.html$/, ''),
          asset: 'assets/main.js',
          loaded: 0,
        },
      }),
    );
  });
  assert(
    Number(await bar.getAttribute('aria-valuenow')) === value,
    'retry must not reset progress',
  );
  await page.evaluate(() => window.hostFixture.release());
  await page.getByRole('status').waitFor({ state: 'detached' });
  await page.goto(url);
  await page
    .frameLocator('iframe')
    .getByText('progress-pc:' + build, { exact: true })
    .waitFor();
  await page.getByRole('status').waitFor({ state: 'detached' });
  assert(
    (await page.evaluate(() => window.hostFixture.mainAttempts)) === 0,
    'cached files should not download again',
  );
  return 'Real byte progress, retry accounting, mobile layout and cached re-entry pass.';
};
