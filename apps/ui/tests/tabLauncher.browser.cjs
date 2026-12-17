const assert = require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright',{paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async()=>{const browser=await chromium.launch({channel:'chrome',headless:true});try{
 const page=await browser.newPage({viewport:{width:1100,height:800}});
 await page.goto('http://127.0.0.1:5173/tests/fixtures/tab-launcher.html');
 const toolbar=page.getByRole('toolbar',{name:'Create tab'});await toolbar.waitFor();
 assert.equal(await toolbar.locator('..').locator('..').evaluate(el=>getComputedStyle(el).width),'288px');
 for(const label of ['New Browser Tab','New Markdown','New Chat']) assert.equal(await toolbar.getByRole('button',{name:label,exact:true}).count(),1);
 const browserButton=toolbar.getByRole('button',{name:'New Browser Tab'});await browserButton.focus();await page.keyboard.press('ArrowRight');assert.equal(await toolbar.getByRole('button',{name:'New Markdown'}).evaluate(el=>el===document.activeElement),true);
 await browserButton.click();assert.deepEqual(await page.evaluate(()=>window.launcherTest.actions),['browser']);
 const search=page.getByPlaceholder(/Search open tabs/);await search.fill('markdown');await search.press('Enter');assert.deepEqual(await page.evaluate(()=>window.launcherTest.actions),['browser','markdown']);
 console.log('Launcher create icons, keyboard navigation and action search work.');
}finally{await browser.close()}})().catch(error=>{console.error(error);process.exitCode=1});
