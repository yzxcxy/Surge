// Optional because a source archive or shallow checkout may lack this commit.
// Start the real November UI, close its server without disabling the browser's
// network, then reuse that exact origin with the current preview server.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPreviewServer } from '../../scripts/serve-web.mjs';
import { dropPlan } from './review.mjs';

async function writeLegacy(root) {
  const revision = '3d78c3a590d44bab031e2941c3869f0e24af78fa';
  const read = (...args) => execFileSync('git', args, {
    cwd: new URL('../../', import.meta.url), env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }
  });
  const files = read('ls-tree', '--name-only', revision + ':web').toString().trim().split('\n');
  for (const file of files) {
    if (file === 'icon-source.png') continue; // Design source, not used at runtime.
    assert.match(file, /^[\w-]+\.(m?js|css|png|html|webmanifest)$/);
    await writeFile(join(root, file), read('show', revision + ':web/' + file));
  }
}

async function listen(server, port = 0) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
async function stop(server) {
  if (!server.listening) return;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}
async function checkNotes(page, bodies) {
  await page.waitForFunction(n => document.querySelectorAll('#notes .note-card').length === n, bodies.length);
  for (const body of bodies) {
    const card = page.locator('#notes .note-card', { hasText:body });
    assert.equal(await card.count(), 1);
  }
}

export async function testUpgrade(page) {
  const legacy = await mkdtemp(join(tmpdir(), 'surge-legacy-web-'));
  const before = createPreviewServer(legacy);
  const after = createPreviewServer();
  const notes = ['夜读时看到一句很好的比喻', '从图书馆走到植物园', '请大家各带一张城市照片', '确定周末采风的集合地点'];
  try {
    await writeLegacy(legacy);
    const port = await listen(before);
    await page.setViewportSize({width:624, height:865});
    await page.goto('http://127.0.0.1:' + port + '/');
    await page.locator('#app').waitFor();
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    assert.equal(await page.locator('#capture').count(), 0);
    for (const body of notes) {
      await page.click('#fab');
      await page.fill('#note-body', body);
      await page.click('#back');
      await page.locator('#notes .note-card', {hasText:body}).waitFor();
    }
    await stop(before);
    await page.reload();
    assert.ok(await page.evaluate(() => navigator.onLine));
    await checkNotes(page, notes);
    assert.equal(await page.locator('#capture').count(), 0);
    await listen(after, port);
    await page.reload();
    await page.locator('#capture').waitFor();
    assert.equal(await page.locator('#open-ai,#share-review').count(),0);
    await checkNotes(page, notes);
    assert.deepEqual(await page.locator('#notes h3').allTextContents(), [...notes].reverse());
    // Use an awaited boolean rather than treating the cache lookup Promise
    // as proof of activation. The outgoing worker can serve newer files
    // before the incoming worker has taken control of this page.
    const ready = await page.evaluate(async () => {
      const end = performance.now() + 10000;
      do {
        const names = (await caches.keys()).filter(name => /^surge-v\d+$/.test(name));
        if (names.length === 1 && names[0] !== 'surge-v26' &&
            navigator.serviceWorker.controller?.state === 'activated' &&
            await (await caches.open(names[0])).match('/workspace.css')) return names[0];
        await new Promise(resolve => setTimeout(resolve, 50));
      } while (performance.now() < end);
      return null;
    });
    assert.ok(ready, 'The new app shell should have installed and activated');
    assert.equal(await page.isVisible('#preview-status'), false);
    await stop(after);
    const cached = await page.reload();
    await checkNotes(page, notes);
    assert.ok(cached.fromServiceWorker());
    assert.equal(await page.locator('html[data-offline-preview]').count(), 1);
    assert.deepEqual(await page.evaluate(() => caches.keys()), [ready]);
    await page.locator('#preview-status').waitFor();
    await dropPlan(page,JSON.stringify({version:1,actions:[{type:'memo',body:'离线预览文件'}]}));
    await page.click('#ai-cancel');
    await checkNotes(page,notes);
    if (process.env.SURGE_SCREENSHOTS) await page.screenshot({path:join(process.env.SURGE_SCREENSHOTS,'offline-preview.png')});
    await page.click('#preview-status button');
    await page.locator('#preview-status [role=status]', {hasText:'仍未连接'}).waitFor();
    assert.ok(await page.isVisible('#preview-status details p'));
    await page.setViewportSize({width:320, height:650});
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const draft = '重连时保留这条草稿';
    await page.fill('#memo-input', draft);
    await page.locator('#draft-status', {hasText:'已保存'}).waitFor();
    await listen(after, port);
    await page.click('#preview-status button');
    await page.locator('#preview-status [role=status]', {hasText:'已连接'}).waitFor();
    assert.equal(await page.inputValue('#memo-input'), draft);
    await page.reload();
    await checkNotes(page, notes);
    assert.equal(await page.inputValue('#memo-input'), draft);
    assert.equal(await page.isVisible('#preview-status'), false);
    assert.equal(await page.locator('html[data-offline-preview]').count(), 0);
  } finally {
    await Promise.all([stop(before), stop(after)]);
    await rm(legacy, {recursive:true, force:true});
  }
}
