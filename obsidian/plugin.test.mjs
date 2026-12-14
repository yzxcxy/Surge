import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildSync } from 'esbuild';
import { deriveKey, makeOp } from '../web/core.mjs';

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
      addCommand(){}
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
      workspace:{ onLayoutReady(fn){ f.ready=fn; } },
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
