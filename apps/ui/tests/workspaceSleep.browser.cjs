const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', {paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async () => {
  const browser = await chromium.launch({headless:true,channel:'chrome'});
  try {
    const page = await browser.newPage({viewport:{width:1100,height:850}});
    await page.goto('http://127.0.0.1:5184/tests/fixtures/workspace-menu.html');
    const path='C:/fixture/one/.tako-worktrees/feature';
    const card=page.locator(`[data-workspace-card="${path}"]`);
    await card.waitFor();
    await page.evaluate(()=>window.menuTest.failKill=true);
    await card.click({button:'right',position:{x:70,y:12}});
    await page.getByRole('menuitem',{name:'Sleep',exact:true}).click();
    await page.locator('h3').getByText('Could not sleep workspace',{exact:true}).waitFor();
    assert.notEqual(await page.evaluate(path=>window.menuTest.meta(path)?.sleeping,path),true);
    assert.deepEqual(await page.evaluate(()=>window.menuTest.sleepingAgents),{});
    await page.getByRole('button',{name:'OK',exact:true}).click();
    await page.evaluate(()=>window.menuTest.failKill=false);
    await card.click({button:'right',position:{x:70,y:12}});
    await page.getByRole('menuitem',{name:'Sleep',exact:true}).click();
    await page.waitForFunction(path=>window.menuTest.meta(path)?.sleeping===true,path);
    assert.deepEqual(await page.evaluate(()=>window.menuTest.killed),['one-1']);
    assert.equal(await page.evaluate(()=>window.menuTest.sleepingAgents['one-1']?.nativeSessionId),'native-one-1');
    console.log('Workspace sleep waits for terminal close and preserves awake state on failure.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
