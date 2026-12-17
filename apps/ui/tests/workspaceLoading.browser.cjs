const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', {paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async () => {
  const browser = await chromium.launch({headless:true,channel:'chrome'});
  try {
    const page = await browser.newPage({viewport:{width:900,height:750}});
    await page.goto(`${process.env.TAKO_TEST_BASE_URL || 'http://127.0.0.1:5184'}/tests/fixtures/activity-identities.html?loading`);
    const status=page.getByRole('status').filter({hasText:'Loading workspaces…'});
    await status.waitFor();
    await page.waitForFunction(()=>typeof window.finishWorktreeLoading === 'function');
    await page.evaluate(()=>window.finishWorktreeLoading());
    await status.waitFor({state:'hidden'});
    assert.equal(await page.locator('[data-workspace-card]').count(),1);
    console.log('Workspace loading indicator appears for slow loads and clears after completion.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
