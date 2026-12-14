// One Node process owns /data. All calls to stage/commit and all normal writes
// are serialized by the same queue. The old directory is never rewritten.
import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const blobId = /^[a-f0-9-]{36}$/;
const validSalt = /^[A-Za-z0-9_-]{22}$/;
const fail = message => { throw new Error(message); };
const synced = { flush:true, mode:0o600 };
async function persist(file, text) {
  await writeFile(file, text, synced);
  if (await readFile(file,'utf8') !== text) fail('staged file verification failed');
}
async function syncDirectory(path) {
  const handle = await open(path,'r');
  try { await handle.sync(); } finally { await handle.close(); }
}
export async function activeVault(root) {
  let manifest;
  try { manifest=JSON.parse(await readFile(join(root,'current.json'),'utf8')); }
  catch (e) { if(e.code==='ENOENT') return { dir:root, previousSalts:[] }; throw e; }
  if(!validSalt.test(manifest.salt) || !Array.isArray(manifest.previousSalts) || !manifest.previousSalts.length) fail('invalid active vault');
  const dir=join(root,'vault-'+manifest.salt);
  if((await readFile(join(dir,'salt'),'utf8'))!==manifest.salt) fail('incorrect active vault');
  await readdir(join(dir,'blobs'));
  return { dir, previousSalts:manifest.previousSalts };
}

export function rotation(root) {
  let pending;
  const temp=join(root,'.rekey-staging');
  return async function stage(action, data, current) {
    const { ops, salt, blobDir, previousSalts }=current;
    if(action==='start') {
      if(!ops.length || data.cursor!==ops.length) fail('sync before reset');
      const blobs=await readdir(blobDir);
      if(!blobs.every(id=>blobId.test(id))) fail('unexpected attachment');
      pending=null;
      await rm(temp,{recursive:true,force:true});
      await mkdir(join(temp,'blobs'),{recursive:true,mode:0o700});
      const next=randomBytes(16).toString('base64url');
      pending={ next, base:salt, count:ops.length, blobs:new Set(blobs), remaining:new Set(blobs), ops:[] };
      return { salt:next, blobs, count:ops.length };
    }
    const p=pending;
    if(!p || p.next!==data.salt || p.base!==salt || p.count!==ops.length) fail('snapshot changed');
    if(action==='ops') {
      if(data.offset!==p.ops.length || !Array.isArray(data.items) || data.items.length>100) fail('invalid batch');
      const batch=data.items.map(({id,ciphertext},i)=>{
        const op=ops[data.offset+i];
        if(!op || op.id!==id || typeof ciphertext!=='string' || !/^[A-Za-z0-9_-]{16,200000}$/.test(ciphertext) || ciphertext===op.ciphertext) fail('invalid replacement');
        return {...op,ciphertext};
      });
      p.ops.push(...batch);
      return {count:p.ops.length};
    }
    if(action==='blob') {
      if(!p.remaining.has(data.id) || typeof data.ciphertext!=='string' || !/^[A-Za-z0-9_-]{16,12000000}$/.test(data.ciphertext)) fail('invalid attachment');
      await persist(join(temp,'blobs',data.id),data.ciphertext);
      p.remaining.delete(data.id);
      return {ok:true};
    }
    if(action!=='commit' || p.ops.length!==ops.length || p.remaining.size) fail('incomplete snapshot');
    const names=await readdir(blobDir);
    if(names.length!==p.blobs.size || names.some(name=>!p.blobs.has(name))) fail('attachments changed');
    const manifest={salt:p.next,previousSalts:[...previousSalts,salt]};
    await persist(join(temp,'salt'),p.next);
    await persist(join(temp,'ops.jsonl'),p.ops.map(op=>JSON.stringify(op)+'\n').join(''));
    await syncDirectory(join(temp,'blobs'));
    await syncDirectory(temp);
    const dir=join(root,'vault-'+p.next);
    await rename(temp,dir);
    await syncDirectory(root);
    const nextFile=join(root,'current.json.tmp');
    await persist(nextFile,JSON.stringify(manifest));
    const handle=await open(join(dir,'ops.jsonl'),'a+');
    try { await rename(nextFile,join(root,'current.json')); }
    catch(e) { await handle.close(); throw e; }
    // Once the pointer is published the running server must switch too.
    pending=null;
    await syncDirectory(root).catch(()=>console.warn('Could not flush vault directory'));
    return { ...manifest, ops:p.ops, blobDir:join(dir,'blobs'),handle };
  };
}
