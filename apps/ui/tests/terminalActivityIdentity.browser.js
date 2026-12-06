async page => {
  await page.goto('http://127.0.0.1:5184/tests/fixtures/activity-identities.html');
  await page.locator('button[aria-pressed]').first().click();
  await page.getByText('WORKING', {exact:true}).waitFor();
  for (let i=0;i<2;i++) {
    await page.getByText('Hiển thị loại tài khoản Antigravity', {exact:true}).waitFor();
    await page.getByText('Tắt tiếng Đức, thêm tiếng Trung', {exact:true}).waitFor();
    const counts=await page.locator('body').innerText();
    if (!counts.includes('WORKING\n2')) throw new Error('Both live agents must remain working');
    await page.evaluate(()=>window.activityTest.reverse());
  }
  return 'Activity view retains both working terminals while live updates reorder them.';
}
