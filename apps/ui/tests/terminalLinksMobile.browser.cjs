const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright',{paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await page.goto(`${process.env.TAKO_TEST_BASE_URL || 'http://127.0.0.1:5184'}/tests/fixtures/terminal-links.html`);
  await page.waitForFunction(()=>window.linkTest?.term?.element);
  await page.evaluate(()=>new Promise(resolve=>window.linkTest.term.write('http://192.168.1.189:8787/Tako-Hub-Picker-Test.apk',resolve)));
  await page.waitForTimeout(200);
  const point=await page.evaluate(()=>{const t=window.linkTest.term,r=t.element.querySelector('.xterm-screen').getBoundingClientRect();return {x:r.left+5*r.width/t.cols,y:r.top+0.5*r.height/t.rows};});
  await page.touchscreen.tap(point.x,point.y);
  await page.waitForTimeout(800);
  const menu=page.getByRole('menu',{name:'Terminal link actions'});
  assert.equal(await menu.isVisible(),true,'the terminal tap must not dismiss its link menu');
  await menu.getByRole('menuitem',{name:/Open in browser/}).click();
  assert.equal(await page.evaluate(()=>window.linkTest.opens.length),1);
  console.log('Mobile link actions stay open after tapping and open the URL once.');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
