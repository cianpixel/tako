async (page) => {
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('http://127.0.0.1:5184/tests/fixtures/hub-relay-portal.html?update');
    if (width < 900) await page.getByRole('tab', { name: 'Settings', exact: true }).click();
    else await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.getByText('Download size: 10.0 MB').waitFor();
    await page.getByRole('button', { name: 'Update and restart' }).click();
    const confirmation = page.getByRole('dialog', { name: 'Update Tako Hub?' });
    await confirmation.getByText(/temporarily disconnect active sessions/).waitFor();
    await confirmation.getByRole('button', { name: 'Cancel' }).click();
    await confirmation.waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Update and restart' }).click();
    await confirmation.getByRole('button', { name: 'Update and restart' }).click();
    await page.getByText('5.0 MB / 10.0 MB').waitFor();
    await page.getByText('50%', { exact: true }).waitFor();
    if (await page.getByRole('progressbar', { name: 'Hub update download' }).getAttribute('value') !== '5242880') throw new Error('Incorrect update progress');
    if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error('Horizontal overflow');
  }
  return 'Hub update progress and download size passed on mobile and desktop.';
};
