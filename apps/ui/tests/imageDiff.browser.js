async page => {
  for (const suffix of ['', '?embedded']) {
    await page.goto(`http://127.0.0.1:5184/tests/fixtures/image-diff.html${suffix}`);
    await page.getByText('Original: (new file)').waitFor();
    const image = page.getByRole('img', { name: 'Modified' });
    await image.waitFor();
    await page.waitForFunction(() => {
      const img = document.querySelector('img[alt="Modified"]');
      return img && img.complete && img.naturalWidth > 0;
    });
    if (await page.getByText('Modified: (deleted)').count()) throw Error('Untracked image was shown as deleted');
  }
  for (const kind of ['pdf', 'audio', 'video']) {
    for (const embedded of [false, true]) {
      const query = new URLSearchParams({ kind, large: '' });
      if (embedded) query.set('embedded', '');
      await page.goto(`http://127.0.0.1:5184/tests/fixtures/image-diff.html?${query}`);
      if (kind === 'pdf') await page.locator('iframe').waitFor({ state: 'attached' });
      else await page.getByTitle('Cycle playback speed').waitFor();
      query.set('deleted', '');
      await page.goto(`http://127.0.0.1:5184/tests/fixtures/image-diff.html?${query}`);
      await page.getByText('Modified: (deleted)').waitFor();
      if (await page.locator('iframe, audio, video').count()) throw Error(`Deleted ${kind} has a preview`);
    }
  }
  return 'Image, PDF, audio, and video diff previews handle new and deleted files in both views.';
}
