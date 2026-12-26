import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveKey, makeOp } from '../web/core.mjs';
import { createReader } from '../scripts/surge-reader.mjs';

const env = {
  SURGE_MCP_SERVER: 'https://synthetic.invalid/private-prefix/',
  SURGE_MCP_TOKEN: randomUUID(),
  SURGE_MCP_PASSPHRASE: '合成口令-' + randomUUID()
};
const salt = randomBytes(16).toString('base64url');
const key = await deriveKey(env.SURGE_MCP_PASSPHRASE, salt);
const id = randomUUID(), actor = randomUUID();
const op = (clock, field, value) => makeOp(key, actor, clock, id, field, value);
const ops = await Promise.all([
  op(1, 'title', '北岸迁徙观察'), op(2, 'body', '旧内容不可返回'),
  op(3, 'kind', 'note'), op(4, 'body', '记录白鹭的起飞方向')
]);
const search = { query: '迁徙' };
const info = (current = salt) => Response.json({ protocol: 1, salt: current });
const page = (items = ops, cursor = items.length, hasMore = false) => Response.json({ ops: items, cursor, hasMore });
const hidden = [...Object.values(env), '旧内容不可返回', salt, ...ops.map(item => item.ciphertext)];
function noSecrets(text) {
  for (const value of hidden) assert.ok(!text.includes(value), 'Credentials, ciphertext and prior versions must stay private');
}
function failed(result) {
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent, undefined);
  noSecrets(JSON.stringify(result));
  assert.doesNotMatch(JSON.stringify(result), /北岸迁徙观察|白鹭/);
}

// Exercise the real stdio entry point in a clean working directory. The
// preload replaces fetch before any project imports, with no network listener.
const mock = String.raw`
  const { salt, ops } = JSON.parse(process.env.SYNTHETIC_VAULT);
  globalThis.fetch = async (target, options) => {
    const url = new URL(target);
    const info = url.pathname === '/private-prefix/api/info';
    const auth = new Headers(options.headers).get('authorization');
    if (url.origin !== 'https://synthetic.invalid' || options.method !== 'GET' ||
        options.redirect !== 'error' || options.body || options.cache !== 'no-store') throw Error();
    if (info && !auth && !url.search) return Response.json({ protocol: 1, salt });
    if (url.pathname !== '/private-prefix/api/ops' || auth !== 'Bearer ' + process.env.SURGE_MCP_TOKEN ||
        url.searchParams.get('salt') !== salt || url.searchParams.size !== 2) throw Error();
    const after = Number(url.searchParams.get('after'));
    const items = ops.slice(after, after + 2), cursor = after + items.length;
    return Response.json({ ops: items, cursor, hasMore: cursor < ops.length });
  };
`;
const script = fileURLToPath(new URL('../scripts/surge-mcp.mjs', import.meta.url));
const rpc = (id, method, params = {}) => ({ jsonrpc:'2.0', id, method, params });
const call = (id, name, args) => rpc(id, 'tools/call', { name, arguments: args });
test('--sync exposes only read tools, downloads every page on demand and writes no files', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'surge-reader-'));
  t.after(() => rmSync(cwd, { recursive:true, force:true }));
  const frames = [
    rpc(1, 'initialize', { protocolVersion:'2025-11-25' }), rpc(2, 'tools/list'),
    call(3, 'surge_propose_plan', {}), call(4, 'surge_search', search), call(5, 'surge_read', { id }),
    call(6, 'surge_agenda'), call(7, 'surge_read', { id, server: env.SURGE_MCP_SERVER })
  ];
  const run = args => spawnSync(process.execPath, [
    '--import', 'data:text/javascript;base64,' + Buffer.from(mock).toString('base64'), script, ...args
  ], {
    cwd, encoding:'utf8', timeout:10_000, input: frames.map(frame => JSON.stringify(frame)).join('\n') + '\n',
    env: { ...env, SYNTHETIC_VAULT:JSON.stringify({ salt, ops }) }
  });
  const child = run(['--sync']);
  if (child.error) throw child.error;
  noSecrets(child.stdout + child.stderr);
  assert.equal(child.status, 0);
  assert.equal(child.stderr, '');
  const [hello, listed, blocked, found, record, agenda, invalid] = child.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.equal(hello.result.serverInfo.name, 'surge-reader');
  assert.deepEqual(listed.result.tools.map(tool => tool.name).sort(), ['surge_agenda', 'surge_read', 'surge_search']);
  assert.ok(listed.result.tools.every(tool => tool.annotations.readOnlyHint && !tool.annotations.destructiveHint));
  assert.equal(blocked.error.code, -32602);
  assert.match(found.result.content[0].text, /北岸迁徙观察/);
  assert.match(record.result.content[0].text, /记录白鹭的起飞方向/);
  assert.equal(agenda.result.isError, false);
  failed(invalid.result);
  const mixed = run(['--sync', '--outbox', cwd]);
  assert.equal(mixed.status, 2);
  assert.equal(mixed.stdout, '');
  noSecrets(mixed.stderr);
  assert.deepEqual(readdirSync(cwd), []);
});

test('invalid connection settings or model-supplied paths, credentials and URLs never trigger fetch', async t => {
  const network = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected network'); });
  for (const server of ['', 'http://example.test', 'http://localhost.example.test', 'http://127.1',
    'http://2130706433', 'https://name:password@example.test', 'https://example.test/?token=x',
    'https://example.test/#section', 'file:///tmp/records', 'not a url']) {
    failed(await createReader({ ...env, SURGE_MCP_SERVER:server })('surge_search', search));
  }
  for (const field of Object.keys(env)) failed(await createReader({ ...env, [field]:'' })('surge_search', search));
  const read = createReader(env);
  for (const field of ['path', 'url', 'server', 'passphrase', 'token', 'headers']) {
    failed(await read('surge_search', { ...search, [field]:env.SURGE_MCP_TOKEN }));
  }
  failed(await read('surge_read', { id:'not-an-id' }));
  failed(await read('surge_delete', { id }));
  assert.equal(network.mock.callCount(), 0);
});

test('loopback HTTP uses literal addresses and refuses redirects before sending credentials', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    requests.push([target, options.redirect, new Headers(options.headers).has('authorization')]);
    return Response.redirect('https://untrusted.invalid/');
  });
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    failed(await createReader({ ...env, SURGE_MCP_SERVER:'http://' + host + ':8787' })('surge_search', search));
  }
  assert.deepEqual(requests, ['127.0.0.1', '127.0.0.1', '[::1]'].map(host => [
    'http://' + host + ':8787/api/info', 'error', false
  ]));
});

test('no stale cache after deletion, decryption failure, network failure or vault rotation', async t => {
  let handler;
  t.mock.method(globalThis, 'fetch', async url => handler(url));
  const read = createReader(env);
  const readNote = () => read('surge_read', { id });
  const edited = [...ops, await op(5, 'deleted', true)];
  handler = url => url.endsWith('/info') ? info() : page();
  assert.match((await readNote()).content[0].text, /白鹭/);
  failed(await createReader({ ...env, SURGE_MCP_PASSPHRASE:'different' })('surge_read', { id }));
  handler = url => url.endsWith('/info') ? info() : page(edited);
  const removed = await readNote();
  assert.equal(removed.isError, false);
  assert.doesNotMatch(JSON.stringify(removed), /白鹭|北岸迁徙观察/);
  handler = () => { throw Error(hidden.join(' ')); };
  failed(await readNote());
  const rotated = randomBytes(16).toString('base64url');
  let checks = 0;
  handler = url => url.endsWith('/info') ? info(++checks === 1 ? salt : rotated) : page();
  failed(await readNote());
  assert.equal(checks, 2);
  handler = () => info(rotated);
  failed(await readNote());
});

test('incomplete, invalid or over-limit streams fail without returning any prior page', async t => {
  let next;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/info')) return info();
    if (url.includes('after=0&')) return page(ops, ops.length, true);
    return next();
  });
  for (next of [
    () => new Response(hidden.join(' '), { status:401 }), () => new Response(null, { status:409 }),
    () => Response.redirect('https://untrusted.invalid/'), () => new Response('not JSON'),
    () => page([], ops.length, true), () => page([], ops.length), () => page([], 0),
    () => page([ops[0]], ops.length + 1),
    () => page([{ ...ops[0], id:randomUUID(), field:'unknown' }], ops.length + 1),
    () => page(Array(201).fill(ops[0]), ops.length + 201)
  ]) failed(await createReader(env)('surge_search', search));
});

test('a never-ending log and an oversized decoded stream stop at the request limits', async t => {
  let pages = 0, chunks = 0;
  const megabyte = new Uint8Array(1024 * 1024);
  const network = t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/info')) return info();
    if (++pages > 500) throw Error('Page cap missing');
    return page([{ ...ops[0], id:randomUUID() }], pages, true);
  });
  const read = createReader(env);
  failed(await read('surge_search', search));
  assert.equal(pages, 500);
  network.mock.mockImplementation(async url => {
    if (url.endsWith('/info')) return info();
    // Reuse one buffer. No Content-Length header is needed for enforcement.
    return new Response(new ReadableStream({
      pull(controller) {
        if (++chunks > 67) throw Error('Byte cap missing');
        controller.enqueue(megabyte);
      }
    }));
  });
  const overflow = await read('surge_search', search);
  failed(overflow);
  assert.match(overflow.content[0].text, /上限/);
  assert.ok(chunks >= 64 && chunks <= 67);
});

test('the same deadline covers every page and the final generation check', async t => {
  const controller = new AbortController();
  const deadline = t.mock.method(AbortSignal, 'timeout', () => controller.signal);
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    requests.push(signal);
    if (requests.length === 3) controller.abort();
    return url.endsWith('/info') ? info() : page();
  });
  failed(await createReader(env)('surge_search', search));
  assert.equal(deadline.mock.callCount(), 1);
  assert.equal(deadline.mock.calls[0].arguments[0], 30_000);
  assert.equal(requests.length, 3);
  assert.ok(requests.every(signal => signal === controller.signal));
});
