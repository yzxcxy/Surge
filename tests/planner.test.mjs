import assert from 'node:assert/strict';
import test from 'node:test';
import { makeOp, materialize, reencryptOps } from '../web/core.mjs';
import { taskFields } from '../web/changes.mjs';
import { insertThinoMemo } from '../obsidian/thino.mjs';
import {
  backgroundColor, dayKey, groupTodos, memoFiled, memoFileValue, noteKind,
  plannedDay, planOf, planValue, shiftDay, shiftMonth, monthSchedule, weekSchedule, todoBody, todoDone, todoIsChecklist,
  todoItems, validDay, suggestTask, taskLines, withoutAttachments
} from '../web/planner.mjs';

const task = (id, fields = {}) => ({ id, kind: 'todo', title: id, body: '- [ ] ' + id, ...fields });
const at = (day, hour = 0) => new Date(2026, 11, day, hour).getTime();
const now = at(26, 15);
const noDetails = { time: '', location: '', importance: '', urgency: '' };
const ids = list => list.map(note => note.id);
const newKey = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

test('legacy tasks, explicit note checkboxes and titled checklists stay distinct', () => {
  const legacy = { title: '整理笔记', body: '- [ ] 整理笔记', kind: 'note', stamps: {} };
  assert.equal(noteKind(legacy), 'todo');
  assert.equal(noteKind({ ...legacy, stamps: { kind: { clock: 1, actor: 'phone' } } }), 'note');
  assert.equal(noteKind({ ...legacy, body: legacy.body + '\n正文' }), 'note');
  assert.equal(noteKind({ ...legacy, title: '另一标题' }), 'note');
  for (const kind of ['todo', 'mindmap', 'memo']) assert.equal(noteKind({ ...legacy, kind }), kind);
  assert.equal(todoIsChecklist(legacy), false);
  assert.equal(todoIsChecklist({ ...legacy, title: '计划' }), true);
  const checklist = task('周末', { body: '- [X] 看书\r\n- [ ] 散步' });
  const items = todoItems(checklist);
  assert.deepEqual(items, [{ done: true, text: '看书' }, { done: false, text: '散步' }]);
  assert.equal(todoIsChecklist(checklist, items), true);
  assert.equal(todoDone(checklist), false);
  assert.equal(todoDone({ body: '' }), false);
  items[1].done = true;
  const body = todoBody([...items, { done: false, text: '  ' }]);
  assert.equal(body, '- [x] 看书\n- [x] 散步');
  assert.equal(todoDone({ body }), true);
});

test('civil date validation and shifts reject overflow and preserve leap days', () => {
  for (const day of ['0001-01-01', '0099-12-31', '2000-02-29', '2026-12-26', '9999-12-31']) {
    assert.equal(validDay(day), true);
    assert.equal(shiftDay(day, 0), day);
  }
  for (const bad of [null, undefined, 20261226, '0000-01-01', '1900-02-29', '2026-02-29', '2026-04-31',
    '2026-13-01', '2026-01-00', '2026-2-1', '2026-12-26T10:00', ' 2026-12-26', '2026-12-26\n']) {
    assert.equal(validDay(bad), false);
    assert.equal(shiftDay(bad, 1), '');
  }
  assert.equal(dayKey(new Date(NaN)), '');
  assert.equal(shiftDay('2028-03-01', -1), '2028-02-29');
  assert.equal(shiftDay('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDay('0001-01-01', -1), '');
  assert.equal(shiftDay('9999-12-31', 1), '');
  assert.equal(shiftDay('2026-12-26', 1.2), '');
});

test('instants follow device timezone but chosen dates survive travel and DST', t => {
  const original = process.env.TZ;
  t.after(() => {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  });
  const instant = Date.parse('2026-03-08T07:30:00Z');
  const reminder = task('提醒', { reminderAt: instant });
  const planned = task('计划', { background: planValue(null, { day: '2026-03-08' }) });
  process.env.TZ = 'America/Los_Angeles';
  assert.equal(dayKey(instant), '2026-03-07');
  assert.equal(plannedDay(reminder, instant), '2026-03-07');
  assert.equal(plannedDay(planned, instant), '2026-03-08');
  assert.equal(shiftDay('2026-03-08', 1), '2026-03-09');
  assert.equal(shiftDay('2026-11-01', 1), '2026-11-02');
  assert.deepEqual(ids(groupTodos([reminder, planned], instant).today), ['提醒']);
  process.env.TZ = 'Asia/Shanghai';
  assert.equal(dayKey(new Date(instant)), '2026-03-08');
  assert.equal(plannedDay(reminder, instant), '2026-03-08');
  assert.equal(plannedDay(planned, instant), '2026-03-08');
  assert.deepEqual(ids(groupTodos([reminder, planned], instant).today), ['提醒', '计划']);
});

test('a metadata edit preserves the color, source and unknown fields without changing the original', () => {
  const empty = { ...noDetails, day: '', sourceId: '', completedAt: 0 };
  const old = Object.freeze(task('旧记录', { background: 'sage' }));
  assert.deepEqual(planOf(old), empty);
  assert.equal(backgroundColor(old), 'sage');
  assert.equal(backgroundColor({}), 'paper');
  const first = planValue(old, { day: '2026-12-26', sourceId: 'memo-1' });
  assert.equal(first.plan.version, 1);
  assert.equal(old.background, 'sage');
  const future = { ...first, other: { tag: 'new' }, plan: { ...first.plan, version: 2, effort: 25 } };
  const updated = planValue({ background: future }, { day: '2026-12-27', completedAt: now });
  assert.equal(backgroundColor({ background: updated }), 'sage');
  assert.deepEqual(updated.other, { tag: 'new' });
  assert.equal(updated.plan.effort, 25);
  assert.equal(updated.plan.version, 2);
  assert.deepEqual(planOf({ background: updated }), { ...noDetails, day: '2026-12-27', sourceId: 'memo-1', completedAt: now });
  assert.equal(future.plan.day, '2026-12-26');
  assert.deepEqual(planOf({ background: planValue({ background: updated }, empty) }), empty);
  assert.deepEqual(planOf({ background: { plan: { day: '2026-02-31', sourceId: [], completedAt: Infinity } } }), empty);
});

test('explicit days take precedence, one-off reminders stay overdue and repeats include today', () => {
  const past = { reminderAt: at(20, 8) };
  assert.equal(plannedDay({}), '');
  assert.equal(plannedDay(past, now), '2026-12-20');
  assert.equal(plannedDay({ ...past, background: planValue(null, { day: '2027-01-01' }) }, now), '2027-01-01');
  assert.equal(plannedDay({ ...past, reminderRule: 'daily' }, now), '2026-12-26');
  assert.equal(plannedDay({ ...past, reminderRule: 'weekly' }, now), '2026-12-27');
  assert.equal(plannedDay({ reminderAt: at(19), reminderRule: 'weekly' }, now), '2026-12-26');
  assert.equal(plannedDay({ reminderAt: at(29), reminderRule: 'daily' }, now), '2026-12-29');
  const monthly = { reminderAt: new Date(2026, 0, 31).getTime(), reminderRule: 'monthly' };
  assert.equal(plannedDay(monthly, new Date(2026, 1, 1)), '2026-03-31');
  assert.equal(plannedDay(monthly, new Date(2026, 2, 31, 20)), '2026-03-31');
  const lunar = { reminderAt: new Date(2026, 1, 17, 9).getTime(), reminderRule: 'yearly', reminderLunar: true };
  assert.equal(plannedDay(lunar, now), '2027-02-07');
  assert.equal(plannedDay(lunar, new Date(2027, 1, 7, 16)), '2027-02-07');
  assert.equal(plannedDay(lunar, new Date(2027, 1, 8)), '2028-01-26');
  lunar.reminderLunar = false;
  assert.equal(plannedDay(lunar, new Date(2027, 1, 8)), '2027-02-17');
});

test('the agenda sorts by day and time, omits archived records and prefers actual completion times', () => {
  const source = Object.freeze([
    task('明天', { background: planValue(null, { day: '2026-12-27' }) }),
    task('更晚', { reminderAt: at(28, 8), updatedAt: now, pinned: true }),
    task('今天', { background: planValue(null, { day: '2026-12-26' }), reminderAt: at(20, 8) }),
    task('中午', { reminderAt: at(26, 12) }),
    task('早上', { reminderAt: at(19, 8), reminderRule: 'weekly' }),
    task('昨天', { reminderAt: at(25, 8) }),
    task('前天', { reminderAt: at(24, 14) }),
    task('随时', { updatedAt: now }),
    task('置顶', { pinned: true }),
    task('早已完成', { body: '- [x] 已完成', updatedAt: now, background: planValue(null, { completedAt: at(23) }) }),
    task('旧版完成', { body: '- [x] 完成', updatedAt: at(24) }),
    task('刚完成', { body: '- [x] A\n- [x] B', background: planValue(null, { completedAt: at(26) }) }),
    task('重新打开', { body: '- [x] A\n- [ ] B', background: planValue(null, { completedAt: at(26) }) }),
    task('归档', { archived: true }), task('回收站', { deleted: true }), task('删除', { purged: true }),
    task('随笔', { kind: 'memo' }), task('笔记', { kind: 'note', stamps: { kind: {} } })
  ]);
  const groups = groupTodos(source, now);
  assert.deepEqual(ids(groups.overdue), ['前天', '昨天']);
  assert.deepEqual(ids(groups.today), ['早上', '中午', '今天']);
  assert.deepEqual(ids(groups.upcoming), ['明天', '更晚']);
  assert.deepEqual(ids(groups.unscheduled), ['置顶', '随时', '重新打开']);
  assert.deepEqual(ids(groups.done), ['刚完成', '旧版完成', '早已完成']);
  assert.equal(groups.upcoming[0], source[0]);
  assert.deepEqual(groupTodos([...source].reverse(), now), groups);
});

test('filing a memo preserves its Thino day, body, identity and import eligibility', async () => {
  const key = await newKey();
  const source = { id: crypto.randomUUID(), kind: 'memo', body: '想法\n明天细化', updatedAt: at(10, 9), background: 'rose' };
  assert.equal(memoFiled(source), false);
  const entries = Object.entries(source).filter(([field]) => field !== 'id');
  const ops = await Promise.all(entries.map(([field, value], i) => makeOp(key, 'phone', i + 1, source.id, field, value)));
  ops.push(await makeOp(key, 'phone', 10, source.id, 'background', memoFileValue(source, true)));
  const filed = (await materialize(ops, key)).notes.get(source.id);
  assert.equal(memoFiled(filed), true);
  assert.equal(backgroundColor(filed), 'rose');
  assert.equal(filed.id, source.id);
  assert.equal(filed.kind, 'memo');
  assert.equal(filed.deleted || filed.purged || filed.archived, false);
  assert.equal(insertThinoMemo('', filed.updatedAt, filed.body), insertThinoMemo('', source.updatedAt, source.body));
  const background = memoFileValue({ ...filed, background: { ...filed.background, memo: { ...filed.background.memo, label: 'keep' } } }, false);
  assert.equal(memoFiled({ background }), false);
  assert.equal(background.memo.label, 'keep');
  assert.equal(memoFiled(filed), true);
});

test('encrypted concurrent edits converge after reordering, duplication and re-encryption', async () => {
  const key = await newKey();
  const id = crypto.randomUUID();
  const sourceId = crypto.randomUUID();
  const initial = task(id, { background: planValue({ background: 'sky' }, { day: '2026-12-23', sourceId }) });
  const ops = await Promise.all([
    makeOp(key, 'phone', 1, id, 'kind', 'todo'),
    makeOp(key, 'phone', 2, id, 'background', initial.background),
    makeOp(key, 'phone', 3, id, 'background', planValue(initial, { day: '2026-12-27' })),
    makeOp(key, 'web', 3, id, 'background', planValue(initial, { day: '2026-12-26', completedAt: now })),
    makeOp(key, 'web', 4, id, 'body', '- [x] 完成约定'),
    makeOp(key, 'phone', 4, id, 'title', '电话'),
    makeOp(key, 'phone', 5, sourceId, 'kind', 'memo'),
    makeOp(key, 'phone', 6, sourceId, 'deleted', true)
  ]);
  assert.ok(ops.filter(op => op.noteId === id).every(op => !JSON.stringify(op).includes(sourceId)));
  const left = await materialize(ops, key);
  const right = await materialize([...ops].reverse().concat(ops[3]), key);
  assert.deepEqual(left, right);
  const note = left.notes.get(id);
  assert.deepEqual(planOf(note), { ...noDetails, day: '2026-12-26', sourceId, completedAt: now });
  assert.equal(backgroundColor(note), 'sky');
  assert.equal(note.title, '电话');
  assert.deepEqual(ids(groupTodos(left.notes.values(), now).done), [id]);
  const nextKey = await newKey();
  assert.deepEqual(await materialize(await reencryptOps(ops, key, nextKey), nextKey), left);
});

test('task suggestions leave a shared URL in the source and honor a selected passage', () => {
  const memo = { kind:'memo', title:'' };
  const note = { kind:'note', title:'出游计划' };
  assert.deepEqual(suggestTask(memo, '周末散步路线\nhttps://example.org/walk'), {
    title:'周末散步路线', items:[{text:'周末散步路线',done:false}]
  });
  assert.equal(suggestTask(memo, 'https://example.org').items[0].text,'https://example.org');
  assert.deepEqual(suggestTask(memo, '读书会\n☑ 已借书\n1. 订场地\n2、打印书单').items.map(row=>row.text), ['订场地','打印书单']);
  assert.deepEqual(suggestTask(note, '☐ 另一件事', '只提取这一句').items, [{text:'只提取这一句',done:false}]);
  assert.equal(withoutAttachments('正文\n![照片](surge-blob:' + crypto.randomUUID() + ')'),'正文');
  assert.equal(withoutAttachments('预订[周五\n![照片](surge-blob:' + crypto.randomUUID() + ')'),'预订[周五');
  assert.deepEqual(taskLines('☑ 出发\n- [x] 到达\n- [ ] 回家\n3.14 公里\n2026.12.27').map(({text,done})=>[text,done]),
    [['出发',true],['到达',true],['回家',false],['3.14 公里',false],['2026.12.27',false]]);
});

test('month grids start on Monday and move across short months, leap years and year boundaries', () => {
  assert.equal(shiftMonth('2027-01-31', 1), '2027-02-28');
  assert.equal(shiftMonth('2028-03-31', -1), '2028-02-29');
  assert.equal(shiftMonth('2026-12-31', 1), '2027-01-31');
  assert.equal(shiftMonth('0001-01-01', -1), '');
  assert.equal(shiftMonth('9999-12-31', 1), '');
  assert.equal(shiftMonth('2027-02-29', 1), '');
  assert.equal(shiftMonth('2026-09-01', 0.5), '');
  for (const [day, start, end, size] of [
    ['2021-02-14', '2021-02-01', '2021-02-28', 28],
    ['2028-02-29', '2028-01-31', '2028-03-05', 35],
    ['2027-01-31', '2026-12-28', '2027-01-31', 35],
    ['2026-11-04', '2026-10-26', '2026-12-06', 42]
  ]) {
    const grid = monthSchedule([], day);
    assert.deepEqual([grid.start, grid.end, grid.days.length], [start, end, size]);
    assert.ok(grid.days.includes(day));
    assert.equal(new Set(grid.days).size, size);
  }
  assert.throws(() => monthSchedule([], '2026-02-29'), TypeError);
});

test('month and week agree on repeated reminders, explicit plans and actual completion days', () => {
  const anchor = (day, time = '09:00') => new Date(day + 'T' + time).getTime();
  const repeat = (id, day, rule, fields) => task(id, { reminderAt: anchor(day), reminderRule: rule, ...fields });
  const tasks = [
    repeat('每天', '2026-12-20', 'daily'),
    repeat('每周五', '2026-12-25', 'weekly'),
    repeat('每月末', '2026-10-31', 'monthly'),
    repeat('元旦', '2025-01-01', 'yearly'),
    repeat('只安排一次', '2026-12-28', 'daily', { background:planValue(null, { day:'2027-01-07' }) }),
    repeat('已完成', '2026-12-29', 'weekly', { body:'- [x] 完成', background:planValue(null, { completedAt:anchor('2027-01-08') }) }),
    repeat('已归档', '2026-12-28', 'daily', { archived:true }),
    task('边界', { reminderAt:anchor('2027-01-31','23:59') }),
    task('下个月', { reminderAt:anchor('2027-02-01','00:00') }),
    task('未安排')
  ];
  const month = monthSchedule(tasks, '2027-01-13');
  const dates = Object.fromEntries(month.entries.map(row => [row.note.id, row.days]));
  assert.equal(month.entries.length, 7);
  assert.deepEqual(dates['每天'], month.days);
  assert.deepEqual(dates['每周五'], ['2027-01-01','2027-01-08','2027-01-15','2027-01-22','2027-01-29']);
  assert.deepEqual(dates['每月末'], ['2026-12-31','2027-01-31']);
  assert.deepEqual(dates['元旦'], ['2027-01-01']);
  assert.deepEqual(dates['只安排一次'], ['2027-01-07']);
  assert.deepEqual(dates['已完成'], ['2027-01-08']);
  assert.deepEqual(dates['边界'], ['2027-01-31']);
  for (const key of month.days.filter((_, i) => i % 7 === 0)) {
    const week = weekSchedule(tasks, key);
    for (const day of week.days) {
      const found = grid => grid.entries.filter(row => row.days.includes(day)).map(row => row.note.id).sort();
      assert.deepEqual(found(week), found(month));
    }
  }
});

test('local plan details survive edits, completion, reopening and a date change without altering notifications', () => {
  const details = { day:'2026-12-26', time:'00:00', importance:'medium', urgency:'high', location:'南楼 301', sourceId:'note' };
  const items = [{ text:'开会', done:false }];
  const fields = taskFields(null, { ...details, location:' 南楼 301 ', items, title:'开会' }, now);
  assert.ok(!('reminderAt' in fields));
  const saved = task('开会', { ...fields, stamps:{ kind:{} }, reminderAt:at(26,12) });
  assert.deepEqual(planOf(saved), { ...details, completedAt:0 });
  assert.deepEqual(taskFields(saved, { ...details, items, title:'开会' }), {});
  const finished = { ...saved, ...taskFields(saved, { items:[{text:'开会',done:true}] }, now) };
  assert.deepEqual(planOf(finished), { ...details, completedAt:now });
  const reopened = { ...finished, ...taskFields(finished, { items, day:'2026-12-27' }) };
  assert.deepEqual(planOf(reopened), { ...details, day:'2026-12-27', completedAt:0 });
  assert.equal(reopened.reminderAt, saved.reminderAt);
  assert.equal(planValue(reopened, { day:'' }).plan.time, '');
  assert.equal(planValue(reopened, { time:'23:59' }).plan.time, '23:59');
  for (const time of ['24:00','11:60','9:02','12:00:00','09:00Z',123]) {
    assert.equal(planValue(reopened, { time }).plan.time, '');
  }
  const bad = planOf({ background:{ plan:{ time:'09:00', importance:4, urgency:'HIGH', location:{} } } });
  assert.deepEqual(bad, { ...noDetails, day:'', completedAt:0, sourceId:'' });
});

test('agenda uses local plan time before same-day reminders and breaks ties by urgency then importance', () => {
  const planned = (id, values = {}, reminderAt = 0) => task(id, { reminderAt, background:planValue(null, { day:'2026-12-26', ...values }) });
  const list = [
    planned('稍后', { time:'13:30' }, at(26,8)), planned('按提醒', {}, at(26,12)),
    planned('高', { urgency:'high', importance:'high' }), planned('重要', { importance:'high' }),
    planned('普通'), planned('紧急', { urgency:'high', importance:'low' }), planned('低', { urgency:'low' }),
    planned('零点', { time:'00:00' })
  ];
  const order = ['零点','按提醒','稍后','高','紧急','重要','普通','低'];
  assert.deepEqual(ids(groupTodos(list, now).today), order);
  assert.deepEqual(ids(monthSchedule(list, '2026-12-26').entries.map(row => row.note)), order);
});
