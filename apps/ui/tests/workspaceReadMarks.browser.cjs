const assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright',{paths:[process.cwd(),require('node:path').resolve('../orca')]}));
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const page=await browser.newPage();
    await page.route('**/api/v1/activity/marks',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({marks:route.request().method()==='PATCH'?route.request().postDataJSON():{}})}));
    await page.goto('http://127.0.0.1:5184/tests/fixtures/activity-identities.html');
    const card=page.locator('[data-workspace-card]').first();
    await card.waitFor();
    await page.evaluate(()=>{window.activityTest.setState('t-0','done');window.activityTest.setState('t-1','done');});
    const pill=card.locator('.compact-agent-summary-button');
    await pill.waitFor();
    if(await pill.getAttribute('aria-expanded')!=='true') await pill.click();
    await card.locator('[data-workspace-agent-row="t-0"]').click();
    assert.equal(await card.locator('[data-workspace-agent-row="t-0"] .lucide-check').count(),1);
    assert.equal(await card.locator('[data-workspace-agent-row="t-1"] .lucide-circle-check').count(),1);
    await card.getByTitle('Mark as read',{exact:true}).click();
    assert.equal(await card.locator('[data-workspace-agent-row] .lucide-circle-check').count(),0);
    await card.getByTitle('Mark as unread',{exact:true}).click();
    assert.equal(await card.locator('[data-workspace-agent-row] .lucide-circle-check').count(),2);
    await card.locator('[data-workspace-agent-row="t-1"]').click();
    await card.getByTitle('Mark as read',{exact:true}).waitFor();
    await card.locator('[data-workspace-agent-row="t-0"]').click();
    await card.getByTitle('Mark as unread',{exact:true}).waitFor();
    const protectedMark=await page.evaluate(async()=>{
      const m=await import('/src/utils/activityMarks.ts');
      const terminal={id:'manual-test',status:'running',activity_state:'done',activity_turn_id:'turn-1',activity_updated_at:new Date().toISOString()};
      m.setViewedActivityTerminal(terminal.id);
      m.setTerminalActivitiesRead([terminal],false);
      m.acknowledgeTerminalActivity(terminal);
      const unread=Object.entries(m.readActivityMarks()).find(([key])=>key.includes('manual-test'))[1].read;
      m.setViewedActivityTerminal('other');
      m.acknowledgeTerminalActivity(terminal);
      const read=Object.entries(m.readActivityMarks()).find(([key])=>key.includes('manual-test'))[1].read;
      return {unread,read};
    });
    assert.deepEqual(protectedMark,{unread:false,read:true});
    console.log('Agent checks, workspace unread and manual read marks stay synchronized per turn.');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1});
