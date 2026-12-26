import assert from 'node:assert/strict';
import { join } from 'node:path';
import { failWrite } from './editor.mjs';
import { read } from './integrity.mjs';

const name = '西北旅行';
const empty = '留待明年';
const category = (page, title = name) => page.locator('#folders .folder-item-row').filter({hasText:title});
const hidden = (page,selector) => page.locator(selector).waitFor({state:'hidden'});
const shot = (page,file) => process.env.SURGE_SCREENSHOTS &&
  page.screenshot({path:join(process.env.SURGE_SCREENSHOTS,file + '.png'),animations:'disabled'});

async function setup(page, title = name) {
  await page.evaluate(async ([folder, empty]) => {
    const {openDb, getMeta, putMeta, putOps} = await import('/db.mjs');
    const {prepareChanges} = await import('/changes.mjs');
    const {newFolder} = await import('/categories.mjs');
    const db = await openDb();
    const note = (title,extra) => ({id:crypto.randomUUID(),fields:{kind:'note',folder,title,body:'路线安排',updatedAt:2000,...extra}});
    const source = note('行李清单',{pinned:true});
    const batch = await prepareChanges(new Map(),[
      newFolder(folder,true),newFolder(empty),source,note('路线图',{kind:'mindmap'}),
      note('旧方案',{archived:true}),note('草稿',{deleted:true}),note('假期',{kind:'memo'}),
      note('取票',{kind:'todo',body:'- [ ] 取票',background:{sourceId:source.id},reminderAt:1234}),
      note('读书计划',{folder:'读书'})
    ],await getMeta(db,'deviceKey'),crypto.randomUUID(),0);
    await putOps(db,batch.ops);
    await putMeta(db,'clock',batch.clock);
    db.close();
  },[title,empty]);
  await page.reload();
  await page.locator('#app').waitFor();
}
async function confirm(page) {
  await page.click('#category-archive-confirm');
  await hidden(page,'#category-archive-dialog');
}

export async function testCategoryArchive(page) {
  await setup(page);
  const group = category(page);
  const before = await read(page);
  const start = async () => {
    await group.locator('.category-actions').click();
    await page.click('#folder-archive');
    assert.equal(await page.textContent('#category-archive-count'),'2 条笔记');
  };
  await group.locator('.folder-item').click();
  await start();
  await shot(page,'archive-confirm');
  await page.click('#category-archive-cancel');
  assert.deepEqual(await read(page),before);
  await start();
  await failWrite(page,'ops',3);
  await page.click('#category-archive-confirm');
  await page.locator('#category-archive-error',{hasText:'保存失败'}).waitFor();
  assert.deepEqual(await read(page),before,'Archive was partially committed');
  await confirm(page);
  await hidden(page,'#folders .folder-item-row:has-text("西北旅行")');
  assert.equal(await page.textContent('#view-title'),'笔记');
  assert.deepEqual(await page.locator('#notes h3').allTextContents(),['读书计划']);
  await page.click('#toast button');
  await group.waitFor();
  assert.equal(await page.textContent('#view-title'),name);
  assert.equal(await page.locator('.note-card').count(),2);
  await start();
  await confirm(page);
  await page.click('#add-folder');
  await page.fill('#folder-name',name);
  await page.click('#folder-save');
  await page.locator('#folder-error',{hasText:'请先恢复分类'}).waitFor();
  await page.click('#folder-cancel');
  await category(page,empty).locator('.category-actions').click();
  await page.click('#folder-archive');
  assert.equal(await page.textContent('#category-archive-count'),'0 条笔记');
  await confirm(page);
  await page.reload();
  await page.click('.sidebar [data-view=archived]');
  const archived = page.locator('.archive-group');
  await archived.first().waitFor();
  assert.equal(await archived.count(),2);
  assert.equal(await page.locator('.note-card').count(),3);
  await shot(page,'archive-library');
  await page.fill('#search','行李');
  await page.waitForFunction(() => document.querySelectorAll('.archive-group').length === 1);
  await archived.locator('.archive-open').click();
  await page.locator('#trash-back[aria-label=全部归档]').waitFor();
  assert.equal(await page.locator('.note-card').count(),2);
  assert.equal(await page.inputValue('#search'),'');
  await page.locator('.note-card',{hasText:'行李清单'}).dispatchEvent('contextmenu');
  await page.click('#batch-archive');
  await page.locator('.archive-open small',{hasText:'1 条笔记'}).waitFor();
  await page.click('#toast button');
  await page.locator('.archive-open small',{hasText:'2 条笔记'}).waitFor();
  await page.click('#trash-back');
  await archived.filter({hasText:empty}).locator('.archive-open').click();
  await page.locator('#empty',{hasText:'这个分类里没有笔记'}).waitFor();
  await page.click('.archive-restore');
  await confirm(page);
  await category(page,empty).waitFor();
  await page.click('.sidebar [data-view=archived]');
  await page.click('.archive-restore');
  await confirm(page);
  await group.waitFor();
  await page.reload();
  await group.waitFor();
  const after = await read(page);
  for (const original of before.records.filter(row => ![name,empty].includes(row.title))) {
    const item = after.records.find(n => n.id === original.id);
    assert.deepEqual({...item,stamps:original.stamps},original);
    if (!['路线图','行李清单'].includes(item.title)) assert.deepEqual(item.stamps,original.stamps);
  }
  await page.click('.sidebar [data-view=archived]');
  assert.deepEqual(await page.locator('#notes h3').allTextContents(),['旧方案']);
  assert.equal(await archived.count(),0);

  // Another tab may add a previously unknown note after the preview.
  // Even if all original stamps still match, the user must see the new count.
  await start();
  const peer = await page.context().newPage();
  try {
    await peer.goto(page.url());
    await category(peer).locator('.folder-item').click();
    await peer.click('#new-note');
    await peer.fill('#note-title','新路线');
    await peer.click('#back');
    await hidden(peer,'#editor');
  } finally { await peer.close(); }
  const newer = await read(page);
  assert.equal(newer.records.find(n => n.title === '新路线').folder,name);
  await page.click('#category-archive-confirm');
  await page.locator('#category-archive-error',{hasText:'刷新'}).waitFor();
  assert.deepEqual(await read(page),newer);
  await page.click('#category-archive-cancel');
  await group.locator('.category-actions').click();
  await page.click('#folder-archive');
  assert.equal(await page.textContent('#category-archive-count'),'3 条笔记');
  await confirm(page);
  await page.click('.sidebar [data-view=archived]');
  await page.click('.archive-open');
  await page.locator('#notes h3',{hasText:'新路线'}).waitFor();
}

export async function testMobileArchive(page) {
  await page.setViewportSize({width:320,height:780});
  const title = name + '・重新整理秋季徒步路线及沿途住宿'.repeat(3);
  await setup(page,title);
  await page.click('#mobile-folders');
  const row = page.locator('.category-mobile-row').filter({hasText:title});
  await row.locator('.category-actions').click();
  await page.click('#folder-archive');
  await shot(page,'archive-phone-confirm');
  await page.click('#category-archive-cancel');
  await page.click('#category-select-toggle');
  await page.locator('.category-list-item').filter({hasText:title}).click();
  assert.ok(await page.isEnabled('#category-archive'));
  await page.locator('.category-list-item').filter({hasText:empty}).click();
  assert.ok(await page.isDisabled('#category-archive'));
  await page.locator('.category-list-item').filter({hasText:empty}).click();
  assert.ok(await page.locator('#category-batch-bar').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.click('#category-archive');
  await confirm(page);
  await page.click('#mobile-folders');
  assert.equal(await row.count(),0);
  await page.click('#category-archives');
  await page.locator('.archive-group').waitFor();
  assert.ok(await page.locator('.archive-group').evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth));
  await page.click('.archive-open');
  await shot(page,'archive-phone');
  await page.click('.archive-restore');
  await confirm(page);
  await page.click('#mobile-folders');
  await row.waitFor();
  assert.equal(await row.locator('.category-list-count').textContent(),'2');
  await page.evaluate(() => {
    localStorage.setItem('surge-theme','dark');
    localStorage.setItem('surge-language','en');
  });
  await page.reload();
  await page.click('#mobile-folders');
  await row.locator('.category-actions').click();
  await page.click('#folder-archive');
  assert.equal(await page.textContent('#category-archive-name'),title);
  assert.equal(await page.textContent('#category-archive-confirm'),'Archive category');
  assert.equal(await page.textContent('#category-archive-count'),'2 notes');
  assert.ok(await page.locator('#category-archive-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  await shot(page,'archive-dark');
}
