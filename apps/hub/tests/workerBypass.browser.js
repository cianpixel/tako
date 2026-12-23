async page => {
  await page.goto('http://127.0.0.1:5185/tests/fixtures/host-ui.html?pc=bypass-pc&build=bypass-check&shell');
  await page.frameLocator('iframe').getByRole('button', { name: 'Resume session' }).waitFor();
  await page.getByRole('status').waitFor({ state: 'detached' });
  const client = await page.context().newCDPSession(page);
  try {
    await client.send('Network.enable');
    await client.send('Network.setBypassServiceWorker', { bypass: true });
    await page.frameLocator('iframe').getByRole('button', { name: 'Resume session' }).click();
    await page.getByText('Could not load the PC interface.', { exact: true }).waitFor();
    await page.getByRole('alert').filter({ hasText: 'Browser requests are bypassing the Hub Service Worker.' }).waitFor();
    await client.send('Network.setBypassServiceWorker', { bypass: false });
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await page.getByRole('status').waitFor({ state: 'detached' });
    await page.frameLocator('iframe').getByRole('button', { name: 'Resume session' }).click();
    await page.frameLocator('iframe').getByText('Session resumed', { exact: false }).waitFor();
    // During a rollout an older worker may still control a new Hub bundle.
    // Missing diagnostic support must not be mislabeled as network bypass.
    const oldContext = await page.context().browser().newContext();
    try {
      await oldContext.addInitScript(() => {
        const post = ServiceWorker.prototype.postMessage;
        ServiceWorker.prototype.postMessage = function(message, ports) {
          if (message?.type === 'TAKO_SW_HELLO') {
            ports[0].postMessage({ version: 2, loader_version: 3 });
            return;
          }
          return post.apply(this, arguments);
        };
      });
      const oldPage = await oldContext.newPage();
      const oldErrors = [];
      oldPage.on('pageerror', error => oldErrors.push(error.message));
      await oldPage.goto('http://127.0.0.1:5185/tests/fixtures/host-ui.html?pc=old-worker&build=rollout&shell&resume-fail');
      await oldPage.frameLocator('iframe').getByRole('button', { name: 'Resume session' }).waitFor({ timeout: 10000 }).catch(async error => {
        throw Error(`${error.message}; errors=${oldErrors.join('; ')}; page=${await oldPage.locator('body').innerText()}`);
      });
      await oldPage.getByRole('status').waitFor({ state: 'detached' });
      await oldPage.frameLocator('iframe').getByRole('button', { name: 'Resume session' }).click();
      await oldPage.getByRole('alert').filter({ hasText: 'could not verify request routing' }).waitFor();
    } finally { await oldContext.close(); }
    return 'Active-session bypass is identified, disabling bypass and Retry restores lazy imports, and an older worker is not falsely reported as bypass.';
  } finally {
    await client.send('Network.setBypassServiceWorker', { bypass: false });
    await client.detach();
  }
}
