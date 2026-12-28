import assert from 'node:assert/strict';

// Verify the actual foreground/background pair of opaque controls in Chromium.
// An exact RGB text assertion would allow white-on-yellow to pass.
export async function assertContrast(locator, minimum = 4.5) {
  const [text, fill] = await locator.evaluate(element => {
    const style = getComputedStyle(element);
    return [style.color, style.backgroundColor];
  });
  function luminance(rgb) {
    const channels = rgb.match(/[\d.]+/g).map(Number);
    assert.equal(channels.length,3,'Expected opaque sRGB color, received ' + rgb);
    const [r,g,b] = channels.map(value => {
      const v = value / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const [a,b] = [text,fill].map(luminance).sort((x,y) => y-x);
  const ratio = (a + 0.05) / (b + 0.05);
  assert.ok(ratio >= minimum, locator + ' ' + text + ' on ' + fill + ' = ' + ratio);
}

async function snapshot(page) {
  return page.evaluate(async () => {
    const { openDb, allOps, getMeta } = await import('/db.mjs');
    const { materialize } = await import('/core.mjs');
    const db = await openDb();
    try {
      const operations = await allOps(db);
      const { notes } = await materialize(operations,await getMeta(db,'deviceKey'));
      const [note] = notes.values();
      return { count:operations.length, background:note.background, updatedAt:note.updatedAt };
    } finally { db.close(); }
  });
}

async function checkSurfaces(page) {
  const errors = await page.evaluate(() => {
    const errors = [];
    if (document.documentElement.scrollWidth > innerWidth) errors.push('viewport overflow');
    const shelves = '.main, .topbar, .content, .memo-composer, .settings-content, .settings-group, .editor-top, #editor-toolbar, #background-strip';
    for (const node of document.querySelectorAll(shelves)) {
      if (node.clientWidth && node.scrollWidth > node.clientWidth + 1) errors.push(node.id || node.className);
    }
    const targets = '.topbar button, #tabbar button, #fab, #new-note, #editor-toolbar button, .editor-top button, .background-strip button, .settings-panel button, .brief-link';
    for (const node of document.querySelectorAll(targets)) {
      const b = node.getBoundingClientRect();
      if (!b.width) continue;
      if (b.width < 24 || b.height < 24 || b.x < -1 || b.right > innerWidth + 1) errors.push(node.id || node.className);
    }
    for (const icon of document.querySelectorAll('svg.glyph')) {
      const path = icon.querySelector('path');
      if (!path?.getAttribute('d')?.startsWith('M') && !path?.getAttribute('d')?.startsWith('m')) errors.push('missing icon: ' + icon.parentElement.outerHTML.slice(0,150));
    }
    const date = document.querySelector('#breadcrumbs').getBoundingClientRect();
    const search = document.querySelector('.search').getBoundingClientRect();
    if (date.width && search.width && search.left - date.right < 4) errors.push('date/search overlap');
    const fab = document.querySelector('#fab').getBoundingClientRect();
    const lastTab = document.querySelector('#tabbar [data-tab=todos]').getBoundingClientRect();
    if (fab.width && lastTab.right > fab.left) errors.push('tab under add button');
    return errors;
  });
  assert.deepEqual(errors, [], 'controls at ' + page.viewportSize().width + 'px: ' + errors.join(', '));
}

export async function testAppearance(page) {
  await page.locator('.first-note-art').waitFor();
  assert.equal(await page.locator('#category-strip').isVisible(),false);
  const background = { color:'paper', extension:{ nested:[1,'keep'] }, plan:{ day:'2026-11-03' } };
  await page.evaluate(async background => {
    const { openDb, getMeta, putOps } = await import('/db.mjs');
    const { prepareChanges } = await import('/changes.mjs');
    const db = await openDb();
    try {
      const fields = {kind:'note', title:'读书会', body:'- [ ] 讨论\n- [x] 准备', updatedAt:Date.now(), background, folder:'一张很长的分类标签'.repeat(6)};
      const batch = await prepareChanges(new Map(), [{id:crypto.randomUUID(),fields}], await getMeta(db,'deviceKey'),crypto.randomUUID(),0);
      await putOps(db,batch.ops);
    } finally { db.close(); }
  },background);
  await page.reload();
  await page.locator('.note-card').waitFor();
  const before = await snapshot(page);
  for (const scheme of ['light','dark']) {
    await page.emulateMedia({ colorScheme:scheme });
    await page.locator('html[data-theme=' + scheme + ']').waitFor();
    for (const width of [320,390,600,624,800,801,1280]) {
      await page.setViewportSize({width,height:760});
      await checkSurfaces(page);
      await assertContrast(page.locator(width <= 800 ? '#fab' : '#new-note'));
    }
    await page.setViewportSize({width:320,height:710});
    await page.click('#mobile-settings');
    await checkSurfaces(page);
    await page.click('#theme-select');
    assert.equal(await page.locator('#preference-options .preference-check svg').count(),1);
    await page.click('#preference-close');
    await page.click('#glass-toggle');
    await checkSurfaces(page);
    await page.click('#settings-back');
    await checkSurfaces(page);
    await page.click('.note-card');
    await page.click('#background-button');
    await checkSurfaces(page);
    const selected = page.locator('#background-strip [aria-pressed=true]');
    assert.equal(await selected.getAttribute('data-background'),'paper');
    await selected.click();
    assert.equal(await page.locator('#background-button').getAttribute('aria-expanded'),'false');
    await page.click('#more');
    await page.click('#background-button');
    assert.equal(await page.locator('#more-menu').isVisible(),false);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#background-strip').isVisible(),false);
    assert.equal(await page.evaluate(() => document.activeElement.id),'background-button');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.background),'paper');
    await page.click('#note-body');
    assert.equal(await page.locator('#background-strip').isVisible(),false);
    await page.click('#back');
    if (scheme === 'light') {
      await page.click('#mobile-settings');
      await page.click('#language-select');
      await page.locator('#preference-options button').last().click();
      await checkSurfaces(page);
      await page.click('#settings-back');
    }
  }
  assert.deepEqual(await snapshot(page),before,'Only viewing or choosing the same paper never updates the note');
  await page.click('.note-card');
  await page.click('#background-button');
  await page.click('#background-strip [data-background=sky]');
  await page.locator('#editor[data-background=sky]').waitFor();
  await page.click('#back');
  await page.reload();
  await page.locator('.note-card[data-background=sky]').waitFor();
  assert.deepEqual((await snapshot(page)).background,{...background,color:'sky'});
}

export async function testNativeLayout(page) {
  // Simulate a cutout, a three-button navigation bar and a shortened IME viewport.
  const setHeight = height => page.evaluate(h => window.surgeSetVisibleHeight(h,47,48,0,0), height);
  await page.setViewportSize({width:320,height:820});
  await setHeight(820);
  const fab = await page.locator('#fab').boundingBox();
  const top = await page.locator('#search').boundingBox();
  assert.ok(top.y >= 47 && fab.y + fab.height <= 820 - 48, 'Respect the actual status and navigation bar heights');
  await page.click('#fab');
  await page.fill('#note-title','一次很长的讨论记录'.repeat(10));
  await page.fill('#note-body','记录还没有敲定的日期\n确认议程');
  await setHeight(365);
  const rect = await page.locator('#note-body').boundingBox();
  const tool = await page.locator('#editor-toolbar').boundingBox();
  assert.ok(rect.height >= 92, 'Two lines must remain visible above the keyboard with a long title');
  assert.ok(tool.y + tool.height <= 365 && tool.height >= 42);
  await page.click('#background-button');
  assert.equal(await page.evaluate(() => window.surgeHandleBack()),true);
  assert.ok(!await page.locator('#background-strip').isVisible() && await page.locator('#editor').isVisible());
  await page.click('#more');
  await page.evaluate(() => window.surgeHandleBack());
  assert.ok(!await page.locator('#more-menu').isVisible() && await page.locator('#editor').isVisible());
  await page.setViewportSize({width:915,height:412});
  await page.evaluate(() => window.surgeSetVisibleHeight(150,24,24,49,0));
  const area = await page.locator('#note-body').boundingBox();
  const toolbar = await page.locator('#editor-toolbar').boundingBox();
  assert.ok(area.height >= 72 && area.width >= 465 && area.y + area.height <= 151);
  assert.ok(toolbar.y >= 24 && toolbar.y + toolbar.height <= area.y);
  await page.click('#note-to-task');
  await page.waitForFunction(() => {
    const step = document.querySelector('.todo-edit-row input[type=text]').getBoundingClientRect();
    const save = document.querySelector('#todo-done').getBoundingClientRect();
    const view = document.querySelector('.todo-scroll').getBoundingClientRect();
    const source = document.querySelector('#todo-source').getBoundingClientRect();
    const change = document.querySelector('#todo-source .change-source').getBoundingClientRect();
    return source.top >= view.top && source.bottom <= step.top && change.right <= view.right &&
      change.height >= 24 && step.bottom <= view.bottom && save.top >= 24 && save.bottom <= 150;
  });
  await page.click('#todo-close');
  await page.locator('#todo-dialog').waitFor({state:'hidden'});
  await page.setViewportSize({width:320,height:820});
  await setHeight(820);
  await page.click('#back');
  await page.click('#mobile-settings');
  assert.ok(await page.locator('main').evaluate(node => node.inert));
  await page.click('#sync-details summary');
  await page.focus('#sync-passphrase');
  await setHeight(365);
  await page.waitForFunction(() => {
    const input = document.querySelector('#sync-passphrase').getBoundingClientRect();
    const action = document.querySelector('#enable-sync').getBoundingClientRect();
    return input.top > 47 && action.bottom <= 365;
  });
  await setHeight(820);
  await page.keyboard.press('Escape');
  await page.locator('#settings-panel').waitFor({state:'hidden'});
  assert.equal(await page.locator('main').evaluate(node => node.inert),false);
  await page.click('#mobile-settings');
  await page.click('#language-select');
  await page.locator('#preference-options button').last().click();
  await page.click('#settings-back');
  await page.click('#tabbar [data-tab=todos]');
  await page.click('#fab');
  await page.fill('.todo-edit-row input[type=text]', 'Prepare');
  await page.click('#todo-done');
  await page.click('[data-filter=today]');
  const week = page.locator('[data-filter=week]');
  const cell = await week.boundingBox();
  assert.ok(cell.width >= 30 && cell.x + cell.width <= 320, 'Week reachable without horizontal scroll in English');
  const month = await page.locator('[data-filter=month]').boundingBox();
  assert.ok(month.width >= 30 && month.x + month.width <= 320, 'Month reachable without horizontal scroll in English');
  await week.click();
  assert.equal(await page.locator('.week-day[aria-pressed=true]').count(),1);
  await checkSurfaces(page);
}

export async function testMapTools(page) {
  await page.setViewportSize({width:320,height:715});
  await page.click('#fab');
  await page.click('[data-insert=drawing]');
  await page.emulateMedia({colorScheme:'dark'});
  await page.locator('html[data-theme=dark]').waitFor();
  await assertContrast(page.locator('#drawing-save'));
  assert.ok(await page.locator('.drawing-tools').evaluate(row => row.scrollWidth <= row.clientWidth));
  await page.click('#drawing-cancel');
  await page.click('#create-mindmap-inline');
  await page.click('#mindmap-edit-node');
  const input = page.locator('.mindmap-map-input');
  const nodes = page.locator('#mindmap-map-nodes .mindmap-map-node');
  const inView = () => page.waitForFunction(() => {
    const frame = document.querySelector('#mindmap-map-view').getBoundingClientRect();
    const target = document.querySelector('.mindmap-map-node.active')?.getBoundingClientRect();
    return target && target.left >= frame.left && target.right <= frame.right && target.top >= frame.top && target.bottom <= frame.bottom;
  });
  await input.fill('旅行');
  await input.press('Enter');
  for (const label of ['海边','行程','路线','车次']) {
    await page.click('#mindmap-map-child');
    await input.fill(label);
    await inView();
    await input.press('Enter');
    await inView();
  }
  assert.equal(await nodes.count(),5);
  assert.ok(await page.locator('#mindmap-map-child').isDisabled());
  await page.click('#mindmap-map-sibling');
  await input.fill('第二天的长标题'.repeat(20));
  await inView();
  await input.press('Enter');
  await inView();
  await page.click('#mindmap-view-toggle');
  assert.equal(await page.locator('#mindmap-items input').last().inputValue(),'第二天的长标题'.repeat(20));
  await page.click('#mindmap-view-toggle');
  await inView();
  await page.click('#mindmap-center');
  await inView();
  assert.ok(await page.locator('#mindmap-delete-node').isDisabled());
  await nodes.first().dblclick();
  await input.fill('暂不修改');
  await input.press('Escape');
  assert.equal(await nodes.first().textContent(),'旅行');
  await page.setViewportSize({width:960,height:630});
  await inView();
  await page.click('#mindmap-save');
  await page.locator('#mindmap-dialog').waitFor({state:'hidden'});
  await page.locator('.note-card',{hasText:'旅行'}).waitFor();
  await page.reload();
  await page.locator('.note-card').first().click();
  await inView();
  assert.equal(await nodes.count(),6);
  assert.equal(await nodes.last().textContent(),'第二天的长标题'.repeat(20));
  await page.click('#mindmap-cancel');
}
