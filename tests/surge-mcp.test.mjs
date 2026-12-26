import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseProposal } from '../web/proposals.mjs';

const script = fileURLToPath(new URL('../scripts/surge-mcp.mjs', import.meta.url));
const name = 'surge_propose_plan';
const plan = { version: 1, actions: [
  { type: 'memo', body: '旅行灵感\n留一个下午逛博物馆' },
  { type: 'todo', title: '订票', day: '2027-04-02', items: ['确认开馆时间', '选场次'] }
] };
const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
const rpc = (id, method, params) => ({ jsonrpc: '2.0', id, method, params });
const init = rpc(1, 'initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
const ready = rpc(undefined, 'notifications/initialized');
const call = (id, args = plan, extra = {}) => rpc(id, 'tools/call', { name, arguments: args, ...extra });

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'surge-mcp-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (frames, args = [], expectedStatus = 0) => {
    const input = frames.map(frame => typeof frame === 'string' ? frame : JSON.stringify(frame)).join('\n') + '\n';
    const child = spawnSync(process.execPath, [script, ...args], { cwd, input, encoding: 'utf8', timeout: 10_000 });
    if (child.error) throw child.error;
    assert.equal(child.status, expectedStatus, child.stderr);
    assert.equal(child.stdout.includes(cwd), false, 'the local directory is never sent to the model');
    if (expectedStatus === 0) assert.equal(child.stderr, '');
    return child.stdout.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  };
  return { cwd, run };
}

test('stdio 旧版握手只暴露一个提案工具，默认不写文件', t => {
  const { cwd, run } = fixture(t);
  const [hello, list, reply, pong, blocked] = run([
    init, ready, rpc(2, 'tools/list'), call('request-3'), rpc(4, 'ping'),
    rpc(5, 'tools/call', { name:'surge_search', arguments:{ query:'未授权读取' } })
  ]);
  assert.equal(hello.result.protocolVersion, init.params.protocolVersion);
  assert.match(hello.result.instructions, /drag the JSON file/);
  assert.doesNotMatch(hello.result.instructions, /AI 整理/);
  assert.deepEqual(hello.result.capabilities, { tools: {} });
  assert.deepEqual(list.result.tools.map(tool => tool.name), [name]);
  const [tool] = list.result.tools;
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.equal(tool.inputSchema.additionalProperties, false);
  assert.equal(tool.inputSchema.properties.actions.maxItems, 20);
  assert.equal(reply.id, 'request-3');
  assert.equal(reply.result.isError, false);
  assert.deepEqual(parseProposal(reply.result.content[0].text), plan);
  assert.deepEqual(reply.result.structuredContent, plan);
  assert.deepEqual(pong.result, {});
  assert.equal(blocked.error.code, -32602);
  assert.deepEqual(readdirSync(cwd), []);
});

test('discovery and tools work with per-request metadata and no prior session', t => {
  const { run } = fixture(t);
  const [reply, discovery, list, missing, badVersion, rejected] = run([
    call('first', plan, { _meta: meta }),
    rpc(2, 'server/discover', { _meta: meta }), rpc(3, 'tools/list', { _meta: meta }),
    rpc(4, 'server/discover'), rpc(5, 'tools/list', { _meta: { ...meta, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } }),
    rpc(6, 'server/discover', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } })
  ]);
  assert.deepEqual(reply.result.structuredContent, plan);
  assert.equal(reply.result.resultType, 'complete');
  assert.ok(discovery.result.supportedVersions.includes('2026-07-28'));
  assert.equal(discovery.result._meta['io.modelcontextprotocol/serverInfo'].name, 'surge-planner');
  assert.equal(list.result.cacheScope, 'private');
  assert.equal(list.result.tools[0].name, name);
  assert.equal(missing.error.code, -32602);
  assert.equal(badVersion.error.code, -32022);
  assert.equal(rejected.error.code, -32602);
});

test('malformed, oversized and unsupported messages do not break the stream or create files', t => {
  const { cwd, run } = fixture(t);
  const replies = run([
    init, ready, '{', 'x'.repeat(300_000), [], rpc(2, 'resources/list'), call(3, plan, { name: 'delete_note' }),
    call(4, { ...plan, path: '../unexpected.json' }), call(5, { version: 1, actions: [{ type: 'delete' }] }),
    call(6, plan, { outbox: cwd }), call(undefined), rpc(7, 'ping')
  ], ['--outbox', join(cwd, 'private')]);
  assert.equal(replies.length, 10);
  assert.deepEqual(replies.slice(1, 6).map(reply => reply.error.code), [-32700, -32700, -32600, -32601, -32602]);
  assert.equal(replies[6].result.isError, true);
  assert.equal(replies[7].result.isError, true);
  assert.match(replies[7].result.content[0].text, /仅支持新增/);
  assert.equal(replies[8].error.code, -32602);
  assert.deepEqual(replies[9].result, {});
  assert.deepEqual(readdirSync(cwd), []);
});

test('仅写入启动参数指定的私有目录，每次生成独立的只限本人读写的 JSON 文件', { skip: !process.getuid }, t => {
  const { cwd, run } = fixture(t);
  const directory = join(cwd, '私人 提案');
  const dirty = { ...plan, actions: [{ type: 'memo', body: '   记录\r\n  旅行   ' }] };
  const valid = parseProposal(JSON.stringify(dirty));
  const [, list, first, second, rejected] = run([
    init, ready, rpc(2, 'tools/list'), call(3, dirty), call(4, dirty), call(5, { ...plan, filename: 'existing.json' })
  ], ['--outbox', directory]);
  assert.equal(list.result.tools[0].annotations.readOnlyHint, false);
  assert.equal(first.result.isError, false);
  assert.equal(second.result.isError, false);
  assert.equal(rejected.result.isError, true);
  assert.equal(statSync(directory).mode & 0o777, 0o700);
  const files = readdirSync(directory);
  assert.equal(files.length, 2);
  for (const filename of files) {
    assert.match(filename, /^surge-[a-f0-9-]{36}\.json$/);
    assert.equal(statSync(join(directory, filename)).mode & 0o777, 0o600);
    const json = readFileSync(join(directory, filename), 'utf8');
    assert.equal(first.result.content[0].text, json);
    assert.deepEqual(parseProposal(json), valid);
    assert.ok([first, second].some(reply => reply.result.content[1].text.includes(filename)));
  }
});

test('relative, shared and symlink destinations fail closed without changing existing permissions', { skip: !process.getuid }, t => {
  const { cwd, run } = fixture(t);
  const shared = join(cwd, 'shared'), privateDir = join(cwd, 'private'), link = join(cwd, 'link');
  mkdirSync(shared); chmodSync(shared, 0o755);
  mkdirSync(privateDir, { mode: 0o700 });
  symlinkSync(privateDir, link);
  assert.deepEqual(run([init, call(2)], ['--outbox', 'private'], 2), []);
  for (const target of [shared, link]) {
    const [, reply] = run([init, ready, call(2)], ['--outbox', target]);
    assert.equal(reply.result.isError, true);
    assert.match(reply.result.content[0].text, /私有文件夹/);
  }
  assert.equal(statSync(shared).mode & 0o777, 0o755);
  assert.deepEqual(readdirSync(shared), []);
  assert.deepEqual(readdirSync(privateDir), []);
});

test('stdio bounds tool calls even when inputs are valid', t => {
  const { run } = fixture(t);
  const replies = run([init, ready, ...Array.from({ length: 31 }, (_, i) => call(i + 2))]);
  assert.equal(replies.at(-2).result.isError, false);
  assert.equal(replies.at(-1).result.isError, true);
  assert.match(replies.at(-1).result.content[0].text, /频繁/);
});
