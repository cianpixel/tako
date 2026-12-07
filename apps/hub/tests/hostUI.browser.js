async (page) => {
  const assert = (value, message) => {
    if (!value) throw new Error(message);
  };
  const origin = 'http://127.0.0.1:5185';
  const open = async (tab, host, build) => {
    await tab.goto(`${origin}/tests/fixtures/host-ui.html?pc=${host}&build=${build}`);
    await tab.frameLocator('#pc').getByText(`${host}:${build}`, { exact: true }).waitFor();
    return tab.evaluate(() => window.hostFixture.url);
  };
  const a = page,
    b = await page.context().newPage();
  try {
    const rootA = await open(a, 'pc-a', 'build-a');
    const rootB = await open(b, 'pc-b', 'build-a');
    assert(rootA !== rootB, 'each PC/tab has its own namespace');
    assert(
      (await a.frameLocator('#pc').locator('[data-build]').innerText()) === 'pc-a:build-a',
      'other tab cannot change selected PC assets',
    );
    await a.evaluate(() => window.hostFixture.failAssets());
    const missing = await a.evaluate(() =>
      fetch(window.hostFixture.url.replace('index.html', 'assets/missing.js')).then(
        (response) => response.status,
      ),
    );
    assert(missing === 404, 'missing PC assets return PC error without Hub fallback');
    await open(a, 'pc-a', 'build-a');
    assert(
      (await a.evaluate(() => window.hostFixture.requests.length)) === 1,
      'same PC/build reuses its asset cache after reloading',
    );
    await open(a, 'pc-a', 'build-next');
    assert(
      (await a.evaluate(() => window.hostFixture.requests.length)) === 3,
      'new PC build requests its own lazy chunks',
    );
    await a.evaluate(() => window.hostFixture.disconnect());
    const disconnected = await a.evaluate(() =>
      fetch(window.hostFixture.url).then((response) => response.status),
    );
    assert(disconnected === 503, 'even cached PC HTML requires its own active connection');
    assert(
      (await b.frameLocator('#pc').locator('[data-build]').innerText()) === 'pc-b:build-a',
      'disconnecting one tab preserves the other',
    );
    await b.evaluate(() =>
      fetch('/icons/icon-192.png').then((response) => {
        if (!response.ok) throw new Error('Hub icon failed');
      }),
    );
    const requests = await b.evaluate(() => window.hostFixture.requests);
    assert(!requests.some((path) => path.includes('icon-192')), 'Hub public assets stay on Hub');
    await b.reload();
    await b.frameLocator('#pc').getByText('pc-b:build-a', { exact: true }).waitFor();
    const client = await b.context().newCDPSession(b);
    await client.send('ServiceWorker.enable');
    await client.send('ServiceWorker.stopAllWorkers');
    await b.locator('#pc').evaluate((frame) => (frame.src = frame.src));
    await b.frameLocator('#pc').getByText('pc-b:build-a', { exact: true }).waitFor();
    await client.detach();
    return 'Host UI: PC-only entry and lazy chunks, two PCs/tabs, per-build cache, no Hub fallback, disconnect, reload and worker restart passed.';
  } finally {
    await b.close();
  }
}
