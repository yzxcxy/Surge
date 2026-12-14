import { App, Modal, Notice, Platform, Plugin, PluginSettingTab, Setting, TFile } from 'obsidian';
import { deriveKey, materialize, fetchInfo, exchange, downloadBlob, decryptValue, urlToBytes } from '../web/core.mjs';
import { planSync, planAttachments, attachmentIds, attachmentPath, extensionFor, isInside, isManagedAttachment, normalizeOutputFolder } from './sync-plan.mjs';

type Op = { id:string; noteId:string; field:string; clock:number; actor:string; ciphertext:string; localPending?:boolean };
type Note = { id:string; title:string; body:string; folder:string; kind?:string; deleted:boolean; purged?:boolean };
type State = { server:string; token:string; salt:string; actor:string; clock:number; cursor:number; ops:Op[]; folder:string; managedFolders:string[] };
type Asset = { path:string; bytes:Uint8Array };
const initial = ():State => ({ server:'', token:'', salt:'', actor:crypto.randomUUID(), clock:0, cursor:0, ops:[], folder:'Surge', managedFolders:['Surge'] });
const surgeId = (text:string, path:string):string|null => {
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  return frontmatter?.match(/^surge-id:\s*([a-f0-9-]{36})\s*$/m)?.[1] || path.match(/--([a-f0-9-]{36})\.md$/)?.[1] || null;
};

class PassphraseModal extends Modal {
  constructor(app:App, private onSubmit:(value:string)=>void) { super(app); }
  onOpen() { this.titleEl.setText('解锁 Surge'); const input = this.contentEl.createEl('input', { type:'password', placeholder:'加密口令' }); input.style.width='100%'; const button = this.contentEl.createEl('button', { text:'解锁并同步' }); button.onclick=()=>{ const value=input.value; this.close(); this.onSubmit(value); }; input.onkeydown=e=>{ if(e.key==='Enter') button.click(); }; input.focus(); }
  onClose() { this.contentEl.empty(); }
}

export default class SurgePlugin extends Plugin {
  state:State = initial(); key:CryptoKey|null = null; busy = false; blobCache = new Map<string,{ bytes:Uint8Array; extension:string }|null>();
  private status?: HTMLElement;
  private ribbon!: HTMLElement;
  private retryUnlock = false;
  private lastError = '';
  private revision = 0;
  private unloaded = false;

  async onload() {
    this.state = Object.assign(initial(), await this.loadData() || {});
    this.state.folder=normalizeOutputFolder(this.state.folder || 'Surge');
    const roots=['Surge', ...(Array.isArray(this.state.managedFolders)?this.state.managedFolders:[]), this.state.folder];
    this.state.managedFolders=[...new Set(roots.flatMap(root=>{ try { return [normalizeOutputFolder(root)]; } catch { return []; } }))];
    // Older versions produced local edits. Never upload an unsent local operation.
    const retained = this.state.ops.filter(op=>!op.localPending);
    if(retained.length !== this.state.ops.length) { this.state.ops = retained; await this.save(); }
    this.addSettingTab(new SurgeSettings(this.app, this));
    this.addCommand({ id:'unlock-sync', name:'解锁并同步', callback:()=>this.promptUnlock() });
    this.ribbon=this.addRibbonIcon('refresh-cw', '从 Surge 同步', ()=>this.manualSync());
    if(Platform.isDesktop) {
      this.status=this.addStatusBarItem();
      this.status.addClass('surge-sync-status','mod-clickable');
      this.registerDomEvent(this.status,'click',()=>this.manualSync());
    }
    this.showLocked();
    this.app.workspace.onLayoutReady(()=>{
      if(this.unloaded) return;
      this.registerInterval(window.setInterval(()=>this.tick(),30000));
      if(!this.configured) return;
      this.retryUnlock=true;
      void this.tick(true);
    });
  }
  onunload() {
    this.unloaded=true;
    this.lock();
  }
  async save() { await this.saveData(this.state); }
  private get configured() { return Boolean(this.state.server && this.state.token); }
  // SecretStorage is local to this vault. Keep the passphrase out of data.json.
  private get secretId() { return `surge-sync-${this.state.actor}`; }
  hasPassphrase() {
    try { return Boolean(this.app.secretStorage?.getSecret(this.secretId)); }
    catch { return false; }
  }
  private showStatus(label:string, detail='点击从 Surge 同步') {
    this.status?.setText(`Surge · ${label}`);
    this.status?.setAttribute('aria-label',detail);
    this.ribbon.setAttribute('aria-label',`Surge · ${label}，${detail}`);
  }
  private showLocked() {
    if(this.configured) this.showStatus('待解锁','点击输入加密口令');
    else this.showStatus('未配置','请在 Surge Sync 设置中填写服务器地址和访问令牌');
  }
  private lock() {
    this.revision++;
    this.key=null;
    this.blobCache.clear();
    this.retryUnlock=false;
    this.lastError='';
    if(!this.unloaded) this.showLocked();
  }
  async setConnection(field:'server'|'token', value:string) {
    if(this.state[field]===value) return;
    this.state[field]=value;
    this.lock();
    await this.save();
  }
  forgetPassphrase() {
    try {
      this.app.secretStorage.setSecret(this.secretId,'');
      if(this.app.secretStorage.getSecret(this.secretId)) throw new Error();
    } catch { new Notice('Surge 无法清除口令，请检查 Obsidian 秘密存储'); return; }
    this.lock();
    new Notice('Surge 已清除保存的口令并锁定');
  }
  async setFolder(value:string) {
    const folder=normalizeOutputFolder(value);
    if(folder===this.state.folder) return;
    if(this.busy) throw new Error('同步中，请稍后再修改保存位置');
    this.state.managedFolders=[...new Set([...this.state.managedFolders,this.state.folder,folder])];
    this.state.folder=folder;
    await this.save();
    if(this.key) await this.sync(true);
    else new Notice('同步位置已保存，解锁后迁移已有笔记');
  }
  private canStart() {
    if(!this.configured) { new Notice('请先在 Surge Sync 设置中填写服务器地址和访问令牌'); return false; }
    if(this.busy) { new Notice('Surge 正在同步'); return false; }
    return !this.unloaded;
  }
  promptUnlock() {
    if(this.canStart()) new PassphraseModal(this.app, value=>this.unlock(value)).open();
  }
  private manualSync() {
    if(!this.key) return this.promptUnlock();
    if(this.canStart()) void this.sync(true);
  }
  async unlock(passphrase:string, remember=false) {
    if(!this.canStart()) return;
    if(!passphrase) { new Notice('请输入 Surge 加密口令'); return; }
    this.retryUnlock=false;
    await this.sync(true,passphrase,remember);
  }
  private async tick(startup=false) {
    if(this.unloaded || this.busy || !this.configured) return;
    if(this.key) return this.sync(false);
    if(!this.retryUnlock) return;
    let saved;
    try { saved=this.app.secretStorage?.getSecret(this.secretId); }
    catch {
      this.retryUnlock=false;
      new Notice('Surge 无法读取保存的口令，请手动解锁');
      return;
    }
    if(saved) return this.sync(false,saved);
    this.retryUnlock=false;
    if(startup) new Notice('Surge 待解锁。点击侧栏同步按钮，或在插件设置中保存口令以自动同步。',7000);
  }
  private async sync(manual:boolean, passphrase?:string, remember=false) {
    if(this.busy || this.unloaded) return;
    const revision=this.revision;
    const { server,token,cursor }=this.state;
    this.busy=true;
    this.showStatus(passphrase?'解锁中':'同步中');
    try {
      let key=this.key, salt=this.state.salt, rotated=false;
      if(passphrase) {
        const info=await fetchInfo(server);
        salt=info.salt;
        if(this.state.salt && salt!==this.state.salt) {
          this.retryUnlock=false;
          if(!Array.isArray(info.previousSalts) || !info.previousSalts.includes(this.state.salt)) throw new Error('服务器与本地同步记录不匹配');
          if(!manual) throw Object.assign(new Error('同步口令已变更，请在设置中保存新口令'),{code:'VAULT_CHANGED'});
          rotated=true;
        }
        key=await deriveKey(passphrase,salt);
      }
      if(!key || revision!==this.revision) return;
      this.showStatus('同步中');
      // Download first. Validate both cached and new ciphertext before writing.
      const result=await exchange(server,token,rotated?0:cursor,[],salt);
      const cached=rotated?[]:this.state.ops;
      if(rotated) {
        const received=new Set(result.ops.map((op:Op)=>op.id));
        if(!received.size || this.state.ops.some(op=>!received.has(op.id))) throw new Error('重置后的历史记录不完整，已停止同步');
      }
      const ids=new Set(cached.map(op=>op.id));
      const ops=[...cached, ...result.ops.filter((op:Op)=>!ids.has(op.id))];
      const material=await materialize(ops,key);
      if(revision!==this.revision) return;
      if(passphrase) this.blobCache.clear();
      await this.toVault(material.notes as Map<string,Note>,key,revision,salt);
      if(revision!==this.revision) return;
      const purged=new Set([...material.notes.values()].filter((note:Note)=>note.purged).map((note:Note)=>note.id));
      this.state.ops=ops.filter(op=>!purged.has(op.noteId)||op.field==='purged');
      this.state.cursor=result.cursor;
      this.state.clock=Math.max(this.state.clock,material.maxClock);
      this.state.salt=salt;
      await this.save();
      if(revision!==this.revision) return;
      this.key=key;
      this.retryUnlock=false;
      this.lastError='';
      this.showStatus('已同步');
      if(remember && passphrase) {
        try {
          this.app.secretStorage.setSecret(this.secretId,passphrase);
          if(this.app.secretStorage.getSecret(this.secretId)!==passphrase) throw new Error();
        } catch { new Notice('Surge 已同步，但口令保存失败。重启后请手动解锁。'); return; }
      }
      if(manual) new Notice(remember?'Surge 已保存口令并同步':'Surge 同步完成',2000);
    } catch(e:any) {
      if(revision!==this.revision) return;
      const decryptionFailed=e.name==='OperationError';
      const locked=decryptionFailed || e.code==='VAULT_CHANGED';
      if(locked) this.lock();
      const message=decryptionFailed?'解密失败，请检查加密口令':e.message;
      this.showStatus(locked?'待解锁':'同步失败',message);
      if(manual || this.lastError!==message) new Notice(`Surge 同步失败：${message}`,5000);
      this.lastError=message;
    } finally { this.busy=false; }
  }
  private async toVault(notes:Map<string,Note>, key:CryptoKey, revision:number, salt:string) {
    const roots=this.state.managedFolders;
    const assets=new Map<string,Asset>();
    const referenced=attachmentIds(notes.values());
    for(const id of referenced) {
      if(!this.blobCache.has(id)) {
        if(revision!==this.revision) return;
        const payload=await decryptValue(key,await downloadBlob(this.state.server,this.state.token,id,salt));
        if(revision!==this.revision) return;
        if(payload?.kind==='password') { this.blobCache.set(id,null); continue; }
        if(typeof payload?.data!=='string') throw new Error(`附件数据无效：${id}`);
        this.blobCache.set(id,{ bytes:urlToBytes(payload.data), extension:extensionFor(payload) });
      }
      const cached=this.blobCache.get(id);
      if(!cached) continue;
      assets.set(id,{ path:attachmentPath(this.state.folder,id,cached.extension), bytes:cached.bytes });
    }
    const allFiles=this.app.vault.getFiles();
    const files=await Promise.all(allFiles.filter(file=>file.extension==='md' && roots.some(root=>isInside(file.path,root)) && !roots.some(root=>isInside(file.path,`${root}/_attachments`) && isManagedAttachment(file.path))).map(async file=>{ const content=await this.app.vault.read(file); return { path:file.path, id:surgeId(content,file.path), content }; }));
    const assetFiles=await Promise.all(allFiles.filter(file=>roots.some(root=>isInside(file.path,`${root}/_attachments`)) && isManagedAttachment(file.path)).map(async file=>({ path:file.path, bytes:new Uint8Array(await this.app.vault.readBinary(file)) })));
    if(revision!==this.revision) return;
    const plan=planSync(notes.values(),files,this.state.folder,assets);
    const assetPlan=planAttachments(assets,assetFiles);
    for(const asset of [...assetPlan.creates,...assetPlan.writes]) {
      await this.ensureFolder(asset.path.slice(0,asset.path.lastIndexOf('/')));
      const file=this.app.vault.getAbstractFileByPath(asset.path);
      const bytes=asset.bytes.slice().buffer;
      if(file instanceof TFile) await this.app.vault.modifyBinary(file,bytes);
      else if(!file) await this.app.vault.createBinary(asset.path,bytes);
      else throw new Error(`附件路径已被目录占用：${asset.path}`);
    }
    for(const path of plan.removes) {
      const file=this.app.vault.getAbstractFileByPath(path);
      if(file instanceof TFile) await this.app.vault.delete(file);
    }
    const staged:{ file:TFile; to:string }[]=[];
    let temporaryNumber=0;
    for(const move of plan.moves) {
      const file=this.app.vault.getAbstractFileByPath(move.from);
      if(!(file instanceof TFile)) throw new Error(`同步文件已消失：${move.from}`);
      const parent=move.from.slice(0,move.from.lastIndexOf('/'));
      let temporary:string;
      do { temporary=`${parent}/Surge 临时同步 ${++temporaryNumber}.md`; } while(this.app.vault.getAbstractFileByPath(temporary));
      await this.app.fileManager.renameFile(file,temporary);
      staged.push({ file, to:move.to });
    }
    for(const move of staged) {
      await this.ensureFolder(move.to.slice(0,move.to.lastIndexOf('/')));
      await this.app.fileManager.renameFile(move.file,move.to);
    }
    for(const write of plan.writes) {
      const file=this.app.vault.getAbstractFileByPath(write.path);
      if(!(file instanceof TFile)) throw new Error(`同步文件已消失：${write.path}`);
      await this.app.vault.modify(file,write.content);
    }
    for(const create of plan.creates) {
      await this.ensureFolder(create.path.slice(0,create.path.lastIndexOf('/')));
      await this.app.vault.create(create.path,create.content);
    }
    for(const path of assetPlan.removes) {
      const file=this.app.vault.getAbstractFileByPath(path);
      if(file instanceof TFile) await this.app.vault.delete(file);
    }
    for(const id of this.blobCache.keys()) if(!referenced.has(id)) this.blobCache.delete(id);
  }
  async ensureFolder(path:string) { const parts=path.split('/'); for(let i=1;i<=parts.length;i++){ const sub=parts.slice(0,i).join('/'); if(!this.app.vault.getAbstractFileByPath(sub)) await this.app.vault.createFolder(sub); } }
}

class SurgeSettings extends PluginSettingTab {
  constructor(app:App, private plugin:SurgePlugin) { super(app,plugin); }
  display() { const el=this.containerEl; el.empty(); el.createEl('h2',{text:'Surge 单向同步'});
    new Setting(el).setName('服务器地址').setDesc('请使用 HTTPS 地址').addText(t=>t.setPlaceholder('https://notes.example.com').setValue(this.plugin.state.server).onChange(v=>this.plugin.setConnection('server',v.trim().replace(/\/$/,''))));
    new Setting(el).setName('访问令牌').setDesc('与 Docker 的 SURGE_TOKEN 相同，保存在本机插件数据中').addText(t=>{
      t.inputEl.type='password';
      t.setValue(this.plugin.state.token).onChange(v=>this.plugin.setConnection('token',v.trim()));
    });
    if(this.app.secretStorage) {
      const saved=this.plugin.hasPassphrase();
      let input:HTMLInputElement;
      const setting=new Setting(el).setName('加密口令')
        .setDesc('同步成功后保存到本机 Obsidian 秘密存储，启动时自动解锁并同步。')
        .addText(t=>{
          input=t.inputEl;
          input.type='password';
          input.autocomplete='off';
          t.setPlaceholder(saved?'已保存，输入新口令可替换':'与 Surge 同步口令相同');
        })
        .addButton(b=>b.setButtonText('保存并同步').setCta().onClick(async()=>{
          const value=input.value;
          input.value='';
          await this.plugin.unlock(value,true);
          this.display();
        }));
      if(saved) setting.addButton(b=>b.setButtonText('清除口令').onClick(()=>{
        this.plugin.forgetPassphrase();
        this.display();
      }));
    } else {
      el.createEl('p',{text:'当前 Obsidian 仅支持本次解锁。升级至 1.11.4 或更高版本可保存加密口令。'});
    }
    let folderValue=this.plugin.state.folder;
    new Setting(el).setName('笔记保存位置').setDesc('库内文件夹路径，例如：资料/Surge。保存后迁移已有同步笔记。').addText(t=>t.setValue(folderValue).onChange(v=>{ folderValue=v; })).addButton(b=>b.setButtonText('保存并迁移').onClick(async()=>{ try { await this.plugin.setFolder(folderValue); } catch(e:any) { new Notice(`Surge: ${e.message}`,5000); } }));
    new Setting(el).setName('仅本次解锁').setDesc('只同步普通笔记，不同步待办和思维导图；图片和文件放在所选目录的 _attachments/ 中。源端删除会移除对应笔记和无引用附件。').addButton(b=>b.setButtonText('输入加密口令').onClick(()=>this.plugin.promptUnlock()));
  }
}
