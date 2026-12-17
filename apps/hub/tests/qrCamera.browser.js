async (page) => {
  const assert = (value, message) => { if (!value) throw new Error(message); };
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: navigator.userAgent + ' TakoCamera/1' });
    window.prompt = () => '0';
    const state = window.cameraSelection = { calls: [], stopped: 0, zoom: [], failMain: false, failDiscovery: false };
    navigator.mediaDevices.enumerateDevices = async () => {
      if (state.failDiscovery) throw new Error('unavailable');
      return [
        { kind: 'videoinput', deviceId: 'front', label: 'camera2 1, facing front' },
        { kind: 'videoinput', deviceId: 'ultra', label: 'camera2 2, facing back' },
        { kind: 'videoinput', deviceId: 'main', label: 'camera2 0, facing back' },
      ];
    };
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      state.calls.push(constraints);
      const id = constraints.video.deviceId?.exact || 'ultra';
      if (id === 'main' && state.failMain) throw new DOMException('unavailable', 'NotReadableError');
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 100;
      const context = canvas.getContext('2d'); context.fillStyle = 'white'; context.fillRect(0,0,100,100);
      const stream = canvas.captureStream(10);
      const track = stream.getVideoTracks()[0];
      const stop = track.stop.bind(track);
      track.stop = () => { state.stopped++; stop(); };
      track.getSettings = () => ({ deviceId: id });
      track.getCapabilities = () => ({ zoom: { min: 0.5, max: 8 } });
      track.applyConstraints = async (value) => { state.zoom.push(value.advanced[0].zoom); };
      return stream;
    };
  });
  await page.goto('http://127.0.0.1:5185/tests/fixtures/qr-scan.html');
  const open = () => page.getByRole('button', { name: 'Scan code', exact: true }).click();
  const ready = () => page.getByText('Keep the QR code inside the frame.', { exact: true }).waitFor();
  const close = async () => { await page.getByRole('button', { name: 'Close dialog', exact: true }).click(); await page.getByRole('dialog').waitFor({ state: 'detached' }); };
  await open(); await ready();
  let state = await page.evaluate(() => window.cameraSelection);
  assert(state.calls.length === 2 && state.calls[1].video.deviceId.exact === 'main', 'native primary rear must override ultrawide default');
  assert(state.stopped === 1 && state.zoom.at(-1) === 1, 'release auxiliary lens and retain 1x');
  await page.getByRole('button', { name: 'Switch camera' }).click(); await ready();
  await page.waitForFunction(() => window.cameraSelection.calls.length === 3);
  assert(await page.evaluate(() => window.cameraSelection.calls.at(-1).video.deviceId.exact === 'front'), 'manual switch must be respected');
  await close(); await open(); await ready();
  assert(await page.evaluate(() => window.cameraSelection.calls.at(-1).video.deviceId.exact === 'main'), 'reopening must prefer primary again');
  await close();
  await page.evaluate(() => window.cameraSelection.failMain = true);
  await open(); await ready();
  assert(await page.evaluate(() => window.cameraSelection.calls.at(-1).video.facingMode.ideal === 'environment'), 'unavailable primary must fall back to rear');
  await close();
  await page.evaluate(() => window.cameraSelection.failDiscovery = true);
  await open(); await ready(); await close();
  const ranked = await page.evaluate(async () => {
    const { preferredQRCamera } = await import('/src/components/qrCamera.ts');
    const camera = (deviceId, label) => ({deviceId, label});
    return [
      preferredQRCamera([camera('ultra','Back Ultra Wide'), camera('main','Back Main 1x'), camera('tele','Back Telephoto')]).deviceId,
      preferredQRCamera([camera('front','Front Camera')]) === undefined,
      preferredQRCamera([camera('main','camera2 0, facing back'),camera('ultra','camera2 20, facing back')], '20').deviceId,
    ];
  });
  assert(ranked[0] === 'main' && ranked[1] && ranked[2] === 'ultra', 'label ranking and exact native ID matching');
  return 'Primary rear selection, 1x zoom, manual switching, reopen, unavailable/discovery fallback and track cleanup passed.';
};
