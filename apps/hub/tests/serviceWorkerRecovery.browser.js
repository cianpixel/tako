async page => {
  const origin = 'http://127.0.0.1:5185';
  await page.goto(`${origin}/manifest.webmanifest`);
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    await navigator.serviceWorker.ready;
  });
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('Network.enable');
    await client.send('Network.setBypassServiceWorker', { bypass: true });
    await page.reload();
    if (await page.evaluate(() => !!navigator.serviceWorker.controller))
      throw Error('Fixture did not reproduce an active worker without a controller');
    await client.send('Network.setBypassServiceWorker', { bypass: false });
    const state = await page.evaluate(async () => {
      const { p2pSession } = await import('/@tako-remote/p2pSession.ts');
      p2pSession.state = { phase: 'syncing-ui', host: { id: 'worker-recovery-pc' }, hubOrigin: location.origin, routeMode: 'hub' };
      p2pSession.isActive = () => true;
      p2pSession.fetchOverP2P = async () => Response.json({ build_id: 'recovery-build', index_html: '<html><head></head><body>PC interface</body></html>' });
      const bundle = await p2pSession.prepareHostUIBundle();
      return { controlled: !!navigator.serviceWorker.controller, url: bundle.hostUiUrl };
    });
    if (!state.controlled || !state.url.includes('/worker-recovery-pc/recovery-build/'))
      throw Error('PC loader did not reclaim the tab before preparing its UI');
    return 'Chrome: active worker with controlled=false recovers to controlled=true and the selected PC UI loads.';
  } finally {
    await client.send('Network.setBypassServiceWorker', { bypass: false });
    await client.detach();
  }
}
