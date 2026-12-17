const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', {paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async () => {
  const browser = await chromium.launch({headless:true,channel:'chrome'});
  try {
    const page = await browser.newPage({viewport:{width:1100,height:850}});
    await page.goto('http://127.0.0.1:5184/tests/fixtures/workspace-menu.html?overlap');
    await page.getByText('Hiding 1 discovered worktree').waitFor();
    const project = page.locator('[data-project-drag-item="one"]');
    await project.hover();
    await project.getByTitle('Project Options').click();
    const option = page.getByRole('menuitem',{name:/Show hidden worktrees/});
    assert.match(await option.innerText(), /1\s*$/, 'the same hidden worktree must be counted once; deleted paths do not count');
    console.log('Hidden worktree count deduplicates discovered and manually hidden paths.');
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1});
