async page => {
 await page.setViewportSize({width:390,height:780});
 await page.goto('http://127.0.0.1:5184/tests/fixtures/hub-connection-state.html');
 await page.getByRole('button',{name:'Pair a computer',exact:true}).last().waitFor({timeout:10000});
 for(const phase of ['failed','reconnecting','relaying','reconnecting']){
  await page.evaluate(phase=>window.connectionState.set(phase),phase);
  await page.getByRole('button',{name:'Pair a computer',exact:true}).last().waitFor();
 }
 return 'An unverified PC remains on Hub during initial retries; no empty PC workspace is mounted.';
}
