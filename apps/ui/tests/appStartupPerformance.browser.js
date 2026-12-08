async page => {
 const assert=(ok,message)=>{if(!ok)throw Error(message);};const errors=[];page.on('pageerror',error=>errors.push(error.stack||error.message));
 await page.setViewportSize({width:390,height:800});await page.goto('http://127.0.0.1:5184/tests/fixtures/app-startup-performance.html');
 await page.waitForFunction(()=>window.appStartupPerformance?.calls.includes('listProjects'));
 await page.waitForFunction(()=>window.appStartupPerformance.calls.includes('getUsage'));
 assert(!(await page.evaluate(()=>performance.getEntriesByType('resource').some(entry=>entry.name.includes('RightInspectorSidebar')))),'desktop inspector downloaded on mobile');
 assert(!(await page.evaluate(()=>window.appStartupPerformance.calls.includes('workspaceTree'))),'hidden desktop inspector queried the filesystem');
 await page.setViewportSize({width:1200,height:850});
 await page.waitForFunction(()=>window.appStartupPerformance.calls.includes('workspaceTree'));
 await page.waitForFunction(()=>['SourceControl','PullRequestPanel','HistoryPanel'].every(name=>performance.getEntriesByType('resource').some(entry=>entry.name.includes(name))));
 assert(!(await page.evaluate(()=>window.appStartupPerformance.calls.includes('workspacePR'))),'warming Checks code started a data query');
 assert(await page.evaluate(()=>window.appStartupPerformance.queryClient.getQueryCache().find({queryKey:['workspace-git-status','C:/fixture'],exact:true})?.getObserversCount())===1,'warming Git mounted a second observer alongside Explorer');
 assert(!(await page.getByText('Agent Session History',{exact:true}).count()),'warming Agents code mounted its panel');
 await page.getByRole('button',{name:'Source Control',exact:true}).click();
 await page.waitForFunction(()=>window.appStartupPerformance.calls.includes('workspaceGitStatus'));
 await page.waitForFunction(()=>performance.getEntriesByType('resource').some(entry=>entry.name.includes('SourceControl')));
 await page.getByRole('button',{name:'Checks',exact:true}).click();
 await page.waitForFunction(()=>window.appStartupPerformance.calls.includes('workspacePR'));
 assert(errors.length===0,errors.join('\n'));
 return 'Full App: no desktop inspector module or filesystem query on mobile; idle warming downloads tab code without mounting panels or querying Checks; selecting tabs activates their queries.';
}
