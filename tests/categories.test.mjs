import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareChanges } from '../web/changes.mjs';
import { materialize, reencryptOps } from '../web/core.mjs';
import { newFolder, archivedCategories, planCategoryArchive, unarchiveUndo } from '../web/categories.mjs';
import { runReadTool } from '../web/library-tools.mjs';

const makeKey = () => crypto.subtle.generateKey({name:'AES-GCM', length:256}, false, ['encrypt','decrypt']);
const folder = '旅行手记';
const entry = (title, overrides = {}) => ({
  id:crypto.randomUUID(), fields:{folder, title, body:'原文', updatedAt:50, ...overrides}
});

async function library(initial) {
  const actor = crypto.randomUUID();
  let key = await makeKey(), ops = [], state = { notes:new Map(), maxClock:0 };
  const save = async (changes, by = actor) => {
    const batch = await prepareChanges(state.notes, changes, key, by, state.maxClock);
    ops.push(...batch.ops);
    state = await materialize([...ops].reverse(), key);
    return state.notes;
  };
  const rekey = async () => {
    const next = await makeKey();
    ops = await reencryptOps(ops, key, next);
    key = next;
    state = await materialize(ops, key);
    return state.notes;
  };
  return { notes:await save(initial), save, rekey };
}

test('整组归档在重载、乱序合并、换密钥后只恢复同一批次，保留原内容、置顶和时间', async () => {
  const first = newFolder(folder, true), duplicate = newFolder(folder);
  const note = entry('原始标题', {kind:'note', pinned:true, body:'- [ ] 原始标题', background:'sky'});
  const map = entry('脑图', {kind:'mindmap'});
  const draft = entry('未保存');
  const skipped = [
    draft, entry('单独归档',{archived:true}), entry('回收站',{deleted:true}), entry('清除',{purged:true}),
    entry('待办',{kind:'todo',reminderAt:1234}), entry('旧待办',{body:'- [ ] 旧待办'}),
    entry('随笔',{kind:'memo'}), entry('其他',{folder:'计划'})
  ];
  const { notes, save, rekey } = await library([first, duplicate, note, map, ...skipped]);
  const search = items => runReadTool('surge_search', {query:'原始标题'}, items).results;
  assert.equal(search(notes).length, 1);
  const plan = planCategoryArchive(notes,folder,{draftId:draft.id});
  assert.equal(plan.count,2);
  assert.equal(plan.expected.size,4);
  await save(plan.changes);
  const archived = await rekey();
  const group = archivedCategories(archived).get(folder);
  assert.equal(group.markers.length,2);
  assert.deepEqual(group.members.map(n => n.id).sort(),[note.id,map.id].sort());
  assert.equal(planCategoryArchive(archived,folder),null);
  assert.equal(search(archived).length,0);
  for (const row of skipped) assert.deepEqual(archived.get(row.id),notes.get(row.id));
  const restored = await save(planCategoryArchive(archived,folder,{restore:true}).changes,crypto.randomUUID());
  assert.equal(archivedCategories(restored).size,0);
  assert.equal(search(restored).length,1);
  assert.equal(restored.get(first.id).pinned,true);
  for (const row of [note,map]) {
    const before = notes.get(row.id), after = restored.get(row.id);
    assert.deepEqual({...after, stamps:before.stamps},before);
    assert.deepEqual(after.stamps.body,before.stamps.body);
    assert.deepEqual(after.stamps.updatedAt,before.stamps.updatedAt);
  }
  for (const row of skipped) assert.deepEqual(restored.get(row.id),notes.get(row.id));
});

test('无分类记录的旧笔记也能整组归档，随后移走、删除、单独重新归档的笔记不随组恢复', async () => {
  const [moved,deleted,rearchived,edited] = ['移走','删除','另存','修改'].map(title => entry(title));
  const { notes, save } = await library([moved,deleted,rearchived,edited]);
  const archived = await save(planCategoryArchive(notes,folder).changes);
  assert.equal(archivedCategories(archived).get(folder).members.length,4);
  const current = await save([
    {id:moved.id,fields:{folder:'其他'}}, {id:deleted.id,fields:{deleted:true}},
    {id:rearchived.id,fields:{archived:false}}, {id:rearchived.id,fields:{archived:true}},
    {id:edited.id,fields:{body:'修订内容'}}
  ],crypto.randomUUID());
  const plan = planCategoryArchive(current,folder,{restore:true});
  assert.equal(plan.count,1);
  const restored = await save(plan.changes);
  for (const row of [moved,deleted,rearchived]) assert.deepEqual(restored.get(row.id),current.get(row.id));
  assert.equal(restored.get(edited.id).body,'修订内容');
  assert.equal(restored.get(edited.id).archived,false);
});

test('空分类可重复归档、恢复，无效分类不创建记录', async () => {
  const {notes, save} = await library([newFolder(folder)]);
  assert.equal(planCategoryArchive(notes,'其他'),null);
  assert.equal(planCategoryArchive(notes,folder,{restore:true}),null);
  let state = notes;
  for (let i=0; i<2; i++) {
    state = await save(planCategoryArchive(state,folder).changes);
    assert.equal(archivedCategories(state).get(folder).members.length,0);
    state = await save(planCategoryArchive(state,folder,{restore:true}).changes);
    assert.equal(archivedCategories(state).size,0);
    assert.equal(state.size,1);
  }
});

test('同时归档使用稳定顺序，标记和数量分批到达时不允许用上一批的数量恢复', async () => {
  const records = Array.from({length:5}, (_,i) => entry('行程' + i));
  const marker = newFolder(folder);
  const key = await makeKey(), actor = crypto.randomUUID(), other = crypto.randomUUID();
  const base = await prepareChanges(new Map(),[marker,...records],key,actor,0);
  const archive = (state,by,clock) =>
    prepareChanges(state,planCategoryArchive(state,folder).changes,key,by,clock);
  const a = await archive(base.next,actor,base.clock);
  const b = await archive(new Map([...base.next].reverse()),other,base.clock);
  const merged = await materialize([...base.ops,...b.ops,...a.ops],key);
  assert.equal(archivedCategories(merged.notes).get(folder).members.length,5);
  const restored = await prepareChanges(a.next,
    planCategoryArchive(a.next,folder,{restore:true}).changes,key,actor,a.clock);
  const single = await prepareChanges(restored.next,records.slice(1).map(({id}) =>
    ({id,fields:{archived:true}})),key,actor,restored.clock);
  const state = new Map([...restored.next,...single.next]);
  const next = await archive(state,actor,single.clock);
  const ops = [...base.ops,...a.ops,...restored.ops,...single.ops,...next.ops];
  const partial = await materialize(ops.filter(op => op.clock <= a.clock ||
    op.noteId !== marker.id || op.field !== 'background'),key);
  assert.equal(archivedCategories(partial.notes).get(folder).incomplete,true);
  assert.equal(planCategoryArchive(partial.notes,folder,{restore:true}),null);
  const complete = await materialize(ops.reverse(),key);
  assert.equal(planCategoryArchive(complete.notes,folder,{restore:true}).count,1);
});

test('批量取消归档后撤销会恢复原分组，混选的单独归档项仍在组外', async () => {
  const entries = [entry('车票'),entry('民宿'),entry('通行证',{archived:true})];
  const {notes,save} = await library(entries);
  const original = await save(planCategoryArchive(notes,folder).changes);
  const before = [entries[0],entries[2]].map(({id}) => ({id,fields:{archived:true,updatedAt:50}}));
  const undo = unarchiveUndo(archivedCategories(original),before);
  const after = await save(before.map(({id}) => ({id,fields:{archived:false,updatedAt:300}})));
  assert.equal(archivedCategories(after).get(folder).members.length,1);
  const restored = await save(undo);
  const members = archivedCategories(restored).get(folder).members;
  assert.deepEqual(members.map(n => n.id).sort(),entries.slice(0,2).map(n => n.id).sort());
  for (const row of entries) {
    assert.equal(restored.get(row.id).updatedAt,50);
    assert.equal(restored.get(row.id).archived,true);
  }
});
