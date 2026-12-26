import { recordIdPattern } from './core.mjs';
import { locale, t } from './preferences.mjs';

const $ = id => document.getElementById(id);
const tr = (zh, en) => locale() === 'en' ? en : zh;
const routes = new Set(['capture', 'today', 'inbox']);

// Fragments accept only known shortcuts or an opaque local record ID.
// Shared text arrives through the Android bridge and stays in a preview.
export function initEntries(ui) {
  const preview = $('share-dialog'), text = $('share-text'), message = $('share-error');
  const cancel = $('share-cancel'), save = $('share-save'), plan = $('share-plan');
  const pending = [];
  let original = '', busy = false;
  function update() {
    const length = text.value.length;
    const tooLong = length > 24000;
    message.textContent = tooLong ? tr('请缩短文本后再保存。', 'Shorten this text before saving.') : '';
    save.disabled = plan.disabled = busy || tooLong || !text.value.trim();
    text.readOnly = cancel.disabled = busy;
  }
  function showShared(value) {
    original = text.value = value;
    $('share-heading').textContent = value ? tr('从其他应用分享', 'Shared text') : tr('快速记录', 'Quick capture');
    update();
    preview.showModal();
    if (!value) text.focus();
  }
  function close() {
    if (busy) return;
    if (text.value !== original && !confirm(t('要放弃未保存的随笔修改吗？'))) return;
    preview.close();
  }
  cancel.onclick = close;
  preview.oncancel = event => { event.preventDefault(); close(); };
  preview.onclose = () => { if (!preview.open) text.value = original = ''; };
  text.oninput = update;
  async function submit(schedule) {
    const body = text.value.trim();
    if (!body || busy || text.value.length > 24000) return;
    busy = true;
    update();
    try {
      const note = await ui.saveShared(body);
      preview.close();
      if (schedule) ui.plan(note);
      else ui.saved(note);
    } catch (error) { message.textContent = ui.failure(error); }
    finally {
      busy = false;
      text.readOnly = cancel.disabled = false;
      save.disabled = plan.disabled = false;
    }
  }
  save.onclick = () => submit(false);
  plan.onclick = () => submit(true);
  text.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      save.click();
    }
  };

  // Opening a shortcut or tapping a notification must not close an existing
  // editor, permission prompt, or unsaved task. A deferred navigation may
  // wait for the editor, but shouldn't block a share that can open over it.
  function drain() {
    while (pending.length && !document.querySelector('dialog[open]')) {
      const editing = !$('editor').hidden || !$('settings-panel').hidden || !$('category-panel').hidden;
      const index = editing ? pending.findIndex(item => ['share', 'capture', 'tooLong'].includes(item.action)) : 0;
      if (index < 0) return;
      const [event] = pending.splice(index, 1);
      if (event.action === 'share') showShared(event.text);
      else if (event.action === 'capture' && (editing || !$('batch-bar').hidden)) showShared('');
      else if (event.action === 'tooLong') ui.tooLong();
      else if (event.action === 'notification') ui.notification(event.id);
      else if (event.action === 'record') ui.openRecord(event.id);
      else ui.navigate(event.action);
    }
  }
  function receive(event) {
    if (event?.action === 'share') {
      if (typeof event.text !== 'string' || !event.text.trim()) return;
      if (event.text.length > 24000) event = { action: 'tooLong' };
    } else if (!routes.has(event?.action) && !['notification','tooLong'].includes(event?.action)) return;
    pending.push(event);
    drain();
  }
  const observer = new MutationObserver(drain);
  for (const id of ['editor', 'settings-panel', 'category-panel']) {
    observer.observe($(id), {attributes:true, attributeFilter:['hidden']});
  }
  document.addEventListener('close', () => setTimeout(drain, 0), true);
  function route() {
    const action = location.hash.slice(1);
    const id = action.startsWith('record/') ? action.slice(7) : '';
    if (!routes.has(action) && !recordIdPattern.test(id)) return;
    history.replaceState(history.state, '', location.pathname + location.search);
    if (id) {
      pending.push({action:'record', id});
      drain();
    } else receive({ action });
  }
  window.addEventListener('hashchange', route);
  route();
  if (!window.Capacitor?.isNativePlatform?.()) return;
  const plugins = window.Capacitor.Plugins;
  plugins?.SurgeCapture?.addListener?.('entry', receive);
  plugins?.LocalNotifications?.addListener?.('localNotificationActionPerformed', event => {
    const id = event?.notification?.extra?.surgeTodoId;
    if (typeof id === 'string') receive({ action: 'notification', id });
  });
}
