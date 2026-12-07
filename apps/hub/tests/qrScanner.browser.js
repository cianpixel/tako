async (page) => {
  const { createRequire } = await import('node:module');
  const qr = createRequire(process.cwd() + '/apps/ui/package.json')('qrcode');
  const origin = 'http://127.0.0.1:5185';
  const offer = {
    hub: origin,
    hostId: 'scan-pc',
    inviteToken: 'test-invite',
    pubKey: 'pinned-pc-key',
  };
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const valid = await qr.toDataURL(origin + '/#pair=' + encode(offer), { width: 700 });
  const wrong = await qr.toDataURL(
    'https://other.example/#pair=' + encode({ ...offer, hub: 'https://other.example' }),
    { width: 700 },
  );
  const assert = (value, message) => {
    if (!value) throw new Error(message);
  };
  await page.addInitScript(
    ({ valid, wrong }) => {
      const state = (window.cameraFixture = {
        requested: 0,
        stopped: 0,
        denied: false,
        mode: 'blank',
        valid,
        wrong,
      });
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        state.requested++;
        state.constraints = constraints;
        if (state.denied) throw new DOMException('Denied', 'NotAllowedError');
        const canvas = document.createElement('canvas');
        canvas.width = 700;
        canvas.height = 700;
        const context = canvas.getContext('2d');
        context.fillStyle = 'white';
        context.fillRect(0, 0, 700, 700);
        state.show = async (mode) => {
          state.mode = mode;
          const image = new Image();
          image.src = state[mode];
          await image.decode();
          context.drawImage(image, 0, 0, 700, 700);
        };
        const stream = canvas.captureStream(10);
        const interval = setInterval(() => context.drawImage(canvas, 0, 0), 100);
        for (const track of stream.getTracks()) {
          const stop = track.stop.bind(track);
          track.stop = () => {
            state.stopped++;
            clearInterval(interval);
            stop();
          };
        }
        return stream;
      };
    },
    { valid, wrong },
  );
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(origin + '/tests/fixtures/qr-scan.html');
  const open = () => page.getByRole('button', { name: 'Scan code', exact: true }).click();
  await open();
  await page.getByText('Keep the QR code inside the frame.', { exact: true }).waitFor();
  assert(
    (await page.evaluate(() => window.cameraFixture.constraints.video.facingMode.ideal)) ===
      'environment',
    'prefer the rear camera',
  );
  await page.screenshot({ path: 'output/playwright/hub-camera-mobile.png' });
  await page.getByRole('button', { name: 'Close dialog', exact: true }).click();
  assert(
    (await page.evaluate(() => window.cameraFixture.stopped)) > 0,
    'closing must release camera tracks',
  );
  await page.evaluate(() => (window.cameraFixture.denied = true));
  await open();
  await page.getByRole('alert').filter({ hasText: 'Camera access was denied' }).waitFor();
  await page.evaluate(() => (window.cameraFixture.denied = false));
  await page.getByRole('button', { name: 'Allow camera', exact: true }).click();
  await page.getByText('Keep the QR code inside the frame.', { exact: true }).waitFor();
  await page.evaluate(() => window.cameraFixture.show('wrong'));
  await page.getByRole('alert').filter({ hasText: 'different Hub' }).waitFor();
  assert(
    (await page.evaluate(() => window.qrFixture.redeemed)) === 0,
    'foreign Hub QR must not redeem an invite',
  );
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await page.getByText('Keep the QR code inside the frame.', { exact: true }).waitFor();
  await page.evaluate(() => window.cameraFixture.show('valid'));
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Open Scanned PC', exact: true }).waitFor();
  assert(
    (await page.evaluate(() => window.qrFixture.redeemed)) === 1,
    'one valid QR must redeem once',
  );
  assert(
    (await page.evaluate(() => window.qrFixture.identity.pubKey)) === 'pinned-pc-key',
    'camera flow must retain PC identity pinning',
  );
  assert(
    await page.evaluate(() => !location.hash.includes('pair=')),
    'invite must be removed from URL after processing',
  );
  await page.goto(origin + '/tests/fixtures/qr-scan.html');
  await open();
  await page.getByRole('button', { name: 'Paste code', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Paste pairing code', exact: true });
  await sheet.waitFor();
  const save = sheet.getByRole('button', { name: 'Save', exact: true });
  assert(await save.isDisabled(), 'empty code cannot submit');
  await sheet.getByRole('textbox', { name: 'Pairing code' }).fill('not a code');
  await save.click();
  await page.getByRole('alert').waitFor();
  await page.getByRole('button', { name: 'Paste code', exact: true }).click();
  await sheet.getByRole('textbox', { name: 'Pairing code' }).fill(encode(offer));
  await page.screenshot({ path: 'output/playwright/hub-paste-mobile.png' });
  await page.setViewportSize({ width: 390, height: 480 });
  await save.scrollIntoViewIfNeeded();
  const bounds = await save.boundingBox();
  assert(
    bounds.y >= 0 && bounds.y + bounds.height <= 480,
    'save remains reachable above the mobile keyboard',
  );
  await save.click();
  await page.getByRole('button', { name: 'Open Scanned PC', exact: true }).waitFor();
  assert(
    (await page.evaluate(() => window.qrFixture.redeemed)) === 1,
    'pasted raw code uses the same pairing flow',
  );
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto(origin + '/tests/fixtures/qr-scan.html');
  await page.getByRole('button', { name: 'Paste code', exact: true }).click();
  await sheet.waitFor();
  assert(
    (await page.evaluate(() => window.cameraFixture.requested)) === 0,
    'Paste entry must not request camera',
  );
  await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'detached' });
  assert(
    (await page.evaluate(() => window.cameraFixture.requested)) === 0,
    'cancel paste must return to Feed without opening camera',
  );
  return 'Actual QR frame decoding, rear camera, permission retry, track cleanup, wrong Hub rejection and authenticated pairing passed.';
};
