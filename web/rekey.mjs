import { decryptValue, deriveKey, downloadBlob, encryptValue, exchange, fetchInfo, planUploads, vaultUrl } from './core.mjs';

function requireSame(left,right) {
  if(JSON.stringify(left)!==JSON.stringify(right)) throw new Error('数据校验失败，请检查本机与服务器的数据');
}

async function reencrypt(oldKey,newKey,ciphertext,cached) {
  const value=await decryptValue(oldKey,ciphertext);
  if(cached && cached!==ciphertext) requireSame(value,await decryptValue(oldKey,cached));
  const fresh=await encryptValue(newKey,value);
  requireSame(value,await decryptValue(newKey,fresh));
  return {fresh,value};
}

// The client holds both keys. Only IDs, offsets and new ciphertext leave it.
// No local database writes until the server has published the complete snapshot.
export async function resetPassphrase({server,token,key,salt,cursor,ops,blobs,folders,passphrase,progress=()=>{}}) {
  if(!passphrase || passphrase.length<8) throw new Error('新口令至少需要 8 个字符');
  const { pending, blocked, retained } = planUploads(ops);
  if(blocked.size) throw new Error('有记录过长，请拆分后重新同步');
  if(!key || !server || !token || !salt || !cursor || pending.length || blobs.some(b=>b.localPending))
    throw new Error('请先完成同步，确认本机没有待上传的内容');
  const info=await fetchInfo(server);
  if(info.rekey!==1) throw new Error('请先升级 Surge Docker 服务端');
  if(salt!==info.salt) throw new Error('同步口令已变更，请使用新口令重新连接');
  const post=async(action,data)=>{
    const response=await fetch(vaultUrl(server.replace(/\/$/,'')+'/api/rekey/'+action,salt),{
      method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(data)
    });
    if(!response.ok) throw new Error('迁移中止，请检查服务端并在同步完成后重试');
    return response.json();
  };
  const snapshot=await post('start',{cursor});
  if(!snapshot.salt || salt===snapshot.salt || snapshot.count!==cursor) throw new Error('请先同步最新数据');
  const nextKey=await deriveKey(passphrase,snapshot.salt);
  const remote=await exchange(server,token,0,[],salt);
  if(remote.cursor!==cursor || remote.ops.length!==cursor) throw new Error('迁移期间数据已变化，请重新同步');
  const local=new Map(ops.map(op=>[op.id,op]));
  const cached=new Map(blobs.map(blob=>[blob.id,blob]));
  const available=new Set(snapshot.blobs);
  const newOps=[],newBlobs=[];
  // Only superseded revisions too large for v1 are local-only. Rotate them
  // before the server switch, preserving their IDs and local history.
  for(const op of retained) {
    const {fresh}=await reencrypt(key,nextKey,op.ciphertext);
    newOps.push({...op,ciphertext:fresh});
    local.delete(op.id);
  }
  let batch=[],size=0,offset=0;
  const flush=async()=>{
    if(!batch.length) return;
    const result=await post('ops',{salt:snapshot.salt,offset,items:batch});
    offset+=batch.length;
    requireSame(result.count,offset);
    batch=[]; size=0;
    progress(`正在校验并迁移笔记历史 · ${offset}/${cursor}`);
  };
  for(const op of remote.ops) {
    const old=local.get(op.id);
    if(old) for(const field of ['actor','clock','noteId','field']) requireSame(op[field],old[field]);
    const {fresh,value}=await reencrypt(key,nextKey,op.ciphertext,old?.ciphertext);
    if(op.field==='body') for(const [,id] of String(value).matchAll(/surge-blob:([a-f0-9-]{36})/g))
      if(!available.has(id)) throw new Error('发现缺失的附件，已停止重置');
    if(old) {
      newOps.push({...op,ciphertext:fresh});
      local.delete(op.id);
    }
    if(batch.length>=100 || size+fresh.length>900000) await flush();
    batch.push({id:op.id,ciphertext:fresh});
    size+=fresh.length;
  }
  await flush();
  if(local.size || [...cached.keys()].some(id=>!available.has(id))) throw new Error('服务器缺少本机数据，已停止重置');
  for(const [index,id] of snapshot.blobs.entries()) {
    progress(`正在校验并迁移附件 · ${index+1}/${snapshot.blobs.length}`);
    const ciphertext=await downloadBlob(server,token,id,salt);
    const {fresh}=await reencrypt(key,nextKey,ciphertext,cached.get(id)?.ciphertext);
    await post('blob',{salt:snapshot.salt,id,ciphertext:fresh});
    if(cached.has(id)) newBlobs.push({id,ciphertext:fresh,localPending:false});
  }
  const meta={deviceKey:nextKey,salt:snapshot.salt,cursor,folders:await encryptValue(nextKey,folders)};
  progress('正在切换同步口令…');
  try {
    const result=await post('commit',{salt:snapshot.salt});
    requireSame(result.salt,snapshot.salt);
    requireSame(result.cursor,cursor);
  } catch(error) {
    // A lost response does not imply that the atomic switch failed.
    const active=await fetchInfo(server).catch(()=>null);
    if(!active) throw new Error('未能确认切换结果，请保留新口令，联网后检查同步状态');
    if(active.salt!==snapshot.salt) throw error;
  }
  return {ops:newOps,blobs:newBlobs,meta,attachments:snapshot.blobs.length};
}
