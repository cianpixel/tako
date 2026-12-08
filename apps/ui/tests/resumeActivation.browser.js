async page => {
  const assert=(ok,message)=>{if(!ok)throw Error(message);};
  const errors=[]; page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:5184/tests/fixtures/app-startup-performance.html?resume=1');
  await page.waitForFunction(()=>window.appStartupPerformance?.queryClient.getQueryCache().find({queryKey:['resume-options',null,'fixture'],exact:true})?.getObserversCount()===1);
  assert(await page.getByRole('dialog').count()===0,'activated picker appeared without a resume request');
  assert(await page.evaluate(()=>!window.appStartupPerformance.calls.includes('getResumeOptions')),'closed picker queried account compatibility');
  const resources=()=>page.evaluate(()=>performance.getEntriesByType('resource').filter(entry=>entry.name.includes('/ResumeAccountModal')).length);
  const before=await resources();
  await page.getByRole('button',{name:'Resume',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:/Select Account/}); await dialog.waitFor();
  await page.waitForFunction(()=>window.appStartupPerformance.calls.filter(name=>name==='getResumeOptions').length===1);
  assert(await resources()===before,'first resume loaded picker code again');
  await page.evaluate(()=>window.appStartupPerformance.resolveResume());
  await dialog.getByText('Fixture account',{exact:true}).waitFor();
  await dialog.getByRole('button',{name:'Close',exact:true}).click();
  await page.waitForFunction(()=>window.appStartupPerformance.queryClient.getQueryCache().find({queryKey:['resume-options',null,'fixture'],exact:true})?.getObserversCount()===1);
  assert(await page.evaluate(()=>!window.appStartupPerformance.calls.some(name=>name==='resumeSession'||name==='handoffSession')),'activation launched an agent');
  assert(errors.length===0,errors.join('\n'));
  return 'Picker mounts closed after startup, fetches only on explicit resume and stays mounted after closing; no agent launch.';
}
