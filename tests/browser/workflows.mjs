import assert from 'node:assert/strict';

async function snapshot(page) {
  return page.evaluate(async () => {
    const { openDb, allOps, getMeta } = await import('/db.mjs');
    const { materialize } = await import('/core.mjs');
    const db = await openDb();
    const ops = await allOps(db);
    const { notes } = await materialize(ops, await getMeta(db, 'deviceKey'));
    const memoDraft = await getMeta(db, 'memoDraft');
    db.close();
    return { ops: ops.length, notes: [...notes.values()], memoDraft };
  });
}
async function reload(page) {
  await page.reload();
  await page.locator('#app').waitFor();
}
async function assertWidth(page) {
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  assert.equal(width[0], width[1], 'Page must fit the viewport');
}
export async function testCards(page) {
  const rows = [
    ['', '# 读书会提纲\n\n先聊昨天读到的章节。'],
    ['', '今天'],
    ['', '场地安排\n\n| 项目 | 内容 |\n| --- | --- |\n| 门牌 | 三楼\\|露台 |'],
    ['明确的标题', '保留正文第一行\n还有后续'],
    ['', 'A | B\n--- 不是表格'],
    ['', 'https://example.com/' + 'a'.repeat(200)],
    ['旅行纪要', '## 湖东的清晨\n\n看日出'],
    ['', '![云.png](surge-blob:' + crypto.randomUUID() + ')\n\n![海.png](surge-blob:' + crypto.randomUUID() + ')'],
  ];
  await page.evaluate(async rows => {
    const { openDb, getMeta, putOps } = await import('/db.mjs');
    const { prepareChanges } = await import('/changes.mjs');
    const db = await openDb();
    try {
      const changes = rows.map(([title,body], i) => ({
        id:crypto.randomUUID(), fields:{ kind:'note', title, body, updatedAt:Date.now() - 86400000 * i }
      }));
      const batch = await prepareChanges(new Map(), changes, await getMeta(db,'deviceKey'), crypto.randomUUID(),0);
      await putOps(db,batch.ops);
    } finally { db.close(); }
  }, rows);
  await reload(page);
  const before = await snapshot(page);
  const cards = page.locator('#notes .note-card');
  assert.deepEqual(await cards.locator('h3').allTextContents(),
    ['读书会提纲','今天','场地安排','明确的标题','A | B',rows[5][1],'旅行纪要','图片笔记']);
  assert.equal(await cards.nth(0).locator('p').textContent(), '先聊昨天读到的章节。');
  assert.ok(!await cards.nth(1).locator('p').isVisible());
  assert.equal(await cards.nth(2).locator('p').textContent(),'项目 · 内容\n门牌 · 三楼|露台');
  assert.equal(await cards.nth(3).locator('p').textContent(), rows[3][1]);
  assert.equal(await cards.nth(4).locator('p').textContent(), '--- 不是表格');
  assert.equal(await cards.nth(6).locator('p').textContent(),'湖东的清晨\n看日出');
  assert.equal(await cards.nth(7).locator('p').textContent(),'2 张图片');
  assert.ok(await cards.nth(7).locator('.card-photo svg').isVisible());
  await page.setViewportSize({width:320, height:700});
  await assertWidth(page);
  await page.click('#layout-toggle');
  await assertWidth(page);
  await cards.nth(2).click();
  assert.equal(await page.inputValue('#note-title'), '');
  assert.equal(await page.textContent('#note-body td:last-child'), '三楼|露台');
  await page.click('#back');
  await page.waitForSelector('#editor',{state:'hidden'});
  await reload(page);
  assert.deepEqual(await snapshot(page), before, 'Rendering a card or opening and closing it must not edit the record');
}

export async function testWorkflows(page) {
  const input = page.locator('#memo-input');
  const idea = '读书会计划\n- 选三本书\n- 确认开放时间';
  await page.keyboard.press('q');
  assert.ok(await input.evaluate(node => document.activeElement === node));
  await input.fill(idea);
  await page.getByText('草稿已保存在本机', { exact: true }).waitFor();
  assert.ok(!(await snapshot(page)).memoDraft.includes('读书会'));
  await reload(page);
  assert.equal(await input.inputValue(), idea);
  await input.press('Control+Enter');
  await page.waitForFunction(() => !document.querySelector('#memo-input').value);
  assert.equal((await snapshot(page)).memoDraft, undefined);
  await page.fill('#search', '无匹配内容');
  await page.getByText('没有匹配的结果').waitFor();
  await page.click('.sidebar [data-tab="memos"]');
  assert.equal(await page.inputValue('#search'), '');
  await page.click('[data-filter="inbox"]');
  await page.click('.file-memo');
  await page.getByText('收件箱已清空').waitFor();
  await page.click('#toast button');
  await page.locator('.memo-card').waitFor();
  await page.click('.make-task');
  assert.equal(await page.inputValue('#todo-title'), '读书会计划');
  assert.equal(await page.locator('#todo-edit-items > div').count(), 2);
  await page.click('#todo-close');
  assert.equal((await snapshot(page)).notes.length, 1);
  await page.click('.make-task');
  await page.click('#day-options button:nth-child(2)');
  await page.click('#todo-done');
  await page.waitForSelector('#todo-dialog', { state: 'hidden' });
  await page.click('[data-filter="filed"]');
  await page.locator('.related-task').waitFor();
  assert.equal(await page.textContent('.memo-card-body'), idea);
  await page.click('.sidebar [data-tab="todos"]');
  await page.locator('.group-today .todo-card').waitFor();
  await page.click('.task-source');
  assert.equal(await page.inputValue('#memo-edit-text'), idea);
  await page.click('#memo-edit-cancel');
  const before = await snapshot(page);
  await page.click('.todo-card-title');
  await page.click('#todo-done');
  assert.equal((await snapshot(page)).ops, before.ops, 'Opening and saving without changes should be a no-op');
  await page.click('.task-date');
  await page.click('#schedule-options button:nth-child(3)');
  await page.click('#schedule-save');
  await page.waitForSelector('#schedule-dialog', { state:'hidden' });
  assert.equal(await page.locator('.group-today').count(), 0);
  await page.click('[data-filter=all]');
  await page.locator('.group-upcoming').waitFor();
  const planned = (await snapshot(page)).notes.find(item => item.kind === 'todo');
  assert.equal(planned.reminderAt, 0);
  await page.click('[data-filter="week"]');
  const target = page.locator('.week-day[data-day="' + planned.background.plan.day + '"]');
  if (!await target.count()) await page.click('.calendar-next');
  await target.click();
  await page.locator('.group-day').waitFor();
  await page.click('#new-note');
  assert.equal(await page.inputValue('#todo-day'), planned.background.plan.day);
  await page.click('#todo-close');
  await page.click('[data-filter=all]');
  await page.locator('.todo-card-items input').first().check();
  await page.getByText('1/2', { exact:true }).waitFor();
  await page.locator('.todo-card-head input').check();
  await page.locator('.group-done').waitFor();
  const done = (await snapshot(page)).notes.find(item => item.kind === 'todo');
  assert.ok(done.background.plan.completedAt > 0);
  assert.equal(done.background.plan.sourceId, planned.background.plan.sourceId);
  await page.click('#toast button');
  await page.locator('.group-upcoming').waitFor();
  await page.click('.todo-card-title');
  await page.click('#todo-archive');
  await page.waitForSelector('#todo-dialog', { state: 'hidden' });
  await page.click('[data-view=archived]');
  await page.click('.note-card');
  await page.click('#todo-archive');
  await page.waitForSelector('#todo-dialog', { state: 'hidden' });
  await page.click('.sidebar [data-tab="todos"]');
  await page.click('[data-filter=all]');
  await page.locator('.group-upcoming').waitFor();
  await page.click('.sidebar [data-tab="memos"]');
  page.once('dialog', dialog => dialog.accept());
  await page.click('.memo-delete');
  await page.waitForSelector('.memo-card', {state: 'hidden'});
  await page.click('.sidebar [data-tab="todos"]');
  await page.click('[data-filter=all]');
  assert.ok(await page.locator('.task-source').isDisabled());
  await page.click('[data-view=trash]');
  await page.click('.note-card');
  await page.click('#memo-restore');
  await page.waitForSelector('#memo-dialog', { state: 'hidden' });
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, {once:true}));
  });
  await page.context().setOffline(true);
  await reload(page);
  await page.click('.sidebar [data-tab=todos]');
  await page.click('[data-filter=all]');
  assert.ok(await page.locator('.task-source').isEnabled());
  await page.click('.todo-expand');
  assert.ok(await page.locator('.todo-card-items input').first().isChecked());
  await page.click('.sidebar [data-tab=memos]');
  await page.click('[data-filter=filed]');
  assert.equal(await page.textContent('.memo-card-body'), idea);
  await page.context().setOffline(false);
}

export async function testEditor(page) {
  await page.click('#new-note');
  await page.click('#note-folder');
  await page.click('#note-folder-create');
  await page.fill('#folder-name', '今天');
  await page.click('#folder-save');
  await page.getByText('今天', { exact: true }).filter({ visible:true }).first().waitFor();
  await page.click('#background-button');
  await page.click('#background-strip [data-background=warm]');
  await page.fill('#note-title', '第一稿');
  await page.fill('#note-body', '记下原始信息');
  await page.waitForSelector('#note-to-task');
  await page.fill('#note-title', '删除');
  await page.waitForFunction(() => document.querySelector('.note-card h3')?.textContent === '删除');
  await page.click('#note-to-task');
  assert.equal(await page.inputValue('.todo-edit-row input[type=text]'), '删除');
  await page.fill('.todo-edit-row input[type=text]', '查找资料');
  await page.click('#todo-done');
  await page.locator('#note-links .related-task').waitFor();
  await page.click('#back');
  await reload(page);
  const note = (await snapshot(page)).notes.find(note => note.title === '删除');
  assert.equal(note.folder, '今天');
  assert.equal(note.background, 'warm');
  assert.equal(note.body, '记下原始信息');
  await page.click('#settings');
  await page.click('#language-select');
  await page.locator('#preference-options button').last().click();
  await page.click('#settings-back');
  assert.equal(await page.locator('.folder-item span').textContent(), '今天');
  assert.equal(await page.textContent('.note-card h3'), '删除');
  assert.equal(await page.inputValue('#memo-input'), '');
  await page.click('#layout-toggle');
  await page.click('.note-card');
  await page.click('#more');
  await page.click('#history-note');
  await page.locator('#history-list h3', {hasText:'第一稿'}).first().waitFor();
  await page.click('#history-close');
  await page.click('#back');
  await page.click('.sidebar [data-tab=todos]');
  await page.click('.task-source');
  assert.equal(await page.inputValue('#note-title'), '删除');
  await page.click('#note-links .related-task');
  assert.equal(await page.inputValue('.todo-edit-row input[type=text]'), '查找资料');
  await page.click('#todo-close');
  await page.click('#back');
  await page.click('[data-filter=week]');
  for (const width of [320, 390, 768, 801, 1280]) {
    await page.setViewportSize({width,height:740});
    await assertWidth(page);
  }
}

export async function testKeyboard(page) {
  for (const width of [320,390,430]) {
    await page.setViewportSize({width,height:820});
    await assertWidth(page);
    await page.click('#tabbar [data-tab=todos]');
    assert.ok(!await page.isVisible('#new-note'), 'Mobile uses one floating create action');
    await page.click('#fab');
    await page.evaluate(() => window.surgeSetVisibleHeight(365));
    await page.fill('.todo-edit-row input[type=text]', '每日回顾');
    const rect = await page.locator('#todo-done').boundingBox();
    assert.ok(rect.y >= 0 && rect.y + rect.height <= 365, 'Save must fit above the keyboard');
    assert.equal(await page.locator('.todo-scroll').evaluate(node => node.scrollWidth <= node.clientWidth), true);
    assert.equal(await page.locator('html.ime-visible').count(), 1);
    await page.evaluate(() => window.surgeSetVisibleHeight(window.innerHeight - 0.7143));
    assert.equal(await page.locator('html.ime-visible').count(), 0, 'Android density rounding must not leave the keyboard UI active');
    await page.evaluate(() => window.surgeSetVisibleHeight(820));
    if (width !== 430) {
      page.once('dialog', dialog => dialog.accept());
      await page.evaluate(() => window.surgeHandleBack());
      await page.waitForSelector('#todo-dialog', { state:'hidden' });
    }
  }
  await page.click('#day-options button:nth-child(3)');
  await page.click('#todo-reminder-button');
  await page.selectOption('#reminder-repeat', 'weekly');
  await page.click('#reminder-confirm');
  await page.click('#todo-done');
  await page.waitForFunction(() => window.mockNotifications.length === 52);
  assert.ok(await page.evaluate(() => window.mockNotifications.every(n => {
    const pad = v => String(v).padStart(2, '0');
    const time = pad(n.schedule.at.getHours()) + ':' + pad(n.schedule.at.getMinutes());
    return n.title === '每日回顾' && n.body === '待办提醒 · ' + time && n.smallIcon === 'ic_surge_task';
  })), 'System reminders use the scheduled time instead of repeating the title');
  await page.click('.todo-card-title');
  await page.click('#todo-add-item');
  await page.locator('.todo-edit-row input[type=text]').nth(1).fill('这条步骤不应出现在通知中');
  await page.locator('.todo-edit-row input[type=checkbox]').first().check();
  await page.click('#todo-done');
  await page.waitForFunction(() => window.mockNotifications.length === 52 &&
    window.mockNotifications.every(n => n.body.startsWith('待办清单提醒 · 已完成 1/2 · ')));
  assert.ok(await page.evaluate(() => window.mockNotifications.every(n =>
    !n.body.includes('这条步骤') && !n.title.includes('这条步骤'))));
  await page.click('.todo-card-head input');
  await page.waitForFunction(() => window.mockNotifications.length === 0);
  await page.click('[data-filter=done]');
  await page.locator('.todo-card.completed').waitFor();
  await page.emulateMedia({ colorScheme:'dark' });
  await page.waitForSelector('html[data-theme=dark]');
  await page.click('#tabbar [data-tab=memos]');
  await page.fill('#memo-input', '今天');
  await page.click('#memo-submit');
  await page.locator('.memo-card').waitFor();
  await assertWidth(page);
  assert.equal(await page.textContent('.memo-card-body'), '今天');
  assert.equal(await page.locator('#open-ai,#share-review').count(), 0);
  await page.click('#mobile-settings');
  assert.equal(await page.isVisible('#undo-import'),false);
  await page.evaluate(() => window.surgeHandleBack());
  assert.equal(await page.isVisible('#settings-panel'), false);
}

export async function testDraftFailure(page) {
  await page.fill('#memo-input', '保留这条未完成的想法');
  await page.getByText('草稿已保存在本机').waitFor();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    let count = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'ops' && ++count === 2) {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Simulated quota failure', 'QuotaExceededError');
      }
      return put.apply(this, args);
    };
  });
  await page.click('#memo-submit');
  await page.locator('#draft-status', { hasText:'保存失败' }).waitFor();
  assert.equal((await snapshot(page)).ops, 0, 'A partial memo must not reach storage');
  assert.equal(await page.inputValue('#memo-input'), '保留这条未完成的想法');
  await reload(page);
  assert.equal(await page.inputValue('#memo-input'), '保留这条未完成的想法');
  await page.evaluate(() => { document.querySelector('#memo-submit').click(); document.querySelector('#memo-submit').click(); });
  await page.waitForFunction(() => !document.querySelector('#memo-input').value);
  assert.equal((await snapshot(page)).notes.length, 1);
}

// Keep the first non-empty edit, its selected folder and paper together even
// if the storage transaction fails immediately before the user taps Back.
export async function testEditorFailure(page) {
  await page.click('#new-note');
  await page.click('#background-button');
  await page.click('#background-strip [data-background=rose]');
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'ops') {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Test', 'QuotaExceededError');
      }
      return put.apply(this, args);
    };
    const title = document.querySelector('#note-title');
    title.value = '未保存的草稿标题';
    title.dispatchEvent(new InputEvent('input', { bubbles: true }));
    document.querySelector('#back').click();
  });
  await page.locator('#retry-save').waitFor();
  assert.equal(await page.inputValue('#note-title'), '未保存的草稿标题');
  assert.equal((await snapshot(page)).ops, 0);
  await page.click('#retry-save');
  await page.waitForSelector('#retry-save', { state:'hidden' });
  await page.click('#back');
  const saved = await snapshot(page);
  assert.equal(saved.notes.length, 1);
  assert.equal(saved.notes[0].title, '未保存的草稿标题');
  assert.equal(saved.notes[0].background, 'rose');
  assert.ok(saved.notes[0].stamps.kind);
}

export async function testFocus(page) {
  await page.fill('#memo-input', '第一条想法');
  await page.click('#memo-submit');
  await page.click('#brief .brief-link');
  await page.click('.make-task');
  await page.click('#day-options button:nth-child(2)');
  await page.click('#todo-done');
  await page.locator('#todo-dialog').waitFor({state:'hidden'});
  await page.click('[data-view="all"]');
  await page.click('#brief .brief-link');
  assert.equal(await page.getAttribute('[data-filter=today]', 'aria-pressed'), 'true');
  const before = await snapshot(page);
  await page.click('.todo-card-title');
  await page.click('#start-focus');
  await page.locator('#focus-bar').waitFor();
  await page.click('#focus-toggle');
  assert.equal(await page.textContent('#focus-status'), '已暂停');
  assert.ok(!(await page.evaluate(() => JSON.stringify(sessionStorage))).includes('第一条想法'));
  const time = await page.textContent('#focus-time');
  await reload(page);
  assert.equal(await page.textContent('#focus-time'), time);
  assert.equal(await page.textContent('#focus-status'), '已暂停');
  await page.click('#focus-toggle');
  await page.click('#new-note');
  await page.locator('#focus-mini').waitFor();
  await page.click('#back');
  await page.evaluate(() => {
    const now = Date.now();
    Date.now = () => now + 26 * 60 * 1000;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(await page.textContent('#focus-time'), '00:00');
  assert.equal((await snapshot(page)).ops, before.ops);
  await page.click('#focus-toggle');
  await page.click('.sidebar [data-tab=todos]');
  await page.click('.todo-card-head input');
  await page.waitForSelector('#focus-bar', {state:'hidden'});
}

export async function testLegacy(page) {
  // Use the public v1 encryption and operation format with no workflow metadata.
  const seeded = await page.evaluate(async () => {
    const { openDb, putOps, getMeta, putBlobs } = await import('/db.mjs');
    const { makeOp, encryptValue } = await import('/core.mjs');
    const db = await openDb();
    const key = await getMeta(db,'deviceKey');
    const actor = crypto.randomUUID(), blob = crypto.randomUUID();
    const specs = [
      {title:'旧清单',body:'- [ ] 旧清单'},
      {kind:'note',title:'内部清单',body:'- [ ] 内部清单',background:'sky'},
      {kind:'todo',title:'旧版提醒',body:'- [ ] 旧版提醒',reminderAt:new Date(2024,4,23,10,30).getTime()},
      {kind:'memo',body:'以前的随笔',pinned:true},
      {kind:'mindmap',title:'思维笔记',body:'- 思维笔记\n  - 路线'},
      {kind:'note',title:'文档',body:'[测试](surge-blob:' + blob + ')',folder:'研究'},
      {kind:'note',title:'之前删除的内容',deleted:true},
      {kind:'todo',title:'之前归档的待办',body:'- [x] 之前归档的待办',archived:true},
      {kind:'memo',body:'之前归档的随笔',archived:true}
    ];
    const ops = [];
    for (const data of specs) {
      const id = crypto.randomUUID();
      for (const [field,value] of Object.entries({...data,updatedAt:10000})) {
        ops.push(await makeOp(key,actor,ops.length+1,id,field,value));
      }
    }
    await putOps(db,ops);
    await putBlobs(db,[{id:blob,ciphertext:await encryptValue(key, {kind:'file',name:'测试',type:'text/plain',data:'YWJj'})}]);
    db.close();
    return { ops, blob };
  });
  await reload(page);
  assert.equal(await page.locator('#notes .note-card').count(),3);
  await page.locator('#notes .note-card').filter({hasText:'文档'}).click();
  await page.locator('.rich-attachment a').waitFor();
  await page.click('#back');
  await page.click('.sidebar [data-tab=memos]');
  await page.locator('.memo-card.pinned').waitFor();
  await page.click('.make-task');
  await page.click('#day-options button:nth-child(3)');
  await page.click('#todo-done');
  await page.locator('.related-task').waitFor();
  await page.click('.sidebar [data-tab=todos]');
  assert.equal(await page.locator('.group-overdue .todo-card').count(),1);
  await page.click('[data-filter=all]');
  assert.equal(await page.locator('.todo-card').count(),3);
  await page.getByText('旧版提醒',{exact:true}).waitFor();
  await page.locator('.group-overdue').waitFor();
  await page.click('[data-view=archived]');
  assert.equal(await page.locator('.note-card').count(),2);
  await page.locator('.note-card').filter({hasText:'之前归档的随笔'}).click();
  await page.click('#memo-unarchive');
  await page.waitForSelector('#memo-dialog',{state:'hidden'});
  await page.click('[data-view=trash]');
  assert.equal(await page.locator('.note-card').count(),1);
  await reload(page);
  const preserved = await page.evaluate(async ({ops,blob}) => {
    const {openDb,allOps,getBlob} = await import('/db.mjs');
    const db = await openDb();
    const byId = new Map((await allOps(db)).map(op=>[op.id,op]));
    const unchanged = ops.every(op => byId.get(op.id)?.ciphertext === op.ciphertext);
    const savedBlob = await getBlob(db,blob);
    db.close();
    return unchanged && !!savedBlob;
  },seeded);
  assert.ok(preserved,'Legacy ciphertext or attachments disappeared during the upgrade');
}
