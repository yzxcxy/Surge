import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MAX_PROPOSAL_BYTES, parseProposal } from '../web/proposals.mjs';

const sourceId = '704FDCA9-92B7-470F-9EDB-2CA6DC4B4625';
const todo = { type: 'todo', title: '订门票' };
const memo = { type: 'memo', body: '想法' };
const encode = (...actions) => JSON.stringify({ version: 1, actions });

test('说明中的计划文件示例是可拖入预览的纯 JSON', () => {
  const guide = readFileSync(new URL('../docs/codex.md', import.meta.url), 'utf8');
  const sample = guide.match(/```json\n([\s\S]*?)\n```/)?.[1];
  assert.ok(sample?.trimStart().startsWith('{'));
  assert.ok(Buffer.byteLength(sample, 'utf8') <= MAX_PROPOSAL_BYTES);
  const plan = parseProposal(sample);
  assert.deepEqual(plan, JSON.parse(sample));
  assert.deepEqual(plan.actions.map(action => action.type), ['memo', 'todo', 'todo']);
});

test('提案保留随笔换行、清单顺序和日期，来源 UUID 转为小写', () => {
  const input = encode(
    { type: 'memo', body: '  记录 👩‍🎨\r\nHe said: "go"\\  ' },
    { type: 'todo', title: '  出发 ', items: ['  一 ', '二'], day: '2028-02-29', sourceId },
    todo
  );
  const expected = { version: 1, actions: [
    { type: 'memo', body: '记录 👩‍🎨\nHe said: "go"\\' },
    { type: 'todo', title: '出发', items: ['一', '二'], day: '2028-02-29', sourceId: sourceId.toLowerCase() },
    todo
  ] };
  assert.deepEqual(parseProposal(input), expected);
  assert.deepEqual(parseProposal('\uFEFF ```JSON\r\n' + input + '\r\n```\n'), expected);
  assert.deepEqual(parseProposal(JSON.stringify(expected)), expected);
});

test('rejects ambiguous envelopes, repeated keys, wrappers and partial JSON', () => {
  const good = encode(memo);
  for (const input of [
    null, 1, {}, [], '', ' \n ', 'null', '[]', '42', '\f' + good, good + good, '说明\n' + good,
    '```js\n' + good + '\n```', '```json\n' + good, '```json\n' + good + '\n```\n解释',
    '{"version":"1","actions":[]}', '{"version":2,"actions":[]}', '{"actions":[null]}',
    '{"version":1,"actions":[{"type":"memo","body":"ok"}],"commit":true}',
    '{"version":1,"version":1,"actions":[{"type":"memo","body":"ok"}]}',
    '{"version":1,"actions":[{"type":"delete","t\\u0079pe":"memo","body":"ok"}]}',
    '{"version":1,"actions":[{"type":"memo","body":"ok","__proto__":{}}]}'
  ]) assert.throws(() => parseProposal(input), /[\u4e00-\u9fff]/);
});

test('AI 仅能提议新增，不接收改删、路径、提醒、执行指令或额外字段', () => {
  for (const action of [null, [], 'memo', 42, {}, { type: 'delete' }, { type: 'update' },
    { type: 'exec', code: 'no' }, { ...memo, title: 'x' }, { ...memo, sourceId },
    { ...todo, id: sourceId }, { ...todo, done: true }, { ...todo, reminderAt: 1 },
    { ...todo, deleted: false }, { ...todo, path: '/tmp' }, { ...todo, body: 'x' },
    { type: 'memo', body: {} }, { type: 'todo', title: ['x'] }
  ]) assert.throws(() => parseProposal(encode(memo, action)), /第 2 项/);
});

test('limits apply before parsing, in UTF-8 bytes and Unicode code points', () => {
  const good = encode(memo);
  const padded = good.padEnd(MAX_PROPOSAL_BYTES - (Buffer.byteLength(good) - good.length));
  assert.equal(Buffer.byteLength(padded), 65536);
  assert.doesNotThrow(() => parseProposal(padded));
  assert.throws(() => parseProposal(padded + ' '), /64 KiB/);
  assert.throws(() => parseProposal(encode(...Array(6).fill({ ...memo, body: '中'.repeat(4000) }))), /64 KiB/);
  assert.throws(() => parseProposal(encode()), /1 至 20/);
  assert.doesNotThrow(() => parseProposal(encode(...Array(20).fill(todo))));
  assert.throws(() => parseProposal(encode(...Array(21).fill(todo))), /1 至 20/);
  assert.doesNotThrow(() => parseProposal(encode(
    { ...memo, body: '😀'.repeat(4000) },
    { ...todo, title: '🎉'.repeat(160), items: Array(30).fill('字'.repeat(240)) }
  )));
  assert.throws(() => parseProposal(encode({ ...memo, body: '😀'.repeat(4001) })), /4000/);
  assert.throws(() => parseProposal(encode({ ...todo, title: 'a'.repeat(161) })), /160/);
  assert.throws(() => parseProposal(encode({ ...todo, title: ' ' + 'a'.repeat(160) })), /160/);
  assert.throws(() => parseProposal(encode({ ...todo, items: ['a'.repeat(241)] })), /240/);
  for (const items of [null, [], 'step', [{}], [1], [''], Array(31).fill('step')]) {
    assert.throws(() => parseProposal(encode({ ...todo, items })), /步/);
  }
});

test('strict calendar days and source identifiers without timezone conversion', () => {
  for (const day of ['', '0000-01-01', '2026-02-29', '2026-4-1', '2024-04-31', '2024-04-01T12:00', '明天', 123, null, {}]) {
    assert.throws(() => parseProposal(encode({ ...todo, day })), /日期/);
  }
  for (const bad of ['', 'uuid', 'a'.repeat(36), ' ' + sourceId, [sourceId], 0, null]) {
    assert.throws(() => parseProposal(encode({ ...todo, sourceId: bad })), /UUID/);
  }
});

test('plain text must be visible and cannot introduce stored markup or extra checklist rows', () => {
  for (const bad of [
    '', '\u3000', '\u2800', '\u200d', '\uFE0F', '\u0300', 'x\u0000', '\tname', '\rx', 'a\u2069', 'x\uFEFF',
    'a\u2028b', 'x\u202e', 'x\u200b', '\ud800', 'surge-internal-category-record-v1',
    'SURGE-blob:' + sourceId, '![file](surge-blob:' + sourceId + ')', 'surge-vault-v1',
    '<img src=x onerror=alert(1)>', '<ScRiPt>bad()</script>', 'javascript:alert(1)', '```js', 'data:text/html,hi'
  ]) {
    assert.throws(() => parseProposal(encode({ ...memo, body: bad })));
    assert.throws(() => parseProposal(encode({ ...todo, title: bad })));
    assert.throws(() => parseProposal(encode({ ...todo, items: [bad] })));
  }
  assert.throws(() => parseProposal(encode({ ...todo, title: '标题\n- [x] 多一项' })), /一行/);
  assert.throws(() => parseProposal(encode({ ...todo, items: ['步骤\r\n- [ ] 多一项'] })), /一行/);
  assert.doesNotThrow(() => parseProposal(encode({ ...memo, body: '温度 < 30 ℃，完成度 > 80%' })));
});
