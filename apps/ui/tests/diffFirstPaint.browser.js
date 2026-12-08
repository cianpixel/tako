async page => {
 const assert=(ok,message)=>{if(!ok)throw Error(message);};const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*editor.worker*.js*',async route=>{await new Promise(resolve=>setTimeout(resolve,600));await route.continue();});
 for(const query of ['', '?inline', '?hidden', '?hidden&inline']){
 await page.goto('http://127.0.0.1:5184/tests/fixtures/diff-first-paint.html'+query);
 await page.waitForFunction(()=>window.diffPaint?.computed);
 if(query.includes('hidden'))await page.evaluate(()=>window.diffPaint.show());
 await page.waitForFunction(()=>window.diffPaint.visibleFrames.length>=20);
 const result=await page.evaluate(()=>({early:window.diffPaint.earlyFrames,frames:window.diffPaint.visibleFrames,height:document.querySelector('.monaco-diff-editor').clientHeight}));
 assert(result.height>=600,'fixture must exercise a full-height editor viewport');
 assert(result.early.length===0,'full file contents painted before diff computation/alignment '+query);
 assert(result.frames.every(text=>text.includes('NEW_CHANGE') && !text.includes('TOP_UNCHANGED')),'intermediate layout was painted after computation '+query);
 }
 assert(errors.length===0,errors.join('\n'));return 'Every visible frame has the final diff layout: split/inline, fresh/previously hidden, full-height viewport.';
}