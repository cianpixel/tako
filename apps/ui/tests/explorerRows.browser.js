async page => {
  const assert = (ok, message) => { if (!ok) throw Error(message); };
  await page.setViewportSize({ width: 1200, height: 850 });
  await page.goto('http://127.0.0.1:5184/tests/fixtures/app-startup-performance.html?many-files');
  const tree = page.locator('[role="tree"][aria-label="Files"]');
  await page.waitForSelector('[data-path="file-000.ts"]');

  const checkRows = async () => {
    const rows = await tree.locator('[data-path]').evaluateAll(elements => elements.map(element => {
      const rect = element.getBoundingClientRect();
      return { path: element.dataset.path, top: rect.top, height: rect.height };
    }));
    assert(rows.length > 2, 'Expected multiple rendered rows');
    for (let i = 0; i < rows.length; i++) {
      assert(rows[i].height >= 27, `${rows[i].path} has height ${rows[i].height}`);
      if (i) assert(rows[i].top >= rows[i - 1].top + rows[i - 1].height - 0.5, `${rows[i].path} overlaps ${rows[i - 1].path}`);
    }
  };

  await checkRows();
  await tree.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await page.waitForSelector('[data-path="file-119.ts"]');
  await checkRows();
  await tree.evaluate(element => { element.style.display = 'none'; });
  await page.waitForTimeout(200);
  await tree.evaluate(element => { element.style.display = ''; });
  await page.waitForTimeout(200);
  await checkRows();
  await page.getByRole('button', { name: 'Source Control', exact: true }).click();
  await page.waitForTimeout(100);
  await page.getByRole('button', { name: 'Explorer', exact: true }).click();
  await page.waitForTimeout(100);
  await checkRows();
  await page.getByRole('button', { name: 'More Explorer Actions' }).click();
  await page.getByRole('button', { name: 'New File', exact: true }).click();
  const newName = page.getByRole('textbox', { name: 'New name' });
  await newName.waitFor();
  await checkRows();
  await newName.press('Escape');
  await checkRows();
  return 'Explorer rows keep their height after scrolling, switching tabs, and editing a new file.';
}
