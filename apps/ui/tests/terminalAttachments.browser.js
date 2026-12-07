async (page) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('http://127.0.0.1:5184/tests/fixtures/terminal-control.html');
  await page.getByText('View only', { exact: true }).waitFor();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8R8AAAAASUVORK5CYII=',
    'base64',
  );
  await page.locator('input[type=file][accept="image/*"]').setInputFiles([
    { name: 'first.png', mimeType: 'image/png', buffer: png },
    { name: 'second.png', mimeType: 'image/png', buffer: png },
  ]);
  await page.waitForFunction(() =>
    window.controlTest.sent.some((value) => value.includes('first.png')),
  );
  const state = await page.evaluate(() => ({
    claims: window.controlTest.claims,
    uploaded: window.controlTest.uploaded,
    sent: window.controlTest.sent,
  }));
  if (state.uploaded.length !== 2) throw new Error('phone picker did not upload both images');
  const message = JSON.parse(state.sent.find((value) => value.includes('first.png')));
  if (message.type !== 'attachment_paste') throw new Error('attachments bypassed host-side pacing');
  const frames = message.chunks
    .filter((chunk) => chunk.startsWith('\x1b[200~'))
    .map((chunk) => chunk.slice(6, -6));
  if (frames.length !== 2 || !frames[0].endsWith('first.png') || !frames[1].endsWith('second.png'))
    throw new Error('multiple images were joined into ordinary text');
  if (frames.some((value) => value.trim() !== value))
    throw new Error('spacing was inserted inside an image path');
  if (
    message.chunks.at(-1) !== ' ' ||
    message.chunks.some((chunk) => chunk.includes('\r') || chunk.includes('\n'))
  )
    throw new Error('attachment spacing submitted or changed the prompt');
  if (state.claims !== 1) throw new Error('one upload batch must claim control only once');
  return 'Mobile picker sends one structured batch for host pacing: two image frames, separate trailing space, one control claim.';
};
