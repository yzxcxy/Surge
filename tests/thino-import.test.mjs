import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatThinoDate, thinoSettingsFromPluginData, thinoTargetPath, thinoFileTemplate, thinoMemoBlock, insertThinoMemo } from '../obsidian/thino.mjs';

const settings = thinoSettingsFromPluginData({
  MemoSaveLocation: 'JOURNAL',
  DefaultTimePrefix: 'HH:mm:ss',
  JournalSettings: { granularity: 'year', headingDateFormat: 'YYYY-MM-DD dddd', yearly: { folder: 'inbox/Thino', format: 'YYYY' } }
});

test('Thino settings resolve journal target files and templates', () => {
  const timestamp = new Date(2026, 3, 11, 9, 8, 7).getTime();
  assert.equal(settings.granularity, 'year');
  assert.equal(settings.folder, 'inbox/Thino');
  assert.equal(thinoTargetPath(timestamp, settings), 'inbox/Thino/2026.md');
  assert.equal(formatThinoDate(timestamp, 'YYYY-MM-DD dddd'), '2026-04-11 星期六');
  const template = thinoFileTemplate(timestamp, 'year');
  assert.match(template, /^---\ncreated: 2026-01-01T00:00\nupdated: 2026-12-31T23:59\n---\n$/);
  const daily = thinoSettingsFromPluginData({ JournalSettings: { granularity: 'day', daily: { folder: '日记/Thino', format: 'YYYY-MM-DD' } } });
  assert.equal(thinoTargetPath(timestamp, daily), '日记/Thino/2026-04-11.md');
});

test('Thino memo blocks preserve multiline content with tabs', () => {
  const timestamp = new Date(2026, 3, 11, 9, 8, 7).getTime();
  assert.equal(thinoMemoBlock(timestamp, '单行随笔 #想法', settings), '- 09:08:07 单行随笔 #想法');
  assert.equal(thinoMemoBlock(timestamp, '第一行\n\n第二行', settings), '- 09:08:07\n\t第一行\n\t\n\t第二行');
});

test('memos are inserted into the matching date section and new dates stay sorted', () => {
  const base = `---\ncreated: 2026-01-01T00:00\nupdated: 2026-12-31T23:59\n---\n## 2026-04-11 星期六\n\n- 08:00:00 旧随笔\n\n## 2026-04-20 星期一\n\n- 10:00:00 后面的随笔`;
  const ts = new Date(2026, 3, 11, 9, 8, 7).getTime();
  const updated = insertThinoMemo(base, ts, '新随笔', settings);
  assert.match(updated, /## 2026-04-11 星期六\n\n- 08:00:00 旧随笔\n- 09:08:07 新随笔\n\n## 2026-04-20 星期一/);
  const older = new Date(2026, 3, 5, 7, 6, 5).getTime();
  const sorted = insertThinoMemo(updated, older, '更早的随笔', settings);
  assert.ok(sorted.indexOf('## 2026-04-05 星期日') < sorted.indexOf('## 2026-04-11 星期六'));
  assert.ok(sorted.includes('- 07:06:05 更早的随笔'));
  const next = insertThinoMemo(sorted, new Date(2026, 4, 1, 12, 0, 0).getTime(), '五月随笔', settings);
  assert.ok(next.indexOf('## 2026-05-01 星期五') > next.indexOf('## 2026-04-20 星期一'));
  assert.ok(next.endsWith('\n'));
});
