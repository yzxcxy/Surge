import assert from 'node:assert/strict';
import { dropPlan, openUndo } from './review.mjs';

// All changes go through the UI. Inspect only ciphertext and operation IDs in
// the two disposable browser contexts to check the local-to-sync migration.
async function snapshot(client) {
  return client.evaluate(async () => {
    const { openDb, allOps, getMeta } = await import('/db.mjs');
    const db = await openDb();
    try {
      const ops = await allOps(db);
      return {
        ids: ops.map(op => op.id), ciphertext: ops.map(op => op.ciphertext),
        pending: ops.filter(op => op.localPending).length,
        salt: await getMeta(db, 'salt'), draft: await getMeta(db, 'memoDraft'),
        draftImages: await getMeta(db, 'memoDraftImages'), undo: await getMeta(db, 'aiUndo')
      };
    } finally { db.close(); }
  });
}

const tab = (client, name) => client.locator('button[data-tab="' + name + '"]:visible').click();
const tasks = client => client.locator('#todos .todo-card');
const task = (client, name) => tasks(client).filter({ has:client.locator('.todo-card-title strong', { hasText:name }) });
const online = client => client.locator('#sync-dot.online').waitFor({ state:'attached' });
async function reload(client) {
  await client.reload();
  await client.locator('#app').waitFor();
  await online(client);
}
async function sync(client) {
  if (!await client.locator('#sync-now').isVisible()) return reload(client);
  await Promise.all([
    client.waitForResponse(response => new URL(response.url()).pathname === '/api/ops' && response.request().method() === 'GET' && response.ok()),
    client.locator('#sync-now').click()
  ]);
  await online(client);
}

export async function testSync(page, peer, { base, token }) {
  assert.notEqual(page.context(), peer.context(), 'Sync needs separate IndexedDB and localStorage');
  const origin = new URL(base);
  assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname), 'Use an isolated local test server');
  const phrase = crypto.randomUUID();
  for (const client of [page, peer]) {
    assert.equal(new URL(client.url()).origin, origin.origin);
    await client.locator('#app').waitFor();
    assert.equal((await snapshot(client)).ids.length, 0, 'Start with empty contexts');
  }
  const remote = async () => {
    const response = await page.request.get(origin.origin + '/api/ops?after=0', { headers:{ Authorization:'Bearer ' + token } });
    assert.equal(response.status(), 200);
    return (await response.json()).ops;
  };
  assert.equal((await remote()).length, 0, 'Start with a fresh test vault');
  async function connect(client) {
    await client.locator('#settings:visible, #mobile-settings:visible').click();
    await client.locator('#sync-details summary').click();
    await client.fill('#server', base);
    await client.fill('#token', token);
    await client.fill('#sync-passphrase', phrase);
    await client.click('#enable-sync');
    await client.locator('#enable-sync:enabled').waitFor();
    assert.equal(await client.textContent('#settings-error'), '');
    await online(client);
    await client.click('#settings-back');
  }

  const original = '社区读书会\n- 确认活动场地\n- 整理报名名单';
  const manual = '筹备周末读书会', draft = '未发布的备选地点';
  const checked = '联系主持人', untouched = '准备讨论问题', idea = '整理一份延伸阅读书单';
  const referenced = '记录大家喜爱的段落', followUp = '制作读书会摘录卡片';
  await tab(page, 'memos');
  await page.fill('#memo-input', original);
  await page.setInputFiles('#memo-pick-image', 'web/icon-192.png');
  await page.locator('#memo-images img').waitFor();
  await page.click('#memo-submit');
  const card = page.locator('.memo-card').filter({ hasText:'社区读书会' });
  const sourceId = await card.getAttribute('data-note-id');
  assert.ok(sourceId);
  const source = client => client.locator('.memo-card[data-note-id="' + sourceId + '"]');
  await card.locator('.make-task').click();
  await page.fill('#todo-title', manual);
  assert.equal(await page.locator('.todo-edit-row').count(), 2);
  await page.locator('#day-options button').last().click();
  const day = await page.inputValue('#todo-day');
  assert.match(day, /^\d{4}-\d\d-\d\d$/);
  const place = '青禾书店二层活动室';
  await page.fill('#todo-location', place);
  await page.fill('#todo-time', '15:45');
  await page.click('#todo-importance [value=high]');
  await page.click('#todo-urgency [value=low]');
  await page.click('#todo-done');
  await card.locator('.related-task', { hasText:manual }).waitFor();
  await page.setInputFiles('#memo-pick-image', 'web/icon-512.png');
  await page.locator('#memo-images img').waitFor();
  await page.fill('#memo-input', draft);
  await page.locator('#draft-status',{hasText:'已保存'}).waitFor();
  await page.locator('#memo-input').blur();

  const actions = [
    { type:'todo', title:checked, sourceId, day }, { type:'todo', title:untouched, sourceId, day },
    { type:'memo', body:idea }, { type:'memo', body:referenced }
  ];
  const beforePreview = await snapshot(page);
  await dropPlan(page, JSON.stringify({ version:1, actions }));
  assert.equal(await page.locator('#ai-body .review-option').count(), actions.length);
  assert.ok(await page.isDisabled('#ai-apply'));
  assert.deepEqual((await snapshot(page)).ids, beforePreview.ids, 'Preview wrote operations');
  await page.click('#ai-all');
  await page.click('#ai-apply');
  await task(page, checked).waitFor();
  const local = await snapshot(page);
  assert.ok(local.draft && local.undo && !local.salt && local.pending === local.ids.length);
  assert.equal((await remote()).length, 0, 'Offline content was sent before connecting');

  const posted = [];
  const onUpload = request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/blobs/')) posted.push(request.url());
  };
  page.on('request', onUpload);
  await connect(page);
  page.off('request', onUpload);
  assert.equal(posted.length, 1, 'Only the published memo photo should upload');
  const migrated = await snapshot(page);
  assert.deepEqual(migrated.ids, local.ids, 'Migration changed operation history');
  assert.ok(migrated.salt && migrated.pending === 0 && migrated.ciphertext.every((value, i) => value !== local.ciphertext[i]));
  assert.ok(migrated.draft && migrated.draft !== local.draft && migrated.undo && migrated.undo !== local.undo, 'Local metadata did not rotate');
  assert.ok(migrated.draftImages && migrated.draftImages !== local.draftImages);
  const uploaded = await remote();
  assert.deepEqual(uploaded.map(op => op.id).sort(), migrated.ids);
  const payload = JSON.stringify(uploaded);
  assert.ok([draft, original.split('\n')[0], manual, place, checked, idea, referenced, migrated.draft, migrated.undo].every(value => !payload.includes(value)), 'Private metadata or plaintext reached the service');

  await connect(peer);
  const replay = await snapshot(peer);
  assert.deepEqual(replay.ids, migrated.ids);
  assert.equal(replay.draft, undefined);
  assert.equal(replay.draftImages, undefined);
  assert.equal(replay.undo, undefined);
  await tab(peer, 'memos');
  assert.equal(await peer.inputValue('#memo-input'), '');
  await peer.waitForFunction(() => document.querySelector('.memo-card .memo-images img')?.naturalWidth === 192);
  assert.equal(await source(peer).locator('.related-task').count(), 3);
  await source(peer).locator('.related-task', { hasText:manual }).click();
  assert.equal(await peer.inputValue('#todo-day'), day);
  assert.equal(await peer.inputValue('#todo-time'), '15:45');
  assert.equal(await peer.inputValue('#todo-location'), place);
  assert.equal(await peer.inputValue('#todo-importance :checked'), 'high');
  assert.equal(await peer.inputValue('#todo-urgency :checked'), 'low');
  assert.equal(await peer.inputValue('#todo-reminder'), '');
  await peer.click('#todo-close');

  // Creating a link changes only the new task, not the referenced memo's stamps.
  const shared = client => client.locator('.memo-card', { hasText:referenced });
  await shared(peer).locator('.make-task').click();
  await peer.fill('#todo-edit-items input[type=text]', followUp);
  await peer.click('#todo-done');
  await shared(peer).locator('.related-task', { hasText:followUp }).waitFor();
  await tab(peer, 'todos');
  await peer.click('[data-filter=all]');
  await task(peer, manual).locator('.task-source').click();
  assert.equal(await peer.inputValue('#memo-edit-text'), original);
  await peer.click('#memo-edit-cancel');
  await task(peer, manual).locator('.todo-expand').click();
  await task(peer, manual).locator('.todo-card-items input').first().click();
  await task(peer, manual).locator('.todo-progress', { hasText:'1/2' }).waitFor();
  await task(peer, checked).locator('.todo-card-head input').click();
  await peer.locator('.todo-completed-toggle').waitFor();
  await sync(peer);
  await sync(page);
  await tab(page, 'todos');
  await page.click('[data-filter=all]');
  assert.equal(await task(page, manual).locator('.task-location').textContent(), place);
  await task(page, manual).locator('.todo-progress', { hasText:'1/2' }).waitFor();
  await page.click('#filters [data-filter="done"]');
  assert.ok(await task(page, checked).locator('.todo-card-head input').isChecked());

  // The changed task and now-referenced memo must survive undo. Both untouched
  // records move to Trash on both devices.
  await reload(page);
  assert.equal(await page.inputValue('#memo-input'), draft);
  await page.waitForFunction(() => document.querySelector('#memo-images img')?.naturalWidth === 512);
  await openUndo(page);
  for (const value of [checked, referenced]) {
    const protectedRow = page.locator('#ai-body .review-option', { hasText:value });
    assert.equal(await protectedRow.locator('.review-warning').count(), 1);
  }
  assert.equal(await page.locator('#ai-body .review-warning').count(), 2);
  await page.click('#ai-confirm-undo');
  await page.locator('#ai-dialog').waitFor({ state:'hidden' });
  await sync(page);
  await reload(peer);
  for (const client of [page, peer]) {
    await tab(client, 'memos');
    assert.equal(await client.inputValue('#memo-input'), client === page ? draft : '');
    assert.equal(await source(client).locator('.related-task').count(), 2);
    assert.equal(await client.locator('.memo-card', { hasText:idea }).count(), 0);
    await shared(client).locator('.related-task', { hasText:followUp }).waitFor();
    await tab(client, 'todos');
    await client.click('#filters [data-filter="done"]');
    assert.ok(await task(client, checked).locator('.todo-card-head input').isChecked());
    await client.click('#filters [data-filter="all"]');
    assert.equal(await task(client, untouched).count(), 0);
    assert.equal(await task(client, manual).locator('.todo-progress').textContent(), '1/2');
    assert.ok((await task(client, followUp).locator('.task-source').textContent()).includes(referenced));
    assert.equal((await snapshot(client)).undo, undefined);
    await client.locator('#settings:visible, #mobile-settings:visible').click();
    await client.click('#open-trash');
    await client.locator('#notes .note-card', { hasText:idea }).waitFor();
    await client.locator('#notes .note-card', { hasText:untouched }).waitFor();
    assert.equal(await client.locator('#notes .note-card').count(), 2);
  }
  await checkPhotoArchive(page, peer);
  await checkLongRecord(page, peer);
}

// A category archive uses the existing encrypted log. A peer can browse it,
// recover after a failed lazy blob download, and restore it for both clients.
async function checkPhotoArchive(page, peer) {
  const folder = '行程影像', title = '车窗外的山';
  for (const client of [page, peer]) await client.click('.sidebar [data-view=all]');
  await page.click('#add-folder');
  await page.fill('#folder-name',folder);
  await page.click('#folder-save');
  await page.locator('#view-title',{hasText:folder}).waitFor();
  await page.click('#new-note');
  await page.fill('#note-title',title);
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('隧道出口');
  await checkPhotoUploadOrder(page,title);
  const album = client => client.locator('.note-card',{hasText:'湖畔相册'});
  await page.click('#new-note');
  await page.fill('#note-title','湖畔相册');
  await page.click('[data-insert=image]');
  const chooser = page.waitForEvent('filechooser');
  await page.click('#image-from-album');
  await (await chooser).setFiles(['web/icon-192.png','web/icon-512.png']);
  await page.click('#back');
  await album(page).locator('.card-photo canvas').waitFor();
  await page.locator('.folder-item-row',{hasText:folder}).locator('.category-actions').click();
  await page.click('#folder-archive');
  assert.equal(await page.textContent('#category-archive-count'),'2 条笔记');
  await page.click('#category-archive-confirm');
  await page.locator('#category-archive-dialog').waitFor({state:'hidden'});
  await sync(page);
  const downloads = [];
  const track = request => {
    if (new URL(request.url()).pathname.startsWith('/api/blobs/')) downloads.push(request.method());
  };
  peer.on('request',track);
  await sync(peer);
  assert.equal(await peer.locator('#folders',{hasText:folder}).count(),0);
  assert.equal(await peer.locator('.note-card',{hasText:title}).count(),0);
  await peer.click('.sidebar [data-view=archived]');
  await peer.locator('.archive-open',{hasText:folder}).click();
  const photos = client => client.waitForFunction(() =>
    [...document.querySelectorAll('#note-body img')].map(node => node.naturalWidth).join() === '192,512');
  await album(peer).locator('.card-photo svg').waitFor();
  assert.equal(await album(peer).locator('p').textContent(),'2 张图片');
  assert.deepEqual(downloads,[],'Browsing uncached covers must not download private photos');
  await album(peer).click();
  await photos(peer);
  await peer.click('#back');
  await album(peer).locator('.card-photo canvas').waitFor();
  peer.off('request',track);
  assert.deepEqual(downloads,['GET','GET']);
  await peer.route('**/api/blobs/**', route => route.fulfill({ status:503, body:'Unavailable' }),{times:1});
  await peer.locator('.note-card',{hasText:title}).click();
  await peer.locator('#note-body button',{hasText:'重新加载'}).click();
  await photos(peer);
  await peer.click('#back');
  await peer.click('.archive-restore');
  await peer.click('#category-archive-confirm');
  await peer.locator('#view-title',{hasText:folder}).waitFor();
  await sync(peer);
  await sync(page);
  await page.locator('.folder-item',{hasText:folder}).click();
  await page.locator('.note-card',{hasText:title}).click();
  await photos(page);
  assert.equal(await page.textContent('#note-body p:first-child'),'隧道出口');
  await page.click('#back');
  await page.locator('#editor').waitFor({state:'hidden'});
}

// Hold the first upload while adding another picture. Any client pulling
// between exchanges must be able to fetch all blobs referenced by the body.
async function checkPhotoUploadOrder(page,title) {
  const photo = async size => {
    await page.click('[data-insert=image]');
    const picker = page.waitForEvent('filechooser');
    await page.click('#image-from-album');
    await (await picker).setFiles('web/icon-' + size + '.png');
  };
  const uploads = [];
  const log = request => {
    if (request.method() !== 'POST') return;
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/blobs/')) uploads.push(path.split('/').pop());
    if (path === '/api/ops') uploads.push(...request.postDataJSON().ops.map(op => op.id));
  };
  page.on('request',log);
  let release;
  const barrier = new Promise(resolve => { release = resolve; });
  await page.route('**/api/blobs/**',async route => {
    await barrier;
    await route.continue();
  },{times:1});
  let lastBlob, lastBody;
  try {
    const first = page.waitForRequest('**/api/blobs/**');
    await photo(192);
    await first;
    await photo(512);
    await page.locator('#note-body figure').nth(1).waitFor();
    lastBlob = await page.locator('#note-body figure').nth(1).getAttribute('data-blob-id');
    await page.click('#back');
    const card = page.locator('.note-card',{hasText:title});
    await card.waitFor();
    lastBody = await page.evaluate(async id => {
      const {openDb,allOps} = await import('/db.mjs');
      const db = await openDb();
      try {
        return (await allOps(db)).filter(op => op.noteId === id && op.field === 'body')
          .sort((a,b) => b.clock - a.clock)[0].id;
      } finally { db.close(); }
    },await card.getAttribute('data-note-id'));
  } finally { release(); }
  await online(page);
  page.off('request',log);
  assert.ok(uploads.includes(lastBlob) && uploads.indexOf(lastBlob) < uploads.indexOf(lastBody),
    'Second photo was referenced before it was uploaded');
}

// Oversized local edits should not stop other records from syncing. The
// second device should never receive a misleading title-only record.
async function checkLongRecord(page, peer) {
  for (const client of [page, peer]) await client.click('.sidebar [data-view=all]');
  const long = '超长正文'.repeat(13_000);
  for (const [title, body] of [['保留完整长文',long],['正常长度','独立内容']]) {
    await page.click('#new-note');
    await page.fill('#note-title',title);
    await page.fill('#note-body',body);
    await page.click('#back');
    await page.locator('.note-card', {hasText:title}).waitFor();
  }
  await page.locator('#sync-warning',{hasText:'过长'}).waitFor();
  await page.locator('#sync-label',{hasText:'部分仅在本机'}).waitFor();
  await sync(peer);
  await peer.locator('.note-card',{hasText:'正常长度'}).waitFor();
  assert.equal(await peer.locator('.note-card',{hasText:'保留完整长文'}).count(), 0);
  await page.click('#sync-warning button');
  assert.equal(await page.inputValue('#note-title'),'保留完整长文');
  assert.equal(await page.textContent('#note-body'),long);
  await page.fill('#note-body','摘录后的短版本');
  await page.click('#back');
  await page.waitForSelector('#editor',{state:'hidden'});
  await sync(page);
  await page.waitForSelector('#sync-warning',{state:'hidden'});
  assert.equal((await snapshot(page)).pending,1);
  await sync(peer);
  await peer.locator('.note-card',{hasText:'摘录后的短版本'}).waitFor();
  await reload(page);
  await page.locator('.note-card',{hasText:'摘录后的短版本'}).click();
  await page.click('#more');
  await page.click('#history-note');
  await page.locator('#history-list article', {hasText:'超长正文'}).first().waitFor();
}
