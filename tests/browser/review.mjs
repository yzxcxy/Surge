import assert from 'node:assert/strict';
import { read } from './integrity.mjs';

// Observe the test context's database so a preview that silently wrote an
// operation, replaced the previous undo record or lost a draft would fail.
const snapshot = page => page.evaluate(async () => {
  const { openDb, allOps, getMeta } = await import('/db.mjs');
  const db = await openDb();
  try {
    const ops = await allOps(db);
    const undo = await getMeta(db, 'aiUndo');
    return { ids: ops.map(op => op.id), records: new Set(ops.map(op => op.noteId)).size, undo, draft: await getMeta(db, 'memoDraft') };
  } finally { db.close(); }
});
const tab = (page, name) => page.locator('[data-tab="' + name + '"]:visible').first().click();
const allNotes = page => page.locator('[data-view=all]:visible, [data-tab=notes]:visible').first().click();
const memo = (page, body) => page.locator('.memo-card').filter({ hasText: body });
const encode = (...actions) => JSON.stringify({ version: 1, actions });

async function editMemo(page, body, next) {
  await memo(page,body).locator('.edit-memo').click();
  await page.fill('#memo-edit-text',next);
  await page.click('#memo-form [type=submit]');
  await memo(page,next).waitFor();
}

const settings = async page => {
  if (!await page.isVisible('#settings-panel')) await page.locator('#settings:visible, #mobile-settings:visible').click();
  await page.locator('#settings-panel').waitFor();
};
export async function openUndo(page) {
  await settings(page);
  await page.click('#undo-import');
  await page.locator('#ai-confirm-undo').waitFor();
  assert.match(await page.textContent('#ai-heading'), /撤销上次导入|Undo last import/);
}

// Construct real File and DataTransfer objects in the isolated page. Dispatch
// the same DOM events the browser delivers when dragging in a local file.
export async function dropFiles(page, files, target = '.main') {
  await page.evaluate(({ files, target }) => {
    const transfer = new DataTransfer();
    for (const { name, value } of files) {
      const data = typeof value === 'string' ? value : new Uint8Array(value);
      transfer.items.add(new File([data], name, { type:'application/json' }));
    }
    const node = document.querySelector(target);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      node.dispatchEvent(new DragEvent(type, { bubbles:true, cancelable:true, dataTransfer:transfer }));
    }
  }, { files, target });
}
export async function dropPlan(page, jsonText, filename = 'plan.json') {
  await dropFiles(page, [{ name:filename, value:jsonText }]);
  await page.locator('#ai-dialog[open] #ai-apply').waitFor();
  assert.match(await page.textContent('#ai-heading'), /导入计划|Import plan/);
}

async function delayNextFile(page, contents) {
  // Resolve the first File read only after a second drop or a new activity.
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      File.prototype.arrayBuffer = read;
      const data = await read.call(this);
      await new Promise(resolve => { window.releaseRead = resolve; });
      return data;
    };
  });
  await dropFiles(page, [{ name:'earlier.json', value:contents }]);
  await page.waitForFunction(() => !!window.releaseRead);
  assert.equal(await page.isVisible('#ai-dialog'),false);
  return () => page.evaluate(async () => {
    window.releaseRead();
    delete window.releaseRead;
    await new Promise(resolve => requestAnimationFrame(resolve));
  });
}

async function checkFileOrder(page) {
  const previous = encode({ type:'memo', body:'较旧的文件' });
  const next = encode({ type:'memo', body:'刚选择的文件' });
  const releaseFirst = await delayNextFile(page, previous);
  await dropPlan(page, next, 'PLAN.JSON');
  assert.equal(await page.textContent('#ai-body .review-title'), '刚选择的文件');
  await page.click('#ai-cancel');
  await releaseFirst();
  assert.equal(await page.isVisible('#ai-dialog'), false, 'A late file must not reopen review');

  const releaseSecond = await delayNextFile(page, previous);
  await page.click('.memo-card .edit-memo');
  await page.locator('#memo-dialog').waitFor();
  await releaseSecond();
  assert.equal(await page.isVisible('#ai-dialog'), false, 'Do not interrupt another dialog');
  await page.click('#memo-edit-cancel');
}

async function checkGuardedDrops(page, value) {
  const file = { name:'plan.json',value };
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    window.fileReads = 0;
    File.prototype.arrayBuffer = function () {
      window.fileReads++;
      return read.call(this);
    };
    window.restoreFileRead = () => { File.prototype.arrayBuffer = read; };
  });
  try {
    await dropFiles(page,[file, file]);
    await dropFiles(page,[{ name:'plan.json.txt', value }]);
    await dropFiles(page,[file],'#memo-input');
    await page.fill('#memo-input','正在记录的想法');
    await page.locator('#draft-status',{hasText:'已保存'}).waitFor();
    await dropFiles(page,[file]);
    assert.equal(await page.inputValue('#memo-input'),'正在记录的想法');
    await page.fill('#memo-input','');
    await page.locator('#draft-status:empty').waitFor({state:'attached'});
    await settings(page);
    assert.equal(await page.isVisible('#undo-import'),false);
    await dropFiles(page,[file]);
    await page.click('#settings-back');
    await page.click('.memo-card .edit-memo');
    await dropFiles(page,[file]);
    await page.click('#memo-edit-cancel');
    await allNotes(page);
    await page.click('#new-note');
    await page.locator('#editor').waitFor();
    await dropFiles(page,[file]);
    assert.equal(await page.isVisible('#ai-dialog'),false);
    await page.click('#back');
    await tab(page,'memos');
    assert.equal(await page.evaluate(() => window.fileReads),0,'Ignored drops must not read the file');
  } finally {
    await page.evaluate(() => { window.restoreFileRead(); delete window.restoreFileRead; delete window.fileReads; });
  }
}

async function inAnotherTab(page, interact) {
  const other = await page.context().newPage();
  try {
    await other.goto(page.url());
    await interact(other);
  } finally {
    await other.close();
    await page.bringToFront();
  }
}

async function checkSimilarSources(page) {
  await page.reload();
  await allNotes(page);
  const $ = selector => page.locator(selector);
  const click = selector => $(selector).click();
  const options = $('#ai-body .review-option');
  const title = '每周记录';
  const summaries = ['湖边候鸟的观察资料', '山地植物的调查资料'];
  const ids = [];
  for (const body of summaries) {
    await click(await $('#new-note').isVisible() ? '#new-note' : '#fab');
    await $('#note-title').fill(title);
    await $('#note-body').fill(body);
    await click('#back');
    const card = $('.note-card').filter({ hasText: body });
    ids.push(await card.getAttribute('data-note-id'));
  }
  const before = await snapshot(page);
  const plan = encode(...ids.map((sourceId, i) => ({ type:'todo', title:'整理资料 ' + (i + 1), sourceId })));
  await dropPlan(page,plan);
  assert.equal(await options.count(),2);
  for (const [index, body] of summaries.entries()) {
    const text = await options.nth(index).textContent();
    assert.ok(text.includes(title) && text.includes(body) && !text.includes(summaries[1 - index]));
  }
  await click('#ai-close');
  assert.deepEqual(await snapshot(page),before);
}

// Simulate a user upgrading with only an older encrypted aiUndo entry. Seed
// this metadata independently of the new importer using synthetic memo IDs.
async function checkLegacyUndo(page) {
  await tab(page,'memos');
  const bodies = ['升级前添加的随笔','升级前添加并修改的随笔'];
  const ids = [];
  for (const body of bodies) {
    await page.fill('#memo-input',body);
    await page.click('#memo-submit');
    await page.waitForFunction(() => !document.querySelector('#memo-input').value);
    ids.push(await memo(page,body).getAttribute('data-note-id'));
  }
  await page.evaluate(async ids => {
    const { openDb,readVault,putMeta } = await import('/db.mjs');
    const { materialize,encryptValue } = await import('/core.mjs');
    const db = await openDb();
    try {
      const { deviceKey,ops } = await readVault(db);
      const { notes } = await materialize(ops,deviceKey);
      const entries = ids.map(id => ({ id, stamps:notes.get(id).stamps }));
      await putMeta(db,'aiUndo',await encryptValue(deviceKey,{ at:Date.now(), entries }));
    } finally { db.close(); }
  },ids);
  await page.reload();
  await tab(page,'memos');
  await editMemo(page, bodies[1], '升级后编辑，需保留');
  const saved = await snapshot(page);
  await openUndo(page);
  assert.equal(await page.locator('#ai-body .review-warning').count(),1);
  assert.match(await page.textContent('#ai-confirm-undo'),/\(1\)/);
  await page.click('#ai-cancel');
  assert.ok(await page.isVisible('#settings-panel'));
  await page.click('#settings-back');
  assert.deepEqual(await snapshot(page),saved);
  await openUndo(page);
  await page.click('#ai-confirm-undo');
  await page.locator('#settings-panel').waitFor({state:'hidden'});
  await page.reload();
  await tab(page,'memos');
  assert.equal((await snapshot(page)).undo,undefined);
  assert.equal(await memo(page,bodies[0]).count(),0);
  assert.ok(await memo(page,'升级后编辑，需保留').isVisible());
  await settings(page);
  await page.click('#open-trash');
  await page.locator('#notes .note-card',{hasText:bodies[0]}).waitFor();
}

// Each tab has a different preview. The first commit owns the only undo
// record. Reject the stale attempt even though no source records overlap.
async function checkConcurrentImports(page) {
  await tab(page,'memos');
  const pending = '旧窗口有待确认的计划', committed = '先确认的新计划';
  await dropPlan(page,encode({type:'memo',body:pending}));
  await page.click('#ai-all');
  await inAnotherTab(page, async peer => {
    await peer.locator('#app').waitFor();
    await dropPlan(peer,encode({type:'memo',body:committed}));
    await peer.click('#ai-all');
    await peer.click('#ai-apply');
    await memo(peer,committed).waitFor();
  });
  const saved = await snapshot(page);
  assert.ok(saved.undo);
  await page.click('#ai-apply');
  await page.locator('#ai-status',{hasText:'未写入'}).waitFor();
  assert.deepEqual(await snapshot(page),saved);
  await page.reload();
  await tab(page,'memos');
  assert.equal(await memo(page,pending).count(),0);
  await editMemo(page,committed,'已编辑的计划');
  await settings(page);
  assert.equal(await page.isVisible('#undo-import'),false,'Hide undo if every record is protected');
  assert.equal((await snapshot(page)).undo,saved.undo,'Do not rewrite unavailable undo history');
  await page.click('#settings-back');
}

export async function testReview(page) {
  const context = page.context();
  const origin = new URL(page.url()).origin;
  const unexpected = [];
  function observe(request) {
    const url = new URL(request.url());
    if (url.origin !== origin || request.method() !== 'GET' || url.pathname.startsWith('/api/') || url.search) {
      unexpected.push([request.method(), url.origin, url.pathname]);
    }
  }
  context.on('request', observe);
  try {
    await exerciseReview(page);
    await checkSimilarSources(page);
    await checkLegacyUndo(page);
    await checkConcurrentImports(page);
    assert.deepEqual(unexpected, [], 'Local review should only request static assets, never transmit the plan');
  } finally { context.off('request', observe); }
}

async function exerciseReview(page) {
  const $ = selector => page.locator(selector);
  const click = selector => $(selector).click();
  const options = $('#ai-body .review-option');
  const status = $('#ai-status');
  const close = () => $('#ai-dialog').waitFor({ state: 'hidden' });
  const reloadUndo = async () => {
    await page.reload();
    await openUndo(page);
  };
  await $('#app').waitFor();
  assert.equal(await $('#open-ai,#ai-input,#ai-example,#ai-sources,#ai-file,#share-review').count(),0);
  assert.equal((await snapshot(page)).records, 0, 'Review tests require an empty, disposable context');
  const source = '周末去湖边看候鸟';
  const excluded = '未选择的私人随笔';
  const marker = '![图像](surge-blob:255ee76c-bcf6-4c79-8e62-2713c500a12f)';
  await tab(page, 'memos');
  for (const body of [excluded, source + '\n' + marker]) {
    await $('#memo-input').fill(body);
    await click('#memo-submit');
    await page.waitForFunction(() => document.querySelector('#memo-input').value === '');
  }
  const sourceId = await memo(page, source).getAttribute('data-note-id');
  const before = await snapshot(page);
  assert.equal(before.records,2);
  assert.equal(before.undo,undefined);

  const generated = { type: 'memo', body: '给朋友做一份观鸟路线图' };
  const edited = '改为和朋友一起绘制路线图';
  const reusable = { type: 'memo', body: '标记沿途补水点' };
  const linked = { type: 'todo', title: '准备观鸟装备', items: ['预约望远镜', '准备水杯'], day: '2040-05-02', sourceId };
  await checkGuardedDrops(page,encode(generated));
  await checkFileOrder(page);
  for (const [value, reason] of [
    ['{"version":1,"actions":[', /JSON/],
    [encode(generated,{ type:'delete',id:sourceId }), /仅支持/],
    [encode({type:'memo', body:'<img src=x onerror=alert(1)>'}), /纯文本/],
    [encode({...linked,day:'2027-02-29'}), /日期/],
    [encode({...linked,path:'../plan.json'}), /不支持/],
    ['{"version":1,"actions":[{"type":"delete","type":"memo","body":"重复字段"}]}', /重复字段/],
    [' '.repeat(65537), /64 KiB/],
    [[0xff,0xfe], /UTF-8/],
    ['[]', /JSON/]
  ]) {
    await dropFiles(page,[{ name:'invalid.json',value }]);
    await $('#toast').filter({hasText:reason}).waitFor();
    assert.equal(await $('#ai-dialog[open], #ai-apply, #ai-body img').count(),0);
  }
  await dropPlan(page,encode(generated));
  assert.equal(await options.count(),1);
  await options.locator('input').check();
  await click('#ai-close');
  await close();
  assert.deepEqual(await snapshot(page),before,'Invalid files or dismissed previews must leave no writes');

  // One existing duplicate, one repeated task and one unavailable source.
  const skipped = { type: 'todo', title: '暂不添加的拍照计划' };
  const missing = { ...linked, title: '来源不存在', sourceId: 'ff3cc967-02da-48e2-ac56-09db6eb67756' };
  const proposal = encode(linked, generated, reusable, skipped, { type: 'memo', body: excluded }, linked, missing);
  await dropPlan(page,proposal);
  assert.ok(!(await $('#ai-body').textContent()).includes('surge-blob:'));
  assert.equal(await options.count(), 7);
  assert.ok(await $('#ai-apply').isDisabled());
  assert.equal(await options.locator('input:checked').count(), 0);
  assert.deepEqual(await options.first().locator('li').allTextContents(), linked.items);
  assert.ok((await options.first().textContent()).includes(source));
  assert.ok((await options.first().textContent()).includes(linked.day));
  for (const index of [4, 5, 6]) assert.ok(await options.nth(index).locator('.review-warning').isVisible());
  assert.ok(await options.last().locator('input').isDisabled());
  await click('#ai-all');
  assert.deepEqual(await options.locator('input').evaluateAll(boxes => boxes.map(box => box.checked)),
    [true, true, true, true, false, false, false]);
  await options.filter({ hasText: skipped.title }).locator('input').uncheck();
  assert.equal(await options.locator('input:checked').count(), 3);
  assert.deepEqual(await snapshot(page), before, 'Choosing rows must still be a preview');
  await click('#ai-apply');
  await close();
  const applied = await snapshot(page);
  assert.equal(applied.records, 5);
  assert.equal(typeof applied.undo, 'string');
  assert.ok(!applied.undo.includes(generated.body));
  assert.deepEqual(await $('.todo-card-title strong').allTextContents(), [linked.title]);
  await click('.todo-card-title');
  await click('#start-focus');
  await click('#focus-toggle');
  await openUndo(page);
  assert.ok(await options.filter({ hasText: linked.title }).locator('.review-warning').isVisible());
  await click('#ai-close');
  await close();
  assert.ok(await $('#settings-panel').isVisible());
  await click('#settings-back');
  await click('#focus-stop');
  await click('.task-source');
  assert.equal(await $('#memo-edit-text').inputValue(), source);
  // A missing photo is retryable. Importing or opening the source must
  // preserve its complete body, including the unavailable reference.
  await $('#memo-edit-images .memo-photo-open.failed').waitFor();
  assert.equal((await read(page)).records.find(note => note.id === sourceId).body, source + '\n' + marker);
  await click('#memo-edit-cancel');
  await tab(page, 'memos');
  assert.equal(await $('.memo-card').count(), 4);
  assert.ok((await memo(page, source).locator('.related-task').textContent()).includes(linked.title));

  await editMemo(page,generated.body,edited);
  await reloadUndo();
  assert.ok(await options.filter({ hasText: edited }).locator('.review-warning').isVisible());
  assert.equal(await options.locator('.review-warning').count(), 1);

  // The new reference only writes to a new task. The source's own stamps
  // cannot detect this race. A stale undo must preserve the entire batch.
  await inAnotherTab(page, async other => {
    await tab(other, 'memos');
    const card = memo(other, reusable.body);
    await card.locator('.make-task').click();
    await other.locator('#todo-done').click();
    await card.locator('.related-task').waitFor();
  });
  const changed = await snapshot(page);
  assert.equal(changed.records, 6);
  await click('#ai-confirm-undo');
  await status.filter({ hasText: /未写入|Nothing was written/ }).waitFor();
  assert.deepEqual(await snapshot(page), changed);
  await reloadUndo();
  assert.equal(await options.count(), 3);
  assert.equal(await options.locator('.review-warning').count(), 2);
  for (const body of [edited, reusable.body]) {
    assert.ok(await options.filter({ hasText: body }).locator('.review-warning').isVisible());
  }
  await click('#ai-confirm-undo');
  await close();
  assert.equal((await snapshot(page)).undo, undefined);
  await page.reload();
  await tab(page, 'todos');
  assert.deepEqual(await $('.todo-card-title strong').allTextContents(), [reusable.body]);
  assert.ok(await $('.task-source').isEnabled());
  await tab(page, 'memos');
  assert.equal(await $('.memo-card').count(), 4);
  assert.equal(await memo(page, source).locator('.related-task').count(), 0);
  assert.ok(await memo(page, edited).isVisible());
  assert.ok(await memo(page, reusable.body).locator('.related-task').isVisible());
  await settings(page);
  assert.equal(await $('#undo-import').isVisible(),false);
  await click('#open-trash');
  assert.deepEqual(await $('#notes .note-card h3').allTextContents(), [linked.title]);
}

export async function testEditProposal(page) {
  await page.setViewportSize({ width:320, height:640 });
  await page.fill('#memo-input','读书会原始材料');
  await page.click('#memo-submit');
  await page.waitForFunction(() => !document.querySelector('#memo-input').value);
  await tab(page,'memos');
  const id = await page.getAttribute('.memo-card', 'data-note-id');
  const original = await snapshot(page);
  const proposal = encode({ type:'todo',title:'发通知' }, { type:'memo',body:'考虑换一个阅读地点' });
  const options = page.locator('#ai-body .review-option');
  const adjust = index => options.nth(index).locator('.adjust-proposal').click();
  await dropPlan(page,proposal);
  await page.click('#ai-all');
  await adjust(0);
  await page.fill('#ai-edit-title','');
  await page.click('#ai-edit-save');
  await page.locator('#ai-status',{hasText:'需要可见文字'}).waitFor();
  await page.fill('#ai-edit-title','联系参与者');
  await page.fill('#ai-edit-steps','拟好通知\n\n确定人数');
  await page.fill('#ai-edit-date','2027-02-05');
  await page.click('#ai-edit-link');
  await page.check('#record-chooser input[type=radio]');
  await page.click('#chooser-save');
  await page.locator('#ai-body .proposal-link',{hasText:'读书会原始材料'}).waitFor();
  assert.ok(await page.locator('#ai-dialog').evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.click('#ai-edit-save');
  assert.ok(!await options.first().locator('input').isChecked(), 'Reconfirm edited proposal');
  assert.ok(await options.last().locator('input').isChecked(), 'Keep choice of other unchanged proposal');
  assert.match(await options.first().textContent(),/2027-02-05/);
  await adjust(1);
  await page.fill('#ai-edit-body','编辑中，不要写入');
  await page.keyboard.press('Escape');
  assert.match(await options.last().textContent(),/考虑换一个阅读地点/);
  await adjust(1);
  await page.fill('#ai-edit-body','读书会原始材料');
  await page.click('#ai-edit-save');
  await options.last().locator('.review-warning',{hasText:'重复'}).waitFor();
  assert.ok(await page.isDisabled('#ai-apply'));
  await page.click('#ai-all');
  assert.ok(!await options.last().locator('input').isChecked());
  assert.deepEqual(await snapshot(page),original);
  await page.click('#ai-apply');
  await page.locator('.todo-card',{hasText:'联系参与者'}).waitFor();
  assert.equal(await page.locator('.todo-card').count(),1);
  await page.click('.todo-card-title');
  assert.equal(await page.inputValue('#todo-day'),'2027-02-05');
  assert.deepEqual(await page.locator('.todo-edit-row input[type=text]').evaluateAll(nodes => nodes.map(n => n.value)),['拟好通知','确定人数']);
  assert.match(await page.textContent('#todo-source'),/原始材料/);
  await page.click('#todo-close');
  await page.click('#toast button');
  await page.locator('#ai-confirm-undo').waitFor();
  await page.click('#ai-confirm-undo');
  await page.waitForSelector('#ai-dialog',{state:'hidden'});
  assert.equal(await page.locator('.todo-card').count(),0);

  // A separate tab changes an already previewed source while editing a
  // different proposal. Rebuilding the preview cannot grant a fresh stamp.
  await dropPlan(page,encode({type:'todo',title:'收拾场地',sourceId:id}, {type:'memo',body:'随笔'}));
  await options.first().locator('input').check();
  await adjust(1);
  await inAnotherTab(page, async peer => {
    await tab(peer,'memos');
    await peer.click('.edit-memo');
    await peer.fill('#memo-edit-text','修改了来源内容');
    await peer.click('#memo-form [type=submit]');
    await memo(peer,'修改了来源内容').waitFor();
  });
  const afterChange = await snapshot(page);
  await page.fill('#ai-edit-body','新的发现');
  await page.click('#ai-edit-save');
  await page.click('#ai-apply');
  await page.locator('#ai-status',{hasText:'未写入'}).waitFor();
  assert.deepEqual(await snapshot(page),afterChange);
}
