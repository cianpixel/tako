const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', {paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async () => {
  const browser = await chromium.launch({headless:true,channel:'chrome'});
  try {
    const page = await browser.newPage({viewport:{width:1100,height:850}});
    await page.goto('http://127.0.0.1:5184/tests/fixtures/workspace-menu.html?manyExternal');
    const row=page.getByRole('button',{name:'Expand hidden worktrees for Project one'});
    await row.click();
    await page.getByText('+ 1 more locations',{exact:true}).waitFor();
    assert.equal(await page.getByText('C:/outside5',{exact:true}).count(),0);
    await page.getByRole('button',{name:'Show worktree',exact:true}).click();
    await page.locator('[data-workspace-card="C:/outside5/feature"]').waitFor();
    console.log('Discovered worktrees show Orca-style overflow and reveal all on request.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
