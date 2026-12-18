const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright',{paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await page.goto(`${process.env.TAKO_TEST_BASE_URL || 'http://127.0.0.1:5184'}/tests/fixtures/workspace-menu.html?many&mobileDrawer`);
    await page.getByRole('button',{name:'Open Projects',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'Workspaces',exact:true});
    await dialog.waitFor();
    await page.waitForFunction(()=>window.menuTest.worktreeReads?.length>=100);
    await dialog.getByRole('status').filter({hasText:'Loading workspaces'}).waitFor({state:'hidden'});
    await page.waitForTimeout(600);
    const viewport=dialog.locator('[data-virtual-project-rows]').locator('..');
    await viewport.evaluate(el=>el.scrollTop=350);
    await page.waitForTimeout(200);
    const before=await dialog.evaluate(el=>{
      window.mobileProjectRows=[...el.querySelectorAll('[data-project-drag-item]')];
      window.mobileViewport=el.querySelector('[data-virtual-project-rows]').parentElement;
      return {top:window.mobileViewport.scrollTop,reads:window.menuTest.worktreeReads.length};
    });
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.mobileProjectRows.every(row=>row.isConnected)),true,'closed drawer must retain project nodes');
    await page.evaluate(()=>window.menuTest.expireWorktrees());
    await page.getByRole('button',{name:'Open Projects',exact:true}).click();
    await dialog.waitFor();
    await page.waitForTimeout(600);
    assert.equal(await page.evaluate(()=>window.mobileProjectRows.every(row=>row.isConnected)),true);
    assert.equal(await page.evaluate(()=>window.menuTest.worktreeReads.length),before.reads,'reopening must not scan stale worktrees again');
    assert.equal(await page.evaluate(()=>window.mobileViewport.scrollTop),before.top,'drawer must retain scroll position');
    await page.evaluate(()=>window.menuTest.startLateWorkspaceLoad());
    const loading=dialog.getByRole('status').filter({hasText:'Loading workspaces'});
    await loading.waitFor();
    await page.evaluate(()=>window.menuTest.finishLateWorkspaceLoad());
    await loading.waitFor({state:'hidden'});
    console.log('Mobile Projects drawer retains loaded rows and scroll without refetching or blocking the page.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
