import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { failWrite } from './editor.mjs';
import { read } from './integrity.mjs';

const png = await readFile(new URL('../../web/icon-192.png', import.meta.url));
const cardImages = '.memo-card .memo-images';
const waitForImages = (page, selector, count) => page.waitForFunction(([selector, count]) => {
  const images = [...document.querySelectorAll(selector + ' img')];
  return images.length === count && images.every(img => img.naturalWidth > 0);
}, [selector, count]);

async function choose(page, button, ...names) {
  const event = page.waitForEvent('filechooser');
  await page.click(button);
  const picker = await event;
  assert.ok(picker.isMultiple());
  await picker.setFiles(names.map(name => ({ name, mimeType:'image/png', buffer:png })));
}

async function storage(page) {
  return page.evaluate(async () => {
    const { openDb, getMeta, allBlobs } = await import('/db.mjs');
    const db = await openDb();
    try {
      return { draft:await getMeta(db, 'memoDraft'), photos:await getMeta(db, 'memoDraftImages'),
        blobs:(await allBlobs(db)).map(row => row.id) };
    } finally { db.close(); }
  });
}

export async function testMemoImages(page) {
  // Drop a valid photo and an unreadable one together. Keep the valid
  // image, allow its removal, and never save an empty memo.
  await page.evaluate(async () => {
    const dataTransfer = new DataTransfer();
    const png = await (await fetch('/icon-192.png')).blob();
    for (const content of [png, 'invalid']) dataTransfer.items.add(new File([content], '图.png', {type:'image/png'}));
    document.querySelector('#memo-input').dispatchEvent(new DragEvent('drop', {bubbles:true, cancelable:true, dataTransfer}));
  });
  await waitForImages(page, '#memo-images', 1);
  await page.locator('#toast', {hasText:'图片无法读取'}).waitFor();
  await page.locator('#draft-status', {hasText:'已保存'}).waitFor();
  await page.click('#memo-images .memo-remove-image');
  assert.ok(await page.isDisabled('#memo-submit'));
  await page.waitForFunction(async () => {
    const { openDb, getMeta } = await import('/db.mjs');
    const db = await openDb();
    try { return !(await getMeta(db, 'memoDraftImages')); } finally { db.close(); }
  });
  assert.deepEqual(await storage(page), { draft:undefined, photos:undefined, blobs:[] });

  await choose(page, '#memo-add-image', '日出.png', '日落.png');
  await waitForImages(page, '#memo-images', 2);
  await page.locator('#draft-status', {hasText:'已保存'}).waitFor();
  const draft = await storage(page);
  assert.ok(draft.draft && !draft.draft.includes('日出.png'));
  assert.ok(draft.photos && !draft.photos.includes('日出.png'));
  assert.deepEqual(draft.blobs, [], 'Draft photos must stay out of the sync queue');

  // A failed second blob write must roll back both the first photo and the memo.
  await failWrite(page, 'blobs', 2);
  await page.click('#memo-submit');
  await page.locator('#draft-status', {hasText:'保存失败'}).waitFor();
  assert.deepEqual(await storage(page), draft);
  assert.equal((await read(page)).ops.length, 0);
  await page.reload();
  await page.click('.sidebar [data-tab=memos]');
  await waitForImages(page, '#memo-images', 2);
  await page.fill('#memo-input', '挑一张照片');
  await page.press('#memo-input', 'Control+Enter');
  await waitForImages(page, cardImages, 2);
  assert.equal(await page.textContent('.memo-card-body'), '挑一张照片');
  const saved = await storage(page);
  assert.equal(saved.draft, undefined);
  assert.equal(saved.photos, undefined);
  assert.equal(saved.blobs.length, 2);
  const original = await read(page);
  const refs = [...original.records[0].body.matchAll(/!\[([^\]]+)\]\(surge-blob:([\da-f-]+)\)/g)];
  assert.deepEqual(refs.map(m => m[1]), ['日出.png','日落.png']);
  assert.deepEqual(refs.map(m => m[2]).sort(), saved.blobs);
  await page.locator(cardImages + ' img').first().click();
  assert.equal(await page.textContent('#image-name'), '日出.png');
  // Rebuild the underlying list while the gallery is open, as sync can do.
  await page.evaluate(() => document.querySelector('#search').dispatchEvent(new Event('input')));
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.textContent('#image-name'), '日落.png');
  await page.locator('#image-full').evaluate(img => img.decode());
  await page.keyboard.press('Escape');
  await page.locator('#image-viewer').waitFor({state:'hidden'});

  await page.click('.edit-memo');
  await waitForImages(page, '#memo-edit-images', 2);
  assert.equal(await page.inputValue('#memo-edit-text'), '挑一张照片');
  await page.locator('#memo-edit-images .memo-remove-image').first().click();
  await choose(page, '#memo-edit-add-image', '临时.png');
  await waitForImages(page, '#memo-edit-images', 2);
  page.once('dialog', dialog => dialog.accept());
  await page.click('#memo-edit-cancel');
  await page.locator('#memo-dialog').waitFor({state:'hidden'});
  assert.deepEqual(await storage(page), saved, 'Cancelled edit stored a photo');
  assert.deepEqual(await read(page), original);

  await page.click('.edit-memo');
  await page.locator('#memo-edit-images .memo-remove-image').last().click();
  await page.evaluate(async () => {
    const data = new DataTransfer();
    const png = await (await fetch('/icon-512.png')).blob();
    data.items.add(new File([png], '粘贴.png', {type:'image/png'}));
    document.querySelector('#memo-edit-text').dispatchEvent(new ClipboardEvent('paste', {
      bubbles:true, cancelable:true, clipboardData:data
    }));
  });
  await waitForImages(page, '#memo-edit-images', 2);
  await page.click('#memo-form [type=submit]');
  await page.locator('#memo-dialog').waitFor({state:'hidden'});
  await page.reload();
  await page.click('.sidebar [data-tab=memos]');
  await waitForImages(page, cardImages, 2);
  const body = (await read(page)).records[0].body;
  assert.ok(body.includes(refs[0][0]) && !body.includes(refs[1][0]) && body.includes('粘贴.png'));
  await page.click('.make-task');
  assert.equal(await page.inputValue('.todo-edit-row input[type=text]'), '挑一张照片');
  assert.ok(!(await page.textContent('#todo-source')).includes('surge-blob:'));
}

export async function testMobileMemoImages(page) {
  await page.setViewportSize({width:320, height:720});
  await page.tap('#tabbar [data-tab=memos]');
  await choose(page, '#memo-add-image', '海面.png', '浪花.png', '海鸥.png');
  await waitForImages(page, '#memo-images', 3);
  await page.tap('#memo-submit');
  await waitForImages(page, cardImages, 3);
  assert.equal(await page.locator('#memo-images img').count(), 0);
  assert.ok(await page.isDisabled('#memo-submit'));
  assert.ok(await page.locator('#capture, .memo-card').evaluateAll(nodes =>
    nodes.every(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().right <= innerWidth)));
  await page.locator(cardImages + ' img').first().tap();
  await page.locator('#image-viewer').waitFor();
  await page.evaluate(() => window.surgeHandleBack());
  await page.locator('#image-viewer').waitFor({state:'hidden'});
  assert.ok(await page.isVisible('.memo-card'));
  await page.tap('.edit-memo');
  for (let i = 0; i < 3; i++) await page.locator('#memo-edit-images .memo-remove-image').first().tap();
  assert.ok(await page.isDisabled('#memo-form [type=submit]'), 'Do not accidentally save an empty memo');
  page.once('dialog', dialog => dialog.accept());
  await page.tap('#memo-edit-cancel');
  page.once('dialog', dialog => dialog.accept());
  await page.tap('.memo-delete');
  await page.tap('#mobile-settings');
  await page.tap('#open-trash');
  await page.tap('.note-card');
  await waitForImages(page, '#memo-edit-images', 3);
  assert.ok(await page.isHidden('#memo-edit-add-image'));
  assert.equal(await page.locator('#memo-edit-images .memo-remove-image').count(), 0);
  await page.tap('#memo-restore');
  await page.tap('#trash-back');
  await page.tap('#tabbar [data-tab=memos]');
  await waitForImages(page, cardImages, 3);
}
