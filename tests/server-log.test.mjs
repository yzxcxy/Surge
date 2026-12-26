import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../server/index.mjs', import.meta.url));
const operation = (field = 'body') => JSON.stringify({
  id: randomUUID(), noteId: randomUUID(), actor: randomUUID(), field,
  clock: 1, ciphertext: randomBytes(48).toString('base64url')
});

async function fixture(t, original) {
  const dir = await mkdtemp(join(tmpdir(), 'surge-log-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const path = join(dir, 'ops.jsonl');
  await writeFile(path, original);
  await writeFile(join(dir, 'salt'), randomBytes(16).toString('base64url'));
  // Load the production parser without binding a port or touching the real vault.
  const start = () => {
    const child = spawnSync(process.execPath, [entry], {
      encoding: 'utf8', timeout: 10000,
      env: { ...process.env, NODE_ENV:'test', SURGE_TOKEN:randomUUID(), SURGE_DATA_DIR:dir }
    });
    if (child.error) throw child.error;
    return child;
  };
  return { start, dir, read: () => readFile(path, 'utf8'),
    backups: async () => (await readdir(dir)).filter(name => name.startsWith('ops.jsonl.recovery-')) };
}

test('unknown or corrupt complete records stop startup without discarding later history', async t => {
  const malformedId = JSON.stringify({ ...JSON.parse(operation()), id:[randomUUID()] });
  for (const broken of [operation('newerField'), malformedId, '{"id":', '', 'null']) {
    const original = operation() + '\n' + broken + '\n' + operation() + '\n';
    const { start, read, backups } = await fixture(t, original);
    const child = start();
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /ops\.jsonl line 2\. Log left unchanged/);
    assert.equal(await read(), original);
    assert.deepEqual(await backups(), []);
  }
});

test('a valid JSON record with an unknown field is never treated as a torn write', async t => {
  const original = operation() + '\n' + operation('futureField');
  const { start, read, backups } = await fixture(t, original);
  const child = start();
  assert.notEqual(child.status, 0);
  assert.match(child.stderr, /unsupported operation in ops\.jsonl line 2/);
  assert.equal(await read(), original);
  assert.deepEqual(await backups(), []);
});

test('a torn append preserves the original file and recovers only the complete prefix once', async t => {
  const prefix = operation() + '\n' + operation('title') + '\n';
  const original = prefix + operation().slice(0, -20);
  const { start, read, dir, backups } = await fixture(t, original);
  const child = start();
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stderr, /Incomplete final write in ops\.jsonl line 3/);
  const copies = await backups();
  assert.equal(copies.length, 1);
  assert.equal(await readFile(join(dir, copies[0]), 'utf8'), original);
  assert.equal(await read(), prefix);
  assert.equal(start().status, 0);
  assert.equal(await read(), prefix);
  assert.deepEqual(await backups(), copies);
});

test('complete final record missing LF is kept, normal logs remain byte-identical', async t => {
  const original = operation() + '\r\n' + operation('title');
  const { start, read, backups } = await fixture(t, original);
  for (let i = 0; i < 2; i++) {
    const child = start();
    assert.equal(child.status, 0, child.stderr);
    assert.equal(await read(), original + '\n');
    assert.deepEqual(await backups(), []);
  }
});
