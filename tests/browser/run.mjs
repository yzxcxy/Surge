// Optional browser suite. Resolve an existing Playwright installation only.
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { testStorage } from './storage.mjs';
import { testWorkflows, testEditor, testKeyboard, testDraftFailure, testEditorFailure, testLegacy, testFocus } from './workflows.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SURGE_PLAYWRIGHT || 'playwright');
const dir = await mkdtemp(join(tmpdir(), 'surge-browser-'));
const token = crypto.randomUUID();
process.env.NODE_ENV = 'test';
process.env.SURGE_DATA_DIR = dir;
process.env.SURGE_TOKEN = token;
delete process.env.SURGE_READ_TOKEN;
const { server } = await import('../../server/index.mjs');
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port;
let browser;
const errors = [];
const only = process.argv.slice(2);
const unknown = new Set(only);
async function run(name, test, { peer = false, native = false, mobile = false } = {}) {
  if (only.length && !only.includes(name)) return;
  unknown.delete(name);
  const contexts = [];
  async function openPage() {
    const context = await browser.newContext({
      reducedMotion: 'reduce', locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 860 },
      isMobile: mobile, hasTouch: mobile
    });
    contexts.push(context);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    if (native) await context.addInitScript(() => {
      window.mockNotifications = [];
      window.entryEvents = {};
      const addListener = (event, fn) => { window.entryEvents[event] = fn; };
      window.Capacitor = { isNativePlatform: () => true, Plugins: { SurgeCapture: { addListener }, LocalNotifications: {
        addListener,
        checkPermissions: async () => ({ display:'granted' }),
        checkExactNotificationSetting: async () => ({ exact_alarm:'granted' }),
        getPending: async () => ({ notifications: window.mockNotifications }),
        cancel: async ({notifications}) => {
          window.mockNotifications = window.mockNotifications.filter(row => !notifications.some(item => item.id === row.id));
        },
        schedule: async ({notifications}) => { window.mockNotifications.push(...notifications); }
      } } };
    });
    const page = await context.newPage();
    page.on('pageerror', error => { errors.push(error.message); console.error(error); });
    page.setDefaultTimeout(6000);
    await page.goto(base);
    await page.locator('#app').waitFor();
    return page;
  }
  let page;
  try {
    page = await openPage();
    if (peer) await test(page, await openPage(), { base, token });
    else await test(page);
    assert.deepEqual(errors, []);
    console.log('PASS', name);
  } catch (error) {
    console.error('FAIL', name);
    if (process.env.SURGE_SCREENSHOTS && page && !page.isClosed()) await page.screenshot({ path: join(process.env.SURGE_SCREENSHOTS, 'failure-' + name + '.png') });
    throw error;
  } finally {
    await Promise.all(contexts.map(ctx => ctx.close()));
  }
}
try {
  browser = await chromium.launch({ headless: true });
  if (only.includes('codex')) await run('codex', async page => (await import('./codex.mjs')).testCodex(page));
  if (only.includes('preview-upgrade')) await run('preview-upgrade', async page => (await import('./preview.mjs')).testUpgrade(page));
  await run('storage', testStorage);
  await run('appearance', async page => (await import('./appearance.mjs')).testAppearance(page));
  await run('library', async page => (await import('./library.mjs')).testLibrary(page));
  await run('unreadable', async page => (await import('./integrity.mjs')).testUnreadableVault(page));
  await run('purge', async page => (await import('./integrity.mjs')).testPurgeIntegrity(page));
  await run('calendar-links', async page => (await import('./library.mjs')).testCalendarLinks(page));
  await run('legacy', testLegacy);
  await run('cards', async page => (await import('./workflows.mjs')).testCards(page));
  await run('categories', async page => (await import('./integrity.mjs')).testCategoryIntegrity(page));
  await run('category-archive', async page => (await import('./category-archive.mjs')).testCategoryArchive(page));
  await run('archive-mobile', async page => (await import('./category-archive.mjs')).testMobileArchive(page), {mobile:true,native:true});
  await run('parallel', async page => (await import('./integrity.mjs')).testParallelEdits(page));
  await run('metadata', async page => (await import('./integrity.mjs')).testLocalState(page));
  await run('roundtrip', async page => (await import('./editor.mjs')).testEditorRoundtrip(page));
  await run('typing', async page => (await import('./typing.mjs')).testTyping(page));
  await run('typing-mobile', async page => (await import('./typing.mjs')).testMobileTyping(page), {native:true,mobile:true});
  await run('attachments', async page => (await import('./attachments.mjs')).testAttachments(page));
  await run('photo-mobile', async page => (await import('./attachments.mjs')).testMobilePhoto(page), {native:true,mobile:true});
  await run('memo-images', async page => (await import('./memo-images.mjs')).testMemoImages(page));
  await run('memo-images-mobile', async page => (await import('./memo-images.mjs')).testMobileMemoImages(page), {native:true,mobile:true});
  await run('focus', testFocus);
  await run('focus-panel', async page => (await import('./focus-panel.mjs')).testFocusPanel(page));
  await run('workflow', testWorkflows);
  await run('source', async page => (await import('./planning.mjs')).testSourceChoice(page), { mobile:true });
  await run('week', async page => (await import('./planning.mjs')).testWeekPicker(page), { mobile:true });
  await run('calendar', async page => (await import('./planning.mjs')).testCalendarNavigation(page), { mobile:true, native:true });
  await run('task-details', async page => (await import('./planning.mjs')).testTaskDetails(page));
  await run('task-delete', async page => (await import('./planning.mjs')).testTaskDeletion(page), { mobile:true, native:true });
  await run('editor', testEditor);
  await run('editor-failure', testEditorFailure);
  await run('mobile', testKeyboard, { native: true, mobile: true });
  await run('native-layout', async page => (await import('./appearance.mjs')).testNativeLayout(page), {native:true, mobile:true});
  await run('map-tools', async page => (await import('./appearance.mjs')).testMapTools(page));
  await run('shortcuts', async page => (await import('./entries.mjs')).testShortcuts(page));
  await run('share', async page => (await import('./entries.mjs')).testSharing(page), { native: true, mobile: true });
  await run('extract', async page => (await import('./entries.mjs')).testExtract(page));
  await run('paging', async page => (await import('./entries.mjs')).testPaging(page));
  await run('search', async page => (await import('./entries.mjs')).testSearch(page));
  await run('draft', testDraftFailure);
  await run('adjust', async page => (await import('./review.mjs')).testEditProposal(page), { mobile:true });
  await run('review', async page => (await import('./review.mjs')).testReview(page));
  await run('sync', async (...args) => (await import('./sync.mjs')).testSync(...args), { peer: true });
  if (unknown.size) throw new Error('Unknown browser test: ' + [...unknown].join(', '));
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
}
