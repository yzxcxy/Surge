import assert from 'node:assert/strict';

// Replace only the browser's discovery surface. The page, IndexedDB,
// encryption, service worker and tool implementations are the production ones.
function captureTools(mode) {
  const registry = window.tools = {};
  const context = {registerTool(tool) { registry[tool.name] = tool; }};
  Object.defineProperty(document, 'modelContext', {value:mode === 'current' ? context : undefined});
  Object.defineProperty(navigator, 'modelContext', {value:mode === 'legacy' ? context : undefined});
  if (mode === 'native') window.Capacitor = {isNativePlatform: () => true};
  if (location.pathname !== '/codex.html') return;
  const audit = window.audit = {open:0, transactions:[], reads:[]};
  const wrap = (prototype, name, report) => {
    const original = prototype[name];
    prototype[name] = function (...args) {
      report.call(this, ...args);
      return original.apply(this,args);
    };
  };
  wrap(IDBFactory.prototype,'open', () => audit.open++);
  wrap(IDBDatabase.prototype,'transaction', (stores,mode) => audit.transactions.push([stores,mode]));
  wrap(IDBObjectStore.prototype,'get',function (key) { audit.reads.push([this.name,'get',key]); });
  wrap(IDBObjectStore.prototype,'getAll',function () { audit.reads.push([this.name,'getAll']); });
}

const query = (client, name, args = {}, aborted = false) =>
  client.evaluate(async ({name,args,aborted}) => {
    const controller = new AbortController();
    if (aborted) controller.abort();
    const response = await window.tools[name].execute(args, {signal:controller.signal});
    if (response.isError) return {error:response.content[0].text};
    return JSON.parse(response.content[0].text);
  }, {name,args,aborted});

const snapshot = page => page.evaluate(async () => {
  const {openDb, allOps, getMeta} = await import('/db.mjs');
  const db = await openDb();
  try { return {ops:await allOps(db), draft:await getMeta(db,'memoDraft')}; }
  finally { db.close(); }
});

async function emptyLibrary(browser, url) {
  const context = await browser.newContext();
  try {
    const view = await context.newPage();
    view.setDefaultTimeout(6000);
    await view.addInitScript(captureTools,'legacy');
    await view.goto(url);
    await view.getByText('本机只读工具已就绪').waitFor();
    const databases = () => view.evaluate(async () => (await indexedDB.databases()).map(({name,version}) => [name,version]));
    assert.deepEqual(await databases(),[]);
    assert.match((await query(view,'surge_agenda')).error,/无法读取/);
    assert.deepEqual(await databases(),[], 'A failed lookup must not create a new empty library');
    await view.evaluate(() => new Promise(resolve => {
      const request = indexedDB.open('surge-v1',1);
      request.onupgradeneeded = () => request.result.createObjectStore('legacy');
      request.onsuccess = () => { request.result.close(); resolve(); };
    }));
    assert.match((await query(view,'surge_search',{query:'旧笔记'})).error,/无法读取/);
    assert.deepEqual(await databases(),[['surge-v1',1]], 'Only the notebook can migrate old data');
    for (const mode of ['missing','native']) {
      const restricted = await context.newPage();
      await restricted.addInitScript(captureTools,mode);
      await restricted.goto(url);
      await restricted.locator('#status').filter({hasText:mode === 'native' ? '仅支持本机' : '不支持 WebMCP'}).waitFor({timeout:6000});
      assert.deepEqual(await restricted.evaluate(() => [Object.keys(window.tools),window.audit.open]),[[],0]);
    }
  } finally { await context.close(); }
}

export async function testLibrary(page) {
  const url = new URL('/codex.html',page.url()).href;
  const context = page.context();
  await emptyLibrary(context.browser(), url);
  await context.addInitScript(captureTools,'current');
  await page.reload();
  await page.locator('#app').waitFor();
  await page.waitForFunction(() => navigator.serviceWorker.controller);
  assert.equal(await page.locator('#open-ai,#share-review,[href*="codex.html"]').count(),0);
  assert.deepEqual(await page.evaluate(() => Object.keys(window.tools)),[]);
  await page.evaluate(src => {
    const frame = document.createElement('iframe');
    frame.src = src;
    frame.hidden = true;
    document.body.append(frame);
  }, url);
  await page.frameLocator('iframe').locator('#status',{hasText:'仅支持本机'}).waitFor({state:'attached'});
  assert.deepEqual(await page.frame({url}).evaluate(() => [Object.keys(window.tools),window.audit.open]),[[],0]);
  await page.evaluate(() => document.querySelector('iframe').remove());

  const body = '记得给读书会带地图 🧭';
  const draft = '读书会未提交草稿';
  await page.fill('#memo-input',body);
  await page.click('#memo-submit');
  await page.waitForFunction(() => !document.querySelector('#memo-input').value);
  await page.click('.sidebar [data-tab=memos]');
  const id = await page.getAttribute('.memo-card','data-note-id');
  await page.fill('#memo-input',draft);
  await page.locator('#draft-status',{hasText:'已保存'}).waitFor();
  const before = await snapshot(page);
  assert.ok(before.draft && before.ops.length);
  const view = await context.newPage();
  view.setDefaultTimeout(6000);
  const network = [], errors = [];
  view.on('pageerror', error => errors.push(error.message));
  const ready = async () => {
    await view.goto(url);
    await view.getByText('本机只读工具已就绪').waitFor();
    assert.equal(await view.evaluate(() => window.audit.open),0);
  };
  await ready();
  assert.deepEqual(await view.evaluate(() => Object.values(window.tools).map(t =>
    [t.name,t.annotations.readOnlyHint,t.annotations.untrustedContentHint]).sort()),
    ['surge_agenda','surge_read','surge_search'].map(name => [name,true,true]));
  assert.ok((await query(view,'surge_search',{query:'  '})).error);
  assert.ok((await query(view,'surge_agenda',{},true)).error);
  assert.equal(await view.evaluate(() => window.audit.open),0);
  const observe = request => network.push(request.url());
  view.on('request', observe);
  const hits = await query(view,'surge_search',{query:'读书会'});
  assert.deepEqual(hits.results.map(item => item.id), [id]);
  const recordUrl = new URL('/#record/' + id, url).href;
  assert.equal(hits.results[0].url,recordUrl);
  assert.equal((await query(view,'surge_read',{id})).body,body);
  assert.equal((await query(view,'surge_agenda',{view:'inbox'})).total,1);
  assert.equal((await query(view,'surge_search',{query:'草稿'})).total,0);
  assert.deepEqual(await view.evaluate(() => window.audit), {
    open:4, transactions:Array(4).fill([['meta','ops'],'readonly']),
    reads:Array(4).fill([['meta','get','deviceKey'],['ops','getAll']]).flat()
  });
  assert.deepEqual(await snapshot(page),before);
  assert.ok(!(await view.textContent('body')).includes(body));
  assert.deepEqual(network,[]);
  view.off('request', observe);
  await context.setOffline(true);
  try {
    await ready();
    assert.equal((await query(view,'surge_read',{id})).body,body);
    assert.equal((await query(view,'surge_search',{recentDays:7})).results[0].url,recordUrl);
    const link = await context.newPage();
    link.setDefaultTimeout(6000);
    await link.goto(recordUrl);
    await link.locator('#memo-dialog[open]').waitFor();
    assert.equal(await link.inputValue('#memo-edit-text'),body);
    assert.equal(new URL(link.url()).hash,'');
    await link.close();
    assert.deepEqual(await snapshot(page),before);
    await page.click('.edit-memo');
    await page.fill('#memo-edit-text','更新后的路线');
    await page.click('#memo-form [type=submit]');
    await page.locator('.memo-card-body',{hasText:'更新后的路线'}).waitFor();
    assert.equal((await query(view,'surge_read',{id})).body,'更新后的路线');
    page.once('dialog', dialog => dialog.accept());
    await page.click('.memo-delete');
    await page.locator('.memo-card').waitFor({state:'hidden'});
    assert.deepEqual(await query(view,'surge_read',{id}), {found:false});
    assert.equal((await query(view,'surge_agenda',{view:'inbox'})).total,0);
    assert.deepEqual((await snapshot(page)).draft,before.draft);
    const stale = await context.newPage();
    stale.setDefaultTimeout(6000);
    await stale.goto(recordUrl);
    await stale.locator('#toast',{hasText:'本机没有这条记录'}).waitFor();
    assert.equal(await stale.locator('dialog[open]').count(),0);
    await stale.close();
  } finally { await context.setOffline(false); }
  assert.deepEqual(errors,[]);
  await view.close();
}

// Follow result links to a note and its task. Navigating while editing must
// queue the new view and leave unsaved input intact. The same weekly schedule
// should drive both the tool and the seven date buttons.
export async function testCalendarLinks(page) {
  await page.context().addInitScript(captureTools,'current');
  const {source,daily,tuesday,week} = await page.evaluate(async () => {
    const {openDb,getMeta,putOps} = await import('/db.mjs');
    const {prepareChanges,taskFields} = await import('/changes.mjs');
    const {weekSchedule,dayKey} = await import('/planner.mjs');
    const week = weekSchedule([],dayKey()).days;
    const source = crypto.randomUUID(), tuesday = crypto.randomUUID(), daily = crypto.randomUUID();
    const task = (title,rule) => taskFields(null,{
      title,items:[{text:'整理进度',done:false}],sourceId:source,reminderRule:rule,
      reminderAt:new Date(week[1]+'T09:00:00').getTime()-14*86400000
    });
    const changes = [
      {id:source,fields:{kind:'note',title:'课程记录',body:'一段原文',updatedAt:Date.now()}},
      {id:daily,fields:task('每天复盘','daily')},
      {id:tuesday,fields:task('周二讨论','weekly')}
    ];
    const db = await openDb();
    try {
      const key = await getMeta(db,'deviceKey');
      const {ops} = await prepareChanges(new Map(),changes,key,crypto.randomUUID(),0);
      await putOps(db,ops);
    } finally { db.close(); }
    return {source,daily,tuesday,week};
  });
  const base = page.url();
  const reader = await page.context().newPage();
  await reader.goto(new URL('/codex.html',base).href);
  await reader.getByText('本机只读工具已就绪').waitFor({timeout:6000});
  const getWeek = () => query(reader,'surge_agenda',{view:'week',day:week[5]});
  const results = await getWeek();
  const weekly = results.results.find(row => row.id===tuesday);
  assert.equal(weekly.sourceId,source);
  assert.deepEqual(weekly.days,[week[1]]);
  assert.deepEqual(results.results.find(row => row.id===daily).days,week);
  const note = await query(reader,'surge_read',{id:source});
  assert.equal(note.taskCount,2);
  assert.equal(note.tasks.find(task => task.id === tuesday).url,weekly.url);
  await page.reload();
  await page.locator('#app').waitFor();
  const before = await snapshot(page);
  await page.goto(weekly.url);
  await page.locator('#todo-dialog[open]').waitFor();
  assert.equal(await page.inputValue('#todo-title'),'周二讨论');
  await page.fill('#todo-title','暂不保存');
  await page.goto(note.url);
  await page.waitForFunction(() => !location.hash);
  assert.equal(await page.inputValue('#todo-title'),'暂不保存');
  assert.ok(await page.isHidden('#editor'));
  page.once('dialog', dialog => dialog.accept());
  await page.click('#todo-close');
  await page.locator('#editor').waitFor();
  assert.equal(await page.inputValue('#note-title'),'课程记录');
  await page.click('#back');
  assert.deepEqual(await snapshot(page),before);
  await page.click('.sidebar [data-tab=todos]');
  await page.click('[data-filter=week]');
  const days = page.locator('.week-day');
  const counts = () => days.evaluateAll(nodes => nodes.map(node => Number(node.getAttribute('aria-label').split(' · ')[1].split(' ')[0])));
  assert.deepEqual(await counts(),[1,2,1,1,1,1,1]);
  await days.nth(1).click();
  assert.equal(await page.locator('.todo-card').count(),2);
  await days.nth(5).click();
  const current = page.locator('.todo-card[data-note-id="' + daily + '"]');
  assert.ok((await current.locator('.task-date').getAttribute('aria-label')).includes(week[5]));
  assert.equal(await page.locator('.todo-card').count(),1);
  await current.locator('input[type=checkbox]').first().check();
  await page.waitForFunction(() => document.querySelectorAll('.week-day .has-tasks').length === 1);
  assert.deepEqual(await counts(),[0,1,0,0,0,0,0]);
  const completed = (await getWeek()).results.find(row => row.id===daily);
  assert.ok(completed.completed);
  assert.deepEqual(completed.days,[completed.completedDay]);
  assert.ok(!('reminderAt' in completed));
  await reader.close();
}
