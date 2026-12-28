import assert from 'node:assert/strict';
import { dropFiles } from './review.mjs';

async function memo(page, body) {
  await page.fill('#memo-input', body);
  await page.click('#memo-submit');
  await page.waitForFunction(() => !document.querySelector('#memo-input').value);
}
async function hasFocus(page, selector) {
  await page.waitForFunction(selector => document.activeElement === document.querySelector(selector), selector);
}
async function visibleAboveKeyboard(page, selector, height) {
  const box = await page.locator(selector).boundingBox();
  assert.ok(box && box.y >= 0 && box.y + box.height <= height + 1, selector + ' outside viewport ' + JSON.stringify(box));
}
async function logSize(page) {
  return page.evaluate(async () => {
    const {openDb,allOps} = await import('/db.mjs');
    const db = await openDb();
    try { return (await allOps(db)).length; } finally { db.close(); }
  });
}
export async function testShortcuts(page) {
  const base = page.url();
  const shortcuts = await page.evaluate(async () => (await (await fetch('/manifest.webmanifest')).json()).shortcuts);
  assert.deepEqual(shortcuts.map(item => item.url), ['/#capture','/#today','/#inbox']);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller) await new Promise(resolve => navigator.serviceWorker.addEventListener('controllerchange', resolve, {once:true}));
  });
  await page.context().setOffline(true);
  try {
    // Start from a fresh tab for each route. No online navigation is possible.
    for (const { url } of shortcuts) {
      const next = await page.context().newPage();
      try {
        await next.goto(new URL(url, base).href);
        await next.locator('#app').waitFor();
        await next.waitForFunction(() => !location.hash);
        if (url.endsWith('capture')) {
          await hasFocus(next, '#memo-input');
          await memo(next, '离线记录，通勤路上');
        } else if (url.endsWith('today')) {
          await next.locator('[data-filter=today][aria-pressed=true]').waitFor();
          await next.click('#new-note');
          assert.ok(await next.inputValue('#todo-day'));
        } else {
          await next.locator('[data-filter=inbox][aria-pressed=true]').waitFor();
          assert.equal(await next.textContent('.memo-card-body'),'离线记录，通勤路上');
        }
      } finally { await next.close(); }
    }
  } finally { await page.context().setOffline(false); }
}

export async function testSharing(page) {
  const entry = event => page.evaluate(value => window.entryEvents.entry(value), event);
  const share = text => entry({ action:'share', text });
  const hidden = selector => page.waitForSelector(selector, {state:'hidden'});
  await page.setViewportSize({width:320,height:640});
  const original = '还没写完的想法';
  await page.fill('#memo-input',original);
  await page.locator('#draft-status', {hasText:'已保存'}).waitFor();
  await share('第一份\nhttps://example.org/');
  await share('第二份 <em>材料</em>');
  await page.locator('#share-dialog').waitFor();
  assert.equal(await page.inputValue('#share-text'),'第一份\nhttps://example.org/');
  await page.evaluate(() => window.surgeHandleBack());
  await page.waitForFunction(() => document.querySelector('#share-text').value.startsWith('第二份'));
  assert.equal(await page.locator('#share-dialog em').count(),0);
  assert.equal(await logSize(page),0);
  await page.evaluate(() => window.surgeSetVisibleHeight(320));
  await visibleAboveKeyboard(page,'#share-save',320);
  await page.fill('#share-text','第二份材料\n- 整理摘录\n- 约时间');
  page.once('dialog',dialog=>dialog.dismiss());
  await page.click('#share-cancel');
  await page.locator('#share-dialog').waitFor();
  await page.evaluate(() => window.surgeSetVisibleHeight(640));
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(...args) {
      if (this.name === 'ops') {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Quota', 'QuotaExceededError');
      }
      return put.apply(this,args);
    };
  });
  await page.click('#share-plan');
  await page.locator('#share-error',{hasText:'保存失败'}).waitFor();
  assert.equal(await logSize(page),0);
  await page.click('#share-plan');
  await hidden('#share-dialog');
  await page.locator('#todo-dialog').waitFor();
  assert.equal(await page.inputValue('#todo-title'),'第二份材料');
  assert.equal(await page.locator('.todo-edit-row').count(),2);
  await page.click('#day-options button:nth-child(2)');
  await page.click('#todo-done');
  await hidden('#todo-dialog');
  assert.equal(await page.inputValue('#memo-input'),original);
  await page.reload();
  await page.waitForSelector('#app');
  assert.equal(await page.inputValue('#memo-input'),original);
  await entry({action:'today'});
  const id = await page.locator('.todo-card').getAttribute('data-note-id');
  assert.ok(await page.locator('.task-source').isEnabled());
  await page.evaluate(id => window.entryEvents.localNotificationActionPerformed({notification:{extra:{surgeTodoId:id}}}), id);
  await page.locator('#todo-dialog').waitFor();
  assert.equal(await page.inputValue('#todo-title'),'第二份材料');
  await share('会议后续');
  assert.equal(await page.locator('#share-dialog').isVisible(),false,'Do not interrupt the task editor');
  await page.click('#todo-close');
  await page.locator('#share-dialog').waitFor();
  await page.click('#share-save');
  await hidden('#share-dialog');
  await entry({action:'capture'});
  await hasFocus(page,'#memo-input');
  assert.equal(await page.inputValue('#memo-input'),original);
  assert.equal(await page.locator('.memo-card').count(),2);
  const plan = JSON.stringify({version:1,actions:[{type:'todo',title:'根据分享的材料列提纲'}]});
  assert.equal(await page.locator('#open-ai,#share-review,#ai-input').count(),0);
  await page.locator('#memo-input').blur();
  await dropFiles(page,[{ name:'plan.json', value:plan }]);
  assert.equal(await page.isVisible('#ai-dialog'),false,'No file import from a native WebView');
  // A shortcut from another app must never replace the active editor.
  await page.click('#tabbar [data-tab=notes]');
  await page.click('#fab');
  await page.fill('#note-title','正在写的笔记');
  await entry({action:'capture'});
  await page.locator('#share-dialog').waitFor();
  assert.equal(await page.inputValue('#share-text'),'');
  await page.fill('#share-text','临时插入的灵感');
  await page.click('#share-save');
  await hidden('#share-dialog');
  assert.equal(await page.inputValue('#note-title'),'正在写的笔记');
  await entry({action:'today'});
  assert.ok(await page.locator('#editor').isVisible());
  // Even a valid plan is ordinary editable text in the Android share sheet.
  const beforeReview = await logSize(page);
  await share(plan);
  await page.locator('#share-dialog').waitFor();
  assert.equal(await page.inputValue('#share-text'),plan);
  assert.ok(await page.isEditable('#share-text'));
  assert.ok(await page.isVisible('#share-plan'));
  assert.equal(await page.locator('#share-review,#ai-dialog[open]').count(),0);
  await page.evaluate(() => window.surgeHandleBack());
  await hidden('#share-dialog');
  assert.equal(await logSize(page),beforeReview);
  await share(plan);
  const saved = plan.replace('列提纲','做笔记');
  await page.fill('#share-text',saved);
  await page.click('#share-save');
  await hidden('#share-dialog');
  assert.ok(await page.isVisible('#editor'));
  assert.equal(await page.inputValue('#note-title'),'正在写的笔记');
  await page.click('#back');
  await page.locator('[data-filter=today][aria-pressed=true]').waitFor();
  await page.click('[data-filter=unscheduled]');
  assert.equal(await page.locator('.todo-card').count(),0,'Shared JSON should not create a task');
  await entry({action:'capture'});
  assert.equal(await page.inputValue('#memo-input'),original);
  assert.equal(await page.locator('.memo-card-body').count(),4);
  assert.ok((await page.locator('.memo-card-body').allTextContents()).includes(saved));
}
export async function testSearch(page) {
  await memo(page,'问问旧街书店能否预约');
  await page.click('#new-note');
  await page.fill('#note-title','书店指南');
  await page.click('#back');
  await page.locator('.note-card').waitFor();
  await page.keyboard.press('/');
  await hasFocus(page,'#search');
  await page.fill('#search','书店');
  await page.getByText('随笔 1',{exact:true}).click();
  assert.equal(await page.inputValue('#search'),'书店');
  await page.click('.make-task');
  await page.click('#day-options button:nth-child(2)');
  await page.click('#todo-done');
  await page.locator('.related-task').waitFor();
  await page.click('[data-filter=inbox]');
  await page.locator('#other-results').getByText('随笔 1',{exact:true}).click();
  assert.ok(await page.locator('.memo-card').isVisible());
  await page.locator('#other-results').getByText('待办 1',{exact:true}).click();
  await page.locator('.group-today').waitFor();
  await page.click('[data-filter=today]');
  await page.click('.todo-card-head input');
  await page.locator('.group-done h2',{hasText:'今天已完成'}).waitFor();
  await page.locator('#other-results').getByText('全部笔记 1',{exact:true}).click();
  assert.equal(await page.inputValue('#search'),'书店');
  await page.click('#new-note');
  assert.equal(await page.inputValue('#search'),'');
  await page.fill('#note-title','不匹配也能找到');
  await page.click('#back');
  await page.locator('.note-card',{hasText:'不匹配也能找到'}).waitFor();
  await page.click('.sidebar [data-tab=todos]');
  await page.click('#new-note');
  await page.click('#todo-reminder-button');
  await page.locator('#web-reminder-hint').waitFor();
}

export async function testPaging(page) {
  const count = 118;
  await page.evaluate(async count => {
    const { openDb, putOps, getMeta } = await import('/db.mjs');
    const { prepareChanges } = await import('/changes.mjs');
    const db = await openDb();
    const changes = [];
    for (let i = 1; i <= count; i++) {
      for (const kind of ['note','memo','todo']) {
        const title = kind + '-' + String(i).padStart(3,'0');
        const body = kind === 'todo' ? '- [ ] ' + title : title;
        changes.push({ id:crypto.randomUUID(), fields:{kind, body, ...(kind === 'memo' ? {} : { title }), updatedAt:i } });
      }
    }
    const batch = await prepareChanges(new Map(), changes, await getMeta(db,'deviceKey'), crypto.randomUUID(), 0);
    await putOps(db, batch.ops);
    db.close();
  },count);
  await page.reload();
  await page.locator('#app').waitFor();
  for (const [tab,card] of [['notes','.note-card'],['memos','.memo-card'],['todos','.todo-card']]) {
    if (tab !== 'notes') await page.click('.sidebar [data-tab=' + tab + ']');
    if (tab === 'todos') await page.click('[data-filter=all]');
    const locator = page.locator(card);
    assert.ok(await locator.count() > 0 && await locator.count() < count);
    assert.ok((await page.textContent('#count')).startsWith(String(count)));
    await page.fill('#search','-001');
    assert.equal(await locator.count(),1);
    await page.fill('#search','');
    for (let target = 49; target <= count; target += 48) {
      const more = page.locator('.load-more').first();
      await more.scrollIntoViewIfNeeded();
      await page.waitForFunction(({card,target})=>document.querySelectorAll(card).length >= target,{card,target});
    }
    assert.equal(await locator.count(),count);
    assert.equal(await page.locator('.load-more').count(),0);
    assert.ok((await locator.last().textContent()).includes('-001'));
    assert.equal(new Set(await locator.evaluateAll(rows => rows.map(node => node.dataset.noteId))).size,count);
    if (tab === 'notes') {
      await locator.last().click();
      await page.click('#back');
      await page.waitForSelector('#editor',{state:'hidden'});
      assert.equal(await locator.count(),count);
    }
  }
}

export async function testExtract(page) {
  await page.click('#new-note');
  await page.fill('#note-title','讲座摘录');
  await page.fill('#note-body','保留原句：下周找一本建筑图册。');
  await page.locator('#note-to-task').waitFor();
  await page.evaluate(() => {
    const range = document.createRange();
    const text = document.createTreeWalker(document.querySelector('#note-body'), NodeFilter.SHOW_TEXT).nextNode();
    range.setStart(text,5);
    range.setEnd(text,text.length-1);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await page.click('#note-to-task');
  const inputs = page.locator('#todo-edit-items input[type=text]');
  assert.equal(await inputs.first().inputValue(),'下周找一本建筑图册');
  await page.click('#todo-done');
  await page.locator('.related-task').waitFor();
  assert.equal(await page.textContent('#note-body'),'保留原句：下周找一本建筑图册。');
  await page.click('#back');
  await page.click('.sidebar [data-tab=todos]');
  await page.click('#new-note');
  await page.evaluate(async () => navigator.clipboard.writeText('1. 确认书名\n- [x] 查找图书馆\n• 预约借阅'));
  await inputs.first().press('ControlOrMeta+v');
  await inputs.nth(2).waitFor();
  await page.fill('#todo-title','借阅');
  await inputs.last().press('Alt+ArrowUp');
  const lines = await inputs.evaluateAll(rows => rows.map(row => row.value));
  assert.deepEqual(lines,['确认书名','预约借阅','查找图书馆']);
  assert.equal(await page.locator('#todo-edit-items input[type=checkbox]').last().isChecked(),true);
  await page.click('#todo-done');
  await page.locator('.todo-progress',{hasText:'1/3'}).waitFor();
  await page.reload();
  await page.locator('#app').waitFor();
  await page.click('.sidebar [data-tab=todos]');
  await page.click('.todo-expand');
  assert.deepEqual(await page.locator('.todo-card-items label').allTextContents(), lines);
  await page.click('.task-source');
  assert.equal(await page.inputValue('#note-title'),'讲座摘录');
  await page.click('#back');
}
