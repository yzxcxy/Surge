import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { deriveKey, encryptValue, decryptValue, exchange, makeOp, fetchInfo, downloadBlob, uploadBlob, materialize } from '../web/core.mjs';
import { resetPassphrase } from '../web/rekey.mjs';

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'surge-rekey-'));
  const token=crypto.randomUUID(), port=30000+Math.floor(Math.random()*10000), server='http://127.0.0.1:'+port;
  let child;
  const stop=async()=>{
    if(child?.exitCode===null && child.signalCode===null) { child.kill(); await once(child,'exit'); }
  };
  t.after(async()=>{ await stop(); await rm(dir,{recursive:true,force:true}); });
  const start=async()=>{
    child=spawn(process.execPath,['server/index.mjs'],{env:{...process.env,NODE_ENV:'production',SURGE_DATA_DIR:dir,SURGE_TOKEN:token,PORT:String(port)},stdio:['ignore','pipe','inherit']});
    await once(child.stdout,'data');
  };
  await start();
  const {salt}=await fetchInfo(server);
  const key=await deriveKey('first phrase',salt);
  const actor=crypto.randomUUID(), note=crypto.randomUUID(), id=crypto.randomUUID();
  const payload={kind:'file',data:'YmFzZTY0'};
  const ops=[await makeOp(key,actor,1,note,'title','示例'),await makeOp(key,actor,2,note,'body','![图](surge-blob:'+id+')')];
  const blob={id,ciphertext:await encryptValue(key,payload)};
  const input={server,token,salt,key,cursor:ops.length,ops,blobs:[],passphrase:'next test passphrase',folders:[]};
  const send=()=>exchange(server,token,0,ops,salt);
  const read=()=>exchange(server,token,0,[],salt);
  return {dir,stop,start,input,blob,payload,send,read,note};
}
test('rotates full encrypted history and uncached attachments, survives restart and rejects stale clients',async t=>{
  const {dir,stop,start,input,blob,payload,send,note}=await fixture(t);
  const {key,server,token,salt,ops}=input;
  for(let i=3;i<=207;i++) ops.push(await makeOp(key,ops[0].actor,i,note,'title','版本'+i));
  input.cursor=ops.length;
  await send();
  await uploadBlob(server,token,blob,salt);
  const original=await readFile(join(dir,'ops.jsonl'));
  const result=await resetPassphrase(input);
  assert.equal(result.attachments,1);
  assert.equal(result.blobs.length,0);
  assert.deepEqual(await readFile(join(dir,'ops.jsonl')),original);
  assert.equal(await readFile(join(dir,'blobs',blob.id),'utf8'),blob.ciphertext);
  await stop(); await start();
  const info=await fetchInfo(server);
  assert.equal(info.salt,result.meta.salt);
  assert.deepEqual(info.previousSalts,[salt]);
  await assert.rejects(()=>exchange(server,token,0,ops.slice(0,1),salt),{code:'VAULT_CHANGED'});
  await assert.rejects(()=>uploadBlob(server,token,blob),{code:'VAULT_CHANGED'});
  const remote=await exchange(server,token,0,[],info.salt);
  assert.deepEqual(remote.ops,result.ops);
  const newKey=await deriveKey(input.passphrase,info.salt);
  assert.equal((await materialize(remote.ops,newKey)).notes.get(note).title,'版本207');
  await assert.rejects(()=>materialize(remote.ops,key),{name:'OperationError'});
  assert.deepEqual(await decryptValue(newKey,await downloadBlob(server,token,blob.id,info.salt)),payload);
  const again=await resetPassphrase({...input,key:newKey,salt:info.salt,ops:remote.ops,passphrase:'third phrase'});
  assert.deepEqual((await fetchInfo(server)).previousSalts,[salt,info.salt]);
  assert.equal((await exchange(server,token,0,[],again.meta.salt)).cursor,207);
});

test('missing attachment, bad key and unreadable history leave the original active',async t=>{
  const {input,blob,send,read}=await fixture(t);
  await send();
  await assert.rejects(resetPassphrase(input),/缺失的附件/);
  await uploadBlob(input.server,input.token,blob,input.salt);
  await assert.rejects(resetPassphrase({...input,key:await deriveKey('bad',input.salt)}),{name:'OperationError'});
  assert.deepEqual((await read()).ops,input.ops);
  await assert.rejects(resetPassphrase({...input,blobs:[{...blob,localPending:true}]}),/待上传/);
  const newer=await makeOp(input.key,input.ops[0].actor,3,input.ops[0].noteId,'title','另一个版本');
  await exchange(input.server,input.token,0,[newer],input.salt);
  assert.equal((await read()).cursor,3);
  assert.equal((await fetchInfo(input.server)).salt,input.salt);
});

test('competing uploads invalidate a stage; a lost commit response is reconciled',async t=>{
  const {input,blob,send,read}=await fixture(t);
  await send();
  await uploadBlob(input.server,input.token,blob,input.salt);
  const realFetch=globalThis.fetch;
  t.after(()=>{globalThis.fetch=realFetch;});
  let mode='blob';
  globalThis.fetch=async(url,opts)=>{
    if(!url.includes('/api/rekey/commit')) return realFetch(url,opts);
    if(mode==='blob') await uploadBlob(input.server,input.token,{...blob,id:crypto.randomUUID()},input.salt);
    if(mode==='op') await exchange(input.server,input.token,0,[await makeOp(input.key,input.ops[0].actor,3,input.ops[0].noteId,'pinned',true)],input.salt);
    const response=await realFetch(url,opts);
    if(mode==='lost') { await response.text(); throw new Error('offline'); }
    return response;
  };
  await assert.rejects(resetPassphrase(input),/迁移中止/);
  assert.equal((await fetchInfo(input.server)).salt,input.salt);
  mode='op';
  await assert.rejects(resetPassphrase(input),/迁移中止/);
  const current=await read();
  assert.equal(current.cursor,3);
  mode='lost';
  const result=await resetPassphrase({...input,...current,blobs:[blob]});
  assert.equal(result.attachments,2);
  assert.equal(result.blobs.length,1);
  assert.equal(result.meta.salt,(await fetchInfo(input.server)).salt);
});

test('a superseded oversized local revision survives a passphrase change without entering the sync log', async t => {
  const { input, blob, send, note } = await fixture(t);
  const { key, server, token, salt } = input;
  const longText = '长文字'.repeat(18000);
  const oversized = { ...await makeOp(key, input.ops[0].actor, 3, note, 'body', longText), localPending:true };
  assert.ok(oversized.ciphertext.length > 200_000);
  await assert.rejects(resetPassphrase({ ...input, ops:[...input.ops, oversized] }),/过长/);
  input.ops.push(await makeOp(key,input.ops[0].actor,4,note,'body','短版本'));
  input.cursor = input.ops.length;
  await uploadBlob(server, token, blob, salt);
  await send();
  const result = await resetPassphrase({ ...input, ops:[...input.ops, oversized] });
  const retained = result.ops.find(op => op.id === oversized.id);
  assert.ok(retained.localPending && retained.ciphertext !== oversized.ciphertext);
  assert.equal(await decryptValue(result.meta.deviceKey, retained.ciphertext), longText);
  assert.equal((await materialize(result.ops,result.meta.deviceKey)).notes.get(note).body,'短版本');
  const remote = await exchange(server,token,0,[],result.meta.salt);
  assert.ok(!remote.ops.some(op => op.id === retained.id));
  assert.equal(remote.cursor, input.cursor);
});
