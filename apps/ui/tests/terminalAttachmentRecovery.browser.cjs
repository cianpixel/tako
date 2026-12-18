const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright',{paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async()=>{
  const browser=await chromium.launch({headless:true,channel:'chrome'});
  try{
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await page.goto('http://127.0.0.1:5184/tests/fixtures/terminal-control.html');
    await page.getByText('View only',{exact:true}).waitFor();
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8R8AAAAASUVORK5CYII=','base64');
    const image={name:'recovered.png',mimeType:'image/png',buffer:png};
    await page.evaluate(()=>window.controlTest.reconnectDuringUpload=true);
    await page.locator('input[accept="image/*"]').setInputFiles(image);
    await page.waitForFunction(()=>window.controlTest.sent.some(data=>data.includes('recovered.png')));
    assert.equal(await page.evaluate(()=>window.controlTest.claims),1);
    await page.evaluate(()=>{window.controlTest.emptyUpload=true;window.controlTest.sent=[];});
    await page.locator('input[accept="image/*"]').setInputFiles(image);
    await page.getByText('The host did not confirm the uploaded files. Reconnect and try attaching the images again.',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>window.controlTest.sent.some(data=>data.includes('attachment_paste'))),false);
    console.log('Attachment upload waits for terminal recovery and reports missing host file confirmation.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
