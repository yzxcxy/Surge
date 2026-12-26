import assert from 'node:assert/strict';

async function load(page) {
  await page.reload();
  await page.locator('#app').waitFor();
}
export async function read(page) {
  return page.evaluate(async () => {
    const { openDb, allOps, getMeta } = await import('/db.mjs');
    const { materialize } = await import('/core.mjs');
    const db = await openDb();
    const ops = await allOps(db);
    const { notes } = await materialize(ops, await getMeta(db,'deviceKey'));
    const catalog = await getMeta(db, 'folders');
    db.close();
    return { ops, records: [...notes.values()], catalog };
  });
}
export async function testCategoryIntegrity(page) {
  // Simulate the old encrypted list of empty categories alongside regular notes.
  await page.evaluate(async () => {
    const { openDb, getMeta, putMeta, putOps } = await import('/db.mjs');
    const { encryptValue } = await import('/core.mjs');
    const { prepareChanges } = await import('/changes.mjs');
    const db = await openDb();
    const key = await getMeta(db, 'deviceKey');
    await putMeta(db, 'folders', await encryptValue(key, ['旧空分类','旧空分类','手稿']));
    const changes = ['春日','夏日'].map(title => ({
      id:crypto.randomUUID(), fields:{ kind:'note', title, body:'原文 ' + title, folder:'手稿', updatedAt:1000 }
    }));
    const { ops } = await prepareChanges(new Map(), changes, key, crypto.randomUUID(), 0);
    await putOps(db, ops);
    db.close();
  });
  await load(page);
  const category = name => page.locator('.sidebar .folder-item-row').filter({hasText:name});
  await category('旧空分类').waitFor();
  const migrated = await read(page);
  assert.equal(migrated.records.length, 4);
  assert.equal(migrated.catalog, undefined);
  await category('手稿').locator('.category-actions').click();
  await page.locator('#folder-manage-dialog').getByText('重命名').click();
  await page.fill('#folder-name','成稿');
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    let index = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'ops' && ++index === 4) {
        IDBObjectStore.prototype.put = original;
        throw new DOMException('No room', 'QuotaExceededError');
      }
      return original.apply(this,args);
    };
  });
  await page.click('#folder-save');
  await page.locator('#folder-error', {hasText:'保存失败'}).waitFor();
  assert.deepEqual(await read(page), migrated, 'Partial rename on storage failure');
  await page.click('#folder-save');
  await category('成稿').waitFor();
  const renamed = await read(page);
  assert.equal(renamed.records.filter(note => note.folder === '成稿').length, 2);
  await category('成稿').locator('.category-actions').click();
  // Another window completed a vault migration during the open menu.
  const peer = await page.context().newPage();
  try {
    await peer.goto(page.url());
    await peer.locator('#app').waitFor();
    await peer.evaluate(async () => {
      const { openDb, getMeta, allOps, replaceVault } = await import('/db.mjs');
      const { encryptValue, reencryptOps } = await import('/core.mjs');
      const db = await openDb();
      const key = await getMeta(db, 'deviceKey');
      const nextKey = await crypto.subtle.generateKey({ name:'AES-GCM', length:256 }, false, ['encrypt','decrypt']);
      const ops = await reencryptOps(await allOps(db), key, nextKey);
      await replaceVault(db, ops, { deviceKey:nextKey, salt:'other-window', folders:await encryptValue(nextKey, []) });
      db.close();
    });
    const afterSwitch = await read(peer);
    page.once('dialog', dialog => dialog.accept());
    await page.click('#folder-manage-dialog .delete');
    await page.locator('#folder-manage-error', {hasText:'刷新'}).waitFor();
    assert.deepEqual(await read(peer), afterSwitch, 'Old tab modified the new vault');
    await load(page);
    await category('成稿').waitFor();
    await category('成稿').locator('.category-actions').click();
    page.once('dialog', dialog => dialog.accept());
    await page.click('#folder-manage-dialog .delete');
    await page.waitForSelector('#folder-manage-dialog',{ state:'hidden' });
    await load(page);
    const after = await read(page);
    assert.equal(after.records.filter(note => !note.deleted && note.body.startsWith('原文') && !note.folder).length, 2);
    assert.equal(await category('成稿').count(),0);
    assert.equal(await category('旧空分类').count(),1);
  } finally { await peer.close(); }
}


export async function testParallelEdits(page) {
  await page.click('#new-note');
  await page.fill('#note-title','初稿');
  await page.fill('#note-body','正文');
  await page.click('#back');
  await page.locator('.note-card').waitFor();
  const other = await page.context().newPage();
  other.setDefaultTimeout(5000);
  try {
    await other.goto(page.url());
    await other.locator('.note-card').click();
    await page.locator('.note-card').click();
    await page.fill('#note-title','主窗口的标题');
    await page.click('#back');
    await page.locator('.note-card', {hasText:'主窗口的标题'}).waitFor();
    await other.fill('#note-body','第二个窗口补的正文');
    await other.click('#back');
    await other.locator('.note-card', {hasText:'第二个窗口补的正文'}).waitFor();
    const merged = await read(page);
    assert.equal(merged.records.length,1);
    assert.equal(merged.records[0].title,'主窗口的标题');
    assert.equal(merged.records[0].body,'第二个窗口补的正文');
    // Edit the same field from stale views. Both versions should be available
    // after one explicit action, with no overwrite or reuse of an actor clock.
    await load(page);
    await page.click('.note-card');
    await other.click('.note-card');
    await page.fill('#note-body','第一版，保留');
    await page.click('#back');
    await page.locator('.note-card', {hasText:'第一版，保留'}).waitFor();
    await other.fill('#note-body','第二版，保留');
    await other.locator('#retry-save',{hasText:'另存副本'}).waitFor();
    await other.click('#more');
    await other.click('#pin-note');
    await other.locator('#retry-save:focus').waitFor();
    assert.equal(await other.textContent('#note-body'),'第二版，保留');
    assert.equal((await read(page)).records[0].body,'第一版，保留');
    await other.click('#retry-save');
    await other.waitForSelector('#retry-save',{state:'hidden'});
    await other.click('#back');
    await load(page);
    assert.equal(await page.locator('.note-card').count(),2);
    const {records, ops} = await read(page);
    const copy = records.find(note => note.title.includes('副本'));
    assert.equal(copy.body,'第二版，保留');
    assert.equal(records.find(note => note.id !== copy.id).body,'第一版，保留');
    assert.equal(new Set(ops.map(op => op.actor + '/' + op.clock)).size,ops.length);
    await other.fill('#memo-input','第二个窗口的本地草稿');
    await other.locator('#draft-status',{hasText:'已保存'}).waitFor();
    await page.fill('#memo-input','主窗口添加的随笔');
    await page.locator('#draft-status',{hasText:'其他窗口'}).waitFor();
    await page.click('#memo-submit');
    await page.waitForFunction(() => !document.querySelector('#memo-input').value);
    await load(page);
    assert.equal(await page.inputValue('#memo-input'),'第二个窗口的本地草稿');
    assert.ok((await read(page)).records.some(note => note.kind === 'memo' && note.body === '主窗口添加的随笔'));
  } finally { await other.close(); }
}

export async function testLocalState(page) {
  await page.click('#new-note');
  await page.fill('#note-title','正文仍可读');
  await page.click('#back');
  await page.locator('.note-card').waitFor();
  const values = { folders:'unreadable1',memoDraft:'unreadable2',aiUndo:'unreadable3' };
  await page.evaluate(async values => {
    const { openDb, putMeta } = await import('/db.mjs');
    const db = await openDb();
    for (const [name,value] of Object.entries(values)) await putMeta(db,name,value);
    db.close();
  },values);
  await load(page);
  await page.locator('.note-card', { hasText:'正文仍可读' }).waitFor();
  await page.locator('#local-warning').waitFor();
  await page.fill('#memo-input','保存新内容');
  await page.click('#memo-submit');
  await page.waitForFunction(() => !document.querySelector('#memo-input').value);
  await load(page);
  assert.deepEqual(await page.evaluate(async names => {
    const {openDb,getMeta} = await import('/db.mjs');
    const db = await openDb();
    const result = {};
    for (const name of names) result[name] = await getMeta(db,name);
    db.close();
    return result;
  },Object.keys(values)), values);
  assert.equal((await read(page)).records.length,2);
}

export async function testUnreadableVault(page) {
  await page.click('#new-note');
  await page.fill('#note-title', '保留这一页');
  await page.fill('#note-body', '读取失败时仍然保留原记录');
  await page.click('#back');
  await page.locator('.note-card').waitFor();
  const original = await read(page);
  const saved = original.ops.find(op => op.field === 'body');
  assert.ok(saved);
  await page.evaluate(async saved => {
    const { openDb, putOps } = await import('/db.mjs');
    const db = await openDb();
    await putOps(db, [{ ...saved, ciphertext:'broken' }]);
    db.close();
  }, saved);
  await page.reload();
  await page.locator('#load-failure').waitFor();
  assert.equal(await page.isVisible('#app'), false);
  assert.equal(await page.isVisible('#setup'), false);
  const failed = await page.evaluate(async saved => {
    const { openDb, putOps, allOps } = await import('/db.mjs');
    const db = await openDb();
    const prior = await allOps(db);
    // Undo only the injected fault. The saved device key must still work.
    await putOps(db, [saved]);
    db.close();
    return prior;
  }, saved);
  assert.deepEqual(failed, original.ops.map(op => op.id === saved.id ? { ...op,ciphertext:'broken' } : op));
  await page.click('#load-retry');
  await page.locator('.note-card', { hasText:'保留这一页' }).waitFor();
  assert.deepEqual(await read(page), original);
}

export async function testPurgeIntegrity(page) {
  const fixture = await page.evaluate(async () => {
    const { openDb, getMeta, commitOps, putBlobs } = await import('/db.mjs');
    const { encryptValue } = await import('/core.mjs');
    const { prepareChanges } = await import('/changes.mjs');
    const db = await openDb();
    const key = await getMeta(db, 'deviceKey');
    const ids = Array.from({ length:3 }, () => crypto.randomUUID());
    const [shared, unique, both] = Array.from({ length:3 }, () => crypto.randomUUID());
    const ref = id => '[参考资料](surge-blob:' + id + ')';
    const changes = [[shared], [shared, unique, both], [both]].map((refs, i) => ({
      id:ids[i], fields:{ kind:'note', title:i ? '移除 ' + i : '保留', body:refs.map(ref).join('\n'), deleted:i > 0, updatedAt:1000 }
    }));
    const { ops, clock } = await prepareChanges(new Map(), changes, key, crypto.randomUUID(), 0);
    await commitOps(db, ops, { meta:{ clock } });
    await putBlobs(db, await Promise.all([shared, unique, both].map(async id => ({
      id, ciphertext:await encryptValue(key, { name:'参考资料.txt',type:'text/plain',data:'YWJj' })
    }))));
    db.close();
    return { ids, shared };
  });
  const blobs = () => page.evaluate(async () => {
    const { openDb, allBlobs } = await import('/db.mjs');
    const db = await openDb();
    try { return await allBlobs(db); } finally { db.close(); }
  });
  await load(page);
  await page.click('.library [data-view=trash]');
  await page.locator('#clear-trash').waitFor();
  assert.equal(await page.locator('.trash-card').count(), 2);
  const prior = await read(page), originals = await blobs();
  await page.evaluate(() => {
    const remove = IDBObjectStore.prototype.delete;
    let pendingBlobs = 0;
    IDBObjectStore.prototype.delete = function (...args) {
      if (this.name === 'blobs' && ++pendingBlobs === 2) {
        IDBObjectStore.prototype.delete = remove;
        throw new DOMException('Test quota', 'QuotaExceededError');
      }
      return remove.apply(this,args);
    };
  });
  page.once('dialog', dialog => dialog.accept());
  await page.click('#clear-trash');
  await page.locator('#toast', { hasText:'保存失败' }).waitFor();
  assert.deepEqual(await read(page), prior, 'Deleting attachments must roll back the note deletions too');
  assert.deepEqual(await blobs(), originals);
  page.once('dialog', dialog => dialog.accept());
  await page.click('#clear-trash');
  await page.waitForSelector('#clear-trash', {state:'hidden'});
  await load(page);
  assert.equal(await page.locator('.note-card').count(), 1);
  const result = await read(page);
  const [kept, ...removed] = fixture.ids;
  assert.deepEqual(result.ops.filter(op => op.noteId === kept), prior.ops.filter(op => op.noteId === kept));
  for (const id of removed) {
    assert.deepEqual(result.ops.filter(op => op.noteId === id).map(op => op.field), ['purged']);
    assert.equal(result.records.find(item => item.id === id).purged,true);
  }
  assert.deepEqual(await blobs(), originals.filter(item => item.id === fixture.shared));
}
