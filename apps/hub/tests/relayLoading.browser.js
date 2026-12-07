async page => {
 const assert=(value,message)=>{if(!value)throw new Error(message);};
 const open=async flags=>{
  await page.goto('http://127.0.0.1:5185/tests/fixtures/host-ui.html?pc=load-test&build='+Math.random().toString(36).slice(2)+'&shell&'+flags);
  await page.waitForFunction(()=>window.hostFixture?.mainAttempts>0);
 };
 await page.clock.install();
 await open('hold');
 await page.clock.fastForward(19000);
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('tako:host-ui-progress',{detail:{root:window.hostFixture.url.replace(/index.html$/,'')}})));
 await page.clock.fastForward(19000);
 assert(await page.getByText('Could not load the PC interface.',{exact:true}).count()===0,'progressing first load must not fail at the old 20-second deadline');
 await page.evaluate(()=>window.hostFixture.release());
 await page.getByRole('status').waitFor({state:'detached'});
 await page.clock.resume();
 await open('once&resume-once');
 await page.getByRole('status').waitFor({state:'detached'});
 assert(await page.evaluate(()=>window.hostFixture.mainAttempts)===2,'interrupted body must be retried before passing code to the browser');
 await page.frameLocator('iframe').getByRole('button',{name:'Resume session'}).click();
 await page.frameLocator('iframe').getByText('Session resumed',{exact:false}).waitFor();
 assert(await page.evaluate(()=>window.hostFixture.resumeAttempts)===2,'transient resume chunk failures retry automatically');
 await open('');
 await page.getByRole('status').waitFor({state:'detached'});
 await page.evaluate(()=>window.hostFixture.pause());
 await page.frameLocator('iframe').getByRole('button',{name:'Resume session'}).click();
 await page.frameLocator('iframe').getByText('Session resumed',{exact:false}).waitFor();
 await open('resume-fail');
 await page.getByRole('status').waitFor({state:'detached'});
 await page.frameLocator('iframe').getByRole('button',{name:'Resume session'}).click();
 await page.getByText('Could not load the PC interface.',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Retry',exact:true}).click();
 await page.getByRole('status').waitFor({state:'detached'});
 await page.frameLocator('iframe').getByRole('button',{name:'Resume session'}).click();
 await page.frameLocator('iframe').getByText('Session resumed',{exact:false}).waitFor();
 return 'Relay UI loading: slow cold load, interrupted body, transient resume chunk and failed lazy import recover without closing the mobile app.';
}
