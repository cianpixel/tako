async page => {
  await page.setViewportSize({ width: 390, height: 844 });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:5184/tests/fixtures/terminal-control.html');
  await page.waitForFunction(() => window.controlTest?.socket?.onmessage && !document.body.textContent.includes('Connecting to terminal'));
  await page.getByText('View only', { exact: true }).waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const result = await page.evaluate(async () => {
    const state = window.controlTest;
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const write = data => new Promise(resolve => state.term.write(data, resolve));
    const query = '\x1b[6n\x1b[c\x1b]10;?\x07\x1b]11;?\x07';
    assert(state.claims === 0, 'replay stole control');
    assert(state.generated.includes('\x1b[1;1R'), 'fixture must exercise the replay CPR that Windows can interpret as F3');
    assert(!state.sent.some(data => data.includes('\x1b[') || data.includes('\x1b]')), 'replay replies reached CLI');
    assert(state.responses.length===0,'replay must not send protocol frames either');
    await write(query);
    assert(state.claims === 0, 'viewer query stole control');
    // Exercise real xterm keyboard/IME-style input and paste classification.
    state.term.input('x', true);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert(state.claims === 1 && state.sent.includes('x'), 'deliberate typing did not reclaim/send');
    state.sent.length = 0;
    await write(query);
    assert(state.responses.some(data => data.includes('\x1b[')), 'live replies must use separate protocol frames');
    assert(state.responses.some(data=>data.startsWith('\x1b]10;rgb:'))&&state.responses.some(data=>data.startsWith('\x1b]11;rgb:')),'exercise both color replies reported by the user');
    assert(state.sent.length===0,'late color/CPR replies must never become binary stdin, even after replay ends');
    for (let i = 0; i < 5; i++) {
      state.reclaimDesktop();
      await write(query);
    }
    assert(state.claims === 1, 'desktop take back caused repeated mobile claims');
    state.term.paste('pasted text');
    await new Promise(resolve => setTimeout(resolve, 50));
    assert(state.claims === 2 && state.sent.includes('pasted text'), 'explicit paste did not reclaim/send');
    return { claims: state.claims, passed: ['replay', 'viewer protocol queries', 'typing', 'controller replies', 'repeated desktop take back', 'paste'] };
  });
  // A phone normally auto-claims on first connection. Replayed queries must also
  // be suppressed in this controller case, not just when the phone is a viewer.
  await page.goto('http://127.0.0.1:5184/tests/fixtures/terminal-control.html?controller');
  await page.waitForFunction(() => window.controlTest?.generated.includes('\x1b[1;1R'));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => {
    const state = window.controlTest;
    if (state.sent.some(data => data.startsWith('\x1b'))) throw Error('controller replay injected protocol input / phantom F3 into CLI');
    if (state.claims !== 0) throw Error('controller replay triggered a control request');
  });
  result.passed.push('controller replay CPR suppression');
  await page.evaluate(async()=>{
    const state=window.controlTest;
    await new Promise(resolve=>state.term.write('\x1b[6n\x1b]10;?\x07\x1b]11;?\x07',resolve));
    if(state.sent.some(value=>value.startsWith('\x1b')))throw Error('post-replay query response reached stdin');
    if(!state.responses.some(value=>value.startsWith('\x1b]11;rgb:')))throw Error('late color response was not tagged');
  });
  result.passed.push('post-replay color/CPR protocol isolation');
  if (errors.length) throw Error(errors.join('\n'));
  return result;
}
