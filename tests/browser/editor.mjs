import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const card = (page, title) => page.locator('.note-card').filter({ has: page.locator('h3', { hasText: title }) });
const closed = (page, selector) => page.locator(selector).waitFor({ state: 'hidden' });
const outline = page => page.locator('#mindmap-items input');

async function reopen(page, title) {
  await page.click('#back');
  await closed(page, '#editor');
  await page.reload();
  await card(page, title).click();
}

export async function failWrite(page, store, at = 1) {
  await page.evaluate(([store, at]) => {
    const put = IDBObjectStore.prototype.put;
    let count = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === store && ++count === at) {
        IDBObjectStore.prototype.put = put;
        throw new DOMException('No room', 'QuotaExceededError');
      }
      return put.apply(this, args);
    };
  }, [store, at]);
}

async function operationCount(page) {
  return page.evaluate(async () => {
    const { openDb, allOps } = await import('/db.mjs');
    const db = await openDb();
    try { return (await allOps(db)).length; }
    finally { db.close(); }
  });
}

async function checkRichNote(page) {
  assert.equal(await page.inputValue('#note-title'), '活动资料');
  assert.equal(await page.textContent('#note-folder-label'), '读书会');
  assert.equal(await page.textContent('#note-body h2'), '复盘 q /');
  assert.equal(await page.textContent('#note-body strong'), '收集资料');
  assert.equal(await page.textContent('#note-body td'), '一|二');
  assert.doesNotMatch(await page.textContent('#note-body'), /\*{4}/, 'Empty formatting leaked into the note');
  const checks = page.locator('#note-body input[type=checkbox]');
  assert.deepEqual(await checks.evaluateAll(items => items.map(item => item.checked)), [false, true]);
}

async function richNote(page) {
  const keys = page.keyboard;
  await page.click('#add-folder');
  await page.fill('#folder-name', '读书会');
  await page.click('#folder-save');
  await closed(page, '#folder-dialog');
  await page.click('#new-note');
  await page.fill('#note-title', '活动资料');
  await page.click('#note-body');
  await keys.type('## ');
  await keys.insertText('复盘 q /');
  await keys.press('Enter');
  await keys.insertText('收集资料');
  for (let i = 0; i < 4; i++) await keys.press('Shift+ArrowLeft');
  await page.click('#show-format');
  await page.click('[data-format=bold]');
  const bold = page.locator('#note-body :is(b,strong)');
  assert.equal(await bold.textContent(), '收集资料');
  await page.click('#edit-undo');
  assert.equal(await bold.count(), 0);
  await page.click('#edit-redo');
  assert.equal(await bold.textContent(), '收集资料');
  await page.click('#hide-format');
  await page.click('#note-body p');
  await keys.press('Enter');
  await keys.type('- ');
  await keys.insertText('看原文');
  await keys.press('Enter');
  await keys.insertText('找出处');
  await keys.press('Tab');
  assert.equal(await page.textContent('#note-body ul ul li'), '找出处');
  await keys.press('Shift+Tab');
  assert.equal(await page.locator('#note-body ul ul li').count(), 0);
  await keys.press('Enter');
  await keys.press('Enter');
  await page.click('[data-insert=task]');
  await keys.insertText('开会前发链接');
  await keys.press('Enter');
  await keys.insertText('收反馈');
  await keys.press('Enter');
  await keys.press('Enter');
  await keys.insertText('结束');
  await keys.press('Enter');
  await page.click('#show-format');
  await page.click('[data-insert=table]');
  await keys.insertText('一|二');
  await page.click('#hide-format');
  await page.locator('#note-body input[type=checkbox]').last().check();
  await reopen(page, '活动资料');
  await checkRichNote(page);

  await page.click('#note-to-task');
  const items = page.locator('#todo-edit-items input[type=text]');
  assert.deepEqual(await items.evaluateAll(rows => rows.map(row => row.value)), ['看原文', '找出处', '开会前发链接']);
  await page.click('#todo-done');
  await page.locator('#note-links .related-task').waitFor();
  await page.fill('#note-title', '修订资料');
  await page.fill('#note-body', '修订段落');
  await reopen(page, '修订资料');
  await page.click('#more');
  await page.click('#history-note');
  const restore = page.locator('#history-list article', { hasText:'活动资料' }).first().locator('button');
  await restore.waitFor();
  // A full disk halfway through restoring the title and body must allow a retry.
  const beforeRestore = await operationCount(page);
  await failWrite(page, 'ops', 2);
  await restore.click();
  await page.locator('#history-error', { hasText:'保存失败' }).waitFor();
  assert.equal(await operationCount(page), beforeRestore, 'Partial history restore');
  assert.equal(await page.inputValue('#note-title'), '修订资料');
  assert.equal(await page.textContent('#note-body'), '修订段落');
  await restore.click();
  await closed(page, '#history');
  await reopen(page, '活动资料');
  await checkRichNote(page);
  await page.locator('#note-links .related-task').click();
  assert.equal(await items.last().inputValue(), '开会前发链接');
  await page.click('#todo-close');
  await page.click('#back');
  await closed(page, '#editor');
}

async function chooseFile(page, selector, name, mimeType, buffer) {
  const chooser = page.waitForEvent('filechooser');
  await page.click(selector);
  await (await chooser).setFiles({ name, mimeType, buffer });
}

async function imageAction(page, image, action) {
  await image.evaluate(async node => {
    await node.decode();
    node.scrollIntoView({ block:'center', behavior:'instant' });
    // The document hides contextual controls on scroll.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await image.click();
  await page.click('[data-attachment-action="' + action + '"]');
}

async function attachments(page) {
  const contents = '会议摘记\n第 2 章 & 第 3 章';
  await page.click('#new-note');
  await page.fill('#note-title', '附件回顾');
  await page.click('#note-body');
  await page.keyboard.insertText('原始说明');
  await page.keyboard.press('Enter');
  await chooseFile(page, '[data-insert=file]', '讲义.txt', 'text/plain', Buffer.from(contents));
  const file = page.locator('#note-body .rich-attachment a');
  await file.waitFor();
  await page.click('[data-insert=image]');
  const icon = await readFile(new URL('../../web/icon-192.png', import.meta.url));
  await chooseFile(page, '#image-from-album', '随笔.png', 'image/png', icon);
  await imageAction(page, page.locator('#note-body img'), 'caption');
  await page.fill('.attachment-caption-input', '今天');
  // Back immediately, without an explicit Enter or a separate blur.
  await reopen(page, '附件回顾');
  assert.equal(await page.textContent('#note-body figcaption'), '今天');
  await page.click('[data-insert=mindmap]');
  const rows = outline(page);
  await rows.first().fill('现场 & 讨论');
  await rows.first().press('Enter');
  await rows.nth(1).fill('书单');
  await failWrite(page, 'blobs');
  await page.click('#mindmap-save');
  await page.locator('#mindmap-error', { hasText:'保存失败' }).waitFor();
  assert.equal(await rows.nth(1).inputValue(), '书单');
  assert.equal(await page.locator('#note-body img[alt="思维导图"]').count(), 0);
  await page.click('#mindmap-save');
  await closed(page, '#mindmap-dialog');
  const map = page.locator('#note-body img[alt="思维导图"]');
  await imageAction(page, map, 'mindmap');
  assert.equal(await rows.first().inputValue(), '现场 & 讨论');
  await rows.nth(1).fill('更新书单');
  await page.click('#mindmap-save');
  await reopen(page, '附件回顾');
  assert.equal(await page.textContent('#note-body figcaption'), '今天');
  assert.equal(await file.getAttribute('download'), '讲义.txt');
  assert.equal(await file.evaluate(async a => (await fetch(a.href)).text()), contents);
  await imageAction(page, map, 'mindmap');
  assert.equal(await rows.nth(1).inputValue(), '更新书单');
  await page.click('#mindmap-cancel');
  await page.click('#back');
  await closed(page, '#editor');
}

async function mapHistory(page) {
  const rows = outline(page);
  const history = async () => {
    await page.click('#mindmap-more');
    await page.click('#mindmap-history-note');
    await page.locator('#history').waitFor();
  };
  await page.setViewportSize({ width:390, height:844 });
  await page.click('#fab');
  await page.click('#create-mindmap-inline');
  await page.click('#mindmap-view-toggle');
  await rows.first().fill('活动导图');
  await rows.first().press('Enter');
  await rows.nth(1).fill('讨论');
  await rows.nth(1).press('Enter');
  await rows.nth(2).fill('路线');
  await rows.nth(2).press('Tab');
  await failWrite(page, 'ops');
  await page.click('#mindmap-save');
  await page.locator('#mindmap-error', { hasText:'保存失败' }).waitFor();
  assert.equal(await rows.nth(2).inputValue(), '路线');
  assert.equal(await card(page, '活动导图').count(), 0);
  await page.click('#mindmap-save');
  await closed(page, '#mindmap-dialog');
  // Reload to verify that a failed first save did not lose the mindmap kind.
  await page.reload();
  await card(page, '活动导图').click();
  await page.click('#mindmap-view-toggle');
  await rows.nth(2).fill('新路线');
  await history();
  await page.click('#history-close');
  assert.equal(await rows.nth(2).inputValue(), '新路线');
  await history();
  const previous = page.locator('#history-list article').filter({ hasText:'讨论' }).filter({ hasNotText:'新路线' }).first().locator('button');
  let warning;
  page.once('dialog', dialog => { warning = dialog.message(); return dialog.dismiss(); });
  await previous.click();
  assert.match(warning, /未保存/);
  assert.ok(await page.locator('#history').isVisible());
  assert.equal(await page.evaluate(() => window.surgeHandleBack()), true);
  await closed(page, '#history');
  assert.equal(await rows.nth(2).inputValue(), '新路线');
  await page.click('#mindmap-save');
  await card(page, '活动导图').click();
  const branch = page.locator('#mindmap-map-nodes [data-index="2"]');
  assert.equal(await branch.textContent(), '新路线');
  await history();
  await previous.click();
  await closed(page, '#history');
  assert.equal(await branch.textContent(), '路线');
  await page.click('#mindmap-cancel');
  await page.setViewportSize({ width:1280, height:860 });
}

async function categorize(page) {
  const selectPair = async () => {
    await card(page, '附件回顾').click({ button:'right' });
    await card(page, '活动导图').click();
  };
  await selectPair();
  await page.click('#batch-move');
  await page.selectOption('#move-folder', '读书会');
  const beforeMove = await operationCount(page);
  await failWrite(page, 'ops', 3);
  await page.click('#move-save');
  await page.locator('#move-error', { hasText:'保存失败' }).waitFor();
  assert.equal(await operationCount(page), beforeMove, 'Partial batch move');
  assert.equal(await page.inputValue('#move-folder'), '读书会');
  await page.click('#move-save');
  await closed(page, '#batch-bar');
  await page.reload();
  await page.click('#folders .folder-item');
  assert.equal(await page.locator('.note-card').count(), 3);
  await selectPair();
  await page.click('#batch-archive');
  await closed(page, '#batch-bar');
  assert.deepEqual(await page.locator('.note-card h3').allTextContents(), ['活动资料']);
  await page.click('#toast button');
  await card(page, '附件回顾').waitFor();
  await card(page, '活动导图').click();
  assert.equal(await page.textContent('#mindmap-map-nodes [data-index="2"]'), '路线');
  await page.click('#mindmap-cancel');
  await card(page, '附件回顾').click();
  assert.equal(await page.textContent('#note-folder-label'), '读书会');
  assert.equal(await page.textContent('#note-body figcaption'), '今天');
}

export async function testEditorRoundtrip(page) {
  await richNote(page);
  await attachments(page);
  await mapHistory(page);
  await categorize(page);
}
