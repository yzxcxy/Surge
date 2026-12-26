import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { exchange, planUploads } from '../web/core.mjs';

// Protocol v1 limits from server/index.mjs. Measure the complete request,
// including the JSON envelope, independently of the client's estimate.
const maxBytes = 1_048_576, maxOps = 100, pageSize = 200;
const server = 'https://surge.test/', token = randomUUID(), salt = 'test-salt';
function operations(count, size = () => 64) {
  const actor = randomUUID(), noteId = randomUUID();
  return Array.from({ length: count }, (_, i) => ({
    id: randomUUID(), actor, noteId, field: 'body', clock: i + 1,
    ciphertext: 'A'.repeat(size(i))
  }));
}

test('field limit is inclusive, an oversized winner holds its whole note until a newer revision fits', () => {
  const [heading, large, shorter] = operations(3, i => [28, 200_001, 200_000][i])
    .map(op => ({ ...op, localPending: true }));
  heading.field = 'title';
  const [other] = operations(1, () => 200_000);
  other.localPending = true;
  const input = [large, other, heading];
  const paused = planUploads(input);
  assert.deepEqual([...paused.blocked], [large.noteId]);
  assert.deepEqual(paused.pending.map(op => op.id), [other.id]);
  assert.deepEqual(paused.retained.map(op => op.id), [large.id]);

  // IndexedDB reads in UUID order. Arrival order must not decide which
  // version blocks the note, even after the newer edit has already synced.
  const resumed = planUploads([shorter, ...input]);
  assert.equal(resumed.blocked.size, 0);
  assert.deepEqual(resumed.pending.map(op => op.id), [shorter.id, other.id, heading.id]);
  assert.deepEqual(resumed.retained.map(op => op.id), [large.id]);
  const synced = planUploads([{ ...shorter, localPending: false }, large]);
  assert.equal(synced.blocked.size, 0);
  assert.equal(synced.pending.length, 0);
  assert.equal(synced.retained[0].id, large.id);
});

test('exchange respects both upload limits and preserves order across multiple download pages', async t => {
  // Small records trigger the count cap. In the middle of the queue, a
  // handful of legal, large ciphertexts alone exceed the request byte cap.
  const pending = operations(237, i => i >= 105 && i < 125 && i % 2 ? 200_000 : 64);
  const cursor = 13, history = operations(cursor + 201);
  const original = pending.slice();
  const downloads = [], counts = [];
  let uploaded = 0;
  t.mock.method(globalThis, 'fetch', async (target, { method = 'GET', headers, body }) => {
    const url = new URL(target);
    assert.equal(url.origin + url.pathname, server + 'api/ops');
    assert.equal(url.searchParams.get('salt'), salt);
    assert.equal(new Headers(headers).get('authorization'), 'Bearer ' + token);
    if (method === 'POST') {
      assert.equal(downloads.length, 0);
      assert.ok(Buffer.byteLength(body) <= maxBytes, 'POST exceeds 1 MiB');
      const { ops } = JSON.parse(body);
      assert.ok(ops.length > 0 && ops.length <= maxOps, 'Invalid POST operation count');
      assert.deepEqual(ops, original.slice(uploaded, uploaded + ops.length));
      counts.push(ops.length);
      uploaded += ops.length;
      history.push(...ops);
      return Response.json({ accepted: ops.length });
    }
    assert.equal(method, 'GET');
    assert.equal(uploaded, original.length, 'Download must follow every upload');
    const after = Number(url.searchParams.get('after'));
    assert.equal(after, cursor + downloads.length * pageSize);
    assert.ok(after < history.length, 'Unexpected extra download');
    downloads.push(after);
    const ops = history.slice(after, after + pageSize);
    const next = after + ops.length;
    return Response.json({ ops, cursor: next, hasMore: next < history.length });
  });
  const result = await exchange(server, token, cursor, pending, salt);
  assert.ok(counts.length > Math.ceil(original.length / maxOps), 'Large records must force an extra batch');
  assert.deepEqual(downloads, [13, 213, 413]);
  assert.deepEqual(result, { ops: history.slice(cursor), cursor: history.length });
  assert.deepEqual(pending, original);
});

test('a vault change during upload stops later batches and all downloads', async t => {
  const pending = operations(221);
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (_, { method }) => {
    assert.equal(method, 'POST');
    requests++;
    return new Response(null, { status: requests === 1 ? 200 : 409 });
  });
  await assert.rejects(exchange(server, token, 0, pending, salt), { code: 'VAULT_CHANGED' });
  assert.equal(requests, 2);
});
