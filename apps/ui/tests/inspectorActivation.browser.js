async page => {
  const assert=(ok,message)=>{if(!ok)throw Error(message);};
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.setViewportSize({width:1200,height:850});
  await page.goto('http://127.0.0.1:5184/tests/fixtures/app-startup-performance.html?closed-inspector=1');
  await page.waitForFunction(()=>document.querySelectorAll('[data-inspector-panel]').length===4 && window.appStartupPerformance?.calls.includes('workspacePR'));
  assert(await page.locator('[data-inspector-panel]:visible').count()===0,'closed inspector became visible during activation');
  assert(await page.evaluate(()=>document.activeElement===document.body),'closed inspector activation stole focus');
  await page.getByRole('button',{name:/Open Right Inspector/}).click();
  assert(await page.locator('[data-inspector-panel]:visible').count()===1,'background tabs became visible');
  assert(await page.evaluate(()=>document.activeElement===document.body),'background activation stole focus');
  const history=page.locator('[data-inspector-panel="sessions"]');
  await page.getByRole('button',{name:'Agents',exact:true}).click();
  const input=history.getByRole('textbox').first();await input.fill('retained filter');
  await input.evaluate(element=>{window.retainedHistoryInput=element;});
  await page.getByRole('button',{name:'Source Control',exact:true}).click();
  assert(await history.getAttribute('inert')!==null,'inactive panel remained interactive');
  await page.getByRole('button',{name:'Agents',exact:true}).click();
  assert(await input.inputValue()==='retained filter','switching tabs discarded history state');
  assert(await input.evaluate(element=>element===window.retainedHistoryInput),'switching tabs remounted history');
  assert(await page.locator('[data-inspector-panel]:visible').count()===1,'multiple tab bodies visible');

  // Hidden Checks initializes once, then only polls when selected.
  await page.clock.install();
  const count=()=>page.evaluate(()=>window.appStartupPerformance.calls.filter(name=>name==='workspacePR').length);
  const initial=await count();
  await page.clock.runFor(16_000);
  assert(await count()===initial,'hidden Checks kept polling');
  await page.getByRole('button',{name:'Checks',exact:true}).click();
  await page.waitForTimeout(50);
  await page.clock.runFor(16_000);
  assert(await count()>initial,'visible Checks did not resume data refresh');
  assert(errors.length===0,errors.join('\n'));
  return 'All inspector tabs initialize in the background, preserve DOM/state, keep one interactive panel and suspend hidden Checks polling.';
}
