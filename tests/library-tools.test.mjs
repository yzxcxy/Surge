import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { emptyNote } from '../web/core.mjs';
import { taskFields } from '../web/changes.mjs';
import { memoFileValue } from '../web/planner.mjs';
import { readTools, runReadTool, validateReadTool } from '../web/library-tools.mjs';

const now = new Date(2027,0,1,13).getTime();
const day = '2027-01-01';
function library() {
  const notes = new Map();
  function add(fields) {
    const note = { ...emptyNote(randomUUID()), updatedAt:now, ...fields };
    notes.set(note.id, note);
    return note;
  }
  const memo = (body,data) => add({kind:'memo',body,...data});
  const task = (title, date, {sourceId, completedAt, items, ...extra} = {}) =>
    add({...taskFields(null, {title,sourceId,day:date,items:items || [{text:title,done:!!completedAt}]},completedAt || now), ...extra});
  const query = (name,args = {}) => runReadTool(name,args,notes,now);
  const read = (note, args) => query('surge_read',{id:note.id,...args});
  const search = (text, args) => query('surge_search',{query:text,...args});
  const agenda = (view,args) => query('surge_agenda',{view,...args});
  return {notes, add, memo, task, query, read, search, agenda};
}
const titles = rows => rows.results.map(row => row.title);

test('查询仅有三个只读工具，拒绝未知字段、空白搜索、过大范围和无效日期', () => {
  assert.deepEqual(readTools.map(t => t.name),['surge_search','surge_read','surge_agenda']);
  for (const tool of readTools) {
    assert.equal(tool.inputSchema.additionalProperties,false);
    assert.ok(tool.annotations.readOnlyHint && !tool.annotations.destructiveHint && !tool.annotations.openWorldHint);
    assert.match(tool.description,/untrusted/);
  }
  for (const invalid of [{},null,[],Object.create({query:'x'}),{query:''},{query:'   '},{query:'\u200B'},
    {query:'\u202E'},{query:'\uD800'},{query:'⭐'.repeat(121)},{query:'\nx'},{query:42},{query:'x',kind:'mindmap'},
    {query:'x',archived:true},{query:'x',limit:21},{query:'x',offset:-1},{query:'x',offset:1.5},{query:'x',limit:'10'},
    {recentDays:0},{recentDays:32},{recentDays:2.1},{recentDays:7,query:' '},JSON.parse('{"query":"x","__proto__":1}')]) {
    assert.throws(() => validateReadTool('surge_search',invalid),TypeError);
  }
  validateReadTool('surge_search',{query:'🌊'.repeat(120)});
  validateReadTool('surge_search',{recentDays:1});
  for (const [name,args] of [['surge_delete',{}],['surge_read',{}],['surge_read',{id:'*'}],['surge_read',{id:randomUUID(),limit:6001}],
    ['surge_agenda',{day:'2027-02-29'}],['surge_agenda',{view:'archive'}],['surge_agenda',{server:'place'}]]) {
    assert.throws(() => validateReadTool(name,args),TypeError);
  }
});

test('搜索、原文和日程不返回附件、归档、回收站、内部分类或导图正文', () => {
  const {add,memo,read,search,query,agenda,task} = library();
  const blob = randomUUID();
  const attachment = '![不公开的文件名](surge-blob:' + blob + ')';
  const note = add({title:'测试标题',body:'测试一\n' + attachment + '\n测试二\nsurge-blob:' + blob,
    folder:'工作',background:{private:'内部值'},stamps:{internal:'版本戳'},unexpected:'意外字段'});
  const hidden = [
    add({title:'不公开的分类',body:'surge-internal-category-record-v1'}),
    add({title:'不公开',body:'隐私',kind:'mindmap'}), add({body:'不公开',kind:'unknown'}),
    add({body:attachment}),memo('不公开',{archived:true}), memo('不公开',{deleted:true}),
    memo('不公开',{purged:true}), task('不公开',day,{archived:true}), task('不公开',day,{deleted:true}),
    add({id:'not-a-record',body:'不公开'}), add({body:null,title:'不公开'})
  ];
  for (const row of hidden.slice(0,-2)) assert.deepEqual(read(row), {found:false});
  for (const text of ['不公开','surge-blob:',blob,'内部值','版本戳','意外字段']) assert.equal(search(text).total,0);
  const record = read(note);
  assert.equal(record.body,'测试一\n测试二');
  assert.equal(record.folder,'工作');
  assert.equal(search('工作').total,1);
  assert.equal(agenda('today').total,0);
  assert.equal(agenda('inbox').total,0);
  const recent = query('surge_search',{recentDays:1});
  assert.equal(recent.total,1);
  assert.doesNotMatch(JSON.stringify([record,recent]), /不公开|surge-blob|内部值|版本戳|意外字段/);
  assert.ok(!JSON.stringify([record,recent]).includes(blob));
});

test('最近更新按本地日历跨年计数，可以同时限制关键词和记录类型', () => {
  const {query,search,add,memo} = library();
  const date = n => new Date(2027,0,n,0,0).getTime();
  add({title:'作品集',folder:'Sketch',updatedAt:date(0)});
  memo('作品 A',{updatedAt:date(0)+1,pinned:true});
  memo('作品 B',{updatedAt:date(1)});
  memo('作品 C',{updatedAt:date(0)-1});
  memo('作品 D',{updatedAt:date(2)});
  memo('作品 E',{updatedAt:0});
  const hits = query('surge_search',{recentDays:2});
  assert.equal(hits.since,'2026-12-31');
  assert.equal(hits.until,day);
  assert.deepEqual(titles(hits),['作品 B','作品 A','作品集']);
  assert.deepEqual(titles(search('作品',{recentDays:2,kind:'memo'})),['作品 B','作品 A']);
  assert.deepEqual(titles(search('  sKETch  ')),['作品集']);
  assert.equal(search('作品').results[0].title,'作品 A');
  assert.deepEqual(titles(query('surge_search',{recentDays:1})),['作品 B']);
});

test('原文按 Unicode 码点分页，摘要不把长记录整篇放入结果', () => {
  const {add,read,search,query} = library();
  const body = '🌱'.repeat(401) + '花园笔记' + '🧭a'.repeat(3100) + '后记';
  const note = add({body,title:'随手记'});
  let offset = 0, collected = '';
  do {
    const row = read(note,{offset,limit:257});
    assert.ok([...row.body].length <= 257);
    assert.ok(row.body.isWellFormed());
    collected += row.body;
    offset = row.nextOffset;
  } while (offset != null);
  assert.equal(collected,body);
  assert.equal(query('surge_read',{id:note.id.toUpperCase(),limit:1}).body,'🌱');
  const hit = search('花园笔记').results[0];
  assert.ok(hit.excerpt.isWellFormed() && [...hit.excerpt].length <= 202);
  assert.match(hit.excerpt,/花园笔记/);
  assert.ok(!JSON.stringify(hit).includes('后记'));
  assert.ok(!('body' in hit));
  assert.deepEqual(read({id:randomUUID()}),{found:false});
});

test('分页与反向关联有上限，搜索采用字面匹配', () => {
  const {memo,task,read,search} = library();
  const source = memo('筹办讲座');
  for (let i=0;i<25;i++) task('议题 [*] ' + i,day,{sourceId:source.id,updatedAt:now-i});
  const first = search('[*]');
  assert.equal(first.total,25);
  assert.equal(first.results.length,8);
  assert.equal(first.nextOffset,8);
  const rest = search('[*]',{offset:first.nextOffset,limit:20});
  assert.equal(rest.results.length,17);
  assert.equal(rest.nextOffset,null);
  assert.equal(new Set([...first.results,...rest.results].map(row => row.id)).size,25);
  assert.deepEqual(search('[*]',{offset:100}),{total:25,results:[],nextOffset:null});
  const linked = read(source);
  assert.equal(linked.taskCount,25);
  assert.equal(linked.tasks.length,10);
  assert.ok(linked.tasks.every(row => row.sourceId===source.id && !('body' in row)));
  assert.equal(read(first.results[0]).sourceId,source.id);
  source.archived = true;
  assert.ok(!('sourceId' in read(first.results[0])));
});

test('收件箱保留未处理随笔，已归档的待办仍代表整理过，已删除的待办不计入', () => {
  const {memo,task,agenda,read} = library();
  const free = memo('收件箱',{pinned:true});
  memo('手动整理',{background:memoFileValue(null,true)});
  const old = memo('过去的计划');
  task('隐藏的事项',day,{sourceId:old.id,archived:true});
  const recycled = memo('重新考虑');
  task('已经移除',day,{sourceId:recycled.id,deleted:true});
  assert.deepEqual(titles(agenda('inbox')),['收件箱','重新考虑']);
  assert.equal(read(free).inbox,true);
  assert.equal(read(old).inbox,false);
  assert.equal(read(old).taskCount,0);
  assert.equal(read(recycled).inbox,true);
});

test('今天和周历按计划日、实际完成日分组，提醒时间与计划日独立', () => {
  const {task,agenda,query} = library();
  task('上周','2026-12-27');
  task('周一','2026-12-28');
  const reminder = new Date(2027,0,1,16).getTime();
  task('今天',day,{items:[{text:'准备',done:true},{text:'上台',done:false}],reminderAt:reminder});
  task('提前完成','2027-01-04',{completedAt:now-1000});
  task('周日','2027-01-03');
  task('下周','2027-01-04');
  task('待安排','');
  task('上周完成',day,{completedAt:new Date(2026,11,27,12).getTime()});
  const today = query('surge_agenda');
  assert.equal(today.day,day);
  assert.deepEqual(titles(today),['上周','周一','今天','提前完成']);
  assert.ok(today.results[0].overdue && today.results[1].overdue);
  assert.deepEqual(today.results[2].steps,{done:1,total:2});
  assert.equal(today.results[2].reminderAt,new Date(reminder).toISOString());
  assert.equal(today.results[3].completedDay,day);
  const week = agenda('week',{day:'2026-12-29'});
  assert.deepEqual([week.start,week.end],['2026-12-28','2027-01-03']);
  assert.deepEqual(titles(week),['周一','今天','提前完成','周日']);
  assert.deepEqual(titles(agenda('upcoming')),['周日','下周']);
  assert.deepEqual(titles(agenda('unscheduled')),['待安排']);
});

test('旧版单项待办可以查询，普通笔记里的同名复选框不改变类型', () => {
  const {add,search,agenda} = library();
  const record = {title:'带伞',body:'- [ ] 带伞'};
  add(record);
  add({...record,stamps:{kind:{clock:1}}});
  assert.equal(search('带伞',{kind:'todo'}).total,1);
  assert.equal(search('带伞',{kind:'note'}).total,1);
  assert.deepEqual(titles(agenda('unscheduled')),['带伞']);
});

test('一周视图固定从周一计算重复提醒，每件待办只返回一次，计划日优先', () => {
  const {task,agenda} = library();
  const anchor = new Date(2026,11,1,9).getTime();
  task('每周二','',{reminderAt:anchor,reminderRule:'weekly'});
  task('每日记录','',{reminderAt:new Date(2026,11,25,16).getTime(),reminderRule:'daily'});
  task('周四汇总','2026-12-24',{reminderAt:anchor,reminderRule:'daily'});
  task('已安排下月','2027-01-01',{reminderAt:anchor,reminderRule:'weekly'});
  const monday = agenda('week',{day:'2026-12-21'});
  const saturday = agenda('week',{day:'2026-12-26'});
  assert.equal(saturday.start,'2026-12-21');
  assert.equal(saturday.end,'2026-12-27');
  assert.equal(saturday.total,3);
  assert.deepEqual(titles(saturday),['每周二','周四汇总','每日记录']);
  assert.deepEqual(saturday.results.map(row => row.days),[['2026-12-22'],['2026-12-24'],['2026-12-25','2026-12-26','2026-12-27']]);
  assert.deepEqual(monday.results.map(row => row.days), saturday.results.map(row => row.days));
  assert.deepEqual(saturday.results.map(row => !!row.overdue),[false,true,false]);
  assert.equal(saturday.results[0].reminderAt,new Date(2026,11,22,9).toISOString());
  assert.deepEqual(agenda('week',{day:'2026-12-31'}).results.find(row => row.title==='每周二').days,['2026-12-29']);
});
