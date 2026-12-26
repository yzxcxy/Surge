import { noteKind, todoDone } from './planner.mjs';
import { locale } from './preferences.mjs';
import { button, el, icon } from './ui.mjs';

const duration = 25 * 60 * 1000;
const storageKey = 'surge-focus-v1';
const label = (zh, en) => locale() === 'en' ? en : zh;
export function remaining(session, now = Date.now()) {
  return Math.max(0, Math.min(duration, session.end ? session.end - now : session.left));
}
export function toggleFocus(session, now = Date.now()) {
  const left = remaining(session, now);
  if (!left) return { id: session.id, end: now + duration };
  return session.end ? { id: session.id, left } : { id: session.id, end: now + left };
}
export function timerText(ms) {
  const seconds = Math.ceil(ms / 1000);
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}

// A dialog returns focus to the editor, but Chromium can leave the selection
// on a toolbar button. Restore the live range when focus actually returns.
function preserveCaret(dialog) {
  const input = document.activeElement;
  if (!input?.matches('#note-body, #note-title')) return;
  const top = input.scrollTop;
  let restore;
  if (input.id === 'note-body') {
    const selection = document.getSelection();
    if (!selection?.rangeCount || !input.contains(selection.getRangeAt(0).commonAncestorContainer)) return;
    const range = selection.getRangeAt(0).cloneRange();
    const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
    restore = () => {
      if (!input.contains(range.commonAncestorContainer)) return;
      const { startContainer, startOffset, endContainer, endOffset } = range;
      if (backward) selection.setBaseAndExtent(endContainer, endOffset, startContainer, startOffset);
      else selection.setBaseAndExtent(startContainer, startOffset, endContainer, endOffset);
      input.scrollTop = top;
    };
  } else {
    const { selectionStart, selectionEnd, selectionDirection } = input;
    restore = () => {
      input.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
      input.scrollTop = top;
    };
  }
  input.addEventListener('focus', restore, { once: true });
  dialog.addEventListener('close', () => input.removeEventListener('focus', restore), { once: true });
}

// Only a task ID and timing are kept for this tab. Sleeping or throttling the
// WebView does not stall the countdown. The timer never checks off a task.
export function createFocusTimer({ getTask, openTask }) {
  const $ = id => document.getElementById(id);
  const bar = $('focus-bar'), toggle = $('focus-toggle'), mini = $('focus-mini');
  const dialog = el('dialog', 'review-dialog');
  dialog.id = 'focus-dialog';
  const header = el('header'), heading = el('h2'), status = el('span');
  heading.id = 'focus-dialog-heading';
  status.setAttribute('role', 'status');
  heading.append(icon('clock'), status);
  const close = button('', () => dialog.close(), 'icon-button', 'close', true);
  close.id = 'focus-dialog-close';
  header.append(heading, close);
  const body = el('div', 'review-body'), title = el('h3'), clock = el('time');
  title.id = 'focus-dialog-title';
  title.dataset.userContent = '';
  clock.id = 'focus-dialog-time';
  clock.setAttribute('role', 'timer');
  const actions = el('div', 'review-tools');
  const stop = button('', stopTimer, 'quiet-action'), pause = button('', toggleTimer, 'primary');
  stop.id = 'focus-dialog-stop';
  pause.id = 'focus-dialog-toggle';
  actions.append(stop, pause);
  body.append(title, clock, actions);
  dialog.append(header, body);
  dialog.setAttribute('aria-labelledby', heading.id);
  dialog.setAttribute('aria-describedby', title.id);
  dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
  document.body.append(dialog);
  mini.setAttribute('aria-haspopup', 'dialog');
  mini.setAttribute('aria-controls', dialog.id);

  let state, timer;
  try {
    const saved = JSON.parse(sessionStorage.getItem(storageKey));
    if (typeof saved?.id === 'string' && Number.isFinite(saved.end || saved.left)) state = saved;
  } catch { /* A private browsing session may not expose session storage. */ }

  function store(next) {
    state = next;
    try {
      if (state) sessionStorage.setItem(storageKey, JSON.stringify(state));
      else sessionStorage.removeItem(storageKey);
    } catch { /* The timer still works until this page is closed. */ }
  }
  function tick() {
    clearTimeout(timer);
    if (!state) return;
    const left = remaining(state);
    const time = timerText(left);
    const caption = !left ? label('本轮专注已结束', 'Session complete') :
      state.end ? label('专注中', 'Focusing') : label('已暂停', 'Paused');
    $('focus-time').textContent = clock.textContent = time;
    mini.textContent = left ? time : label('专注结束', 'Time is up');
    mini.classList.toggle('paused', !!left && !state.end);
    mini.title = label('查看计时', 'View timer') + ' · ' + caption;
    mini.setAttribute('aria-label', mini.title + ' ' + time);
    if ($('focus-status').textContent !== caption) $('focus-status').textContent = caption;
    if (status.textContent !== caption) status.textContent = caption;
    const action = !left ? label('再来一轮', 'Restart') :
      state.end ? label('暂停', 'Pause') : label('继续', 'Resume');
    if (toggle.textContent !== action) toggle.textContent = pause.textContent = action;
    bar.style.setProperty('--elapsed', (100 - left / duration * 100) + '%');
    if (left && state.end && !document.hidden) timer = setTimeout(tick, (left % 1000 || 1000) + 5);
  }
  function refresh() {
    if (state) {
      const note = getTask(state.id);
      if (!note || note.deleted || note.archived || note.purged || noteKind(note) !== 'todo' || todoDone(note)) store(null);
      else $('focus-title').textContent = title.textContent = note.title || label('未命名待办', 'Untitled task');
    }
    if (!state) {
      if (dialog.open) dialog.close();
      if (title.textContent) $('focus-title').textContent = title.textContent = '';
    }
    bar.hidden = mini.hidden = !state;
    tick();
  }
  function stopTimer() { store(null); refresh(); }
  function toggleTimer() { if (state) store(toggleFocus(state)); tick(); }
  function showPanel() {
    if (!state || dialog.open) return;
    preserveCaret(dialog);
    close.title = label('返回编辑', 'Back to editor');
    close.setAttribute('aria-label', close.title);
    stop.textContent = label('结束计时', 'Stop timer');
    tick();
    dialog.showModal();
    body.scrollTop = 0;
  }
  function start(id) {
    if (state && state.id === id) {
      if (!$('editor').hidden) return showPanel();
      bar.scrollIntoView({ block: 'center' });
      toggle.focus();
      return;
    }
    if (state && remaining(state) && !confirm(label('结束当前计时，开始新的 25 分钟专注？', 'End the current timer and start a new 25-minute session?'))) return;
    store({ id, end: Date.now() + duration });
    refresh();
    if ($('editor').hidden) bar.scrollIntoView({ block: 'center' });
  }
  // Pointer activation should keep the editor as the dialog's return target.
  // Keyboard activation keeps the regular button focus order.
  for (const node of [mini, $('note-links')]) node.addEventListener('pointerdown', event => {
    if (event.button === 0 && event.target.closest('button') && document.activeElement?.matches('#note-body, #note-title')) event.preventDefault();
  });
  $('note-links').addEventListener('click', event => {
    if (event.target.closest('.related-task')) preserveCaret($('todo-dialog'));
  }, true);
  mini.onclick = showPanel;
  $('focus-title').onclick = () => { if (state) openTask(state.id); };
  $('focus-stop').onclick = stopTimer;
  toggle.onclick = toggleTimer;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(timer);
    else tick();
  });
  return { start, refresh, active: id => state?.id === id, get taskId() { return state?.id; } };
}
