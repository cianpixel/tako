async page => {
 const assert=(value,message)=>{if(!value)throw new Error(message);};
 await page.setViewportSize({width:1100,height:800});
 await page.goto('http://127.0.0.1:5184/tests/fixtures/terminal-startup.html');
 const text=()=>page.evaluate(()=>{
  const buffer=window.startupTest.term?.buffer.active;if(!buffer)return '';
  return Array.from({length:buffer.length},(_,index)=>buffer.getLine(index).translateToString(true)).join('\n');
 });
 await page.waitForFunction(()=>window.startupTest.requests.length===1 && window.startupTest.term?.buffer.active.getLine(0).translateToString(true).includes('Earlier'));
 await page.evaluate(()=>{window.oldStartupMessage=window.startupTest.late;window.startupTest.show('second');});
 await page.waitForFunction(()=>window.startupTest.requests.length===2);
 assert(await page.evaluate(()=>window.startupTest.requests[1].after)===0,'a new renderer must request the full terminal replay');
 await page.waitForFunction(()=>{
  const b=window.startupTest.term.buffer.active;
  return Array.from({length:b.length},(_,i)=>b.getLine(i).translateToString(true)).join('\n').includes('Antigravity CLI');
 });
 await page.evaluate(()=>window.oldStartupMessage?.({data:new TextEncoder().encode('stale output from old terminal').buffer}));
 await page.waitForTimeout(50);
 assert(!(await text()).includes('stale output'),'retired sockets cannot write into the new terminal');
 await page.evaluate(()=>{
  const socket=window.startupTest.sockets.at(-1);
  socket.onclose?.();
 });
 await page.waitForFunction(()=>window.startupTest.requests.length===3);
 assert(await page.evaluate(()=>window.startupTest.requests[2].after)>0,'reconnecting the same renderer must resume at its own offset');
 return 'Terminal startup: new renderer starts at byte zero, stale sockets are ignored, same-renderer reconnect keeps its offset.';
}
