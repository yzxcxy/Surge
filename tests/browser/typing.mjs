import assert from 'node:assert/strict';
import { join } from 'node:path';
import { failWrite } from './editor.mjs';

const contents = page => page.locator('#note-body > *').allTextContents();
const select = (page, ...where) => page.evaluate(([first,start,last,end]) => {
  const blocks = document.querySelector('#note-body').children;
  getSelection().setBaseAndExtent(blocks[first].firstChild,start,blocks[last].firstChild,end);
},where);
const selection = page => page.evaluate(() => getSelection().toString().replace(/\n/g,''));
const active = page => page.evaluate(() => document.activeElement.id);
const closed = page => page.locator('#editor').waitFor({ state:'hidden' });
const start = async (page,title) => {
  await page.click('#new-note');
  await page.fill('#note-title',title);
  await page.keyboard.press('Enter');
};
const reopen = async (page,title) => {
  await page.click('#back');
  await closed(page);
  await page.reload();
  await page.locator('.note-card h3').filter({hasText:title}).click();
};
const format = async (page,name) => {
  if (await page.isHidden('#format-toolbar')) await page.click('#show-format');
  await page.click('[data-format=' + name + ']');
};
const shot = (page,file) => process.env.SURGE_SCREENSHOTS &&
  page.screenshot({path:join(process.env.SURGE_SCREENSHOTS,file + '.png'),animations:'disabled'});

async function titleAndSelection(page) {
  const keys = page.keyboard;
  await page.click('#new-note');
  await page.fill('#note-title','手稿');
  await keys.press('End');
  await keys.insertText('测试');
  await keys.press('Control+z');
  assert.equal(await active(page),'note-title');
  await keys.insertText('一');
  assert.equal(await page.inputValue('#note-title'),'手稿一');
  await page.dispatchEvent('#note-title','keydown',{key:'Enter',isComposing:true});
  assert.equal(await active(page),'note-title');
  await keys.press('Enter');
  assert.equal(await active(page),'note-body');
  for (const text of ['沿途风景','午餐地点','晚上住宿']) {
    if (text !== '沿途风景') await keys.press('Enter');
    await keys.insertText(text);
  }
  await select(page,2,0,0,1);
  const original = await selection(page);
  await format(page,'align-center');
  assert.equal(await page.locator('#note-body p[data-align=center]').count(),2);
  assert.equal(await selection(page),original);
  await page.click('#edit-undo');
  assert.equal(await selection(page),original);
  assert.equal(await page.evaluate(() => getSelection().anchorOffset),0);
  assert.equal(await page.locator('#note-body [data-align]').count(),0);
  await page.click('#edit-redo');
  assert.equal(await page.locator('#note-body p[data-align=center]').count(),2);
  await format(page,'align-left');
  await select(page,0,0,2,4);
  await format(page,'unordered');
  assert.equal(await page.locator('#note-body li').count(),3);
  assert.equal(await selection(page),'沿途风景午餐地点晚上住宿');
  assert.equal(await page.getAttribute('[data-format=unordered]','aria-pressed'),'true');
  await format(page,'unordered');
  assert.deepEqual(await contents(page),['沿途风景','午餐地点','晚上住宿']);
  await format(page,'h2');
  assert.equal(await page.locator('#note-body h2').count(),3);
  await format(page,'h2');
  assert.equal(await page.locator('#note-body p').count(),3);
  await keys.press('Control+s');
  await page.locator('#toast',{hasText:'已保存在本机'}).waitFor();
  await keys.press('Escape');
  assert.ok(await page.isVisible('#editor-toolbar'));
  await keys.press('Escape');
  await closed(page);
}

async function formatting(page) {
  const keys = page.keyboard;
  await start(page,'排版记录');
  await keys.insertText('启程');
  await keys.press('Shift+Enter');
  await keys.insertText('归来');
  await keys.press('ControlOrMeta+a');
  await format(page,'bold');
  await format(page,'italic');
  await format(page,'align-right');
  await shot(page,'text-format');
  await reopen(page,'排版记录');
  assert.equal(await page.locator('#note-body p[data-align=right] br').count(),1);
  assert.deepEqual(await page.locator('#note-body strong').allTextContents(),['启程','归来']);
  assert.deepEqual(await page.locator('#note-body em').allTextContents(),['启程','归来']);
  await page.click('#back');
  await closed(page);

  await start(page,'行内快捷格式');
  await keys.insertText('远处灯火');
  await select(page,0,1,0,3);
  await format(page,'bold');
  await keys.press('ControlOrMeta+a');
  await format(page,'italic');
  await reopen(page,'行内快捷格式');
  assert.equal(await page.textContent('#note-body em strong'),'处灯');
  await page.click('#back');
  await closed(page);
  await start(page,'连续快捷格式');
  await keys.insertText('**清晨**');
  await keys.insertText(' 和 ');
  await keys.type('*night*');
  await reopen(page,'连续快捷格式');
  assert.equal(await page.textContent('#note-body p:last-child strong'),'清晨');
  assert.equal(await page.textContent('#note-body p:last-child em'),'night');
  await page.click('#back');
  await closed(page);

  await start(page,'空行');
  await keys.insertText('一');
  for (let i = 0; i < 3; i++) await keys.press('Enter');
  await keys.insertText('四');
  await reopen(page,'空行');
  assert.deepEqual(await contents(page),['一','','','四']);
  await page.click('#back');
  await closed(page);
}
async function safeShortcuts(page) {
  await start(page,'保存保护');
  await page.keyboard.insertText('保存后继续输入');
  await page.keyboard.press('Control+s');
  await page.locator('#toast',{hasText:'已保存在本机'}).waitFor();
  await failWrite(page,'ops');
  await page.keyboard.insertText('未落盘');
  await page.locator('#retry-save').waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await page.isVisible('#editor'));
  await page.click('#retry-save');
  await page.locator('#retry-save').waitFor({state:'hidden'});
  await reopen(page,'保存保护');
  assert.equal(await page.textContent('#note-body'),'保存后继续输入未落盘');
}
async function markdown(page) {
  const rows = await page.evaluate(async () => {
    const {renderMarkdown,serializeMarkdown} = await import('/rich-editor.mjs');
    const samples = [
      '~~~js\nconst a = 1\n\n\n\nconst b = 2\n~~~',
      '<p align="center">旧笔记\n第二行</p>',
      '## 标题<br>继续',
      '**加粗\n保留**',
      '> <p align="right">文摘<br>下一行</p>',
      '~~*斜体* <u>组合</u>~~',
      '<img src="external" onerror="alert(1)">\n\n[文字](javascript:bad)',
      '未结束的 ** 和 *',
      '***倾斜加粗***'
    ];
    return samples.map(text => {
      const root = document.createElement('div');
      renderMarkdown(text,root);
      const saved = serializeMarkdown(root);
      renderMarkdown(saved,root);
      return {original:text,saved,again:serializeMarkdown(root),html:root.innerHTML};
    });
  });
  for (const row of rows) assert.equal(row.again,row.saved,row.original);
  assert.equal(rows[0].saved,rows[0].original);
  assert.match(rows[1].html,/<p data-align="center">旧笔记<br>第二行<\/p>/);
  assert.match(rows[2].html,/<h2>标题<br>继续<\/h2>/);
  assert.match(rows[3].html,/<strong>加粗<\/strong><br><strong>保留<\/strong>/);
  assert.match(rows[4].html,/<blockquote><p data-align="right">文摘<br>下一行<\/p>/);
  assert.match(rows[5].html,/<s><em>斜体<\/em> <u>组合<\/u><\/s>/);
  assert.doesNotMatch(rows[6].html,/<img|<a /);
  assert.equal(rows[7].saved,rows[7].original);
  assert.match(rows[8].html,/<em><strong>倾斜加粗<\/strong><\/em>/);
}
async function structuredText(page) {
  const keys = page.keyboard;
  const end = async () => { await page.click('#back'); await closed(page); };
  await start(page,'清单快捷输入');
  await page.click('[data-insert=task]');
  await keys.insertText('出发\n- [x] 到站\n确认路线');
  await keys.press('ControlOrMeta+a');
  await format(page,'bold');
  await reopen(page,'清单快捷输入');
  assert.deepEqual(await page.locator('#note-body li strong').allTextContents(),['出发','到站','确认路线']);
  assert.deepEqual(await page.locator('#note-body li input').evaluateAll(elements => elements.map(e => e.checked)),[false,true,false]);
  await page.evaluate(() => {
    const body = document.querySelector('#note-body');
    body.focus();
    getSelection().collapse(body.querySelector('li'),0);
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain','准备\n整理');
    body.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData}));
  });
  assert.deepEqual(await page.locator('#note-body li').evaluateAll(rows =>
    rows.map(row => [row.querySelectorAll('input').length,row.textContent.trim()])),
    [[1,'准备'],[1,'整理出发'],[1,'到站'],[1,'确认路线']]);
  await end();
  await start(page,'删除待办行');
  await keys.insertText('上文');
  await keys.press('Enter');
  await keys.press('Enter');
  await page.click('[data-insert=task]');
  await keys.insertText('甲\n乙');
  for (const remaining of ['乙','']) {
    await page.locator('#note-body li').first().evaluate(item => {
      const text = item.lastChild;
      getSelection().collapse(text,text.length);
    });
    await keys.press('Backspace');
    await keys.press('Backspace');
    assert.deepEqual(await contents(page).then(rows => rows.map(text => text.trim())),
      remaining ? ['上文','',remaining] : ['上文',''], 'Keep the intentional blank line only');
  }
  await end();
  await start(page,'连续软换行');
  await keys.type('- ');
  await keys.insertText('首行');
  await keys.press('Shift+Enter');
  await keys.press('Shift+Enter');
  await keys.insertText('末行');
  await keys.press('Enter');
  await keys.insertText('第二项');
  await reopen(page,'连续软换行');
  assert.equal(await page.locator('#note-body ul').count(),1);
  assert.equal(await page.locator('#note-body li:first-child br').count(),2);
  await end();
  await start(page,'引用分段');
  await keys.type('> ');
  await keys.insertText('甲\n乙\n丙');
  await page.evaluate(() => {
    const p = document.querySelectorAll('#note-body blockquote p');
    getSelection().setBaseAndExtent(p[1].firstChild,0,p[2].firstChild,0);
  });
  await format(page,'align-right');
  assert.equal(await page.locator('#note-body [data-align=right]').count(),1);
  await format(page,'h2');
  await reopen(page,'引用分段');
  assert.deepEqual(await page.locator('#note-body blockquote').allTextContents(),['甲','丙']);
  assert.equal(await page.textContent('#note-body h2'),'乙');
  await end();
  await start(page,'标记边界');
  await keys.type('***weekend*** later');
  await keys.press('Enter');
  await keys.insertText('链接*');
  await keys.insertText('[行程单](https://example.org)');
  await keys.insertText('末尾*');
  assert.ok(await page.isVisible('#note-body a'));
  await keys.press('Enter');
  await page.click('#show-format');
  await page.click('[data-insert=table]');
  await keys.insertText('甲*');
  await page.locator('#note-body td').last().click();
  await keys.insertText('乙*');
  await reopen(page,'标记边界');
  assert.equal(await page.textContent('#note-body em strong'),'weekend');
  assert.equal(await page.textContent('#note-body a'),'行程单');
  assert.deepEqual(await page.locator('#note-body td').allTextContents(),['甲*','乙*']);
  await end();

  // Browser rich paste may mix block elements. Code line breaks are BRs
  // while editing and actual newlines when first loaded.
  const rich = await page.evaluate(async () => {
    const {serializeMarkdown,renderMarkdown} = await import('/rich-editor.mjs');
    const root = document.createElement('div');
    root.innerHTML = '<blockquote><p>首段</p><div>二段</div><div>三段</div></blockquote>' +
      '<div><p>段落一</p><p>段落二</p></div><pre><code>x=<br>换行</code></pre>';
    renderMarkdown(serializeMarkdown(root),root);
    return [[...root.querySelectorAll('blockquote p')].map(p => p.textContent),
      [...root.querySelectorAll(':scope > p')].map(p => p.textContent),root.querySelector('code').textContent];
  });
  assert.deepEqual(rich,[['首段','二段','三段'],['段落一','段落二'],'x=\n换行']);
}

export async function testTyping(page) {
  await markdown(page);
  await titleAndSelection(page);
  await formatting(page);
  await structuredText(page);
  await safeShortcuts(page);
}

export async function testMobileTyping(page) {
  await page.setViewportSize({width:320,height:820});
  await page.tap('#fab');
  await page.fill('#note-title','周末随记');
  await page.keyboard.press('Enter');
  for (let i = 0; i < 14; i++) {
    if (i) await page.keyboard.press('Enter');
    await page.keyboard.insertText('沿着湖边漫步 ' + (i + 1));
  }
  await page.evaluate(() => window.surgeSetVisibleHeight(365));
  await page.waitForFunction(() => {
    const caret = getSelection().getRangeAt(0).getBoundingClientRect();
    const toolbar = document.getElementById('editor-toolbar').getBoundingClientRect();
    return toolbar.top < 365 && caret.height && caret.bottom < toolbar.top &&
      caret.top >= document.getElementById('note-body').getBoundingClientRect().top;
  });
  await page.tap('#show-format');
  const close = page.locator('#hide-format');
  const box = await close.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 320);
  await shot(page,'format-phone');
  await close.tap();
  await page.keyboard.insertText('，再走一段');
  await page.evaluate(() => window.surgeSetVisibleHeight(820));
  await reopen(page,'周末随记');
  assert.equal(await page.textContent('#note-body p:last-child'),'沿着湖边漫步 14，再走一段');
}
