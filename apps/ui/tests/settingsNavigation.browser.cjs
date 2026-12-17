const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || require.resolve('playwright', { paths: [process.cwd(), require('node:path').resolve('../orca')] }));

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    for (const viewport of [{width:1200,height:850}, {width:390,height:844}]) {
      const page = await browser.newPage({ viewport });
      await page.goto('http://127.0.0.1:5173/tests/fixtures/worktree-settings.html');
      await page.getByRole('button', {name:'Full settings'}).click();
      const search = page.getByRole('combobox', {name:'Search settings'});
      await search.fill('scrollback');
      await page.getByRole('option').first().waitFor();
      await search.press('Enter');
      await page.getByText('Scrollback Buffer', {exact:true}).first().waitFor();
      assert.equal(await search.inputValue(), '');
      await search.fill('font');
      await search.press('ArrowDown');
      assert.equal(await page.locator(`#${await search.getAttribute('aria-activedescendant')}`).getAttribute('aria-selected'), 'true');
      await search.press('Escape');
      assert.equal(await search.inputValue(), '');
      await page.close();
    }
    const page = await browser.newPage({viewport:{width:1200,height:850}});
    await page.goto('http://127.0.0.1:5173/tests/fixtures/worktree-settings.html');
    await page.evaluate(() => { const s=JSON.parse(localStorage.getItem('tako_settings_v1')); s.language='vi'; s.fontSize=22; localStorage.setItem('tako_settings_v1',JSON.stringify(s)); });
    await page.getByRole('button',{name:'Full settings'}).click();
    await page.locator('[data-settings-nav-group="workspace"] button').filter({hasText:'Terminal'}).click();
    await page.getByRole('button',{name:/Reset defaults|Đặt lại mặc định/}).click();
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('tako_settings_v1')));
    assert.equal(stored.language, 'vi', 'resetting Terminal must preserve language');
    assert.notEqual(stored.fontSize, 22, 'terminal font size should be reset');
    await page.goto('http://127.0.0.1:5173/tests/fixtures/worktree-settings.html?embedded');
    await page.getByRole('button',{name:'Full settings'}).click();
    const rail = page.locator('[data-fixture-rail]');
    const sidebar = page.locator('[data-fixture-rail] + div aside');
    const railBox = await rail.boundingBox();
    const sidebarBox = await sidebar.boundingBox();
    assert.equal(railBox.width,40);
    assert.equal(sidebarBox.x,railBox.x + railBox.width,'settings sidebar starts after the app rail');
    assert.equal(sidebarBox.width,256,'settings sidebar matches Orca width');
    assert.equal(await sidebar.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(42, 42, 42)');
    const navItem = sidebar.locator('[data-settings-nav-group="top"] button');
    const navStyle = await navItem.evaluate(el => {const s=getComputedStyle(el), r=el.getBoundingClientRect();return {height:r.height,fontSize:s.fontSize,lineHeight:s.lineHeight,color:s.color,background:s.backgroundColor,fontFamily:s.fontFamily};});
    assert.equal(navStyle.height,32);
    assert.equal(navStyle.fontSize,'13px');
    assert.equal(navStyle.lineHeight,'20px');
    assert.equal(navStyle.background,'rgb(53, 53, 53)');
    assert.match(navStyle.fontFamily,/Geist/);
    const searchBox = sidebar.getByRole('combobox',{name:'Search settings'});
    const searchBounds = await searchBox.locator('..').boundingBox();
    const backBounds = await sidebar.getByRole('button',{name:'Back to app'}).boundingBox();
    assert.equal(searchBounds.height,32);
    assert.equal(searchBounds.x-sidebarBox.x,12);
    assert.equal(searchBounds.y-sidebarBox.y,52);
    assert.equal(backBounds.height,32);
    assert.equal(backBounds.x-sidebarBox.x,12);
    assert.equal(await sidebar.getByRole('button',{name:'Back to app'}).evaluate(el=>getComputedStyle(el).fontSize),'14px');
    const settingsCard = page.locator('[data-settings-card]');
    const cardBounds = await settingsCard.boundingBox();
    assert.equal(cardBounds.x, sidebarBox.x + sidebarBox.width);
    assert.equal(await settingsCard.evaluate(el=>getComputedStyle(el).borderTopLeftRadius),'8px');
    assert.equal(await settingsCard.evaluate(el=>getComputedStyle(el).borderTopWidth),'1px');
    assert.equal(await settingsCard.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(10, 10, 10)');
    assert.equal(await sidebar.locator('[data-settings-nav-group="agents"] button').nth(1).locator('svg').getAttribute('class').then(value=>value.includes('lucide-user-cog')),true);
    const projectRow = sidebar.locator('[data-settings-nav-group="projects"] [data-settings-project="demo"]');
    await page.evaluate(() => {
      localStorage.setItem('tako_project_ui_meta_v1', JSON.stringify({demo:{customIcon:'🦊'}}));
      window.dispatchEvent(new Event('tako:project-meta-updated'));
    });
    await projectRow.getByText('🦊').waitFor();
    await projectRow.click();
    assert.equal(await projectRow.getAttribute('aria-current'),'page');
    await page.getByRole('button',{name:'Projects',exact:true}).click();
    assert.equal(await sidebar.count(),0,'the rail remains interactive while settings is open');
    console.log('Settings search works on desktop and mobile; terminal reset preserves unrelated settings.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
