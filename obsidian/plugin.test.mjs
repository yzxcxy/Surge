import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import { deriveKey, makeOp, materialize, encryptValue, decryptValue } from '../web/core.mjs';

const bundle = buildSync({
  entryPoints:[fileURLToPath(new URL('main.ts',import.meta.url))], bundle:true, platform:'node',
  external:['obsidian'], format:'cjs', write:false
}).outputFiles[0].text;
const salt='c3VyZ2Utc3luYy10ZXN0cw';
const phrase=' 测试空格 ';
const op=await makeOp(await deriveKey(phrase,salt),'test',1,crypto.randomUUID(),'title','示例');

function fixture() {
  const secrets=new Map();
  const f={
    data:{ server:'https://example.test', token:'test', actor:crypto.randomUUID() },
    notices:[], requests:[], created:[], modals:0,
    storage:{
      getSecret:id=>secrets.get(id) || null,
      setSecret:(id,value)=>secrets.set(id,value)
    },
    async fetch(url) {
      f.requests.push(url);
      if(f.offline) throw new Error('offline');
      const info=url.endsWith('/api/info');
      return {ok:true,json:async()=>info?{protocol:1,salt}:{ops:[op],cursor:1,hasMore:false}};
    }
  };
  const element={ addClass(){}, setAttribute(){}, setText(text){ f.status=text; } };
  const api={
    Platform:{isDesktop:true}, TFile:class {}, PluginSettingTab:class {},
    Notice:class { constructor(text){ f.notices.push(text); } },
    Modal:class { open(){ f.modals++; } },
    Plugin:class {
      loadData(){ return structuredClone(f.data); }
      saveData(data){ f.data=structuredClone(data); }
      addSettingTab(){}
      addCommand(command){ f.commands?.set(command.id,command); }
      addRibbonIcon(icon,label,onClick){ f.click=onClick; return element; }
      addStatusBarItem(){ return element; }
      registerDomEvent(){}
      registerInterval(){}
    }
  };
  const module={};
  runInNewContext(bundle,{
    module,require:()=>api,crypto,TextEncoder,TextDecoder,atob,btoa,
    fetch:(...args)=>f.fetch(...args),
    window:{ setInterval(fn,ms){ assert.equal(ms,30000); f.tick=fn; } }
  });
  f.load=async()=>{
    f.plugin?.onunload();
    f.plugin=new module.exports.default();
    f.plugin.app={
      secretStorage:f.storage,
      workspace:{ onLayoutReady(fn){ f.ready=fn; }, getActiveFile:()=>f.activeFile || null },
      vault:{ getFiles:()=>[], getAbstractFileByPath:()=>true, create:path=>f.created.push(path) }
    };
    await f.plugin.onload();
    f.ready();
    for(let i=0;i<500 && f.plugin.busy;i++) await delay(10);
    assert.equal(f.plugin.busy,false);
  };
  return f;
}

test('locked startup prompts once, manual click opens unlock and old clients can still sync',async()=>{
  const f=fixture();
  f.storage=undefined;
  await f.load();
  await f.tick();
  assert.match(f.status,/待解锁/);
  assert.equal(f.notices.length,1);
  assert.equal(f.requests.length,0);
  f.click();
  assert.equal(f.modals,1);
  await f.plugin.unlock(phrase);
  assert.deepEqual(f.created,['Surge/示例.md']);
  await f.load();
  assert.equal(f.plugin.key,null);
});

test('remember, restart, silent timer and forget keep the passphrase out of plugin data',async()=>{
  const f=fixture();
  await f.load();
  await f.plugin.unlock(phrase,true);
  assert.ok(f.plugin.hasPassphrase());
  assert.ok(!JSON.stringify(f.data).includes(phrase));
  f.notices=[];
  await f.load();
  assert.ok(f.plugin.key);
  assert.match(f.status,/已同步/);
  await f.tick();
  assert.equal(f.requests.at(-1),'https://example.test/api/ops?after=1&salt='+salt);
  assert.deepEqual(f.notices,[]);
  f.plugin.forgetPassphrase();
  assert.equal(f.plugin.key,null);
  assert.ok(!f.plugin.hasPassphrase());
  await f.load();
  assert.match(f.status,/待解锁/);
});

test('a wrong passphrase cannot replace the saved one or write notes',async()=>{
  const f=fixture();
  await f.load();
  await f.plugin.unlock('wrong',true);
  assert.ok(!f.plugin.hasPassphrase());
  assert.deepEqual(f.created,[]);
  assert.match(f.notices.at(-1),/解密失败/);
  await f.plugin.unlock(phrase,true);
  await f.plugin.unlock('wrong',true);
  assert.equal(f.created.length,1);
  await f.load();
  assert.ok(f.plugin.key);
});

test('offline startup retries without repeating notices and recovers automatically',async()=>{
  const f=fixture();
  await f.load();
  await f.plugin.unlock(phrase,true);
  f.notices=[];
  f.offline=true;
  await f.load();
  await f.tick();
  assert.match(f.status,/同步失败/);
  assert.equal(f.notices.length,1);
  f.offline=false;
  await f.tick();
  assert.match(f.status,/已同步/);
  assert.equal(f.notices.length,1);
});

test('changing connection during unlock cancels a stale response',async()=>{
  const f=fixture();
  await f.load();
  const pending=f.plugin.unlock(phrase,true);
  await f.plugin.setConnection('server','https://new.example.test');
  await pending;
  assert.deepEqual(f.created,[]);
  assert.equal(f.plugin.key,null);
  assert.ok(!f.plugin.hasPassphrase());
});

test('storage failure leaves the current session usable and reports the failure',async()=>{
  const f=fixture();
  f.storage.setSecret=()=>{ throw new Error('unavailable'); };
  await f.load();
  await f.plugin.unlock(phrase,true);
  assert.ok(f.plugin.key);
  assert.match(f.notices.at(-1),/口令保存失败/);
  assert.ok(!JSON.stringify(f.data).includes(phrase));
});

test('reset requires a manual new passphrase and reloads matching history from zero',async()=>{
  const f=fixture();
  await f.load();
  await f.plugin.unlock(phrase,true);
  const replacement='new passphrase';
  const nextSalt='bmV3LXNhbHQ';
  const newOp={...await makeOp(await deriveKey(replacement,nextSalt),op.actor,1,op.noteId,'title','示例'),id:op.id};
  const original=f.data.ops[0].ciphertext;
  let complete=false;
  f.fetch=async url=>{
    if(url.endsWith('/api/info')) return {ok:true,json:async()=>({protocol:1,salt:nextSalt,previousSalts:[salt]})};
    f.requests.push(url);
    return {ok:true,json:async()=>({ops:complete?[newOp]:[],cursor:1,hasMore:false})};
  };
  await f.load();
  assert.match(f.status,/待解锁/);
  assert.equal(f.data.salt,salt);
  await f.plugin.unlock(replacement,true);
  assert.equal(f.data.ops[0].ciphertext,original);
  assert.match(f.notices.at(-1),/不完整/);
  complete=true;
  await f.plugin.unlock(replacement,true);
  assert.equal(f.requests.at(-1),'https://example.test/api/ops?after=0&salt='+nextSalt);
  assert.equal(f.data.ops[0].ciphertext,newOp.ciphertext);
  assert.equal(f.data.salt,nextSalt);
});

function bidirectionalFixture() {
  const vaultFiles = new Map();
  const folders = new Set();
  const secrets = new Map();
  const f = {
    data:{ server:'https://example.test', token:'test', actor:crypto.randomUUID() },
    notices:[], posts:[], requests:[], created:[], modals:0, ops:[], blobs:new Map(), commands:new Map(), adapterFiles:new Map(),
    storage:{ getSecret:id=>secrets.get(id)||null, setSecret:(id,value)=>secrets.set(id,value) },
    write(path,content,extension='md'){
      const file=Object.create(f.TFile.prototype);
      file.path=path; file.extension=extension;
      vaultFiles.set(path,{ file, content, binary:typeof content==='string'?null:content });
    },
    remove(path){ vaultFiles.delete(path); },
    rename(from,to){
      const entry=vaultFiles.get(from); vaultFiles.delete(from);
      entry.file.path=to; vaultFiles.set(to,entry);
    },
    content(path){ return vaultFiles.get(path)?.content; },
    binary(path){ return vaultFiles.get(path)?.binary; },
    async fetch(url,options={}) {
      f.requests.push(url);
      if(f.offline) throw new Error('offline');
      const parsed=new URL(url);
      const method=options.method||'GET';
      const reply=value=>({ ok:true, status:200, json:async()=>value });
      if(parsed.pathname==='/api/info') return reply({ protocol:1, salt });
      if(parsed.pathname==='/api/ops' && method==='POST') {
        const body=JSON.parse(options.body);
        f.posts.push(body.ops);
        const known=new Set(f.ops.map(op=>op.id));
        for(const op of body.ops) if(!known.has(op.id)) { known.add(op.id); f.ops.push(op); }
        return reply({ accepted: body.ops.length });
      }
      if(parsed.pathname==='/api/ops' && method==='GET') {
        const after=Number(parsed.searchParams.get('after')||0);
        const page=f.ops.slice(after,after+200);
        return reply({ ops:page, cursor:after+page.length, hasMore:false });
      }
      const blob=parsed.pathname.match(/^\/api\/blobs\/([a-f0-9-]{36})$/);
      if(blob && method==='POST') { f.blobs.set(blob[1],JSON.parse(options.body).ciphertext); return reply({ ok:true }); }
      if(blob) return reply({ ciphertext:f.blobs.get(blob[1]) });
      throw new Error('unexpected '+url);
    }
  };
  const element={ addClass(){}, setAttribute(){}, setText(text){ f.status=text; } };
  const api={
    Platform:{isDesktop:true},
    TFile:class {},
    PluginSettingTab:class {},
    Notice:class { constructor(text){ f.notices.push(text); } },
    Modal:class { open(){ f.modals++; } },
    Plugin:class {
      loadData(){ return structuredClone(f.data); }
      saveData(data){ f.data=structuredClone(data); }
      addSettingTab(){}
      addCommand(command){ f.commands?.set(command.id,command); }
      addRibbonIcon(icon,label,onClick){ f.click=onClick; return element; }
      addStatusBarItem(){ return element; }
      registerDomEvent(){}
      registerInterval(){}
    }
  };
  f.TFile=api.TFile;
  const module={};
  runInNewContext(bundle,{
    module,require:()=>api,crypto,TextEncoder,TextDecoder,atob,btoa,
    fetch:(...args)=>f.fetch(...args),
    window:{ setInterval(fn,ms){ assert.equal(ms,30000); f.tick=fn; } }
  });
  f.load=async()=>{
    const fileOf=path=>vaultFiles.get(path)?.file;
    const folderOf=path=>folders.has(path)?{}:null;
    f.plugin?.onunload();
    f.plugin=new module.exports.default();
    f.plugin.app={
      secretStorage:f.storage,
      workspace:{ onLayoutReady(fn){ f.ready=fn; } },
      fileManager:{ renameFile:async(file,to)=>{ const entry=vaultFiles.get(file.path); vaultFiles.delete(file.path); file.path=to; entry.file=file; vaultFiles.set(to,entry); } },
      vault:{
        adapter:{ read:async path=>{ if(!f.adapterFiles.has(path)) throw new Error('not found'); return f.adapterFiles.get(path); } },
        getFiles:()=>[...vaultFiles.values()].map(entry=>entry.file),
        getAbstractFileByPath:path=>fileOf(path)||folderOf(path),
        create:async(path,content)=>{ assert.ok(!vaultFiles.has(path)); f.created.push(path); const file=Object.create(api.TFile.prototype); file.path=path; file.extension=path.split('.').pop(); vaultFiles.set(path,{ file, content, binary:null }); return file; },
        modify:async(file,content)=>{ vaultFiles.get(file.path).content=content; vaultFiles.get(file.path).binary=null; },
        delete:async(file)=>{ vaultFiles.delete(file.path); },
        createFolder:async(path)=>{ folders.add(path); },
        read:async(file)=>vaultFiles.get(file.path).content,
        readBinary:async(file)=>vaultFiles.get(file.path).binary,
        createBinary:async(path,bytes)=>{ const file=Object.create(api.TFile.prototype); file.path=path; file.extension=path.split('.').pop(); vaultFiles.set(path,{ file, content:null, binary:new Uint8Array(bytes) }); return file; },
        modifyBinary:async(file,bytes)=>{ vaultFiles.get(file.path).binary=new Uint8Array(bytes); vaultFiles.get(file.path).content=null; }
      }
    };
    await f.plugin.onload();
    f.ready();
    for(let i=0;i<500&&f.plugin.busy;i++) await delay(10);
    assert.equal(f.plugin.busy,false);
  };
  return f;
}

const noteFields = async (key, noteId, fields) => {
  const ops=[];
  let clock=1;
  for(const [field,value] of Object.entries(fields)) ops.push(await makeOp(key,ops.actor||((ops.actor=crypto.randomUUID())),clock++,noteId,field,value));
  return ops;
};

test('bidirectional sync uploads edits, renames, moves, deletes and new notes, then stays quiet', async () => {
  const f=bidirectionalFixture();
  const key=await deriveKey(phrase,salt);
  const noteId=crypto.randomUUID();
  const actor=crypto.randomUUID();
  f.ops.push(
    await makeOp(key,actor,1,noteId,'title','原标题'),
    await makeOp(key,actor,2,noteId,'body','原正文'),
    await makeOp(key,actor,3,noteId,'folder','工作')
  );
  await f.load();
  await f.plugin.unlock(phrase,true);
  const originalPath='Surge/工作/原标题.md';
  assert.match(f.content(originalPath),/^---\nsurge-id: /);
  assert.match(f.content(originalPath),/# 原标题\n\n原正文/);

  // Local body edit uploads one encrypted body operation and converges the file.
  f.write(originalPath,f.content(originalPath).replace('原正文','本地修改'));
  await f.tick();
  let material=await materialize(f.ops,key);
  assert.equal(material.notes.get(noteId).body,'本地修改');
  assert.equal(f.posts.length,1);
  assert.deepEqual(f.posts[0].map(op=>op.field).sort(),['body','updatedAt']);
  const synced=f.content(originalPath);
  assert.match(synced,/# 原标题\n\n本地修改/);
  const postsAfterEdit=f.posts.length;
  await f.tick();
  assert.equal(f.posts.length,postsAfterEdit);

  // Renaming the file and moving it to another folder updates title and folder.
  f.rename(originalPath,'Surge/个人/新标题.md');
  await f.tick();
  material=await materialize(f.ops,key);
  assert.equal(material.notes.get(noteId).title,'新标题');
  assert.equal(material.notes.get(noteId).folder,'个人');
  assert.match(f.content('Surge/个人/新标题.md'),/# 新标题\n\n本地修改/);

  // Editing the rendered H1 also changes the title and renames the managed file.
  f.write('Surge/个人/新标题.md',f.content('Surge/个人/新标题.md').replace('# 新标题','# 另一个标题'));
  await f.tick();
  material=await materialize(f.ops,key);
  assert.equal(material.notes.get(noteId).title,'另一个标题');
  assert.ok(!f.content('Surge/个人/新标题.md'));
  assert.match(f.content('Surge/个人/另一个标题.md'),/# 另一个标题\n\n本地修改/);

  // Deleting the local file sends a deletion flag instead of recreating it.
  f.remove('Surge/个人/另一个标题.md');
  await f.tick();
  material=await materialize(f.ops,key);
  assert.equal(material.notes.get(noteId).deleted,true);
  assert.equal(f.content('Surge/个人/另一个标题.md'),undefined);

  // A new markdown file in the sync folder becomes a Surge note with an ID.
  f.write('Surge/本地新建.md','# 本地新建\n\n你好\n');
  await f.tick();
  const created=[... (await materialize(f.ops,key)).notes.values()].find(note=>note.title==='本地新建');
  assert.ok(created);
  assert.equal(created.body,'你好');
  assert.equal(created.kind,'note');
  assert.match(f.content('Surge/本地新建.md'),/^---\nsurge-id: [a-f0-9-]{36}\n---\n# 本地新建\n\n你好\n$/);
  const postsAfterCreate=f.posts.length;
  await f.tick();
  assert.equal(f.posts.length,postsAfterCreate);
});

test('bidirectional sync keeps attachment markers when editing and lets newer local edits win', async () => {
  const f=bidirectionalFixture();
  const key=await deriveKey(phrase,salt);
  const noteId=crypto.randomUUID();
  const actor=crypto.randomUUID();
  const blobId=crypto.randomUUID();
  f.blobs.set(blobId,await encryptValue(key,{ kind:'image', name:'图.png', mime:'image/png', data:'AQID' }));
  f.ops.push(
    await makeOp(key,actor,1,noteId,'title','带图'),
    await makeOp(key,actor,2,noteId,'body',`图片\n![图](surge-blob:${blobId})`)
  );
  await f.load();
  await f.plugin.unlock(phrase,true);
  const path='Surge/带图.md';
  assert.match(f.content(path),/!\[图\]\(<_attachments\//);
  assert.ok(f.binary('Surge/_attachments/'+blobId+'.png'));
  const before=f.posts.length;
  await f.tick();
  assert.equal(f.posts.length,before);

  // A concurrent remote edit arrives before the local edit is uploaded; the
  // local edit gets a newer logical clock and wins for the changed field.
  f.ops.push(await makeOp(key,actor,3,noteId,'body','远端修改'));
  f.write(path,f.content(path).replace('图片','本地图片修改'));
  await f.tick();
  const material=await materialize(f.ops,key);
  assert.equal(material.notes.get(noteId).body,`本地图片修改\n![图](surge-blob:${blobId})`);
  const uploaded=f.posts.at(-1).find(op=>op.field==='body');
  assert.equal(await decryptValue(key,uploaded.ciphertext),`本地图片修改\n![图](surge-blob:${blobId})`);
});

test('local new notes upload referenced non-managed attachments as encrypted blobs', async () => {
  const f=bidirectionalFixture();
  const photo=new Uint8Array([1,2,3]);
  f.write('附件/图.png',photo,'png');
  f.write('附件/说明.pdf',new Uint8Array([4,5]),'pdf');
  f.write('Surge/含附件.md','# 含附件\n\n![[图.png]]\n[说明](../附件/说明.pdf)\n');
  await f.load();
  await f.plugin.unlock(phrase,true);
  const key=await deriveKey(phrase,salt);
  const material=await materialize(f.ops,key);
  const note=[...material.notes.values()].find(item=>item.title==='含附件');
  assert.ok(note);
  const ids=[...note.body.matchAll(/surge-blob:([a-f0-9-]{36})/g)].map(match=>match[1]);
  assert.equal(ids.length,2);
  assert.equal(f.blobs.size,2);
  const payloads=await Promise.all(ids.map(async id=>decryptValue(key,f.blobs.get(id))));
  assert.deepEqual(payloads.map(payload=>payload.kind).sort(),['file','image']);
  assert.deepEqual(payloads.map(payload=>payload.data).sort(),['AQID','BAU']);
  const imageId=ids[payloads.findIndex(payload=>payload.kind==='image')];
  const pdfId=ids[payloads.findIndex(payload=>payload.kind==='file')];
  const synced=f.content('Surge/含附件.md');
  assert.match(synced,new RegExp(`!\\[图\\.png\\]\\(<_attachments/${imageId}\\.png>\\)`));
  assert.match(synced,new RegExp(`\\[说明\\]\\(<_attachments/${pdfId}\\.pdf>\\)`));
  assert.deepEqual([...f.binary('Surge/_attachments/'+imageId+'.png')],[1,2,3]);
  assert.deepEqual([...f.binary('Surge/_attachments/'+pdfId+'.pdf')],[4,5]);
  const posts=f.posts.length;
  await f.tick();
  assert.equal(f.posts.length,posts);
  assert.equal(f.blobs.size,2);
});

test('archived notes move into the 归档 folder and the plugin command toggles it', async () => {
  const f=bidirectionalFixture();
  const key=await deriveKey(phrase,salt);
  const noteId=crypto.randomUUID();
  const actor=crypto.randomUUID();
  f.ops.push(
    await makeOp(key,actor,1,noteId,'title','归档笔记'),
    await makeOp(key,actor,2,noteId,'body','内容'),
    await makeOp(key,actor,3,noteId,'archived',true)
  );
  await f.load();
  await f.plugin.unlock(phrase,true);
  const archivedPath='Surge/归档/归档笔记.md';
  assert.match(f.content(archivedPath),/^---\nsurge-id: [a-f0-9-]+\n---/);
  assert.doesNotMatch(f.content(archivedPath),/surge-archived/);

  // Moving the file out of 归档/ in Obsidian uploads archived=false.
  f.rename(archivedPath,'Surge/归档笔记.md');
  await f.tick();
  let material=await materialize(f.ops,key);
  assert.equal(material.notes.get(noteId).archived,false);
  assert.equal(f.content('Surge/归档笔记.md')!==undefined,true);
  const uploaded=f.posts.at(-1).find(op=>op.field==='archived');
  assert.equal(await decryptValue(key,uploaded.ciphertext),false);

  // The toggle command archives it again, moving the managed file into 归档/.
  f.plugin.app.workspace.getActiveFile=()=>f.plugin.app.vault.getAbstractFileByPath('Surge/归档笔记.md');
  await f.plugin.toggleArchive();
  material=await materialize(f.ops,key);
  assert.equal(material.notes.get(noteId).archived,true);
  assert.ok(f.content(archivedPath));
  assert.equal(f.content('Surge/归档笔记.md'),undefined);
});


test('memos are excluded from note sync and manually imported incrementally into Thino', async () => {
  const f=bidirectionalFixture();
  const key=await deriveKey(phrase,salt);
  const actor=crypto.randomUUID();
  const firstId=crypto.randomUUID();
  const firstTs=new Date(2026,3,11,9,8,7).getTime();
  f.ops.push(
    await makeOp(key,actor,1,firstId,'kind','memo'),
    await makeOp(key,actor,2,firstId,'body','第一条随笔'),
    await makeOp(key,actor,3,firstId,'updatedAt',firstTs)
  );
  f.adapterFiles.set('.obsidian/plugins/obsidian-memos/data.json',JSON.stringify({
    MemoSaveLocation:'JOURNAL', DefaultTimePrefix:'HH:mm:ss',
    JournalSettings:{ granularity:'year', headingDateFormat:'YYYY-MM-DD dddd', yearly:{ folder:'inbox/Thino', format:'YYYY' } }
  }));
  const thinoPath='inbox/Thino/2026.md';
  f.write(thinoPath,'---\ncreated: 2026-01-01T00:00\nupdated: 2026-12-31T23:59\n---\n## 2026-04-11 星期六\n\n- 08:00:00 旧随手记');
  await f.load();
  await f.plugin.unlock(phrase,true);
  assert.equal(f.created.includes('Surge/第一条随笔.md'),false);
  assert.ok(f.commands.has('import-memos-thino'));
  await f.plugin.importMemosToThino();
  assert.match(f.content(thinoPath),/## 2026-04-11 星期六\n\n- 08:00:00 旧随手记\n- 09:08:07 第一条随笔/);
  assert.deepEqual([...f.plugin.state.thinoImported],[firstId]);
  assert.match(f.notices.at(-1),/已增量导入 1 条/);

  // A second manual import skips already imported memos.
  await f.plugin.importMemosToThino();
  assert.match(f.notices.at(-1),/没有新的 Surge 随笔/);
  assert.equal((f.content(thinoPath).match(/第一条随笔/g)||[]).length,1);

  // New memos are appended without changing earlier imported ones.
  const secondId=crypto.randomUUID();
  const secondTs=new Date(2026,3,12,10,11,12).getTime();
  f.ops.push(
    await makeOp(key,actor,4,secondId,'kind','memo'),
    await makeOp(key,actor,5,secondId,'body','第二条随笔\n带换行'),
    await makeOp(key,actor,6,secondId,'updatedAt',secondTs)
  );
  await f.plugin.importMemosToThino();
  assert.match(f.content(thinoPath),/第一条随笔/);
  assert.match(f.content(thinoPath),/第一条随笔\n\n## 2026-04-12 星期日\n\n- 10:11:12\n\t第二条随笔\n\t带换行/);
  assert.deepEqual([...f.plugin.state.thinoImported],[firstId,secondId]);
  assert.match(f.notices.at(-1),/已增量导入 1 条/);
});
