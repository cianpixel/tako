async (page) => {
  const assert = (value, message) => {
    if (!value) throw new Error(message);
  };
  const openFromFeed = async (name) => {
    await page.getByRole('tab', { name: 'Feed', exact: true }).click();
    await page.getByRole('button', { name: name === 'Agents' ? /Agents View agent activity/ : /Bots View your bots/ }).click();
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:5185/tests/fixtures/catalog.html');
  await page.getByRole('button', { name: 'Open Work PC', exact: true }).waitFor();
  await openFromFeed('Agents');
  await page
    .getByRole('button')
    .filter({ has: page.getByText('Live Work PC', { exact: true }) })
    .waitFor();
  await page.getByText('Live Home PC', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Needs you', exact: true }).click();
  assert(
    (await page.getByText('Live Work PC', { exact: true }).count()) === 0,
    'needs-you filter excludes working agents',
  );
  await page.getByText('Live Home PC', { exact: true }).waitFor();
  await page.getByRole('tab', { name: 'Usage', exact: true }).click();
  await page.getByText('35,801', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Usage computer', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Choose computer', exact: true })
    .getByRole('button')
    .filter({ hasText: 'Home PC' })
    .click();
  await page.getByText('Account Home PC', { exact: true }).waitFor();
  await openFromFeed('Agents');
  assert(
    (await page
      .getByRole('button', { name: 'Needs you', exact: true })
      .getAttribute('aria-pressed')) === 'true',
    'tab filter is retained',
  );
  await openFromFeed('Bots');
  await page.getByRole('button', { name: 'New bot', exact: true }).click();
  const bot = page.getByRole('dialog', { name: 'New bot', exact: true });
  await bot.getByLabel('Name', { exact: true }).fill('Reviewer');
  await bot.getByRole('button', { name: 'Save', exact: true }).click();
  await bot.waitFor({ state: 'detached' });
  await page.getByText('Reviewer', { exact: true }).click();
  const chat = page.getByRole('dialog', { name: 'Reviewer', exact: true });
  await chat.getByLabel('Message', { exact: true }).fill('Review the changes');
  await chat.getByRole('button', { name: 'Send', exact: true }).click();
  await chat.getByText('Review the changes', { exact: true }).waitFor();
  await chat.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await page.getByRole('tab', { name: 'Automations', exact: true }).click();
  await page.getByRole('button', { name: 'New automation', exact: true }).click();
  const automation = page.getByRole('dialog', { name: 'New automation', exact: true });
  await automation.getByLabel('Name', { exact: true }).fill('Daily review');
  await automation.getByLabel('Prompt', { exact: true }).fill('Review the project');
  await automation.getByRole('button', { name: 'Save', exact: true }).click();
  await automation.waitFor({ state: 'detached' });
  await page.getByText('Daily review', { exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit automation', exact: true });
  await edit.getByRole('button', { name: 'Run now', exact: true }).click();
  await page.waitForFunction(() => window.catalogFixture.db['pc-a'].run.length === 2);
  await edit.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert(
    (await page.evaluate(() => window.catalogFixture.db['pc-b'].bot.length)) === 0,
    'mutations cannot cross PC boundaries',
  );
  assert(
    await page.evaluate(() =>
      window.catalogFixture.requests.every((value) => !value.path.includes('ui-bundle')),
    ),
    'catalog tabs never load workspace UI',
  );
  await page.screenshot({ path: 'output/playwright/hub-automations-mobile.png' });
  await page.evaluate(() =>
    window.catalogFixture.db['pc-b'].bot.push({
      id: 'home-bot',
      name: 'Home reviewer',
      provider: 'codex',
      account_id: 'account-pc-b',
      project_id: 'project',
      cwd: '/work',
      instructions: '',
    }),
  );
  await openFromFeed('Bots');
  await page.getByRole('button', { name: 'Refresh bots', exact: true }).click();
  await page.getByText('Home reviewer', { exact: true }).click();
  const homeChat = page.getByRole('dialog', { name: 'Home reviewer', exact: true });
  await homeChat.getByLabel('Message', { exact: true }).fill('Only on Home PC');
  await homeChat.getByRole('button', { name: 'Send', exact: true }).click();
  await homeChat.getByText('Only on Home PC', { exact: true }).waitFor();
  assert(
    (await page.evaluate(() => window.catalogFixture.db['pc-b'].run.length)) === 1,
    'cross-PC bot selection must route its message to its owner',
  );
  assert(
    (await page.evaluate(() => window.catalogFixture.db['pc-a'].run.length)) === 2,
    'cross-PC bot message must leave other computers unchanged',
  );
  await homeChat.getByRole('button', { name: 'Close dialog', exact: true }).click();
  await page.goBack();
  await page.getByRole('tab', { name: 'Feed', exact: true }).waitFor();
  assert(
    (await page.getByRole('tab', { name: 'Feed', exact: true }).getAttribute('aria-selected')) ===
      'true',
    'Android-style back returns to Feed before leaving the app',
  );
  return 'Five tabs: real API projection, filtering retention, per-PC usage, bot create/message, automation create/run and PC isolation pass.';
};
