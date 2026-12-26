// Run against native IndexedDB in a disposable Playwright context. The extra
// random database name also isolates these races from the UI's own database.
export async function testStorage(page) {
  return page.evaluate(async () => {
    const { allBlobs, allOps, commitOps, getMeta, openDb, putBlobs, putMeta, putOps, replaceVault } = await import('/db.mjs');
    const { encryptValue, makeOp, materialize } = await import('/core.mjs');
    const name = 'surge-storage-test-' + crypto.randomUUID();
    const db = await openDb(name), other = await openDb(name);
    const assert = (ok, message) => { if (!ok) throw new Error(message); };
    const stale = async promise => {
      try { await promise; }
      catch (error) { if (error.code === 'STALE') return; throw error; }
      throw new Error('Stale write was accepted');
    };
    const key = await crypto.subtle.generateKey({ name:'AES-GCM', length:256 }, false, ['encrypt', 'decrypt']);
    const actor = '10000000-0000-4000-8000-000000000000', rival = '20000000-0000-4000-8000-000000000000';
    const source = crypto.randomUUID(), todo = crypto.randomUUID();
    const draft = await encryptValue(key, 'draft'), undo = await encryptValue(key, { created:todo });
    const snapshot = async id => (await materialize(await allOps(db), key)).notes.get(id).stamps;
    try {
      const body = await makeOp(key, actor, 3, source, 'body', 'original');
      body.id = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
      const title = await makeOp(key, actor, 4, todo, 'title', 'new action');
      const kind = await makeOp(key, actor, 5, todo, 'kind', 'todo');
      // The source's winning operation is beyond the first scan page.
      const filler = await makeOp(key, actor, 1, crypto.randomUUID(), 'body', 'other');
      await putOps(db, Array.from({ length:256 }, (_, i) => ({ ...filler, id:'00000000-0000-4000-8000-' + String(i).padStart(12, '0') })));
      await commitOps(db, [body], { salt:undefined, expectedMeta:{ memoDraft:undefined }, meta:{ memoDraft:draft } });
      const stamps = await snapshot(source);
      const preview = new Map([[source, stamps]]);
      // A losing update to a guarded field should not invalidate its winner.
      await putOps(other, [await makeOp(key, rival, 2, source, 'body', 'older')]);
      await commitOps(db, [title, kind], { salt:undefined, expected:preview, expectedMeta:{ memoDraft:draft, undo:undefined }, meta:{ memoDraft:null, undo } });
      assert((await getMeta(other, 'memoDraft')) === undefined && (await getMeta(other, 'undo')) === undo, 'Draft and undo did not commit together');
      assert((await snapshot(todo)).kind.clock === 5, 'Batch did not persist both operations');
      const deleted = await makeOp(key, actor, 7, todo, 'deleted', true);
      await stale(commitOps(db, [deleted], { expected:preview })); // Unlisted existing target.
      await stale(commitOps(db, [], { expected:new Map([[source, { ...stamps, pinned:{ clock:6, actor } }]]) })); // Missing field.
      await stale(commitOps(db, [], { expected:new Map([[todo, { kind:{ clock:5, actor } }]]) })); // New field.
      const undoGuard = new Map([[source, stamps], [todo, await snapshot(todo)]]);
      await putOps(other, [await makeOp(key, rival, 3, source, 'body', 'changed')]);
      await stale(commitOps(db, [deleted], { expected:undoGuard, meta:{ undo:null } })); // Equal clock, winning actor.
      assert((await getMeta(db, 'undo')) === undo && !(await snapshot(todo)).deleted, 'Rejected undo changed the vault');

      // Same preview in two tabs: the second transaction must observe the first.
      const common = new Map([[todo, await snapshot(todo)]]);
      const pin = await makeOp(key, rival, 8, todo, 'pinned', true);
      const race = await Promise.allSettled([commitOps(db, [deleted], { expected:common }), commitOps(other, [pin], { expected:common })]);
      assert(race.filter(item => item.status === 'fulfilled').length === 1 && race.some(item => item.reason?.code === 'STALE'), 'Two transactions consumed one preview');

      await putMeta(other, 'salt', 'generation-2');
      await stale(commitOps(db, [], { salt:undefined, meta:{ undo:null } }));
      await stale(commitOps(db, [], { salt:'generation-1', meta:{ undo:null } }));
      await commitOps(other, [], { expectedMeta:{ memoDraft:undefined }, meta:{ memoDraft:draft } });
      await stale(commitOps(db, [], { salt:'generation-2', expectedMeta:{ memoDraft:undefined }, meta:{ memoDraft:null } }));
      const count = (await allOps(db)).length;
      const fresh = await makeOp(key, actor, 10, todo, 'title', 'should roll back');
      let cloneError;
      try { await commitOps(db, [fresh], { salt:'generation-2', meta:{ undo:null, invalid:() => {} } }); }
      catch (error) { cloneError = error; }
      assert(cloneError?.name === 'DataCloneError' && (await allOps(db)).length === count && (await getMeta(db, 'undo')) === undo, 'Synchronous put error left a partial transaction');

      const blob = { id:crypto.randomUUID(), ciphertext:await encryptValue(key, 'synthetic') };
      await putBlobs(db, [blob], { salt:'generation-2' });
      const obsolete = { ...blob, ciphertext:await encryptValue(key, 'obsolete') };
      await stale(putBlobs(other, [obsolete], { salt:'generation-1' }));
      await stale(putBlobs(other, [obsolete], { salt:undefined }));
      assert((await allBlobs(db))[0].ciphertext === blob.ciphertext, 'Stale attachment overwrote current ciphertext');
      const baseline = { ops:count, blobs:1, salt:'generation-2', meta:{ memoDraft:draft, undo } };
      const replacement = { salt:'generation-3', memoDraft:null, undo:null };
      for (const mismatch of [{ ops:count - 1 }, { blobs:0 }, { salt:undefined }, { meta:{ memoDraft:'old' } }, { meta:{ undo:undefined } }]) {
        await stale(replaceVault(db, [body], replacement, [], { ...baseline, ...mismatch }));
      }
      assert((await allOps(db)).length === count && (await allBlobs(db))[0].id === blob.id && (await getMeta(db, 'memoDraft')) === draft, 'Stale vault replacement removed data');
      await replaceVault(db, [body], replacement, [], baseline);
      await stale(putBlobs(other, [blob], { salt:'generation-2' }));
      assert((await allOps(other)).length === 1 && !(await allBlobs(other)).length && (await getMeta(other, 'salt')) === 'generation-3' && (await getMeta(other, 'undo')) === undefined, 'Valid vault replacement did not commit');
      await putBlobs(db, [blob]);
      assert((await allBlobs(other))[0].id === blob.id, 'Legacy putBlobs stopped working');
    } finally {
      db.close();
      other.close();
      await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(name);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
    }
  });
}
