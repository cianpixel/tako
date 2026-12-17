const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright',{paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async()=>{const browser=await chromium.launch({headless:true,channel:'chrome'});try{
const page=await browser.newPage({viewport:{width:1000,height:700}});await page.goto('http://127.0.0.1:5173/tests/fixtures/tab-drag-preview.html');
const tab=page.getByRole('tab',{name:/Network Connection/});const box=await tab.boundingBox();
await page.mouse.move(box.x+35,box.y+12);await page.mouse.down();await page.mouse.move(box.x+120,box.y+90,{steps:12});
const preview=page.locator('.workspace-tab-drag-preview');await preview.waitFor();const bounds=await preview.boundingBox();
assert.equal(bounds.width,box.width);assert.equal(bounds.height,box.height);assert.equal(await preview.textContent(),'◈Network Connection Ping Test');
assert.ok(Math.abs(bounds.x-(box.x+120-35))<3);assert.ok(Math.abs(bounds.y-(box.y+90-12))<3);
assert.equal(await preview.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(23, 23, 23)');
await page.screenshot({path:'output/tab-drag-preview-check.png'});
await page.mouse.up();await preview.waitFor({state:'detached'});console.log('Tab drag preview matches source geometry and follows the pointer.');
await page.evaluate(()=>{window.tabEvents=[];window.addEventListener('tako:tab-pointer-drag',event=>window.tabEvents.push(event.detail.phase));});
const first=await tab.boundingBox(),second=await page.getByRole('tab',{name:'Second tab'}).boundingBox();
await page.mouse.move(first.x+25,first.y+12);await page.mouse.down();await page.mouse.move(second.x+second.width-8,second.y+12,{steps:8});await page.mouse.up();
assert.deepEqual(await page.getByRole('tablist').locator('[role=tab]').evaluateAll(nodes=>nodes.map(node=>node.dataset.tabId)),['b','a'],'pointer drag reorders tabs');
const moved=await tab.boundingBox();await page.mouse.move(moved.x+25,moved.y+12);await page.mouse.down();await page.mouse.move(moved.x+55,moved.y+80,{steps:5});await preview.waitFor();await page.keyboard.press('Escape');await preview.waitFor({state:'detached'});await page.mouse.up();
assert.ok((await page.evaluate(()=>window.tabEvents)).includes('end'),'cancel clears the shared drop target');
}finally{await browser.close()}})().catch(error=>{console.error(error);process.exitCode=1});
