async (page) => {
  const { readFileSync, existsSync } = await import('node:fs');
  const { resolve, sep, extname } = await import('node:path');
  const { gunzipSync } = await import('node:zlib');
  const errors = [];
  const onError = (error) => errors.push(error.message);
  page.on('pageerror', onError);
  await page.context().route('**/__test_pc_bundle/**', async (route) => {
    const relative = new URL(route.request().url()).pathname.split('/__test_pc_bundle/')[1];
    const root = resolve('internal/uiembed/dist'),
      file = resolve(root, relative);
    if (!file.startsWith(root + sep)) throw new Error('Invalid fixture path');
    const body = existsSync(file) ? readFileSync(file) : gunzipSync(readFileSync(file + '.gz'));
    const contentType =
      {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.woff2': 'font/woff2',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
      }[extname(file)] || 'application/octet-stream';
    await route.fulfill({ body, contentType });
  });
  try {
    await page.goto(
      'http://127.0.0.1:5185/tests/fixtures/host-ui.html?pc=real-pc&build=actual-build&real',
    );
    await page.waitForFunction(() => {
      const text = document.querySelector('#pc')?.contentDocument?.querySelector('#root')?.textContent;
      return text?.includes('Add project') && text.includes('real-pc');
    });
    if (errors.length) throw new Error(errors.join('; '));
    await page.setViewportSize({ width: 390, height: 800 });
    await page.screenshot({ path: 'output/playwright/separate-hub-pc-ui-mobile.png' });
    return 'Built PC workspace: entry, styles, fonts, parent RPC bridge and mobile render passed without JavaScript errors.';
  } finally {
    page.off('pageerror', onError);
    await page.context().unroute('**/__test_pc_bundle/**');
  }
}
