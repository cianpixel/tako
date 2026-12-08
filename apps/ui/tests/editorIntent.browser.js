async page => {
 const assert=(ok,message)=>{if(!ok)throw Error(message);};const errors=[];const workers=[];page.on('pageerror',e=>errors.push(e.message));page.on('worker',worker=>workers.push(worker));
 await page.setViewportSize({width:1200,height:850});await page.goto('http://127.0.0.1:5184/tests/fixtures/app-startup-performance.html?files=1');
 await page.locator('[data-path="image.png"]').waitFor();
 await page.waitForFunction(()=>performance.getEntriesByType('resource').some(entry=>entry.name.includes('MonacoCodeSurface') && !entry.name.endsWith('.css')));
 const before=await page.evaluate(()=>performance.getEntriesByType('resource').filter(entry=>entry.name.includes('MonacoCodeSurface') && !entry.name.endsWith('.css')).length);
 await page.locator('[data-path="image.png"]').hover();await page.waitForTimeout(300);
 assert(await page.evaluate(()=>performance.getEntriesByType('resource').filter(entry=>entry.name.includes('MonacoCodeSurface') && !entry.name.endsWith('.css')).length)===before,'image intent repeated engine loading');
 await page.locator('[data-path="example.ts"]').hover();
 await page.waitForFunction(()=>performance.getEntriesByType('resource').some(entry=>entry.name.includes('MonacoCodeSurface') && !entry.name.endsWith('.css')));
 assert(!(await page.evaluate(()=>window.appStartupPerformance.calls.includes('workspaceFile'))),'editor warming read file contents');
 assert(await page.locator('.monaco-editor').count()===0,'editor warming mounted Monaco');assert(workers.length===0,'editor warming created a worker');
 assert(errors.length===0,errors.join('\n'));
 return 'Image/code intent reuses automatically warmed modules without reading files, mounting editors or starting workers.';
}
