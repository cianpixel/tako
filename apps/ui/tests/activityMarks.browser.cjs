// Run against the UI dev server: node apps/ui/tests/activityMarks.browser.cjs
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', {paths:[process.cwd(),require('node:path').resolve('../orca')]}));
const base = process.env.TAKO_TEST_BASE_URL || 'http://127.0.0.1:5184';

(async () => {
  const browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const serverMarks = {};
  let offline = false;
  let onOfflineRequest;
  const contexts = [];
  try {
    for (let i = 0; i < 2; i++) {
      const context = await browser.newContext();
      contexts.push(context);
      await context.route('**/api/v1/activity/marks', async route => {
        if (offline) { onOfflineRequest?.(); return route.abort('failed'); }
        const req = route.request();
        if (req.method() === 'PATCH') {
          const patch = req.postDataJSON();
          for (const [key, value] of Object.entries(patch)) serverMarks[key] = {...serverMarks[key], ...value};
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({marks: serverMarks}) });
      });
    }
    const [first, second] = await Promise.all(contexts.map(context => context.newPage()));
    await Promise.all([first, second].map(page => page.goto(`${base}/tests/fixtures/activity-inbox.html`)));
    await Promise.all([first, second].map(page => page.waitForFunction(() => window.inboxFixture)));
    await first.evaluate(() => window.inboxFixture.writeActivityMarks({'terminal:one':{read:true}}));
    await first.waitForFunction(() => !localStorage.getItem('tako_activity_inbox_outbox_v1') || localStorage.getItem('tako_activity_inbox_outbox_v1') === '{}');
    await second.evaluate(() => window.inboxFixture.refreshActivityMarks());
    assert.equal(await second.evaluate(() => window.inboxFixture.readActivityMarks()['terminal:one']?.read), true);
    offline = true;
    const failedRequest = new Promise(resolve => { onOfflineRequest = resolve; });
    await second.evaluate(() => window.inboxFixture.writeActivityMarks({'terminal:one':{read:false},'terminal:two':{cleared:true}}));
    await failedRequest;
    assert.equal(await second.evaluate(() => window.inboxFixture.readActivityMarks()['terminal:one']?.read), false);
    offline = false;
    await second.evaluate(() => window.inboxFixture.refreshActivityMarks());
    await second.waitForFunction(() => localStorage.getItem('tako_activity_inbox_outbox_v1') === '{}');
    await first.evaluate(() => window.inboxFixture.refreshActivityMarks());
    assert.equal(await first.evaluate(() => window.inboxFixture.readActivityMarks()['terminal:one']?.read), false);
    assert.equal(await first.evaluate(() => window.inboxFixture.readActivityMarks()['terminal:two']?.cleared), true);
    console.log('Activity marks: cross-device merge and offline retry passed.');
  } finally {
    for (const context of contexts) await context.close();
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
