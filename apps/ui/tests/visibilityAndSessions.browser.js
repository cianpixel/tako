async page => {
 const assert=(ok,message)=>{if(!ok)throw Error(message);};const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewportSize({width:1200,height:850});await page.goto('http://127.0.0.1:5184/tests/fixtures/app-startup-performance.html');
 await page.waitForFunction(()=>window.appStartupPerformance?.calls.includes('workspaceTree') && window.appStartupPerformance.calls.includes('getUsage'));
 const sessionCount=()=>page.evaluate(()=>window.appStartupPerformance.calls.filter(name=>name==='listSessions').length);
 const initial=await sessionCount();assert(initial===2,'expected one global and one scoped session query');
 await page.getByRole('button',{name:'Agents',exact:true}).click();
 await page.getByText('Agent Session History',{exact:true}).waitFor();
 await page.waitForTimeout(100);
 assert(await sessionCount()===initial,'History repeated the launchpad project query');
 const usage=await page.evaluate(()=>window.appStartupPerformance.calls.filter(name=>name==='getUsage').length);
 const health=await page.evaluate(()=>window.appStartupPerformance.calls.filter(name=>name==='health').length);
 await page.evaluate(()=>window.appStartupPerformance.setVisible(false));
 await page.waitForFunction(()=>!window.appStartupPerformance.queryClient.getQueryCache().find({queryKey:['sessions','all'],exact:true}).isActive());
 await page.evaluate(()=>window.appStartupPerformance.socket.onmessage({data:JSON.stringify({type:'history.updated',sequence:1,timestamp:new Date().toISOString(),payload:{}})}));
 await page.waitForTimeout(650);
 assert(await sessionCount()===initial,'hidden history invalidation fetched data');
 await page.evaluate(()=>window.appStartupPerformance.setVisible(true));
 await page.waitForFunction(()=>window.appStartupPerformance.calls.filter(name=>name==='listSessions').length>=4);
 await page.waitForTimeout(100);
 assert(await sessionCount()===initial+2,'resume duplicated session catch-up');
 assert(await page.evaluate(()=>window.appStartupPerformance.calls.filter(name=>name==='getUsage').length)===usage,'fresh Usage was unnecessarily refetched');
 assert(await page.evaluate(()=>window.appStartupPerformance.calls.filter(name=>name==='health').length)===health,'fresh health was unnecessarily refetched');
 assert(errors.length===0,errors.join('\n'));
 return 'Session filters share cache; hidden invalidations wait; resume refreshes stale active sessions once and preserves fresh Usage/health.';
}
