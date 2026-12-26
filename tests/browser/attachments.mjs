import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { failWrite } from './editor.mjs';
import { read } from './integrity.mjs';

const png = await readFile(new URL('../../web/icon-192.png', import.meta.url));
const photo = (name,buffer = png) => ({ name, mimeType:'image/png', buffer });
const finish = async page => {
  await page.click('#back');
  await page.locator('#editor').waitFor({state:'hidden'});
};
const start = async (page, title = '') => {
  await page.click(await page.isVisible('#new-note') ? '#new-note' : '#fab');
  if (title) await page.fill('#note-title',title);
  await page.click('#note-body');
};
const reopen = async (page,title) => {
  await finish(page);
  await page.reload();
  await page.locator('.note-card').filter({hasText:title}).click();
};
const waitForPhotos = (page,count) => page.waitForFunction(n => {
  const imgs = [...document.querySelectorAll('#note-body img')];
  return imgs.length === n && imgs.every(img => img.naturalWidth > 0) && document.getElementById('attachment-progress').hidden;
},count);
const contents = page => page.locator('#note-body > *').evaluateAll(nodes =>
  nodes.map(n => n.dataset.marker?.split(']')[0].slice(2) ?? n.textContent));
const shot = (page,file) => process.env.SURGE_SCREENSHOTS &&
  page.screenshot({path:join(process.env.SURGE_SCREENSHOTS,file + '.png'),animations:'disabled'});

async function choose(page, files, camera = false) {
  await page.click('[data-insert=image]');
  const chooser = page.waitForEvent('filechooser');
  await page.click(camera ? '#image-from-camera' : '#image-from-album');
  const picker = await chooser;
  assert.equal(picker.isMultiple(),!camera);
  await picker.setFiles(files);
}
async function batch(page) {
  const keys = page.keyboard;
  await start(page,'多图顺序');
  await keys.insertText('左边右边');
  await keys.press('Enter');
  await keys.insertText('保留下一段');
  await page.evaluate(() => getSelection().collapse(document.querySelector('#note-body p').firstChild,2));
  await choose(page,[photo('傍晚.png'),photo('夜景.png')]);
  await waitForPhotos(page,2);
  assert.deepEqual(await contents(page),['左边','傍晚.png','夜景.png','右边','保留下一段']);
  await keys.press('Control+z');
  assert.deepEqual(await contents(page),['左边右边','保留下一段']);
  await keys.press('Control+Shift+z');
  await waitForPhotos(page,2);
  await keys.insertText('接着写');
  await reopen(page,'多图顺序');
  await waitForPhotos(page,2);
  assert.deepEqual(await contents(page),['左边','傍晚.png','夜景.png','接着写右边','保留下一段']);
  const before = await read(page);
  const inline = await page.locator('#note-body img').first().boundingBox();
  await page.locator('#note-body img').first().click();
  await page.click('[data-attachment-action=preview]');
  assert.equal(await page.textContent('#image-name'),'傍晚.png');
  assert.ok((await page.locator('#image-full').boundingBox()).width > inline.width);
  await page.keyboard.press('ArrowRight');
  assert.equal(await page.textContent('#image-name'),'夜景.png');
  assert.ok(await page.isDisabled('#image-next'));
  await page.keyboard.press('ArrowLeft');
  await page.click('#image-zoom');
  assert.equal(await page.getAttribute('#image-zoom','aria-pressed'),'true');
  await page.keyboard.press('Escape');
  await page.locator('#image-viewer').waitFor({state:'hidden'});
  assert.ok(await page.isVisible('#editor'));
  assert.deepEqual(await read(page),before,'Viewing a photo changed the note');
  await finish(page);
  assert.equal(await page.locator('#note-body img').count(),0,'Closed editor retained decrypted photos');
}
async function slowClipboard(page) {
  await start(page,'最初那篇');
  await page.keyboard.insertText('开头');
  await page.keyboard.press('ArrowLeft');
  await page.evaluate(async () => {
    const bytes = await (await fetch('/icon-192.png')).arrayBuffer();
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      await new Promise(resolve => setTimeout(resolve,80));
      return read.call(this);
    };
    const data = new DataTransfer();
    for (let i = 1; i <= 4; i++) data.items.add(new File([bytes], i + '.png', {type:'image/png'}));
    document.querySelector('#note-body').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
  });
  // Leave with four reads still outstanding. Neither the images nor the
  // completion callback may follow the user into a second note.
  await finish(page);
  await start(page,'接下来那篇');
  assert.deepEqual(await contents(page),['']);
  await reopen(page,'最初那篇');
  await waitForPhotos(page,4);
  assert.deepEqual(await contents(page),['开','1.png','2.png','3.png','4.png','头']);
  const {records} = await read(page);
  assert.equal(records.find(record => record.title === '接下来那篇').body,'');
  await finish(page);
}
async function delayedTyping(page) {
  const keys = page.keyboard;
  async function pauseFiles(names) {
    await page.evaluate(async names => {
      const data = await (await fetch('/icon-192.png')).arrayBuffer();
      const read = File.prototype.arrayBuffer;
      const barrier = new Promise(resolve => { window.finishReading = resolve; });
      File.prototype.arrayBuffer = async function () {
        File.prototype.arrayBuffer = read;
        await barrier;
        return read.call(this);
      };
      for (const name of names) {
        const clipboardData = new DataTransfer();
        clipboardData.items.add(new File([data], name, {type:'image/png'}));
        document.querySelector('#note-body').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData}));
      }
    },names);
  }
  await start(page,'两次粘贴');
  await keys.insertText('前后');
  await keys.press('ArrowLeft');
  await pauseFiles(['第一张.png','第二张.png']);
  await keys.insertText('先');
  await page.evaluate(() => window.finishReading());
  await waitForPhotos(page,2);
  await keys.insertText('再');
  await reopen(page,'两次粘贴');
  await waitForPhotos(page,2);
  assert.deepEqual(await contents(page),['前','第一张.png','第二张.png','先再后']);
  assert.equal(await page.locator('[data-editor-bookmark]').count(),0);
  await finish(page);
  await start(page,'等待读取');
  await keys.insertText('不要覆盖');
  await pauseFiles(['延迟.png']);
  await keys.press('Control+z');
  assert.deepEqual(await contents(page),['不要覆盖']);
  await keys.press('Control+Shift+z');
  // Redo cannot depend on an unresponsive earlier file provider returning.
  await waitForPhotos(page,1);
  await page.evaluate(() => window.finishReading());
  await reopen(page,'等待读取');
  await waitForPhotos(page,1);
  assert.deepEqual((await contents(page)).slice(0,2),['不要覆盖','延迟.png']);
  await finish(page);
  await start(page);
  await pauseFiles(['取消.png']);
  assert.ok(await page.isHidden('#create-mindmap-inline'));
  await keys.press('Control+z');
  await page.locator('#create-mindmap-inline').waitFor();
  await finish(page);
  await page.evaluate(() => window.finishReading());
  assert.ok(!(await read(page)).records.some(note => note.body.includes('取消.png')));
}

async function transfer(page) {
  await start(page,'图文拖放');
  const outside = [];
  await page.route('https://example.invalid/**',route => { outside.push(route.request().url()); return route.abort(); });
  await page.evaluate(src => {
    const data = new DataTransfer();
    data.setData('text/html','<p>准备出发</p><img src="' + src + '"><p>到家</p><img src="https://example.invalid/private.png">');
    const body = document.querySelector('#note-body');
    const box = body.firstChild.getBoundingClientRect();
    body.dispatchEvent(new DragEvent('drop',{dataTransfer:data,clientX:box.left+4,clientY:box.top+3,bubbles:true,cancelable:true}));
  }, 'data:image/png;base64,' + png.toString('base64'));
  await waitForPhotos(page,1);
  assert.deepEqual((await contents(page)).slice(0,3),['准备出发','图片 1.png','到家']);
  await page.locator('#toast',{hasText:'网络图片'}).waitFor();
  assert.deepEqual(outside,[],'Remote images must not be fetched');
  await reopen(page,'图文拖放');
  await waitForPhotos(page,1);
  assert.deepEqual((await contents(page)).slice(0,3),['准备出发','图片 1.png','到家']);
  await finish(page);
}
async function failures(page) {
  await start(page,'失败保护');
  await page.keyboard.insertText('保留这段文字');
  await choose(page,photo('损坏.png',Buffer.from('not an image')));
  await page.locator('#toast',{hasText:'图片无法读取'}).waitFor();
  assert.deepEqual(await contents(page),['保留这段文字']);
  await failWrite(page,'blobs',2);
  await choose(page,[photo('第一张.png'),photo('第二张.png')]);
  await page.locator('#toast',{hasText:'保存失败'}).waitFor();
  assert.deepEqual(await contents(page),['保留这段文字']);
  // Emulate a picker whose URI is not readable immediately after return.
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    window.attempts = 0;
    File.prototype.arrayBuffer = async function () {
      if (++window.attempts === 1) return new ArrayBuffer(0);
      if (window.attempts === 2) throw new DOMException('Not ready','NotReadableError');
      File.prototype.arrayBuffer = read;
      return read.call(this);
    };
  });
  await choose(page,photo('相机.png'),true);
  await waitForPhotos(page,1);
  assert.equal(await page.evaluate(() => window.attempts),3);
  await failWrite(page,'ops');
  await choose(page,photo('大图.png',Buffer.concat([png,Buffer.alloc(5*1024*1024)])));
  await page.locator('#retry-save').waitFor();
  await page.click('#back');
  assert.ok(await page.isVisible('#editor'));
  await page.click('#retry-save');
  await page.locator('#retry-save').waitFor({state:'hidden'});
  await reopen(page,'失败保护');
  await waitForPhotos(page,2);
  assert.deepEqual((await contents(page)).slice(0,3),['保留这段文字','相机.png','大图.webp']);
  await finish(page);
}
export async function testAttachments(page) {
  await batch(page);
  await slowClipboard(page);
  await delayedTyping(page);
  await transfer(page);
  await failures(page);
  await start(page,'星号隔着图片');
  await page.keyboard.insertText('照片*');
  await page.keyboard.press('Enter');
  await choose(page,photo('保留.png'));
  await waitForPhotos(page,1);
  await page.keyboard.type('## ');
  await page.keyboard.insertText('标题*');
  await reopen(page,'星号隔着图片');
  await waitForPhotos(page,1);
  assert.deepEqual(await contents(page),['照片*','保留.png','标题*']);
  await finish(page);
}

export async function testMobilePhoto(page) {
  await page.setViewportSize({width:320,height:820});
  await start(page);
  await choose(page,photo('风景.png'));
  await waitForPhotos(page,1);
  assert.ok(await page.isHidden('#create-mindmap-inline'));
  // Tapping a photo from the keyboard shrinks the scroll range as the IME
  // closes. This automatic scroll must not dismiss the photo's menu.
  await page.evaluate(() => {
    window.surgeSetVisibleHeight(365);
    const body = document.querySelector('#note-body');
    body.scrollTop = body.scrollHeight;
  });
  await page.waitForFunction(() => document.querySelector('#note-body').scrollTop > 0);
  await page.tap('#note-body img');
  await page.locator('#attachment-actions').waitFor();
  await page.evaluate(() => window.surgeSetVisibleHeight(820));
  await page.waitForFunction(() => document.querySelector('#note-body').scrollTop === 0);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.ok(await page.isVisible('#attachment-actions'),'Keyboard dismissal closed the image menu');
  await page.dispatchEvent('#note-body','touchmove');
  assert.ok(await page.isHidden('#attachment-actions'));
  const src = await page.getAttribute('#note-body img','src');
  const revision = await page.getAttribute('#note-body figure','data-blob-id');
  await page.tap('#note-body img');
  await page.tap('[data-attachment-action=caption]');
  const caption = page.locator('.attachment-caption-input');
  await caption.fill('海边的日落');
  await caption.dispatchEvent('keydown',{key:'Enter', isComposing:true});
  assert.ok(await caption.isVisible());
  await page.evaluate(() => window.surgeSetVisibleHeight(365));
  await page.waitForFunction(() => {
    const box = document.querySelector('.attachment-caption-input')?.getBoundingClientRect();
    return box && box.top >= document.getElementById('note-body').getBoundingClientRect().top &&
      box.bottom < document.getElementById('editor-toolbar').getBoundingClientRect().top && box.bottom < 365;
  });
  await shot(page,'caption-keyboard');
  await caption.press('Enter');
  await page.evaluate(() => window.surgeSetVisibleHeight(820));
  await page.locator('#note-body figcaption',{hasText:'海边的日落'}).waitFor();
  assert.notEqual(await page.getAttribute('#note-body figure','data-blob-id'),revision);
  assert.equal(await page.getAttribute('#note-body img','alt'),'海边的日落');
  assert.equal(await page.getAttribute('#note-body img','src'),src);
  for (const scale of [.75,.5]) {
    await page.tap('#note-body img');
    await page.tap('[data-attachment-action=resize]');
    await page.waitForFunction(expected =>
      Number(document.querySelector('#note-body figure').style.getPropertyValue('--image-scale')) === expected,scale);
    assert.equal(await page.getAttribute('#note-body img','src'),src);
  }
  await finish(page);
  await page.reload();
  const card = page.locator('.note-card');
  await card.locator('.card-photo canvas').waitFor();
  const before = await read(page);
  assert.equal(await card.locator('h3').textContent(),'海边的日落');
  assert.equal(await card.locator('p').textContent(),'1 张图片');
  await shot(page,'photo-card');
  await page.tap('#layout-toggle');
  await card.locator('.card-photo canvas').waitFor();
  assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
  await shot(page,'photo-grid');
  assert.deepEqual(await read(page),before);
  await page.click('.note-card');
  assert.equal(await page.inputValue('#note-title'),'');
  await waitForPhotos(page,1);
  assert.equal(await page.textContent('#note-body figcaption'),'海边的日落');
  assert.equal(await page.locator('#note-body figure').evaluate(el => el.style.getPropertyValue('--image-scale')),'0.5');
  await shot(page,'image-note');
  await page.tap('#note-body img');
  const box = await page.locator('#attachment-actions').boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 320);
  await page.tap('[data-attachment-action=preview]');
  await page.waitForFunction(() => document.querySelector('#image-full').naturalWidth > 0);
  assert.equal(await page.textContent('#image-name'),'海边的日落');
  const width = async () => (await page.locator('#image-full').boundingBox()).width;
  const small = await width();
  assert.ok(small >= 300);
  await page.tap('#image-full');
  assert.ok(await width() > small);
  await page.evaluate(() => window.surgeHandleBack());
  await page.locator('#image-viewer').waitFor({state:'hidden'});
  assert.ok(await page.isVisible('#editor'));
}
