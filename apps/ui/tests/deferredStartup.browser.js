async page => {
 const assert=(ok,message)=>{if(!ok)throw Error(message);};
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto('http://127.0.0.1:5184/tests/fixtures/deferred-startup.html');
 await page.waitForFunction(()=>window.deferredStartup?.show);
 assert(await page.locator('.xterm').count()===0,'hidden terminals created renderers');
 assert(await page.evaluate(()=>window.deferredStartup.requests.length)===0,'hidden terminals opened sockets');
 assert(!(await page.evaluate(()=>performance.getEntriesByType('resource').some(entry=>entry.name.includes('/TerminalView.tsx')))),'renderer downloaded before needed');
 await page.evaluate(()=>window.deferredStartup.show('one'));
 await page.waitForFunction(()=>performance.getEntriesByName('tako:terminal-ready').length===1);
 await page.waitForFunction(()=>window.deferredStartup.background===true);
 assert(await page.locator('.xterm').count()===1,'visible terminal did not initialize alone');
 assert(JSON.stringify(await page.evaluate(()=>window.deferredStartup.requests))==='["one"]','unvisited terminals connected');
 await page.evaluate(()=>window.deferredStartup.show('two'));
 await page.waitForFunction(()=>window.deferredStartup.requests.length===2);
 await page.evaluate(()=>window.deferredStartup.show('one'));
 assert(await page.locator('.xterm').count()===2,'visited renderer discarded');
 assert(await page.evaluate(()=>window.deferredStartup.requests.length)===2,'switching back opened another replay');
 assert(await page.evaluate(()=>window.deferredStartup.sockets[0].readyState)===1,'hidden visited socket closed');
 await page.reload();
 await page.waitForFunction(()=>window.deferredStartup?.release);
 await page.evaluate(()=>window.deferredStartup.release());
 await page.waitForFunction(()=>window.deferredStartup.background===true);
 assert(await page.evaluate(()=>window.deferredStartup.requests.length)===0,'empty workspace should release background without opening a terminal');
 assert(await page.evaluate(()=>window.deferredStartup.idleCalls)<=1,'each project scheduled its own idle callback');
 assert(errors.length===0,errors.join('\n'));
 return 'Deferred startup: no hidden renderer/download/socket, visible pane first, visited buffers preserved.';
}
