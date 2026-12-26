import assert from 'node:assert/strict';

async function records(page) {
  return page.evaluate(async () => {
    const { openDb, readVault } = await import('/db.mjs');
    const { materialize } = await import('/core.mjs');
    const db = await openDb();
    const { ops, deviceKey } = await readVault(db);
    db.close();
    return [...(await materialize(ops, deviceKey)).notes.values()];
  });
}
const taskInput = '.todo-edit-row input[type=text]';
const hidden = (page, selector) => page.waitForSelector(selector, { state:'hidden' });

export async function testSourceChoice(page) {
  const text = '联系讲者\n订会议室\n发邀请';
  await page.fill('#memo-input', text);
  await page.click('#memo-plan');
  const values = () => page.locator(taskInput).evaluateAll(rows => rows.map(row => row.value));
  await page.locator('#first-step').waitFor();
  assert.deepEqual(await values(), text.split('\n'));
  await page.click('#first-step');
  assert.equal(await page.inputValue('#todo-title'), '联系讲者');
  assert.deepEqual(await values(), text.split('\n').slice(1));
  await page.click('#first-step');
  assert.equal(await page.inputValue('#todo-title'), '');
  assert.deepEqual(await values(), text.split('\n'));
  await page.fill('#todo-title','准备技术分享');
  assert.equal(await page.isVisible('#first-step'),false);
  await page.click('#todo-done');
  await hidden(page, '#todo-dialog');
  const initial = await records(page);
  const memo = initial.find(note => note.kind === 'memo');
  const task = initial.find(note => note.kind === 'todo');
  assert.equal(task.background.plan.sourceId, memo.id);
  assert.equal(task.body, '- [ ] 联系讲者\n- [ ] 订会议室\n- [ ] 发邀请');
  assert.equal(memo.body, text);
  await page.click('#tabbar [data-tab=memos]');
  await page.click('.make-task');
  assert.deepEqual(await values(), [''], 'A second task should not duplicate the first list');
  await page.click('#todo-close');
  await page.fill('#memo-input','刚才漏记的流程');
  await page.click('#memo-plan');
  await page.locator('#todo-dialog').waitFor();
  await page.click('#todo-close');
  await page.click('[data-filter=inbox]');
  assert.equal(await page.textContent('.memo-card-body'), '刚才漏记的流程', 'Cancel only the task, keep the saved memo');
  await page.click('#tabbar [data-tab=notes]');
  await page.click('#fab');
  await page.fill('#note-title','笔记');
  await page.fill('#note-body','流程细节和时间');
  await page.click('#back');
  await hidden(page, '#editor');
  await page.click('#tabbar [data-tab=todos]');
  const card = page.locator('.todo-card');
  await card.locator('.todo-card-title').click();
  await page.click('.change-source');
  await page.fill('#record-chooser input[type=search]', '流程细节');
  await page.locator('#record-chooser input[type=radio]').check();
  await page.click('#chooser-save');
  await hidden(page,'#record-chooser');
  assert.match(await page.textContent('#todo-source'),/来自笔记/);
  assert.ok(await page.locator('#todo-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.click('#todo-done');
  await card.locator('.task-source', {hasText:'笔记'}).waitFor();
  const latest = await records(page);
  assert.equal(latest.find(n => n.id === task.id).background.plan.sourceId, latest.find(n => n.kind === 'note').id);
  assert.deepEqual(latest.find(n => n.id === memo.id),memo);
  await card.locator('.todo-card-title').click();
  await page.click('.change-source');
  await page.click('#unlink-source');
  await page.click('#todo-done');
  await hidden(page, '#todo-dialog');
  assert.equal(await card.locator('.task-source').count(),0);
  await card.locator('.todo-card-title').click();
  await page.click('#link-source');
  await page.fill('#record-chooser input[type=search]','联系讲者');
  await page.locator('#record-chooser input[type=radio]').check();
  await page.click('#chooser-save');
  await page.click('#todo-done');
  await hidden(page, '#todo-dialog');
  await page.reload();
  await page.click('#tabbar [data-tab=memos]');
  await page.click('[data-filter=filed]');
  assert.equal(await page.textContent('.memo-card-body'),text);
  assert.equal(await page.textContent('.related-task span'),task.title);
}

export async function testWeekPicker(page) {
  await page.setViewportSize({ width:320, height:680 });
  await page.fill('#memo-input', '查开放时间');
  await page.click('#memo-plan');
  await page.click('#todo-done');
  await hidden(page,'#todo-dialog');
  await page.click('#tabbar [data-tab=todos]');
  for (const title of ['整理资料', '读书']) {
    await page.click('#fab');
    await page.fill(taskInput, title);
    await page.click('#todo-done');
    await hidden(page, '#todo-dialog');
  }
  const before = await records(page);
  const linked = before.find(n => n.kind === 'todo' && n.background.plan);
  await page.click('[data-filter=week]');
  await page.locator('.week header button').last().click();
  const activeDay = '.week-day[aria-pressed=true]';
  const selected = await page.getAttribute(activeDay,'data-day');
  await page.click('[data-filter=unscheduled]');
  await page.click('[data-filter=week]');
  assert.equal(await page.getAttribute(activeDay,'data-day'), selected);
  const pick = async () => {
    await page.click('.week-assign');
    const search = page.locator('#record-chooser [type=search]');
    for (const query of ['整理', '开放']) {
      await search.fill(query);
      await page.locator('#record-chooser input[type=checkbox]').check();
    }
    assert.match(await page.textContent('#chooser-save'), /\(2\)/);
    assert.ok(await page.locator('#record-chooser').evaluate(el => el.scrollWidth <= el.clientWidth));
  };
  await pick();
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    let count = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'ops' && ++count === 3) {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('Test quota', 'QuotaExceededError');
      }
      return put.apply(this,args);
    };
  });
  await page.click('#chooser-save');
  await page.locator('#record-chooser [role=alert]', { hasText:'保存失败' }).waitFor();
  assert.deepEqual(await records(page),before);
  await page.click('#chooser-save');
  await hidden(page,'#record-chooser');
  assert.equal(await page.locator('.group-day .todo-card').count(), 2);
  const scheduled = (await records(page)).find(note => note.id === linked.id);
  assert.deepEqual(scheduled.background.plan,{ ...linked.background.plan, day:selected });
  assert.equal(scheduled.reminderAt,0);
  await page.click('#toast button');
  await hidden(page,'.group-day');
  const undone = await records(page);
  for (const note of undone) {
    const original = before.find(entry => entry.id === note.id);
    assert.deepEqual(note.background,original.background);
    assert.equal(note.updatedAt,original.updatedAt);
  }
  await pick();
  await page.click('#chooser-save');
  await hidden(page,'#record-chooser');
  // Completion moves the card to today's group, removing the original
  // checkbox. Assert the committed state instead of re-checking a detached node.
  const job = page.locator('.group-day .todo-card', {hasText:'整理资料'});
  await job.locator('.todo-card-head input').click();
  await job.waitFor({state:'hidden'});
  assert.ok((await records(page)).find(n => n.title === '整理资料').background.plan.completedAt);
  assert.equal(await page.locator('.group-done').count(),0, 'Show finished tasks by actual completion date');
  await page.click('[data-filter=unscheduled]');
  await page.locator('.todo-card-head input').click();
  await hidden(page, '.todo-card:not(.completed)');
  assert.ok((await records(page)).find(n => n.title === '读书').background.plan.completedAt);
  await page.click('[data-filter=week]');
  await page.click('.back-today');
  await page.click('.group-done .todo-completed-toggle');
  assert.equal(await page.locator('.group-done .todo-card').count(),2);
  assert.equal(await page.locator('.week-assign').count(),0);
}
