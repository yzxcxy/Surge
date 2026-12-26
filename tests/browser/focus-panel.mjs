import assert from 'node:assert/strict';
import { assertContrast } from './appearance.mjs';

async function operations(page) {
  return page.evaluate(async () => {
    const { openDb, allOps } = await import('/db.mjs');
    const db = await openDb();
    try { return (await allOps(db)).length; }
    finally { db.close(); }
  });
}

export async function testFocusPanel(page) {
  await page.click('#new-note');
  await page.fill('#note-title', '读书会');
  await page.fill('#note-body', '确认书单');
  await page.click('#note-to-task');
  // A title matching a translatable UI label must stay intact in English.
  await page.fill('.todo-edit-row input[type=text]', '今天');
  await page.click('#todo-done');
  const linked = page.locator('#note-links .related-task');
  await linked.waitFor();
  const before = await operations(page);
  const panel = page.locator('#focus-dialog');
  const mini = page.locator('#focus-mini');
  const selection = () => page.evaluate(() => {
    const sel = document.getSelection();
    return [document.activeElement.id, sel.anchorOffset, sel.focusOffset, sel.toString()];
  });
  const start = await page.evaluate(() => Date.now());
  // Simulate a suspended page. Only the wall clock moves between wakeups.
  const wake = seconds => page.evaluate(time => {
    Date.now = () => time;
    document.dispatchEvent(new Event('visibilitychange'));
  }, start + seconds * 1000);
  await page.setViewportSize({ width:390, height:844 });
  const selectWord = () => page.locator('#note-body').evaluate(body => {
    body.focus();
    const text = body.querySelector('p').firstChild;
    document.getSelection().setBaseAndExtent(text, 3, text, 2);
  });
  const writing = ['note-body', 3, 2, '书'];
  await selectWord();
  await wake(0);
  await linked.click();
  await page.click('#start-focus');
  assert.equal(await panel.isVisible(), false);
  assert.deepEqual(await selection(), writing);
  assert.equal(await mini.textContent(), '25:00');
  await wake(177);
  await mini.click();
  assert.equal(await page.textContent('#focus-dialog-time'), '22:03');
  await page.click('#focus-dialog-toggle');
  await wake(1800);
  assert.equal(await page.textContent('#focus-dialog-time'), '22:03');
  assert.equal(await page.textContent('#focus-status'), '已暂停');
  await page.click('#focus-dialog-close');
  assert.deepEqual(await selection(), writing);
  await linked.click();
  assert.equal(await page.textContent('#focus-label'), '查看计时');
  await page.click('#start-focus');
  await panel.waitFor();
  assert.equal(await page.textContent('#focus-dialog-toggle'), '继续');
  await page.click('#focus-dialog-toggle');
  assert.equal(await page.evaluate(() => window.surgeHandleBack()), true);
  await panel.waitFor({ state:'hidden' });
  assert.deepEqual(await selection(), writing);
  await wake(1860);
  assert.equal(await mini.textContent(), '21:03');

  await page.setViewportSize({ width:320, height:568 });
  await page.emulateMedia({ colorScheme:'dark' });
  await page.waitForSelector('html[data-theme=dark]');
  await page.locator('#note-title').evaluate(input => {
    input.focus();
    input.setSelectionRange(1, 2, 'backward');
  });
  await mini.click();
  await wake(3300);
  assert.equal(await page.textContent('#focus-dialog-time'), '00:00');
  assert.equal(await page.textContent('#focus-dialog-toggle'), '再来一轮');
  await assertContrast(page.locator('#focus-dialog-toggle'));
  assert.ok(await panel.evaluate(node => node.scrollWidth === node.clientWidth));
  await page.click('#focus-dialog-toggle');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state:'hidden' });
  assert.equal(await mini.textContent(), '25:00');
  assert.deepEqual(await page.evaluate(() => {
    const input = document.activeElement;
    return [input.id, input.selectionStart, input.selectionEnd, input.selectionDirection];
  }), ['note-title', 1, 2, 'backward']);

  await page.click('#back');
  await page.waitForSelector('#editor', { state:'hidden' });
  await page.setViewportSize({ width:1280, height:860 });
  await page.click('#settings');
  await page.click('#language-select');
  await page.locator('#preference-options button').last().click();
  await page.click('#settings-back');
  await page.click('.note-card');
  await mini.press('Space');
  await panel.waitFor();
  assert.equal(await page.textContent('#focus-dialog-title'), '今天');
  assert.equal(await page.textContent('#focus-dialog-toggle'), 'Pause');
  await page.keyboard.press('Escape');
  await panel.waitFor({ state:'hidden' });
  assert.ok(await mini.evaluate(node => node === document.activeElement));
  await selectWord();
  await mini.click();
  await panel.getByRole('button', { name:'Stop timer', exact:true }).click();
  await panel.waitFor({ state:'hidden' });
  assert.equal(await mini.isVisible(), false);
  assert.equal(await page.evaluate(() => sessionStorage.getItem('surge-focus-v1')), null);
  assert.equal(await operations(page), before, 'Timer controls must not modify notes or tasks');
  assert.deepEqual(await selection(), writing);
  await page.keyboard.insertText('名');
  assert.equal(await page.textContent('#note-body'), '确认名单');
}
