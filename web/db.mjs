import { wins } from './core.mjs';

const DB = 'surge-v1';
export function openDb(name = DB) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('ops')) db.createObjectStore('ops', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function requestResult(request) { return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); }
// Read-only clients must never create an empty vault, migrate a legacy one
// or load the draft / undo metadata. Use one snapshot for the key and log.
export async function readExistingLibrary() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(DB);
    let blocked = false;
    request.onupgradeneeded = () => request.transaction.abort();
    request.onblocked = () => { blocked = true; reject(new Error('Database busy')); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => blocked ? request.result.close() : resolve(request.result);
  });
  try {
    if (db.version !== 2) throw new Error('Unsupported local database');
    const tx = db.transaction(['meta', 'ops'], 'readonly');
    const [deviceKey, ops] = await Promise.all([
      requestResult(tx.objectStore('meta').get('deviceKey')),
      requestResult(tx.objectStore('ops').getAll())
    ]);
    if (!deviceKey) throw new Error('Open Surge to finish setup');
    return {deviceKey, ops};
  } finally {
    db.close();
  }
}
// Read related records in one snapshot. An in-flight vault switch in another
// tab must not pair the old operation log or key with the next vault's salt.
export async function readVault(db) {
  const tx = db.transaction(['ops', 'meta']);
  const names = ['deviceKey','salt','actor','clock','cursor','folders','memoDraft','memoDraftImages','aiUndo','macCalendar','generation','check'];
  const requests = [tx.objectStore('ops').getAll(), ...names.map(name => tx.objectStore('meta').get(name))];
  const [ops, ...values] = await Promise.all(requests.map(requestResult));
  return { ops, ...Object.fromEntries(names.map((name, i) => [name, values[i]])) };
}
// The body can reference a new photo while an earlier upload is in flight.
// Take one local snapshot, then send its pending attachments before its ops.
export async function readSyncBatch(db) {
  const tx = db.transaction(['ops', 'blobs', 'meta']);
  const meta = tx.objectStore('meta');
  const [ops, blobs, salt, generation] = await Promise.all([
    tx.objectStore('ops').getAll(), tx.objectStore('blobs').getAll(),
    meta.get('salt'), meta.get('generation')
  ].map(requestResult));
  return { ops, pendingBlobs:blobs.filter(blob => blob.localPending), salt, generation };
}
export async function allOps(db) { return requestResult(db.transaction('ops').objectStore('ops').getAll()); }
export async function getMeta(db, key) { return requestResult(db.transaction('meta').objectStore('meta').get(key)); }
export async function putMeta(db, key, value) {
  return new Promise((resolve, reject) => { const tx = db.transaction('meta', 'readwrite'); tx.objectStore('meta').put(value, key); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
}
export async function putOps(db, ops) {
  return new Promise((resolve, reject) => { const tx = db.transaction('ops', 'readwrite'); for (const op of ops) tx.objectStore('ops').put(op); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
}

const has = (object, name) => Object.prototype.hasOwnProperty.call(object, name);
function stale() { throw Object.assign(new Error('本机数据已变化，请刷新后重试'), { code: 'STALE' }); }
function writeMeta(store, entries) {
  for (const [name, value] of entries) {
    if (value === null) store.delete(name);
    else store.put(value, name);
  }
}

// Keep all preconditions and writes inside a single readwrite transaction.
// A synchronous exception after queuing a put must abort earlier puts as well.
function guardedWrite(db, scope, expected, apply) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(scope, 'readwrite');
    let failure;
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(failure || tx.error || new Error('保存失败'));
    const checked = action => () => {
      try { action(); }
      catch (error) { failure = error; tx.abort(); }
    };
    checked(() => {
      const checks = [];
      if (has(expected, 'ops')) checks.push([tx.objectStore('ops').count(), expected.ops]);
      if (has(expected, 'blobs')) checks.push([tx.objectStore('blobs').count(), expected.blobs]);
      if (has(expected, 'salt')) checks.push([tx.objectStore('meta').get('salt'), expected.salt]);
      for (const [name, value] of Object.entries(expected.meta || {})) checks.push([tx.objectStore('meta').get(name), value]);
      const proceed = checked(() => {
        if (checks.some(([request, value]) => request.result !== value)) stale();
        apply(tx, checked);
      });
      // IndexedDB completes requests in the order in which they were issued.
      if (checks.length) checks[checks.length - 1][0].onsuccess = proceed;
      else proceed();
    })();
  });
}

// Compare the entire preview, including read-only sources. A newly appeared
// field, a pruned field, or a different winner all invalidate the decision.
function versionGuard(expected, ops) {
  if (expected == null) return null;
  const guards = new Map();
  for (const [id, stamps] of expected) {
    const fields = new Map();
    for (const [field, { clock, actor }] of Object.entries(stamps || {})) fields.set(field, { clock, actor, found:false });
    guards.set(id, fields);
  }
  // Unlisted targets of guarded writes may be created, never overwritten.
  for (const op of ops) if (!guards.has(op.noteId)) guards.set(op.noteId, new Map());
  return guards;
}

// Encrypt before opening this transaction. With both stores locked, no other
// tab can change the vault or the previewed records between validation and
// writing the operations and their encrypted undo record.
export async function commitOps(db, ops, options = {}) {
  const before = { meta: { ...options.expectedMeta } };
  if (has(options, 'generation')) before.meta.generation = options.generation;
  if (has(options, 'salt')) before.salt = options.salt;
  const batch = ops.map(op => ({ ...op }));
  const entries = Object.entries(options.meta || {});
  const guards = versionGuard(options.expected, batch);
  // Backlinks live on other records, so a new task can invalidate an undo
  // without modifying the target. Bind the reverse lookup to this exact log.
  const snapshot = options.expectedIds && new Set(options.expectedIds);
  const purge = options.purge;
  const attachments = options.blobs || [];
  return guardedWrite(db, purge || attachments.length ? ['ops', 'meta', 'blobs'] : ['ops', 'meta'], before, (tx, checked) => {
    const store = tx.objectStore('ops'), metadata = tx.objectStore('meta');
    function write() {
      for (const blob of attachments) tx.objectStore('blobs').put(blob);
      if (purge) {
        const blobs = tx.objectStore('blobs');
        for (const id of purge.blobs) blobs.delete(id);
      }
      for (const op of batch) {
        if (purge?.ids.has(op.noteId) && op.field !== 'purged') continue;
        store.put(op);
      }
      writeMeta(metadata, entries);
    }
    function verify(range) {
      // Ordinary typing checks only the salt. Only preview/undo needs a scan.
      if (!guards?.size && !snapshot && !purge) return write();
      // DB v2 has no noteId index. Bound the ciphertext held in memory without
      // changing the schema or blocking upgrades in other tabs.
      const pageSize = 256;
      const request = store.getAll(range, pageSize);
      request.onsuccess = checked(() => {
        const page = request.result;
        for (const op of page) {
          if (snapshot && !snapshot.delete(op.id)) stale();
          if (purge?.ids.has(op.noteId) && op.field !== 'purged') store.delete(op.id);
          const fields = guards?.get(op.noteId);
          if (!fields) continue;
          const stamp = fields.get(op.field);
          if (wins(op, stamp)) stale();
          if (op.clock === stamp.clock && op.actor === stamp.actor) stamp.found = true;
        }
        if (page.length === pageSize) return verify(IDBKeyRange.lowerBound(page[page.length - 1].id, true));
        if (snapshot?.size) stale();
        for (const fields of guards?.values() || []) for (const stamp of fields.values()) if (!stamp.found) stale();
        write();
      });
    }
    verify();
  });
}
export async function getBlob(db, id) { return requestResult(db.transaction('blobs').objectStore('blobs').get(id)); }
export async function allBlobs(db) { return requestResult(db.transaction('blobs').objectStore('blobs').getAll()); }
export async function putBlobs(db, blobs, options = {}) {
  const checkSalt = has(options, 'salt') || has(options, 'generation');
  const before = {};
  if (has(options, 'salt')) before.salt = options.salt;
  if (has(options, 'generation')) before.meta = { generation: options.generation };
  const batch = blobs.map(blob => ({ ...blob }));
  const { signal } = options;
  let cancel;
  try {
    await guardedWrite(db, checkSalt ? ['blobs', 'meta'] : ['blobs'], before, tx => {
      if (signal) {
        if (signal.aborted) return;
        cancel = () => { try { tx.abort(); } catch { /* Already committed. */ } };
        signal.addEventListener('abort',cancel,{once:true});
      }
      const store = tx.objectStore('blobs');
      for (const blob of batch) store.put(blob);
    });
  } finally {
    if (cancel) signal.removeEventListener('abort',cancel);
  }
}
export async function replaceVault(db, ops, metas, blobs = null, expected = null) {
  const scope = ['ops', 'meta'];
  if (blobs || has(expected || {}, 'blobs')) scope.push('blobs');
  return guardedWrite(db, scope, expected || {}, tx => {
    const store = tx.objectStore('ops');
    store.clear();
    for (const op of ops) store.put(op);
    if (blobs) {
      const blobStore = tx.objectStore('blobs');
      blobStore.clear();
      for (const blob of blobs) blobStore.put(blob);
    }
    writeMeta(tx.objectStore('meta'), Object.entries(metas));
  });
}
