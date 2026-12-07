async (page) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:5184/tests/fixtures/hub-route-readiness.html');
  const pc = page.getByRole('button', { name: 'Open Example-PC', exact: true });
  await pc.getByText('Checking connection...', { exact: true }).waitFor();
  if (await pc.locator('.hub-status-dot.is-online').count())
    throw Error('Hub presence was shown as a verified direct route');
  for (const [routeMode, name] of [
    ['hub', 'Relay'],
    ['lan', 'LAN'],
    ['tailscale', 'Tailscale'],
    ['direct', 'P2P'],
  ]) {
    await page.evaluate(
      (mode) =>
        window.routeTest.set({ state: 'ready', connectionPhase: 'connected', routeMode: mode }),
      routeMode,
    );
    await pc.getByText(`${name} · 3 active terminals`, { exact: true }).waitFor();
    if ((await pc.locator('.hub-status-dot.is-online').count()) !== 1)
      throw Error('verified connection is not marked ready');
  }
  await pc.click();
  if ((await page.evaluate(() => window.routeTest.opened)) !== 1)
    throw Error('ready card did not open its PC');
  await page.evaluate(() =>
    window.routeTest.set({
      state: 'connecting',
      connectionPhase: 'reconnecting',
      routeMode: 'hub',
    }),
  );
  await pc.getByText('Checking connection...', { exact: true }).waitFor();
  if (await pc.locator('.hub-status-dot.is-online').count())
    throw Error('reconnecting route was still advertised as ready');
  await page.evaluate(() =>
    window.routeTest.set({
      state: 'error',
      connectionPhase: 'failed',
      routeMode: 'hub',
      error: 'PC unreachable',
    }),
  );
  await pc.getByText('Connection unavailable', { exact: true }).waitFor();
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
    throw Error('route label overflowed the phone viewport');
  return 'Phone cards distinguish Hub presence, verified LAN/Tailscale/P2P/Relay, recovery and unavailable connections.';
};
