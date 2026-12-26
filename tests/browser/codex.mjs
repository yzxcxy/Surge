// Opt-in integration smoke test. Use an installed CLI, no model turn, no
// credentials, and a private HOME so the user's registrations are untouched.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { dropPlan, openUndo } from './review.mjs';

const tool = 'surge_propose_plan';
const script = fileURLToPath(new URL('../../scripts/surge-mcp.mjs', import.meta.url));

// Use a separate local sync vault even when the ordinary sync suite runs
// in the same process. No environment from the user's configuration is used.
async function startVault(root) {
  const token = crypto.randomUUID(), reader = crypto.randomUUID(), passphrase = crypto.randomUUID();
  const config = { SURGE_DATA_DIR:join(root, 'vault'), SURGE_TOKEN:token, SURGE_READ_TOKEN:reader };
  const previous = Object.entries(config).map(([key]) => [key, process.env[key]]);
  let server;
  try {
    Object.assign(process.env, config);
    ({server} = await import('../../server/index.mjs?codex-smoke'));
  } finally {
    for (const [key,value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  return {server, base, token, env:{ SURGE_MCP_SERVER:base, SURGE_MCP_TOKEN:reader, SURGE_MCP_PASSPHRASE:passphrase }};
}

async function connect(page, {base, token, env}) {
  await page.click('#settings');
  await page.click('#sync-details summary');
  await page.fill('#server', base);
  await page.fill('#token', token);
  await page.fill('#sync-passphrase', env.SURGE_MCP_PASSPHRASE);
  await page.click('#enable-sync');
  await page.locator('#enable-sync:enabled').waitFor();
  assert.equal(await page.textContent('#settings-error'), '');
  await page.locator('#sync-dot.online').waitFor({state:'attached'});
  await page.click('#settings-back');
}

async function produce(root, outbox, plan, readerEnv) {
  const home = join(root, 'config');
  await mkdir(home, { mode:0o700 });
  const config = [
    // Do not preconnect to a model provider when starting the temporary thread.
    'model_provider = "local_test"',
    '[model_providers.local_test]',
    'name = "Unused local test provider"',
    'base_url = "http://127.0.0.1:1/v1"',
    'wire_api = "responses"',
    '[mcp_servers.surge]',
    'command = ' + JSON.stringify(process.execPath),
    'args = ' + JSON.stringify([script, '--outbox', outbox]),
    '[mcp_servers.surge_reader]',
    'command = ' + JSON.stringify(process.execPath),
    'args = ' + JSON.stringify([script, '--sync']),
    'env_vars = ' + JSON.stringify(Object.keys(readerEnv))
  ].join('\n');
  await writeFile(join(home, 'config.toml'), config, { mode:0o600 });
  const env = { HOME:root, CODEX_HOME:home, TMPDIR:root, PATH:process.env.PATH, ...readerEnv };
  const child = spawn('codex', ['app-server','--listen','stdio://'], { cwd:root, env, stdio:['pipe','pipe','pipe'] });
  const close = once(child, 'close').catch(() => {});
  const pending = new Map();
  let counter = 0;
  const send = frame => child.stdin.write(JSON.stringify(frame) + '\n');
  function request(method, params) {
    return new Promise((resolve,reject) => {
      const id = ++counter;
      const timeout = setTimeout(() => reject(new Error('Codex timeout: ' + method)), 15000);
      pending.set(id, msg => {
        clearTimeout(timeout);
        pending.delete(id);
        if (msg.error) reject(new Error(method + ' ' + msg.error.message));
        else resolve(msg.result);
      });
      send({id,method,params});
    });
  }
  child.stderr.resume();
  child.stdin.on('error', () => {}); // early exit is reported below
  child.on('close', () => {
    for (const reply of pending.values()) reply({ error:{message:'Codex CLI unavailable or closed early'} });
  });
  createInterface({input:child.stdout}).on('line', line => {
    const msg = JSON.parse(line);
    if (msg.method && msg.id != null) return send({id:msg.id,error:{code:-32601,message:'Not supported'}});
    pending.get(msg.id)?.(msg);
  });
  try {
    const hello = await request('initialize', { clientInfo:{ name:'surge_smoke',version:'1.0' }, capabilities:{} });
    assert.equal(await realpath(hello.codexHome), home);
    send({method:'initialized'});
    const inventory = await request('mcpServerStatus/list', {});
    const reader = inventory.data.find(server => server.name === 'surge_reader');
    assert.deepEqual(Object.keys(reader.tools).sort(), ['surge_agenda', 'surge_read', 'surge_search']);
    const entry = inventory.data.find(server => server.name === 'surge');
    assert.deepEqual(Object.keys(entry.tools), [tool]);
    const {thread} = await request('thread/start', { ephemeral:true, cwd:root, sandbox:'read-only' });
    const read = async (tool, args) => {
      const result = await request('mcpServer/tool/call', { threadId:thread.id, server:'surge_reader', tool, arguments:args });
      assert.ok(!result.isError, result.isError ? result.content[0].text : '');
      return JSON.parse(result.content[0].text);
    };
    const hits = await read('surge_search', { query:'读书会' });
    assert.equal(hits.total, 1);
    const id = hits.results[0].id;
    assert.equal(id, plan.actions[0].sourceId);
    assert.equal((await read('surge_read', { id })).body, '读书会分享一篇短文');
    const recent = await read('surge_search',{ recentDays:7, kind:'memo' });
    assert.equal(recent.results[0].id,id);
    assert.ok(!('url' in recent.results[0]));
    assert.deepEqual((await read('surge_agenda', { view:'inbox' })).results.map(item => item.id),[id]);
    const result = await request('mcpServer/tool/call', { threadId:thread.id, server:'surge', tool, arguments:plan });
    assert.ok(!result.isError);
    assert.deepEqual(JSON.parse(result.content[0].text), plan);
    const files = await readdir(outbox);
    assert.equal(files.length,1);
    const file = join(outbox, files[0]);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), plan);
    return file;
  } finally {
    child.stdin.end();
    const terminate = setTimeout(() => child.kill('SIGTERM'),1500);
    await close;
    clearTimeout(terminate);
  }
}

export async function testCodex(page) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'surge-codex-')));
  const vault = await startVault(root);
  try {
    await page.fill('#memo-input','读书会分享一篇短文');
    await page.click('#memo-submit');
    await page.waitForFunction(() => !document.querySelector('#memo-input').value);
    await page.click('.sidebar [data-tab=memos]');
    const id = await page.getAttribute('.memo-card','data-note-id');
    const plan = { version:1, actions:[
      { type:'todo', title:'准备读书会材料', items:['检查篇幅','打印短文'], sourceId:id },
      { type:'memo', body:'下次可以在书店举办。' }
    ] };
    await connect(page, vault);
    const log = join(root,'vault','ops.jsonl');
    const before = await readFile(log);
    assert.ok(before.length > 0 && !before.toString().includes('读书会'));
    const file = await produce(root, join(root,'outbox'), plan, vault.env);
    assert.deepEqual(await readFile(log), before);
    assert.equal(await page.locator('.related-task').count(),0);
    await dropPlan(page, await readFile(file,'utf8'));
    assert.ok(await page.isDisabled('#ai-apply'));
    assert.equal(await page.locator('#ai-body .review-option').count(),2);
    await page.locator('#ai-body input[type=checkbox]').first().check();
    await page.click('#ai-apply');
    await page.locator('.task-source', { hasText:'读书会分享一篇短文' }).waitFor();
    assert.equal(await page.locator('.todo-card').count(),1);
    await openUndo(page);
    await page.click('#ai-confirm-undo');
    await page.waitForSelector('#ai-dialog', { state:'hidden' });
    assert.equal(await page.locator('.todo-card').count(),0);
    await page.click('.sidebar [data-tab=memos]');
    assert.equal(await page.locator('.memo-card-body').count(),1);
    assert.equal(await page.textContent('.memo-card-body'),'读书会分享一篇短文');
  } finally {
    await page.close();
    vault.server.closeAllConnections();
    await new Promise(resolve => vault.server.close(resolve));
    await rm(root, { recursive:true,force:true });
  }
}
