async page => {
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const navigate = label => label === 'Connect' ? page.getByRole('button', {name:'Pair a computer',exact:true}).click() : page.getByRole('button', {name:label,exact:true}).click();
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto('http://127.0.0.1:5184/tests/fixtures/hub-relay-portal.html?hosts');
  await page.getByRole('button', { name: 'Open Example-PC', exact: true }).waitFor();
  assert(await page.getByRole('button', { name: 'Open Home server' }).isDisabled(), 'offline computers cannot connect');
  await page.getByRole('button', { name: 'Open Example-PC', exact: true }).click();
  assert(await page.evaluate(() => window.portalForm.connected === 'pc'), 'open must connect to the selected host');
  await page.goto('http://127.0.0.1:5184/tests/fixtures/hub-relay-portal.html?hosts&many');
  await page.getByLabel('Search computers').fill('mac');
  assert(await page.locator('.hub-host').count() === 1, 'search filters computers');
  await page.getByLabel('Search computers').fill('missing');
  await page.getByRole('heading', { name: 'No matching computers' }).waitFor();
  await page.getByRole('button', { name: 'Clear search', exact: true }).last().click();
  assert(await page.locator('.hub-host').count() === 7, 'clearing search restores computers');
  await page.setViewportSize({ width: 390, height: 740 });
  await navigate('Settings');
  await page.screenshot({ path: 'output/playwright/hub-redesign-settings-mobile.png' });
  await page.locator('main').getByTitle('Manage Hub Account').click();
  await page.getByRole('dialog', { name: 'Account security' }).waitFor();
  await page.keyboard.press('Escape');
  assert(await page.getByRole('dialog').count() === 0, 'Escape closes account modal');
  assert(await page.getByRole('button', { name: /Advanced network settings/ }).count() === 0, 'obsolete network configuration is removed');
  await page.getByRole('button', { name: 'Manage Hub relay settings' }).click();
  await page.getByRole('dialog').evaluate(async element => { await Promise.all(element.getAnimations().map(animation => animation.finished)); });
  for (const height of [740, 480]) {
    await page.setViewportSize({ width: 390, height });
    const save = page.getByRole('button', { name: 'Save settings', exact: true });
    const before = await save.boundingBox();
    await page.locator('.hub-modal-body').evaluate(element => element.scrollTop = element.scrollHeight);
    const after = await save.boundingBox();
    assert(before.y === after.y && after.y >= 0 && after.y + after.height <= height, 'relay footer stays visible at small heights');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no horizontal overflow');
  }
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 740 });
  await page.getByRole('button', {name:'Back to Feed'}).click();
  await navigate('Connect');
  await page.getByRole('heading', { name: 'Pair with your phone' }).waitFor();
  await page.screenshot({ path: 'output/playwright/hub-redesign-pair-mobile.png' });
  await page.goto('http://127.0.0.1:5184/tests/fixtures/hub-relay-portal.html');
  await page.getByRole('heading', { name: 'Connect your computer' }).waitFor();
  await page.getByRole('button', { name: 'Pair a computer', exact: true }).last().click();
  await page.getByRole('heading', { name: 'Pair with your phone' }).waitFor();
  return 'Hub desktop/mobile: host selection, offline guard, search, navigation, empty state, modal keyboard and fixed footer passed.';
}
