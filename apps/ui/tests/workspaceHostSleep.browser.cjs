const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', {paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async () => {
  const browser = await chromium.launch({headless:true,channel:'chrome'});
  try {
    const page = await browser.newPage({viewport:{width:1100,height:850}});
    await page.goto('http://127.0.0.1:5184/tests/fixtures/workspace-menu.html?hostSleep');
    const card=page.locator('[data-workspace-card="C:/fixture/one/.tako-worktrees/feature"]');
    await card.waitFor();
    await page.waitForFunction(() => document.querySelector('[data-workspace-card="C:/fixture/one/.tako-worktrees/feature"]')?.classList.contains('opacity-60'));
    await card.click({button:'right',position:{x:70,y:12}});
    await page.getByRole('menuitem',{name:'Wake Workspace',exact:true}).click();
    await page.waitForFunction(() => window.menuTest.hostSleepStates['host-path'].sleeping === false);
    assert.equal(await card.evaluate(el => el.classList.contains('opacity-60')),false);
    console.log('Host sleep state is displayed and waking updates the host.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
