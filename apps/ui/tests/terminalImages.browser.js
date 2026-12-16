async page => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewportSize({ width: 700, height: 450 });
  for (const renderer of ['webgl', 'dom']) {
    await page.goto(`http://127.0.0.1:5184/tests/fixtures/terminal-images.html?${renderer}`);
    await page.waitForFunction(() => window.imageTest);
    const result = await page.evaluate(async () => {
      const { term, images, write, kitty, png, responses } = imageTest;
      await write(kitty('a=t,f=100,i=42,q=2;' + png) + kitty('a=t,f=100,i=43,q=2;' + png));
      for (let rows = 1; rows <= 3; rows++) {
        await write(kitty('a=d,d=a,q=2') + '\x1b[2;1H\x1b[J' + '[Image #1] [Image #2]\r\n' + 'prompt text '.repeat(rows * 8));
        await write('\x1b[3;2H' + kitty('a=p,i=42,c=10,r=3,C=1,q=0') + '\x1b[3;14H' + kitty('a=p,i=43,c=10,r=3,C=1,q=0'));
        if (responses.some(response => response.includes('ENOENT'))) throw Error(`Image lost after ${rows}-line redraw`);
      }
      term.resize(48, 18);
      await write(kitty('a=d,d=i,i=42,q=2') + '\x1b[3;2H' + kitty('a=p,i=42,c=10,r=3,C=1,q=0'));
      if (responses.some(response => response.includes('ENOENT'))) throw Error('Placement-only deletion or resize freed image data');
      // A virtual placement has no cursor tiles: the CLI's placeholder cells own its location.
      await write(kitty('a=p,i=43,p=1,U=1,c=4,r=2,q=0'));
      if (!images._handlers.get('kitty')._kittyStorage._virtualPlacements.get(43)?.has(1)) throw Error('Virtual Kitty placement not supported');
      await write(kitty('a=d,d=a,q=2'));
      if (!images._handlers.get('kitty')._kittyStorage._virtualPlacements.get(43)?.has(1)) throw Error('Redraw deleted virtual placement');
      await write('\x1b[3;2H' + kitty('a=p,i=42,c=10,r=3,C=1,q=0'));
      return { usage: images.storageUsage, placeholder: images.showPlaceholder };
    });
    if (!result.usage || result.placeholder) throw Error('Images or placeholder configuration incorrect');
    await page.waitForFunction(() => {
      const layers = imageTest.images._renderer._layers;
      for (const context of layers.values()) {
        const data = context.getImageData(0, 0, context.canvas.width, context.canvas.height).data;
        for (let i = 0; i < data.length; i += 4) if (data[i] > 180 && data[i + 1] < 100 && data[i + 3] > 200) return true;
      }
      return false;
    });
    await page.screenshot({ path: `screenshots/terminal-image-review/${renderer}.png` });
    await page.evaluate(async () => {
      const { images, write, kitty } = imageTest;
      await write(kitty('a=d,d=I,i=42,q=2'));
      if (images._handlers.get('kitty')._kittyStorage.getImage(42)) throw Error('Explicit uppercase delete did not free image data');
    });
  }
  if (errors.length) throw Error(errors.join('\n'));
  return 'Kitty images survive multiline redraws, placement deletion, resize and virtual placement cleanup in WebGL/DOM; visible red pixels and explicit image deletion verified.';
}
