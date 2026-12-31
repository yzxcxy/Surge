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
  assert.equal(task.background.plan.day, await page.evaluate(async () => (await import('/planner.mjs')).dayKey()));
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
  await page.click('#day-options [data-day=""]');
  await page.fill('#todo-location', '城北图书馆');
  await page.click('#todo-done');
  await hidden(page,'#todo-dialog');
  await page.click('#tabbar [data-tab=todos]');
  await page.click('[data-filter=unscheduled]');
  for (const title of ['整理资料', '读书']) {
    await page.click('#fab');
    assert.equal(await page.inputValue('#todo-day'), '');
    await page.fill(taskInput, title);
    await page.click('#todo-done');
    await hidden(page, '#todo-dialog');
  }
  const before = await records(page);
  const linked = before.find(n => n.kind === 'todo' && n.background.plan);
  await page.click('[data-filter=week]');
  await page.click('.calendar-next');
  const activeDay = '.week-day[aria-pressed=true]';
  const selected = await page.getAttribute(activeDay,'data-day');
  await page.click('[data-filter=unscheduled]');
  await page.click('[data-filter=week]');
  assert.equal(await page.getAttribute(activeDay,'data-day'), selected);
  const pick = async () => {
    await page.click('.week-assign');
    const search = page.locator('#record-chooser [type=search]');
    for (const query of ['整理', '图书馆']) {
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
  await page.click('[data-filter=month]');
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

export async function testCalendarNavigation(page) {
  await page.clock.setFixedTime(new Date('2027-01-31T03:00:00Z'));
  await page.setViewportSize({ width:320, height:680 });
  await page.reload();
  const tab = name => page.click('#tabbar [data-tab=' + name + ']');
  const filter = name => page.click('[data-filter=' + name + ']');
  const active = () => page.getAttribute('#filters [aria-pressed=true]', 'data-filter');
  const selected = () => page.getAttribute('.week-day[aria-pressed=true]', 'data-day');
  await tab('todos');
  assert.equal(await active(), 'today');
  assert.equal(await page.isVisible('#week'), false);
  assert.ok(await page.locator('#filters').evaluate(row => row.scrollWidth <= row.clientWidth));
  await filter('week');
  assert.equal(await page.getAttribute('[data-filter=week]', 'aria-expanded'), 'true');
  assert.equal(await selected(), '2027-01-31');
  await filter('week');
  assert.equal(await page.getAttribute('[data-filter=week]', 'aria-expanded'), 'false');
  assert.equal(await page.isVisible('#week'), false);
  assert.equal(await active(), 'today');
  await filter('all');
  await filter('month');
  assert.equal(await page.locator('.month-heading').count(), 7);
  assert.equal(await page.locator('.week-day').count(), 35);
  await page.click('.calendar-next');
  assert.equal(await selected(), '2027-02-28');
  assert.equal(await page.locator('.week-day').count(), 28);
  await page.click('.week-day[data-day="2027-02-03"]');
  await filter('week');
  assert.equal(await selected(), '2027-02-03');
  assert.equal(await page.locator('.week-day').count(), 7);
  await page.locator('.week-day[aria-pressed=true]').press('ArrowRight');
  assert.equal(await selected(), '2027-02-04');
  await filter('month');
  assert.equal(await selected(), '2027-02-04');
  await filter('month');
  assert.equal(await active(), 'all', 'Calendar switches preserve the underlying list');
  assert.equal(await page.isVisible('#week'), false);
  await filter('month');
  await page.click('#empty button');
  assert.equal(await page.inputValue('#todo-day'), '2027-02-04');
  await page.fill(taskInput, '取票');
  await page.click('#todo-add-item');
  await page.locator(taskInput).last().fill('集合');
  await page.fill('#todo-title', '看展');
  await page.fill('#todo-time', '14:30');
  await page.fill('#todo-location', '市中心美术馆一楼临展厅南门外的长廊');
  await page.click('#todo-importance [value=high]');
  await page.click('#todo-urgency [value=medium]');
  await page.click('#todo-done');
  await hidden(page, '#todo-dialog');
  assert.equal(await active(), 'month');
  assert.equal(await page.textContent('.group-day .task-date time'), '14:30');
  assert.ok(await page.isVisible('.week-day[aria-pressed=true] .has-tasks'));
  assert.ok(await page.locator('.task-details').evaluate(node => {
    const date = node.closest('article').querySelector('.task-date').getBoundingClientRect();
    return node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= date.left;
  }), 'Location and levels must fit next to the date and checklist on a narrow phone');
  await page.click('.calendar-prev');
  assert.equal(await selected(), '2027-01-04');
  await page.click('.calendar-next');
  assert.equal(await selected(), '2027-02-04');
  await page.click('.group-day .todo-card-head input');
  await hidden(page, '.group-day');
  assert.equal(await page.locator('.week-day .has-tasks').count(), 0);
  await page.click('.back-today');
  assert.equal(await selected(), '2027-01-31');
  await page.click('.group-done button');
  assert.equal(await page.textContent('.group-done .todo-card-title strong'), '看展');
  await page.click('.outside-month[data-day="2026-12-31"]');
  assert.equal(await selected(), '2026-12-31');
  assert.equal(await page.textContent('.week header strong'), '2026年12月');
  await page.click('.calendar-close');
  assert.equal(await active(), 'all');
  await filter('month');
  await page.keyboard.press('Escape');
  assert.equal(await active(), 'all');
  await filter('week');
  assert.ok(await page.evaluate(() => window.surgeHandleBack()));
  assert.equal(await active(), 'all');
  await tab('memos');
  await tab('todos');
  assert.equal(await active(), 'today');
  assert.equal(await page.textContent('.group-done .todo-card-title strong'), '看展');
}

export async function testTaskDetails(page) {
  const today = await page.evaluate(async () => (await import('/planner.mjs')).dayKey());
  const text = '确认读书会场地';
  const location = '海棠路 <北馆> 二楼';
  const save = async () => {
    await page.click('#todo-done');
    await hidden(page, '#todo-dialog');
  };
  const task = async () => (await records(page)).find(note => note.title === text);
  const plan = async () => (await task()).background.plan;
  const card = page.locator('.todo-card', { hasText:text });
  const level = (name, value) => page.click('#todo-' + name + ' [value="' + value + '"]');
  await page.click('.sidebar [data-tab=todos]');
  await page.click('[data-filter=all]');
  await page.click('#new-note');
  assert.equal(await page.inputValue('#todo-day'), today);
  await page.fill(taskInput, text);
  await page.fill('#todo-time', '00:00');
  await page.fill('#todo-location', '  ' + location + '  ');
  await level('importance', 'high');
  await level('urgency', 'low');
  await save();
  const first = await plan();
  assert.deepEqual([first.day, first.time, first.location, first.importance, first.urgency],
    [today, '00:00', location, 'high', 'low']);
  assert.equal((await task()).reminderAt, 0);
  assert.equal(await card.locator('.task-location').textContent(), location);
  assert.equal(await card.locator('.task-level').count(), 2);
  assert.equal(await card.locator('time').textContent(), '00:00');
  await page.click('#new-note');
  assert.equal(await page.inputValue('#todo-time'), '');
  assert.equal(await page.inputValue('#todo-location'), '');
  assert.equal(await page.inputValue('#todo-importance :checked'), '');
  await page.fill(taskInput, '收快递');
  await save();
  await page.fill('#search', '海棠路');
  assert.deepEqual(await page.locator('.todo-card-title strong').allTextContents(), [text]);
  await page.fill('#search', '');
  await card.locator('.task-date').click();
  assert.equal(await page.inputValue('#schedule-time'), '00:00');
  await page.click('#schedule-options button:last-child');
  await page.fill('#schedule-time', '13:05');
  await page.click('#schedule-save');
  await hidden(page, '#schedule-dialog');
  const tomorrow = (await plan()).day;
  assert.notEqual(tomorrow,today);
  assert.deepEqual(await plan(), { ...first, day:tomorrow, time:'13:05' });
  await page.click('#toast button');
  await page.locator('.group-today time', { hasText:'00:00' }).waitFor();
  assert.deepEqual(await plan(), first);
  await card.locator('.todo-card-title').click();
  await page.click('#todo-dialog .time-clear');
  assert.equal(await page.inputValue('#todo-time'), '');
  await page.fill('#todo-day', tomorrow);
  await page.fill('#todo-time', '15:15');
  await level('urgency', 'medium');
  await page.click('#todo-reminder-button');
  assert.equal(await page.inputValue('#reminder-time'), '15:15');
  await page.fill('#reminder-time', '15:00');
  await page.click('#reminder-confirm');
  await save();
  const alarm = (await task()).reminderAt;
  assert.ok(alarm);
  await card.locator('.task-date').click();
  await page.fill('#schedule-time', '15:30');
  await page.click('#schedule-save');
  await hidden(page, '#schedule-dialog');
  assert.equal((await task()).reminderAt, alarm);
  await page.reload();
  await page.click('.sidebar [data-tab=todos]');
  await page.click('[data-filter=all]');
  await card.locator('.todo-card-title').click();
  assert.equal(await page.inputValue('#todo-day'), tomorrow);
  assert.equal(await page.inputValue('#todo-time'), '15:30');
  assert.equal(await page.inputValue('#todo-location'), location);
  assert.equal(await page.inputValue('#todo-importance :checked'), 'high');
  assert.equal(await page.inputValue('#todo-urgency :checked'), 'medium');
  await page.click('#day-options [data-day=""]');
  assert.equal(await page.inputValue('#todo-time'), '');
  assert.ok(await page.isDisabled('#todo-time'));
  await page.fill('#todo-location', '');
  await level('importance', '');
  await level('urgency', '');
  await save();
  assert.equal((await task()).reminderAt, alarm);
  assert.deepEqual(await plan(), { ...first, day:'', time:'', location:'', importance:'', urgency:'' });
  assert.equal(await card.locator('.task-details, time').count(),0);
  await card.locator('.todo-card-title').click();
  assert.equal(await page.inputValue('#todo-day'), '', 'Editing an undated task does not set today');
  await page.click('#todo-reminder-button');
  await page.click('#reminder-clear');
  await save();
  await page.locator('.group-unscheduled .todo-card-title', { hasText:text }).waitFor();
}

export async function testTaskDeletion(page) {
  await page.click('#tabbar [data-tab=todos]');
  await page.click('[data-filter=all]');
  const steps = page.locator(taskInput);
  const close = async action => {
    await page.click('#todo-' + action);
    await hidden(page, '#todo-dialog');
  };
  for (const [title,day] of [['今后','2099-01-01'],['待安排',''],['今天',null]]) {
    await page.click('#fab');
    await steps.first().fill(title);
    if (day !== null) await page.fill('#todo-day',day);
    await close('done');
  }
  await page.click('.group-today .todo-card-title');
  await page.evaluate(() => window.surgeSetVisibleHeight(365));
  for (const text of ['出发','到达','']) {
    await steps.last().press('Enter');
    await steps.last().fill(text);
  }
  // A soft keyboard can send the edit without a Backspace keydown.
  await steps.last().evaluate(input => input.dispatchEvent(new InputEvent('beforeinput',
    {bubbles:true, cancelable:true, inputType:'deleteContentBackward'})));
  assert.equal(await steps.count(),3);
  await page.locator('.remove-step').nth(1).click();
  await steps.last().fill('');
  await steps.last().press('Backspace');
  assert.deepEqual(await steps.evaluateAll(items => items.map(item => item.value)),['今天']);
  await page.evaluate(() => window.surgeSetVisibleHeight(window.innerHeight));
  assert.ok(await page.isHidden('#todo-title'));
  assert.ok(await steps.first().evaluate(input => {
    const row = input.closest('.todo-edit-row').getBoundingClientRect();
    const add = document.querySelector('#todo-add-item').getBoundingClientRect();
    return add.top - row.bottom < 8 && document.querySelector('.todo-scroll').scrollTop === 0;
  }));
  await close('done');
  await page.click('.group-upcoming .todo-card-title');
  page.once('dialog', dialog => dialog.accept());
  await close('delete');
  assert.deepEqual(await page.locator('.todo-card-title strong').allTextContents(),['今天','待安排']);
  assert.ok(await page.locator('#todos').evaluate(list => {
    const [first,second] = list.children;
    return list.children.length === 2 &&
      second.getBoundingClientRect().top - first.getBoundingClientRect().bottom <= parseFloat(getComputedStyle(list).rowGap);
  }));
  await page.click('[data-filter=today]');
  await page.click('.group-today .todo-card-title');
  page.once('dialog', dialog => dialog.accept());
  await close('delete');
  await page.locator('#empty h2').waitFor();
  assert.ok(await page.locator('#empty h2').evaluate(heading =>
    heading.getBoundingClientRect().top - document.querySelector('#filters').getBoundingClientRect().bottom < 40));
  await page.click('#toast button');
  await page.locator('.group-today .todo-card-title', {hasText:'今天'}).waitFor();
}
