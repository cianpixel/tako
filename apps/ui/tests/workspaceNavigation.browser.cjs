const assert = require('node:assert/strict');
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright',{paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage({viewport:{width:1100,height:850}});
    await page.goto('http://127.0.0.1:5184/tests/fixtures/workspace-menu.html?many');
    const card=page.locator('[data-workspace-card="C:/fixture/one"]');
    await card.waitFor();
    await page.evaluate(()=>{
      window.originalProjectCard=document.querySelector('[data-workspace-card="C:/fixture/one"]');
      window.menuTest.setActivity(true);
    });
    await card.waitFor({state:'hidden'});
    await page.evaluate(()=>window.menuTest.setActivity(false));
    await card.waitFor();
    assert.equal(await page.evaluate(()=>window.originalProjectCard===document.querySelector('[data-workspace-card="C:/fixture/one"]')),true,'Activity navigation must retain the loaded project card');
    await page.waitForFunction(()=>window.menuTest.worktreeReads.length>=100);
    await page.getByRole('status').filter({hasText:'Loading workspaces'}).waitFor({state:'hidden'});
    const beforeHideReads=await page.evaluate(()=>window.menuTest.worktreeReads.length);
    await page.evaluate(()=>{
      window.sidebarRows=[...document.querySelectorAll('[data-project-drag-item]')];
      window.menuTest.expireWorktrees();
      window.menuTest.setSidebarShown(false);
    });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(()=>window.sidebarRows.every(row=>row.isConnected)),true,'hiding sidebar must not unmount its visible projects');
    await page.evaluate(()=>window.menuTest.setSidebarShown(true));
    await card.waitFor();
    assert.equal(await page.evaluate(()=>window.sidebarRows.every(row=>row.isConnected)),true,'reopening sidebar must reuse project nodes');
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(()=>window.menuTest.worktreeReads.length),beforeHideReads,'reopening must not refetch stale worktrees');
    await page.goto('http://127.0.0.1:5184/tests/fixtures/workspace-menu.html?many&slowLast');
    await page.waitForFunction(()=>typeof window.menuTest.finishLastWorktree==='function');
    const loading=page.getByRole('status').filter({hasText:'Loading workspaces'});
    await loading.waitFor();
    await page.waitForTimeout(500);
    assert.equal(await loading.isVisible(),true,'loading must include unfinished offscreen workspaces');
    await page.evaluate(()=>window.menuTest.finishLastWorktree());
    await loading.waitFor({state:'hidden'});
    assert.equal(await page.locator('[data-project-drag-item="p099"]').count(),0,'hidden projects also participate in startup discovery');
    const reads=await page.evaluate(()=>window.menuTest.worktreeReads.length);
    await page.evaluate(()=>window.menuTest.setActivity(true));
    await page.waitForTimeout(250);
    await page.evaluate(()=>window.menuTest.setActivity(false));
    await card.waitFor();
    assert.equal(await page.evaluate(()=>window.menuTest.worktreeReads.length),reads,'navigation must not restart the completed scan');
    await page.goto('http://127.0.0.1:5184/tests/fixtures/workspace-menu.html?many&failLast');
    await page.waitForFunction(()=>window.menuTest.lastWorktreeAttempted);
    await loading.waitFor({state:'hidden'});
    await card.waitFor();
    console.log('Returning from Activity retains the mounted Projects tree.');
  } finally {await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
