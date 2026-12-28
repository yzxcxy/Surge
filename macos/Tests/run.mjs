import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { exchange, fetchInfo, deriveKey, makeOp, materialize } from '../../web/core.mjs';
const [, , executable, out] = process.argv;
await mkdir(out, { recursive:true });
const dir = await mkdtemp(join(tmpdir(), 'surge-mac-test-'));
const token = crypto.randomUUID(), store = crypto.randomUUID();
Object.assign(process.env, { NODE_ENV:'test', SURGE_DATA_DIR:dir, SURGE_TOKEN:token });
delete process.env.SURGE_READ_TOKEN;
const { server } = await import('../../server/index.mjs');
server.listen(0, '127.0.0.1');
await once(server, 'listening');
try {
  const base = 'http://127.0.0.1:' + server.address().port;
  for (const stage of ['seed','reopen']) {
    const app = spawn(executable, [], {
      env:{ ...process.env, SURGE_TEST_STAGE:stage, SURGE_TEST_STORE:store, SURGE_TEST_TOKEN:token,
            SURGE_TEST_BASE:'http://127.0.0.1:' + server.address().port },
      stdio:['ignore','pipe','inherit'], timeout:50000
    });
    let output = '';
    app.stdout.setEncoding('utf8').on('data', data => output += data);
    const [code, signal] = await once(app, 'close');
    for (const line of output.trim().split('\n')) {
      const shot = /^PNG ([a-z-]+) (.+)$/.exec(line);
      if (shot) await writeFile(join(out, shot[1] + '.png'), Buffer.from(shot[2], 'base64'));
      else console.log(line);
    }
    if (code !== 0) throw new Error('Mac test failed: ' + (signal || code));
    if (stage === 'seed') {
      const { salt } = await fetchInfo(base);
      const key = await deriveKey('mac-test-only', salt);
      const { ops } = await exchange(base, token, 0, [], salt);
      const { notes, maxClock } = await materialize(ops, key);
      assert.equal(notes.size, 3);
      const event = [...notes.values()].find(n => n.title === '读书会 · 新书分享');
      assert.equal(event.background.plan.time, '16:20');
      assert.equal(event.background.plan.importance, 'high');
      const id = crypto.randomUUID(), actor = crypto.randomUUID();
      const changes = await Promise.all(Object.entries({ kind:'todo', title:'跨设备日程', body:'- [ ] 跨设备日程' })
        .map(([field, value], index) => makeOp(key, actor, maxClock + 1 + index, id, field, value)));
      await exchange(base, token, 0, changes, salt);
      console.log('PASS Separate client reads Mac changes and writes to disposable Surge server');
    }
  }
} finally {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive:true, force:true });
}
