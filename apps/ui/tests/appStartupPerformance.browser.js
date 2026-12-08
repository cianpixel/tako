async page => {
 const assert=(ok,message)=>{if(!ok)throw Error(message);};const errors=[];const workers=[];page.on('worker',worker=>workers.push(worker));page.on('pageerror',error=>errors.push(error.stack||error.message));
 await page.setViewportSize({width:390,height:800});await page.goto('http://127.0.0.1:5184/tests/fixtures/app-startup-performance.html');
 await page.waitForFunction(()=>window.appStartupPerformance?.calls.includes('listProjects'));
 await page.waitForFunction(()=>window.appStartupPerformance.calls.includes('getUsage'));
 await page.waitForFunction(()=>['RightInspectorSidebar','SourceControl','PullRequestPanel','HistoryPanel','GitGraphPane','CombinedDiffPane','FileViewerPane','DiffViewerPane','TerminalView','MonacoCodeSurface'].every(name=>performance.getEntriesByType('resource').some(entry=>entry.name.includes(name))));
 assert(await page.locator('.xterm,.monaco-editor').count()===0,'warming engines mounted a terminal/editor');
 assert(workers.length===0,'warming code started workers');
 assert(!(await page.evaluate(()=>window.appStartupPerformance.calls.includes('workspaceFile'))),'warming editors read a file');
 assert(!(await page.evaluate(()=>window.appStartupPerformance.calls.includes('workspacePR'))),'warming Checks queried data');
 const timing=await page.evaluate(()=>{const entries=performance.getEntriesByType('resource');const start=name=>Math.min(...entries.filter(entry=>entry.name.includes('/'+name)&&!entry.name.endsWith('.css')).map(entry=>entry.startTime));return {graph:start('GitGraphPane'),terminal:start('TerminalView'),monaco:start('MonacoCodeSurface')};});
 assert(timing.graph<timing.terminal && timing.terminal<timing.monaco,'heavy engines did not warm last');
 assert(!(await page.evaluate(()=>window.appStartupPerformance.calls.includes('workspaceTree'))),'hidden desktop inspector queried the filesystem');
 await page.setViewportSize({width:1200,height:850});
 await page.waitForFunction(()=>window.appStartupPerformance.calls.includes('workspaceTree'));
 await page.waitForFunction(()=>['SourceControl','PullRequestPanel','HistoryPanel'].every(name=>performance.getEntriesByType('resource').some(entry=>entry.name.includes(name))));
 await page.waitForFunction(()=>document.querySelectorAll('[data-inspector-panel]').length===4 && window.appStartupPerformance.calls.includes('workspacePR'));
 assert(await page.evaluate(()=>window.appStartupPerformance.queryClient.getQueryCache().find({queryKey:['workspace-git-status','C:/fixture'],exact:true})?.getObserversCount())===2,'Git and Explorer did not initialize their shared status observers');
 assert(!(await page.getByText('Agent Session History',{exact:true}).isVisible()),'background Agents panel became visible');
 await page.getByRole('button',{name:'Source Control',exact:true}).click();
 await page.waitForFunction(()=>window.appStartupPerformance.calls.includes('workspaceGitStatus'));
 await page.waitForFunction(()=>performance.getEntriesByType('resource').some(entry=>entry.name.includes('SourceControl')));
 await page.getByRole('button',{name:'Checks',exact:true}).click();
 await page.waitForFunction(()=>window.appStartupPerformance.calls.includes('workspacePR'));
 assert(errors.length===0,errors.join('\n'));
 return 'Full App: all lazy modules warm while sidebars are closed, terminal/Monaco last, with no editor/terminal/worker/file queries; desktop inspector panels initialize in the background and retain data.';
}
