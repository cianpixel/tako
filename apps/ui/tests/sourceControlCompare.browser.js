async page => {
  const assert = (ok, message) => { if (!ok) throw Error(message); };
  const message = 'This branch and origin/main do not share a merge base, so compare-to-base is unavailable.';
  await page.setViewportSize({ width: 1200, height: 850 });
  const open = async suffix => {
    await page.goto(`http://127.0.0.1:5184/tests/fixtures/app-startup-performance.html?unrelated-history=1${suffix}`);
    await page.getByRole('tab', { name: 'Source Control', exact: true }).click();
    await page.locator(`[role="status"] span[title="${message}"]`).waitFor();
  };
  await open('');
  assert(await page.getByText('staged.txt', { exact: true }).isVisible(), 'staged changes disappeared');
  assert(await page.getByText('local.txt', { exact: true }).isVisible(), 'local changes disappeared');
  assert(await page.locator('[data-inspector-panel="source-control"]').getByRole('alert').count() === 0, 'unrelated history became a global error');
  assert(await page.getByText('Branch compare unavailable', { exact: true }).count() === 0, 'large card obscures local changes');
  await page.getByPlaceholder('Message', { exact: true }).fill('Commit local change');
  assert(await page.getByRole('button', { name: 'Commit', exact: true }).isEnabled(), 'local commit was blocked');
  await page.evaluate(() => { window.appStartupPerformance.compareReady = true; });
  await page.getByRole('button', { name: 'Retry branch comparison', exact: true }).click();
  await page.locator(`[role="status"] span[title="${message}"]`).waitFor({ state: 'detached' });
  assert(await page.getByText('staged.txt', { exact: true }).isVisible(), 'recovery lost staged changes');
  await open('&empty=1');
  await page.getByText('Branch compare unavailable', { exact: true }).waitFor();
  assert(await page.getByRole('button', { name: 'Change Base Ref', exact: true }).isVisible(), 'empty comparison has no base action');
  assert(await page.getByText('No changes on this branch', { exact: true }).count() === 0, 'unavailable comparison was presented as a clean branch');
  return 'No-merge-base header, local changes, commit availability, retry recovery and empty-state actions passed.';
}
