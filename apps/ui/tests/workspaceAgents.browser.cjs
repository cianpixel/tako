const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', {paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async () => {
  const browser = await chromium.launch({ headless:true, channel:'chrome' });
  try {
    const page = await browser.newPage({viewport:{width:900,height:750}});
    await page.goto('http://127.0.0.1:5184/tests/fixtures/activity-identities.html');
    const card = page.locator('[data-workspace-card]').first();
    const summary = card.getByRole('button',{name:'2 agents, 1 saved sessions'});
    await summary.waitFor();
    await summary.click();
    assert.equal(await card.locator('[data-workspace-agent-row]').count(),3);
    assert.deepEqual(await card.locator('[data-workspace-agent-row]').evaluateAll(rows => rows.map(row => row.getAttribute('data-workspace-agent-row'))), ['t-0', 't-1', 'sleeping:sleep-pane']);
    const saved = card.getByText('Historical session only');
    await saved.waitFor();
    assert.equal(await saved.locator('xpath=ancestor::*[@data-workspace-agent-row]').locator('[aria-label="Saved session"]').count(),1);
    await saved.click();
    assert.equal(await page.evaluate(()=>window.resumedSession),'old-session');
    assert.equal(await page.evaluate(()=>window.resumedPane),'sleep-pane');
    await card.getByRole('button',{name:'1 subagents',exact:true}).click();
    await card.getByText('Subagent · child-12').waitFor();
    await page.evaluate(() => window.activityTest.reverse());
    assert.equal(await card.locator('[data-workspace-agent-row]').count(),3);
    assert.deepEqual(await card.locator('[data-workspace-agent-row]').evaluateAll(rows => rows.map(row => row.getAttribute('data-workspace-agent-row'))), ['t-0', 't-1', 'sleeping:sleep-pane']);
    await page.evaluate(() => window.activityTest.setState('t-0','monitoring'));
    await card.locator('[data-workspace-agent-row="t-0"] [title="Monitoring"]').waitFor();
    await page.evaluate(() => window.activityTest.setChildState('t-0','permission'));
    await card.locator('[title="Needs attention"]').waitFor();
    await page.evaluate(() => window.activityTest.setChildState('t-0','working'));
    await page.evaluate(() => window.activityTest.setState('t-0','done'));
    await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('tako_worktree_ui_meta_v1') || '{}')).some(value => value.unread === true));
    await page.evaluate(() => window.activityTest.exitAll());
    await card.getByRole('button',{name:'0 agents, 3 saved sessions'}).waitFor();
    assert.equal(await card.locator('[data-workspace-agent-row] [title="Done"]').count(),0, 'saved sessions are not claimed to be completed');
    console.log('Workspace cards retain live agents and clearly distinguish saved sessions.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
