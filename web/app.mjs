import { resetPassphrase } from './rekey.mjs';
import { initializePreferences, locale, setLanguage, setTheme, t } from './preferences.mjs';
import { bytesToUrl, decryptValue, deriveKey, downloadBlob, encryptValue, exchange, fetchInfo, historyForNote, emptyNote, materialize, planUploads, reencryptOps, uploadBlob, urlToBytes } from './core.mjs';
import { allBlobs, allOps, getBlob, getMeta, readSyncBatch, openDb, putBlobs, readVault, commitOps, replaceVault } from './db.mjs';
import { fileEntry, filePayload, transferEntries, initImageViewer, photoCovers } from './attachments.mjs';
import { bindMemoImages, memoGallery, memoParts, composeMemo } from './memo-images.mjs';
import { attachmentNode, bookmarkRange, insertMediaBlocks, tableNode, renderInlineMarkdown, renderMarkdown, serializeMarkdown, compactTablePreview } from './rich-editor.mjs';
import { APP_VERSION, DEFAULT_REPOSITORY, compareVersions, latestRelease } from './updates.mjs';
import { lunarDayLabel, reminderOccurrences, reminderNotificationId } from './todo-reminders.mjs';

import { noteKind, taskLines, suggestTask, withoutAttachments as editableBody, todoItems, todoIsChecklist, todoDone, planOf, planValue, plannedDay, dayKey, shiftDay, validDay, backgroundColor, memoFiled, memoFileValue } from './planner.mjs';
import { prepareChanges, taskFields, indexLinks, reencryptLocalState } from './changes.mjs';

import { chooseUnscheduled, chooseSource } from './chooser.mjs';
import { folderRecords, newFolder, isFolderRecord, canFile, archivedCategories, planCategoryArchive, unarchiveUndo } from './categories.mjs';
import { initEntries } from './entrypoints.mjs';
import { mindmapLayout } from './mindmap-layout.mjs';
import { createFocusTimer } from './focus.mjs';
import { initImportReview } from './ai-review.mjs';
import { initIcons, icon, el, button, userText, createPager, initPreviewStatus } from './ui.mjs';
import { renderLinks, renderMemos, renderPlans, renderEmpty, noMatches, sourceLabel, inInbox, levelOptions } from './workspace.mjs';

initIcons();
const $ = id => document.getElementById(id);
const viewImage = initImageViewer($, t);
if (window.Capacitor?.isNativePlatform?.()) document.documentElement.classList.add('native-app');

let resetting=false, sessionSalt, generation, revision;
let editorBaseline, editorConflict = false;
const vaultGuard = () => ({ salt: sessionSalt, generation });
const sameVault = snapshot => snapshot.salt === sessionSalt && snapshot.generation === generation;
const staleWrite = () => Object.assign(new Error('内容已变化，请刷新后重试'), { code: 'STALE' });
let db, key, server = null, token = null, actor, clock = 0, cursor = 0;
const covers = photoCovers(async id => {
  const currentKey = key;
  const blob = await getBlob(db,id);
  if (blob && currentKey === key) return decryptValue(currentKey,blob.ciphertext);
});
let notes = new Map(), current = null, draftId = null, view = 'all', tab = 'notes', query = '';
let syncing = false, syncQueued = false, connecting = false, syncTimer, writeQueue = Promise.resolve();
let memoDraft, savedDraftImages, draftConflict = false, postingMemo = false;
const gallery = memoGallery(payloadFor, viewImage);
const captureImages = bindMemoImages($('capture'), gallery, {
  changed: persistDraft, update: updateMemoSubmit,
  message(status, notice) {
    $('memo-image-status').textContent = status;
    if (notice) toast(notice);
  }
});
const editImages = bindMemoImages($('memo-form'), gallery, {
  changed: updateMemoEdit, update: updateMemoEdit,
  message(status, notice) { $('memo-error').textContent = status || notice || ''; }
});
let memoFilter = 'all', planFilter = 'today', calendarMode = '', calendarDay = dayKey(), links = new Map();
let todoSource = null, todoSourceId = '', todoOriginal = null, memoOriginal = null;
let aiUndo, undoCipher;
let macDesktop;
let lastDay = dayKey(), lastMinute = Math.floor(Date.now() / 60000);
let folderDialogMode = 'create', renameFrom = '', folderAssignId = null;
let categorySelectMode = false, selectedCategories = new Set();
let attachmentUrls = [];
let bodyRange = null, pickerTarget = null;
let editorHistory = [], editorHistoryIndex = -1, historyRestoring = false, historyMutationDepth = 0, historyKeyHandled = false;
let attachmentWriteQueue = Promise.resolve();
let attachmentTarget = null, attachmentPayload = null;
let selectMode = false, selectedNotes = new Set(), moveTargets = [];
let editingTodoId = null, todoExpanded = new Set(), completedTodosOpen = false;
let editingMemoId = null, savingMemoEdit = false;
let draftUntouched = false;
let todoReminderRule = 'none', todoReminderLunar = false, reminderSelectedDate = null, reminderMonth = null;
let notificationSyncTimer = null, notificationSync = Promise.resolve();
let exactAlarmSettingRequested = false;
let nativeVisibleHeight = Infinity;
let editorClosing = false;
const retryEdits = new Map();
const attachmentSaves = new Set();
const pendingInsertions = new Set();
let cancelledInsertion = null;
const localIssues = new Set();
let editorTransition = [];
let layout = localStorage.getItem('surge-layout') === 'grid' ? 'grid' : 'list';
const pageCards = createPager();
const focusTimer = createFocusTimer({ getTask: id => notes.get(id), openTask: openTodoEditor });
const vaultMarker = 'surge-vault-v1';
let archiveFolder = '', archiveGroups = new Map();
const systemViews = new Set(['all', 'pinned', 'trash', 'archived', '__uncategorized__']);
const syncConfigured = () => {
  const choice = localStorage.getItem('surge-sync-enabled');
  return choice === '1' || (choice === null && Boolean(localStorage.getItem('surge-server') && localStorage.getItem('surge-token')));
};
const cleanOp = op => ({ id: op.id, noteId: op.noteId, field: op.field, clock: op.clock, actor: op.actor, ciphertext: op.ciphertext });
const previewBody = value => editableBody(value)
  .replace(/<br\s*\/?>/gi, ' ')
  .replace(/^<(p|h[1-6]) align="(?:center|right)">(.*)<\/\1>$/gm, '$2')
  .replace(/<u>([^<>\n]+)<\/u>|~~([^~\n]+)~~|\*{3}([^*\n]+)\*{3}/g, (_, underlined, strike, both) => underlined || strike || both)
  .replace(/^#{1,6}\s+/gm, '')
  .replace(/^\s*[-*]\s+\[([ xX])\]\s*/gm, (_, checked) => checked.toLowerCase() === 'x' ? '☑ ' : '☐ ')
  .replace(/^\s*[-*]\s+/gm, '• ')
  .replace(/\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`/g, (_, strong, emphasis, code) => strong || emphasis || code)
  .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/g, '$1')
  .trim();
const mindmapPreview = value => value.split('\n').filter(line => /^\s*-\s/.test(line)).slice(0, 3).map(line => line.replace(/^\s*-\s*/, '')).join(' · ');
const backgrounds = [
  ['paper', '白纸'], ['warm', '米色'], ['rose', '浅粉'], ['sage', '浅绿'], ['sky', '浅蓝'], ['lavender', '浅紫']
];

function status(message, kind = '') {
  $('sync-label').textContent = message;
  $('sync-dot').className = kind;
  $('sync-details-status').textContent = message;
}
function syncWarning(blocked = new Set()) {
  const alert = $('sync-warning');
  alert.replaceChildren();
  alert.hidden = !server || !blocked.size;
  if (alert.hidden) return;
  alert.append(el('span', '', locale() === 'en' ?
    blocked.size + ' too long to sync. Split the content into shorter records. Other records can still sync.' :
    blocked.size + ' 条内容过长，最新版本仅在本机。请拆分后同步，其他记录可正常同步。'));
  const id = blocked.values().next().value;
  alert.append(button(t('查看'), () => {
    if (notes.has(id) && !notes.get(id).purged) openEditor(id);
  }, 'quiet-action'));
}
function setGlass(enabled) {
  document.body.classList.toggle('glass', enabled);
  $('glass-toggle').checked = enabled;
  localStorage.setItem('surge-glass', enabled ? '1' : '0');
}
function showLegacy(error = '') {
  $('app').hidden = true;
  $('setup').hidden = false;
  $('editor').hidden = true;
  $('history').close();
  $('setup-error').textContent = error;
}
let previousSettingsFocus;
function setSettingsVisible(open) {
  const panel = $('settings-panel');
  if (open === !panel.hidden) return;
  if (open) previousSettingsFocus = document.activeElement;
  panel.hidden = !open;
  // Native WebView accessibility should not traverse the underlying cards.
  for (const region of document.querySelectorAll('#app > .sidebar, #app > main')) region.inert = open;
  if (open) {
    panel.querySelector('.settings-content').scrollTop = 0;
    $('settings-back').focus({ preventScroll:true });
  } else if (previousSettingsFocus?.isConnected) {
    previousSettingsFocus.focus({ preventScroll:true });
  }
}
function showSettings() {
  if (!$('settings-panel').hidden) return;
  closeCategoryPanel();
  $('server').value = localStorage.getItem('surge-server') || '';
  $('token').value = localStorage.getItem('surge-token') || '';
  $('sync-passphrase').value = '';
  $('settings-error').textContent = '';
  $('reset-result').textContent = '';
  $('settings-sync-state').textContent = server ? '已开启' : '未开启';
  $('disable-sync').hidden = !server;
  $('reset-sync').hidden = !server;
  $('sync-details').open = false;
  $('current-version').textContent = APP_VERSION;
  importReview.updateUndo();
  setSettingsVisible(true);
  history.pushState({ surgeSettings: true }, '', location.href);
}
function closeSettings() {
  if ($('settings-panel').hidden) return;
  setSettingsVisible(false);
  if (history.state?.surgeSettings) history.back();
}
const dateFormats = new Map();
function dateFormat(options) {
  const id = locale() + JSON.stringify(options);
  if (!dateFormats.has(id)) dateFormats.set(id, new Intl.DateTimeFormat(locale(), options));
  return dateFormats.get(id);
}
function niceDate(ms) {
  return ms ? dateFormat({ month: 'long', day: 'numeric' }).format(ms) : t('刚刚');
}
function editDate(ms, length) {
  return (ms ? dateFormat({ month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(ms) : t('刚刚')) + '　|　' + length + ' 字';
}
function memoDate(ms) {
  return ms ? dateFormat({ year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(ms) : t('刚刚');
}
function viewName() {
  return view === 'all' ? '笔记' : view === 'pinned' ? '置顶' : view === 'trash' ? '回收站' : view === 'archived' ? '归档' : view === '__uncategorized__' ? '未分类' : view;
}
function matchesQuery(note) {
  return !query || (note.title + '\n' + note.body).toLowerCase().includes(query) ||
    (noteKind(note) === 'todo' && planOf(note).location.toLowerCase().includes(query));
}
function activeNotes() {
  const members = view === 'archived' && archiveGroups.get(archiveFolder)?.members;
  return (members || [...notes.values()])
    .filter(n => n.id !== draftId)
    .filter(n => !isFolderRecord(n) && !n.purged)
    .filter(n => {
      if (view === 'trash') return n.deleted;
      if (view === 'archived') return !n.deleted && n.archived;
      if (n.deleted || n.archived) return false;
      return view === 'all' || (view === 'pinned' ? n.pinned : view === '__uncategorized__' ? !n.folder : n.folder === view);
    })
    .filter(n => {
      if (view === 'trash' || view === 'archived') return true;
      if (tab === 'todos') return noteKind(n) === 'todo';
      if (tab === 'memos') return noteKind(n) === 'memo';
      return noteKind(n) !== 'todo' && noteKind(n) !== 'memo';
    })
    .filter(n => matchesQuery(n) || (view === 'archived' && n.folder?.toLowerCase().includes(query)))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
}
const reminderRuleLabels = { none: '', daily: '每天', weekly: '每周', monthly: '每月', yearly: '每年' };
function todoReminderText(when, rule = 'none', lunar = false, completed = false, occurrence = 0) {
  if (!when) return '';
  const next = occurrence || (!completed && rule !== 'none' ? reminderOccurrences(when, rule, lunar, Date.now(), 1)[0] : 0);
  const date = new Date(next || when);
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  const day = sameDay ? t('今天') : niceDate(date.getTime());
  const time = new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date);
  const repeat = reminderRuleLabels[rule] ? ' · ' + t(reminderRuleLabels[rule]) : '';
  return day + ' ' + time + (date.getTime() < Date.now() && !next && !completed ? ' ' + t('已过期') : '') + repeat + (lunar ? ' · ' + t('农历') : '');
}
const categoryRecords = name => folderRecords(notes, name);
const categoryPinned = name => categoryRecords(name).some(note => note.pinned);
function allFolders() {
  const names = new Set(), pinned = new Set();
  for (const note of notes.values()) {
    if (note.id === draftId || note.deleted || note.purged || note.archived) continue;
    if (isFolderRecord(note)) {
      if (note.title) names.add(note.title);
      if (note.pinned) pinned.add(note.title);
    } else if (note.folder && canFile(note)) names.add(note.folder);
  }
  return [...names].sort((a, b) => Number(pinned.has(b)) - Number(pinned.has(a)) || a.localeCompare(b, 'zh-CN'));
}
function updateFolderSelect() {
  const value = current ? notes.get(current)?.folder || '' : '';
  $('note-folder-label').textContent = value || t('未分类');
}
function openNoteFolderDialog() {
  if (!current) return;
  const id = current;
  const selected = notes.get(id)?.folder || '';
  const dialog = $('note-folder-dialog');
  $('note-folder-dialog-title').textContent = t('分类');
  $('note-folder-create').replaceChildren(icon('plus'), t('新建分类'));
  $('note-folder-options').replaceChildren(...['', ...allFolders()].map(folder => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'preference-option';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(folder === selected));
    const label = document.createElement('span');
    label.textContent = folder || t('未分类');
    const check = document.createElement('span');
    check.className = 'preference-check';
    check.setAttribute('aria-hidden', 'true');
    if (folder === selected) check.append(icon('check'));
    button.append(icon('folder'), label, check);
    button.onclick = () => {
      dialog.close();
      if (current === id && folder !== selected) changeNote(id, 'folder', folder).catch(() => {
        if (current === id) updateFolderSelect();
      });
    };
    return button;
  }));
  dialog.showModal();
}
function renderCategoryPanel(folders) {
  if ($('category-panel').hidden) return;
  const active = [...notes.values()].filter(note => note.id !== draftId && !note.deleted && !note.purged && !note.archived && canFile(note));
  const counts = new Map();
  for (const note of active) counts.set(note.folder, (counts.get(note.folder) || 0) + 1);
  const entries = [
    { value: 'all', label: '全部', count: active.length },
    ...folders.map(folder => ({ value: folder, label: folder, count: counts.get(folder) || 0 })),
    { value: '__uncategorized__', label: '未分类', count: counts.get('') || 0 }
  ];
  $('category-list').replaceChildren(...entries.map(entry => {
    const button = document.createElement('button');
    const custom = !['all', '__uncategorized__'].includes(entry.value);
    button.className = 'category-list-item';
    button.classList.toggle('selecting', categorySelectMode && custom);
    button.classList.toggle('current', view === entry.value && !categorySelectMode);
    button.classList.toggle('selected', categorySelectMode && selectedCategories.has(entry.value));
    button.disabled = categorySelectMode && !custom;
    const mark = document.createElement('span');
    mark.className = 'category-list-mark';
    mark.textContent = categorySelectMode ? (selectedCategories.has(entry.value) || (!custom && view === entry.value) ? '✓' : '') : (view === entry.value ? '✓' : '');
    const label = document.createElement('span');
    label.className = 'category-list-label';
    label.textContent = custom ? entry.label : t(entry.label);
    const count = document.createElement('span');
    count.className = 'category-list-count';
    count.textContent = String(entry.count);
    button.append(mark, label, count);
    button.onclick = () => {
      if (categorySelectMode) {
        selectedCategories.has(entry.value) ? selectedCategories.delete(entry.value) : selectedCategories.add(entry.value);
        renderCategoryPanel(folders);
      } else setView(entry.value);
    };
    if (!custom || categorySelectMode) return button;
    const row = el('div', 'category-mobile-row');
    const actions = el('button', 'category-actions');
    actions.append(icon('more'));
    actions.setAttribute('aria-label', t(`操作“${entry.value}”分类`));
    actions.onclick = () => openFolderManageDialog(entry.value);
    row.append(button, actions);
    return row;
  }));
  $('category-archives').hidden = categorySelectMode || !archiveGroups.size;
  $('category-archive').disabled = selectedCategories.size !== 1;
  $('category-title').textContent = categorySelectMode ? `已选择${selectedCategories.size}项` : '分类';
  $('category-back').replaceChildren(icon(categorySelectMode ? 'close' : 'back'));
  $('category-back').setAttribute('aria-label', categorySelectMode ? '取消选择' : '返回笔记');
  $('category-select-toggle').disabled = !folders.length;
  $('category-select-toggle').setAttribute('aria-label', categorySelectMode ? (selectedCategories.size === folders.length ? '取消全选' : '全选') : '选择分类');
  $('category-select-toggle').replaceChildren(icon(categorySelectMode ? 'list' : 'checklist'));
  $('category-create').hidden = categorySelectMode;
  $('category-batch-bar').hidden = !categorySelectMode;
  $('category-pin').disabled = !selectedCategories.size;
  $('category-delete').disabled = !selectedCategories.size;
  const restoring = [...selectedCategories].some(name => archiveGroups.has(name));
  $('category-archive').querySelector('span').textContent = restoring ? '恢复' : '归档';
  $('category-delete').disabled ||= restoring;
  $('category-edit').disabled = restoring || selectedCategories.size !== 1;
  $('category-pin-label').textContent = selectedCategories.size && [...selectedCategories].every(categoryPinned) ? '取消置顶' : '置顶';
}
function availableSource(id) {
  const source = notes.get(id);
  if (!source || source.deleted || source.purged || isFolderRecord(source) || id === draftId || !['note', 'memo'].includes(noteKind(source))) return null;
  return source;
}
function openSource(source) {
  if (!source) return;
  if (noteKind(source) === 'memo') openMemoEditor(source.id);
  else openEditor(source.id);
}
function setPlanFilter(filter) {
  if (filter === 'week' || filter === 'month') {
    calendarMode = calendarMode === filter ? '' : filter;
  } else {
    planFilter = filter;
    calendarMode = '';
    if (filter === 'today') calendarDay = dayKey();
  }
  render();
  $('filters').querySelector('[data-filter="' + filter + '"]')?.focus({ preventScroll:true });
}
function clearSearch() {
  query = $('search').value = '';
  render();
}
function updateNavigation() {
  const active = [...notes.values()].filter(note => note.id !== draftId && !note.deleted && !note.purged && !note.archived && !isFolderRecord(note));
  $('notes-total').textContent = active.filter(note => ['note', 'mindmap'].includes(noteKind(note))).length || '';
  const inboxCount = active.filter(note => noteKind(note) === 'memo' && inInbox(note, links)).length;
  const tasks = active.filter(note => noteKind(note) === 'todo' && !todoDone(note));
  $('inbox-total').textContent = inboxCount || '';
  $('tasks-total').textContent = tasks.length || '';
  const brief = $('brief');
  brief.hidden = true;
  if (tab === 'notes' && view === 'all' && !selectMode && !query) {
    const today = dayKey();
    const days = tasks.map(note => plannedDay(note)).filter(Boolean);
    const due = days.filter(day => day === today).length;
    const overdue = days.filter(day => day < today).length;
    const english = locale() === 'en';
    brief.replaceChildren();
    if (due || overdue) {
      const text = english ? due + ' today' : '今天 ' + due + ' 项待办';
      const agenda = button(text, () => setTab('todos'), 'brief-link', 'calendar');
      if (overdue) agenda.append(el('span', 'late', english ? overdue + ' overdue' : overdue + ' 项逾期'));
      brief.append(agenda);
    }
    if (inboxCount) brief.append(button(english ? inboxCount + ' in inbox' : inboxCount + ' 条随笔待整理', () => {
      memoFilter = 'inbox'; setTab('memos');
    }, 'brief-link', 'inbox'));
    brief.hidden = !brief.childElementCount;
  }
  focusTimer.refresh();
  const matches = $('other-results');
  matches.hidden = true;
  if (query && !selectMode && view !== 'archived' && view !== 'trash') {
    const results = active.filter(note => matchesQuery(note));
    const counts = { notes:0, memos:0, todos:0 };
    for (const note of results) {
      const kind = noteKind(note);
      counts[kind === 'todo' ? 'todos' : kind === 'memo' ? 'memos' : 'notes']++;
    }
    const labels = { notes:'全部笔记', memos:'随笔', todos:'待办' };
    matches.replaceChildren();
    for (const [target, count] of Object.entries(counts)) {
      const scoped = view !== 'all' || (tab === 'memos' && memoFilter !== 'all') || (tab === 'todos' && (calendarMode || planFilter !== 'all'));
      if (!count || (target === tab && !scoped)) continue;
      const link = button(t(labels[target]) + ' ' + count, () => {
        const value = $('search').value;
        planFilter = memoFilter = 'all';
        calendarMode = '';
        navigate(target, 'all', value);
      }, 'result-link', 'search');
      matches.append(link);
    }
    matches.hidden = !matches.childElementCount;
  }
  $('today-label').dateTime = dayKey();
  $('today-label').textContent = new Intl.DateTimeFormat(locale(), { month: 'long', day: 'numeric', weekday: 'short' }).format(new Date());
}
function updateCardText(note, title, preview) {
  const kind = noteKind(note);
  let text = kind === 'mindmap' ? mindmapPreview(note.body) : previewBody(note.body);
  if (kind === 'note') text = compactTablePreview(text).replace(/\n[ \t]*\n+/g, '\n');
  if ((kind === 'note' || kind === 'memo') && !text && note.body.includes('![')) {
    const images = [...note.body.matchAll(/!\[[^\]\n]*\]\(surge-blob:([a-f0-9-]{36})\)/gi)];
    if (images.length) {
      title.textContent = note.title.trim() || t('图片笔记');
      preview.textContent = t(images.length + ' 张图片');
      preview.hidden = false;
      return images[0][1];
    }
  }
  const fromBody = kind === 'note' && !note.title.trim() && Boolean(text);
  title.classList.toggle('note-lead', fromBody);
  if (fromBody) {
    const end = text.indexOf('\n');
    title.textContent = end < 0 ? text : text.slice(0, end).trim();
    preview.textContent = end < 0 ? '' : text.slice(end + 1).trimStart();
  } else {
    title.textContent = note.title || t(kind === 'memo' ? '无标题随笔' : kind === 'mindmap' ? '未命名思维笔记' : '未命名笔记');
    preview.textContent = text || t(kind === 'mindmap' ? '思维笔记' : note.body.includes('surge-blob:') ? '附件' : '空白笔记');
  }
  preview.hidden = !preview.textContent;
}
// The list is hidden while typing. Preserve its card for the closing animation
// and reorder/filter once in closeEditor, not on every keystroke.
function updateEditorCard(id) {
  if (id !== current || $('editor').hidden) return false;
  const card = $('notes').querySelector('[data-note-id="' + CSS.escape(id) + '"]');
  if (card) updateCardText(notes.get(id), card.querySelector('h3'), card.querySelector('p'));
  updateNoteLinks();
  return true;
}
function render() {
  links = indexLinks(notes);
  archiveGroups = archivedCategories(notes);
  if (view !== 'archived' || !archiveGroups.has(archiveFolder)) archiveFolder = '';
  const folders = allFolders();
  if (!systemViews.has(view) && archiveGroups.has(view) && !folders.includes(view)) view = 'all';
  updateNavigation();
  const categoryRow = (folder, mobile = false) => {
    const row = document.createElement('div');
    row.className = mobile ? 'mobile-category-row' : 'folder-item-row';
    const button = document.createElement('button');
    button.className = (mobile ? 'mobile-category-item' : 'folder-item') + (view === folder ? ' active' : '');
    const label = document.createElement('span');
    label.textContent = folder;
    if (mobile) button.textContent = folder;
    else {
      button.append(icon('folder'), label);
    }
    button.onclick = () => setView(folder);
    const actions = document.createElement('button');
    actions.className = 'category-actions';
    actions.append(icon('more'));
    actions.setAttribute('aria-label', t(`操作“${folder}”分类`));
    actions.onclick = () => openFolderManageDialog(folder);
    row.append(button, actions);
    return row;
  };
  $('folders').replaceChildren(...folders.map(folder => categoryRow(folder)));
  $('category-strip').replaceChildren(...[
    ['all', '全部'], ...folders.map(folder => [folder, folder]), ['__uncategorized__', '未分类']
  ].map(([value, label]) => {
    const button = document.createElement('button');
    button.textContent = ['all', '__uncategorized__'].includes(value) ? t(label) : label;
    button.classList.toggle('active', view === value);
    button.setAttribute('aria-pressed',String(view === value));
    button.onclick = () => setView(value);
    return button;
  }));
  const managementView = view === 'trash' || view === 'archived';
  $('category-strip').hidden = managementView || tab !== 'notes' || (!folders.length && view === 'all');
  renderCategoryPanel(folders);
  document.querySelectorAll('.nav').forEach(button => {
    if (button.dataset.tab) return;
    button.classList.toggle('active', tab === 'notes' && button.dataset.view === view);
  });
  document.querySelectorAll('[data-tab]').forEach(button => button.classList.toggle('active', button.dataset.tab === tab));
  for (const node of document.querySelectorAll('.nav, .tabbar button')) {
    if (node.classList.contains('active')) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  }
  const name = tab === 'todos' ? '待办计划' : tab === 'memos' ? '随笔' : viewName();
  $('view-title').toggleAttribute('data-user-content', tab === 'notes' && !systemViews.has(view));
  $('view-title').textContent = name;
  $('app').dataset.section = tab;
  $('capture').hidden = managementView || tab === 'todos' || selectMode;
  $('filters').hidden = tab === 'notes';
  $('week').hidden = true;
  if (!$('settings-panel').hidden) importReview.updateUndo();
  $('trash-back').hidden = !managementView;
  $('trash-back').setAttribute('aria-label', t(archiveFolder ? '全部归档' : '返回笔记'));
  $('mobile-folders').hidden = tab !== 'notes';
  $('search').placeholder = tab === 'todos' ? '搜索待办' : tab === 'memos' ? '搜索随笔' : '搜索笔记';
  $('new-note').hidden = managementView || tab === 'memos';
  $('search').setAttribute('aria-label', $('search').placeholder);
  $('create-label').textContent = tab === 'todos' ? '新建待办' : '新建笔记';
  $('fab').hidden = managementView;
  $('tabbar').hidden = managementView || selectMode;
  $('batch-bar').hidden = !selectMode;
  $('batch-count').textContent = `已选 ${selectedNotes.size} 项`;
  $('batch-pin').hidden = managementView;
  $('batch-move').hidden = managementView;
  $('batch-archive').hidden = view === 'trash';
  const archiveBatchLabel = view === 'archived' ? '取消归档' : '归档';
  $('batch-archive').setAttribute('aria-label', archiveBatchLabel);
  $('batch-archive').title = archiveBatchLabel;
  $('batch-restore').hidden = view !== 'trash';
  $('batch-delete').setAttribute('aria-label', view === 'trash' ? '彻底删除' : '删除');
  $('batch-delete').title = view === 'trash' ? '彻底删除' : '删除';
  if (selectMode) $('fab').hidden = true;
  $('notes').hidden = tab !== 'notes';
  $('todos').hidden = tab !== 'todos';
  $('memos').hidden = tab !== 'memos';
  $('fab').setAttribute('aria-label', tab === 'todos' ? '新建待办' : tab === 'memos' ? '记录随笔' : '新建笔记');
  const list = activeNotes();
  renderArchiveGroups();
  $('clear-trash').hidden = view !== 'trash' || ![...notes.values()].some(note => note.deleted && !note.purged && !isFolderRecord(note));
  const total = list.length;
  $('count').textContent = view === 'trash' ? total + ' 项内容' : view === 'archived' ? total + ' 条已归档' :
    tab === 'todos' ? total + ' 组待办 · ' + list.filter(note => !todoDone(note)).length + ' 未完成' :
    tab === 'memos' ? total + ' 条随笔 · ' + list.filter(note => inInbox(note, links)).length + ' 待整理' : total + ' 条笔记';
  $('empty').hidden = list.length > 0 || (!archiveFolder && !$('archived-categories').hidden);
  if (tab === 'notes' && !$('empty').hidden) {
    if (query) noMatches(clearSearch);
    else if (archiveFolder) renderEmpty('这个分类里没有笔记', '', 'folder');
    else if (managementView) renderEmpty(view === 'trash' ? '回收站是空的' : '还没有归档记录', '', view === 'trash' ? 'trash' : 'archive');
    else renderEmpty('还没有笔记', '新建一篇笔记，或在上方随手记下想法。', 'note', '新建笔记', createNote);
  }
  $('notes').classList.toggle('list', layout === 'list');
  $('layout-toggle').replaceChildren(icon(layout === 'list' ? 'grid' : 'list'));
  $('layout-toggle').title = layout === 'list' ? '切换为宫格' : '切换为列表';
  $('layout-toggle').setAttribute('aria-label', $('layout-toggle').title);
  $('layout-toggle').setAttribute('aria-pressed', String(layout === 'grid'));
  $('layout-toggle').hidden = tab === 'todos' || tab === 'memos';
  $('sync-now').hidden = !server;
  const appendCards = pageCards(JSON.stringify([tab, view, archiveFolder, query, memoFilter, calendarMode || planFilter, calendarDay]), t('加载更多'));
  covers.reset();
  $('notes').replaceChildren();
  if (tab === 'notes') appendCards($('notes'), 'notes', list, note => {
    const button = document.createElement('button');
    button.className = 'note-card';
    button.dataset.noteId = note.id;
    button.dataset.background = backgroundColor(note);
    button.classList.toggle('selecting', selectMode);
    button.classList.toggle('selected', selectedNotes.has(note.id));
    if (selectMode) button.setAttribute('aria-pressed', String(selectedNotes.has(note.id)));
    if (selectMode) { const circle = document.createElement('span'); circle.className = 'select-circle'; circle.setAttribute('aria-hidden', 'true'); button.append(circle); }
    const title = document.createElement('h3');
    const preview = document.createElement('p');
    const photoId = updateCardText(note, title, preview);
    if (photoId) {
      const cover = el('span','card-photo');
      cover.setAttribute('aria-hidden','true');
      cover.append(icon('image'));
      button.classList.add('has-photo');
      button.append(cover);
      covers.watch(cover,photoId,note.title.trim() ? null : title);
    }
    const footer = document.createElement('footer');
    const date = document.createElement('span');
    date.textContent = niceDate(note.updatedAt);
    const tag = document.createElement('span');
    tag.className = 'note-tag';
    if (note.pinned) {
      const pin = el('span', 'pin');
      pin.setAttribute('aria-label', t('置顶'));
      pin.append(icon('pin'));
      button.append(pin);
      button.classList.add('pinned');
    }
    const kind = noteKind(note);
    const label = kind === 'memo' ? t('随笔') : kind === 'mindmap' ? t('思维笔记') : kind === 'todo' ? t('待办') : note.folder;
    if (label) tag.append(icon(kind === 'note' ? 'folder' : kind), userText(label));
    footer.append(date);
    if (links.has(note.id)) {
      const related = links.get(note.id);
      const progress = related.filter(todoDone).length + '/' + related.length;
      const chip = el('span', 'link-count');
      chip.setAttribute('aria-label', t('待办') + ' ' + progress);
      chip.append(icon('todo'), el('span', 'link-label', t('待办')), progress);
      footer.append(chip);
    }
    if (label) footer.append(tag);
    button.append(title, preview, footer);
    let hold, held = false, startX = 0, startY = 0;
    button.onpointerdown = event => {
      if (selectMode) return;
      startX = event.clientX; startY = event.clientY;
      hold = setTimeout(() => { held = true; selectMode = true; selectedNotes.add(note.id); navigator.vibrate?.(25); render(); }, 480);
    };
    button.onpointermove = event => { if (Math.abs(event.clientX - startX) > 12 || Math.abs(event.clientY - startY) > 12) clearTimeout(hold); };
    button.onpointerup = button.onpointercancel = () => clearTimeout(hold);
    button.oncontextmenu = event => { event.preventDefault(); clearTimeout(hold); held = true; selectMode = true; selectedNotes.add(note.id); render(); };
    button.onclick = () => {
      if (held) { held = false; return; }
      if (selectMode) { selectedNotes.has(note.id) ? selectedNotes.delete(note.id) : selectedNotes.add(note.id); if (!selectedNotes.size) exitSelection(); render(); }
      else if (view === 'trash' && button.parentElement?.classList.contains('revealed')) button.parentElement.classList.remove('revealed');
      else openEditor(note.id, button);
    };
    if (view !== 'trash') return button;
    const wrapper = document.createElement('div');
    wrapper.className = 'trash-card';
    const actions = document.createElement('div');
    actions.className = 'trash-card-actions';
    const restore = document.createElement('button');
    restore.textContent = '恢复';
    const remove = document.createElement('button');
    remove.textContent = '彻底移除';
    actions.append(restore, remove);
    wrapper.append(button, actions);
    let swipeStart = null;
    button.addEventListener('pointerdown', event => { swipeStart = { x: event.clientX, y: event.clientY }; });
    button.addEventListener('pointerup', event => {
      if (!swipeStart || selectMode) return;
      const dx = event.clientX - swipeStart.x, dy = event.clientY - swipeStart.y;
      swipeStart = null;
      if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy) * 1.3) return;
      wrapper.classList.toggle('revealed', dx < 0);
      if (dx < 0) { held = true; setTimeout(() => { held = false; }, 0); }
    });
    button.addEventListener('pointercancel', () => { swipeStart = null; });
    restore.onclick = () => saveGroup([{ id:note.id, fields:{ deleted:false } }], { expected:new Map([[note.id,note.stamps]]) })
      .catch(error => toast(failureText(error)));
    remove.onclick = () => { if (confirm(t(`彻底删除“${note.title || t(noteKind(note) === 'memo' ? '无标题随笔' : '未命名笔记')}”？此操作无法撤销。`))) purgeNotes([note.id]).catch(error => toast(failureText(error))); };
    return wrapper;
  });
  if (tab === 'todos') {
    renderPlans(list, {
      appendCards,
      filter: calendarMode || planFilter, selectedDay: calendarDay, query, clear: clearSearch, create: createForTab, expanded: todoExpanded, doneOpen: completedTodosOpen,
      assign: assignUnscheduled, setFilter: setPlanFilter, selectDay: day => { calendarDay = day; render(); },
      expand: id => { todoExpanded.has(id) ? todoExpanded.delete(id) : todoExpanded.add(id); render(); },
      toggleDone: () => { completedTodosOpen = !completedTodosOpen; render(); },
      check: toggleTasks, openTask: openTodoEditor, schedule: openSchedule, source: availableSource, openSource, reminder: todoReminderText
    });
  } else $('todos').replaceChildren();
  gallery.clear($('memo-list'));
  if (tab === 'memos') {
    renderMemos(list, {
      appendCards, gallery,
      filter: memoFilter, setFilter: filter => { memoFilter = filter; render(); },
      links, query, clear: clearSearch, openTask: openTodoEditor, change: changeMemo, edit: openMemoEditor,
      file: note => changeMemo(note, 'background', memoFileValue(note, !memoFiled(note))),
      create: source => openTodoEditor(null, source), time: memoDate
    });
  } else $('memo-list').replaceChildren();
  if (current && !$('editor').hidden) updateNoteLinks();
  updateFolderSelect(folders);
  updateMemoSubmit();
}
function closeCategoryPanel() {
  $('category-panel').hidden = true;
  categorySelectMode = false;
  selectedCategories.clear();
  $('mobile-folders').setAttribute('aria-expanded', 'false');
}
function openCategoryPanel() {
  categorySelectMode = false;
  selectedCategories.clear();
  $('category-panel').hidden = false;
  $('mobile-folders').setAttribute('aria-expanded', 'true');
  renderCategoryPanel(allFolders());
}
// Rename, move and file as one operation so quota failures cannot split a
// category in half. Check only persisted records. Blank editor drafts stay local.
async function saveGroup(changes, options = {}) {
  const expected = new Map();
  const now = Date.now();
  const patches = changes.map(({ id, fields }) => {
    const note = notes.get(id);
    if (note) expected.set(id, note.stamps);
    return { id, fields: { ...fields, updatedAt: now } };
  });
  return saveChanges(patches, { expected, ...options });
}
function folderChanges(names, nextName) {
  const changes = [];
  for (const note of notes.values()) {
    if (note.purged || note.id === draftId) continue;
    if (isFolderRecord(note)) {
      if (!note.deleted && names.has(note.title)) changes.push({ id: note.id, fields: nextName ? { title: nextName } : { deleted: true } });
    } else if (names.has(note.folder)) changes.push({ id: note.id, fields: { folder: nextName } });
  }
  return changes;
}
function openFolderDialog(mode = 'create', oldName = '', assignId = null) {
  folderDialogMode = mode;
  renameFrom = oldName;
  folderAssignId = assignId;
  $('folder-dialog-title').textContent = mode === 'rename' ? '重命名分类' : '新建分类';
  $('folder-name').value = mode === 'rename' ? oldName : '';
  $('folder-error').textContent = '';
  if (!$('folder-dialog').open) $('folder-dialog').showModal();
  $('folder-name').focus();
}
function renderArchiveGroups() {
  const area = $('archived-categories');
  area.hidden = true;
  area.replaceChildren();
  if (view !== 'archived' || selectMode) return;
  const groups = [...archiveGroups.values()].filter(group => archiveFolder ? group.name === archiveFolder :
    !query || group.name.toLowerCase().includes(query) || group.members.some(matchesQuery));
  if (!groups.length) return;
  area.hidden = false;
  if (!archiveFolder) area.append(el('h2', '', t('已归档的分类')));
  const grid = el('div', 'archive-folders');
  for (const { name, members, incomplete } of groups.sort((a,b) => a.name.localeCompare(b.name, locale()))) {
    const row = el('div', 'archive-group');
    const open = button('', () => {
      archiveFolder = name;
      query = $('search').value = '';
      render();
      document.querySelector('.main').scrollTop = 0;
      window.scrollTo(0, 0);
      $('trash-back').focus({preventScroll:true});
    }, 'archive-open', 'folder');
    open.append(userText(name), el('small','',incomplete ? t('等待同步') : t(members.length + ' 条笔记')));
    if (archiveFolder) open.disabled = true;
    const restore = button(t('恢复分类'), () => openCategoryArchive(name, true), 'archive-restore');
    restore.setAttribute('aria-label', t('恢复分类') + ' ' + name);
    restore.disabled = incomplete;
    row.append(open, restore);
    grid.append(row);
  }
  area.append(grid);
}

function openCategoryArchive(name, restore = false) {
  if (archiveGroups.get(name)?.incomplete) { toast(t('分类信息尚未同步完整，请同步后再试')); return; }
  const plan = planCategoryArchive(notes, name, { restore, draftId });
  if (!plan) { toast(failureText(staleWrite())); return; }
  const previewRevision = revision;
  const dialog = $('category-archive-dialog');
  const confirm = $('category-archive-confirm');
  const cancel = $('category-archive-cancel');
  $('category-archive-title').textContent = confirm.textContent = t(restore ? '恢复分类' : '归档分类');
  $('category-archive-name').textContent = name;
  $('category-archive-count').textContent = t(plan.count + ' 条笔记');
  $('category-archive-info').textContent = t(restore ? '恢复分类和随它一起归档的笔记。单独归档的笔记仍留在归档中。' :
    '分类和其中的笔记会移到归档，可整组恢复。关联待办和提醒不受影响。');
  $('category-archive-error').textContent = '';
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (confirm.disabled) event.preventDefault(); };
  confirm.onclick = async () => {
    confirm.disabled = cancel.disabled = true;
    try {
      await saveChanges(plan.changes, { expected:plan.expected, previewRevision });
      dialog.close();
      closeCategoryPanel();
      if (restore) {
        setView(systemViews.has(name) ? 'all' : name);
        toast(t('已恢复分类'));
      } else {
        const undo = planCategoryArchive(notes, name, { restore:true });
        const savedRevision = revision;
        toast(t('已归档分类'), '撤销', async () => {
          if (!undo) throw staleWrite();
          await saveChanges(undo.changes, { expected:undo.expected, previewRevision:savedRevision });
          setView(systemViews.has(name) ? 'all' : name);
        });
      }
    } catch (error) { $('category-archive-error').textContent = failureText(error); }
    finally { confirm.disabled = cancel.disabled = false; }
  };
  dialog.showModal();
}

function openFolderManageDialog(folder) {
  $('folder-manage-title').textContent = folder;
  const row = document.createElement('div');
  row.className = 'folder-manage-row';
  const edit = button(t('重命名'), null, '', 'memo');
  edit.onclick = () => { $('folder-manage-dialog').close(); openFolderDialog('rename', folder); };
  const restore = archiveGroups.has(folder);
  const archive = button(t(restore ? '恢复分类' : '归档分类'), () => {
    $('folder-manage-dialog').close();
    openCategoryArchive(folder, restore);
  }, 'archive', 'archive');
  archive.id = 'folder-archive';
  const remove = button(t('删除'), null, 'delete', 'trash');
  $('folder-manage-error').textContent = '';
  remove.onclick = async () => {
    if (!confirm(t(`删除“${folder}”分类？其中的笔记会移到未分类。`))) return;
    remove.disabled = true;
    try {
      await removeFolders(new Set([folder]));
      $('folder-manage-dialog').close();
    } catch (error) { $('folder-manage-error').textContent = failureText(error); }
    finally { remove.disabled = false; }
  };
  if (restore) row.append(archive);
  else row.append(edit, archive, remove);
  $('folder-manage-list').replaceChildren(row);
  if (!$('folder-manage-dialog').open) $('folder-manage-dialog').showModal();
}
async function saveFolder(event) {
  event.preventDefault();
  if (!$('folder-dialog').open) return;
  const name = $('folder-name').value.trim();
  if (!name) { $('folder-error').textContent = '输入分类名称'; return; }
  if (systemViews.has(name) || name === '__new__') { $('folder-error').textContent = '请换一个分类名称'; return; }
  if (archiveGroups.has(name)) { $('folder-error').textContent = '该分类已归档，请先恢复分类'; return; }
  if (allFolders().includes(name) && name !== renameFrom) { $('folder-error').textContent = '分类已存在'; return; }
  if ($('folder-save').disabled) return;
  $('folder-save').disabled = true;
  try {
    if (folderDialogMode === 'rename') {
      if (name !== renameFrom) {
        const changes = folderChanges(new Set([renameFrom]), name);
        if (!categoryRecords(renameFrom).length) changes.push(newFolder(name));
        await saveGroup(changes);
        if (view === renameFrom) view = name;
      }
      categorySelectMode = false;
      selectedCategories.clear();
      render();
    } else {
      const target = folderAssignId;
      const changes = [newFolder(name)];
      if (target && target !== draftId) changes.push({ id: target, fields: { folder: name } });
      await saveGroup(changes);
      if (target && target === draftId) await changeNote(target, 'folder', name);
      if (!target) setView(name);
    }
    $('folder-dialog').close();
  } catch (error) { $('folder-error').textContent = failureText(error); }
  finally { $('folder-save').disabled = false; }
}
async function removeFolders(names) {
  await saveGroup(folderChanges(names, ''));
  if (names.has(view)) view = 'all';
  render();
}
function navigate(toTab, toView, search = '') {
  const changed = tab !== toTab || view !== toView || !!archiveFolder;
  archiveFolder = '';
  discardDraft();
  exitSelection();
  tab = toTab;
  view = toView;
  current = null;
  $('editor').hidden = true;
  closeCategoryPanel();
  if (changed) {
    $('search').value = search;
    query = search.trim().toLowerCase();
    document.querySelector('.main').scrollTop = 0;
    window.scrollTo(0, 0);
  }
  render();
  fitCapture();
}
function setView(next) { navigate('notes', next); }
function setTab(next, filter = 'today') {
  if (next === 'todos') {
    planFilter = filter;
    calendarMode = '';
    calendarDay = dayKey();
  }
  navigate(next, 'all');
}
function exitSelection() {
  selectMode = false;
  selectedNotes.clear();
}
function openMoveDialog(ids) {
  moveTargets = ids.filter(id => notes.has(id));
  if (!moveTargets.length) return;
  const options = ['', ...allFolders()];
  $('move-folder').replaceChildren(...options.map(folder => {
    const option = document.createElement('option');
    option.value = folder;
    option.textContent = folder || t('未分类');
    return option;
  }));
  $('move-error').textContent = '';
  $('move-folder').value = notes.get(moveTargets[0])?.folder || '';
  showEditorMenu();
  $('move-dialog').showModal();
}
function enqueueWrite(action) {
  const result = writeQueue.then(action);
  // A failed transaction is reported to its caller. Later writes and sync can
  // still run, but see only changes that have actually committed.
  writeQueue = result.catch(() => {});
  return result;
}
function failureText(error) {
  return t(error?.code === 'STALE' ? '内容已变化，请刷新后重试' : '保存失败，请检查本机空间后重试');
}
function saveChanges(changes, options = {}) {
  return enqueueWrite(async () => {
    // A different tab may have advanced the device clock. Read its committed
    // state before retrying, retaining the versions used by every preview.
    for (let attempt = 0; ; attempt++) {
      try { return await writeChanges(changes, options); }
      catch (error) {
        if (error.code !== 'STALE' || attempt === 2 || options.protectSources) throw error;
        const latest = await readVault(db);
        if (!sameVault(latest) || latest.clock === revision) throw error;
        const state = await materialize(latest.ops, key);
        // A new editor draft has not reached the log at this point.
        if (current && notes.has(current) && !notes.get(current).stamps?.kind && !state.notes.has(current)) {
          state.notes.set(current, notes.get(current));
        }
        notes = state.notes;
        revision = latest.clock;
        clock = Math.max(clock, state.maxClock, revision || 0);
        render();
      }
    }
  });
}
async function writeChanges(changes, options) {
  if (Object.hasOwn(options, 'previewRevision') && options.previewRevision !== revision) throw staleWrite();
  let expectedIds;
  if (options.protectSources) {
    const ops = await allOps(db);
    const state = await materialize(ops, key);
    const currentLinks = indexLinks(state.notes);
    if (changes.some(change => currentLinks.has(change.id) || focusTimer.active(change.id))) {
      throw Object.assign(new Error('A new task references this source'), { code: 'STALE' });
    }
    expectedIds = ops.map(op => op.id);
    clock = Math.max(clock, state.maxClock);
  }
  const editing = options.editorText;
  if (editing && retryEdits.has(editing)) changes[0].fields = { ...retryEdits.get(editing), ...changes[0].fields };
  if (editing && editorBaseline && editing === current) {
    const previous = notes.get(editing);
    const modified = Object.keys(changes[0].fields).filter(name => name === 'title' || name === 'body');
    // A remote save can refresh the list while the caret is in this editor.
    // Never let the next keystroke silently overwrite the newer text.
    if (editorConflict || [...modified, 'deleted', 'purged'].some(name => {
      const before = editorBaseline.stamps?.[name], after = previous?.stamps?.[name];
      return before?.clock !== after?.clock || before?.actor !== after?.actor;
    })) {
      editorConflict = true;
      throw staleWrite();
    }
  }
  const batch = await prepareChanges(notes, changes, key, actor, clock);
  const { meta, expectedMeta, expected, remember } = options;
  const updates = { ...meta };
  let undo;
  if (remember) {
    undo = { at: Date.now(), entries: Array.from(batch.next, ([id, note]) => ({ id, stamps: note.stamps })) };
    updates.aiUndo = await encryptValue(key, undo);
  }
  const purge = options.purge && purgeSet(new Set(batch.next.keys()), notes, notes);
  const blobs = [];
  for (const { id, payload } of options.attachments || []) {
    blobs.push({ id, ciphertext:await encryptValue(key, payload), localPending:true });
  }
  await commitOps(db, batch.ops, {
    ...vaultGuard(), expected, expectedIds, purge, blobs,
    meta: { ...updates, clock: batch.clock }, expectedMeta: { ...expectedMeta, clock: revision }
  });
  clock = revision = batch.clock;
  if ('aiUndo' in updates) { undoCipher = updates.aiUndo ?? undefined; aiUndo = undo; }
  if ('memoDraft' in updates) memoDraft = updates.memoDraft ?? undefined;
  for (const [id, note] of batch.next) {
    notes.set(id, purge ? { ...emptyNote(id), purged: true, stamps: { purged: note.stamps.purged } } : note);
  }
  $('save-state').textContent = '已保存在本机';
  if (editing) {
    retryEdits.delete(editing);
    if (editing === current) {
      $('retry-save').hidden = true;
      if (editorBaseline) {
        const stamps = { ...editorBaseline.stamps };
        for (const name of Object.keys(changes[0].fields)) stamps[name] = notes.get(editing).stamps[name];
        editorBaseline = { ...editorBaseline, stamps };
      }
    }
  }
  if (purge || [...batch.next.values()].some(note => noteKind(note) === 'todo')) {
    queueReminderSync();
    if (!options.fromCalendar) macDesktop?.changed();
  }
  if (!editing || 'kind' in changes[0].fields || !updateEditorCard(editing)) render();
  scheduleSync();
  return batch.next;
}
function saveFields(id, fields, options) {
  return saveChanges([{ id, fields }], options);
}
function scheduleSync() {
  if (!server) { status('仅本机'); return; }
  clearTimeout(syncTimer);
  if (!syncing) status('等待同步');
  syncTimer = setTimeout(sync, 1200);
}
async function changeNote(id, field, value) {
  const fields = {};
  if (draftId === id) {
    if (field !== 'title' && field !== 'body') {
      notes.get(id)[field] = value;
      render();
      return;
    }
    if (!String(value).trim()) return;
    draftId = null;
    draftUntouched = false;
    $('create-mindmap-inline').hidden = true;
    const draft = notes.get(id);
    fields.kind = draft.kind;
    if (draft.folder) fields.folder = draft.folder;
    if (draft.pinned) fields.pinned = true;
    if (draft.background !== 'paper') fields.background = draft.background;
  }
  fields[field] = value;
  if (field !== 'updatedAt') fields.updatedAt = Date.now();
  const editorText = current === id && !$('editor').hidden && (field === 'title' || field === 'body');
  try {
    await saveFields(id, fields, { editorText: editorText && id });
  } catch (error) {
    if (editorText) {
      retryEdits.set(id, { ...retryEdits.get(id), ...fields });
      $('retry-save').textContent = editorConflict ? '内容冲突，另存副本' : '保存失败，点击重试';
      $('retry-save').hidden = false;
      $('save-state').textContent = failureText(error);
      return;
    }
    $('save-state').textContent = failureText(error);
    toast(failureText(error));
    throw error;
  }
  if (current === id) {
    const note = notes.get(id);
    $('edit-date').textContent = editDate(note.updatedAt, editorLength());
  }
}
$('retry-save').onclick = async () => {
  const id = current;
  if (!retryEdits.has(id)) return;
  $('retry-save').disabled = true;
  try {
    if (editorConflict) {
      const copy = crypto.randomUUID();
      await saveFields(copy, {
        kind: 'note', title: ($('note-title').value || t('未命名笔记')) + ' · ' + t('副本'),
        body: serializeMarkdown($('note-body')), folder: editorBaseline.folder || '',
        background: editorBaseline.background, updatedAt: Date.now()
      }, { expected: new Map() });
      retryEdits.delete(id);
      openEditor(copy);
      toast('已另存为副本，原笔记已保留');
    } else await saveFields(id, { updatedAt: Date.now() }, { editorText: id });
  }
  catch (error) { toast(failureText(error)); }
  finally { $('retry-save').disabled = false; }
};
function pendingMemoSave() {
  return postingMemo || savingMemoEdit || captureImages.busy || editImages.busy ||
    (savedDraftImages && savedDraftImages !== captureImages.images);
}
window.addEventListener('beforeunload', event => {
  if (retryEdits.size || attachmentSaves.size || pendingMemoSave()) {
    event.preventDefault();
    event.returnValue = true;
  }
});
function discardDraft() {
  if (draftId) notes.delete(draftId);
  draftId = null;
  draftUntouched = false;
}
function createNote() {
  const id = crypto.randomUUID();
  discardDraft();
  draftId = id;
  draftUntouched = true;
  const folder = systemViews.has(view) ? '' : view;
  notes.set(id, { ...emptyNote(id), folder, updatedAt: Date.now() });
  openEditor(id);
  $('create-mindmap-inline').hidden = false;
  $('note-title').focus();
}
function convertDraftToMindmap() {
  const note = notes.get(draftId);
  if (!draftId || !draftUntouched || !note || note.title || note.body || attachmentSaves.size) return;
  const id = draftId;
  note.kind = 'mindmap';
  draftUntouched = false;
  $('editor').hidden = true;
  current = id;
  openMindmapEditor(null, null, id, true);
}
function fitCapture() {
  const input = $('memo-input');
  if ($('capture').hidden) return;
  input.style.height = 'auto';
  input.style.height = Math.min(210, input.scrollHeight) + 'px';
}
function updateMemoSubmit() {
  const empty = !$('memo-input').value.trim() && !captureImages.images.length;
  $('memo-submit').disabled = postingMemo || captureImages.busy || empty;
  $('memo-plan').hidden = empty;
  $('memo-plan').disabled = postingMemo || captureImages.busy;
  $('memo-add-image').disabled = postingMemo;
  $('capture').classList.toggle('writing', !empty || captureImages.busy);
}
function persistDraft() {
  const text = $('memo-input').value;
  const images = captureImages.images;
  updateMemoSubmit();
  fitCapture();
  if (draftConflict) return;
  $('draft-status').textContent = '';
  enqueueWrite(async () => {
    if ($('memo-input').value !== text || images !== captureImages.images || draftConflict) return;
    // The small draft ciphertext guards both entries. Never encrypt megabytes
    // on each keystroke or put unsubmitted photos in the upload queue.
    const draft = images.length ? { text, imageCount:images.length } : text;
    const encrypted = draft ? await encryptValue(key, draft) : null;
    const meta = { memoDraft:encrypted };
    if (images !== savedDraftImages) meta.memoDraftImages = images.length ? await encryptValue(key, images) : null;
    await commitOps(db, [], { ...vaultGuard(), expectedMeta: { memoDraft }, meta });
    memoDraft = encrypted ?? undefined;
    savedDraftImages = images;
    if ($('memo-input').value === text && images === captureImages.images) $('draft-status').textContent = draft ? '草稿已保存在本机' : '';
  }).catch(error => {
    draftConflict = error.code === 'STALE';
    $('draft-status').textContent = draftConflict ? '其他窗口已有草稿，本次输入请及时保存' : '草稿未保存，请重试';
  });
}
async function changeMemo(note, field, value) {
  try {
    await saveFields(note.id, { [field]: value }, { expected: new Map([[note.id, note.stamps]]) });
    if (field === 'background' || field === 'deleted') {
      const saved = notes.get(note.id);
      toast(t(field === 'deleted' ? '已移至回收站' : memoFiled(saved) ? '已整理' : '已放回收件箱'), '撤销', () =>
        saveFields(note.id, { [field]: note[field] }, { expected: new Map([[note.id, saved.stamps]]) }));
    }
    return true;
  } catch (error) {
    if ($('memo-dialog').open) $('memo-error').textContent = failureText(error);
    else toast(failureText(error));
    return false;
  }
}
function updateMemoEdit() {
  const input = $('memo-edit-text');
  input.readOnly = !!memoOriginal?.deleted || savingMemoEdit;
  $('memo-edit-add-image').disabled = savingMemoEdit;
  $('memo-form').querySelector('[type=submit]').disabled = input.readOnly || editImages.busy ||
    (!input.value.trim() && !editImages.images.length);
}
function openMemoEditor(id) {
  const note = notes.get(id);
  if (!note) return;
  editingMemoId = id;
  memoOriginal = note;
  const { text, images } = memoParts(note.body);
  $('memo-edit-text').value = text;
  editImages.reset(images, !!note.deleted);
  updateMemoEdit();
  $('memo-error').textContent = '';
  $('memo-restore').hidden = !note.deleted;
  $('memo-unarchive').hidden = note.deleted || !note.archived;
  $('memo-form').querySelector('[type=submit]').hidden = !!note.deleted;
  $('memo-dialog').showModal();
  if (!note.deleted) $('memo-edit-text').focus();
}
async function submitMemo(plan = false) {
  const input = $('memo-input');
  if (postingMemo || captureImages.busy) return;
  const { body, attachments } = composeMemo(input.value, captureImages.images);
  if (!body) return;
  const id = crypto.randomUUID();
  postingMemo = true;
  input.readOnly = true;
  updateMemoSubmit();
  try {
    await writeQueue;
    const fields = { kind: 'memo', body, updatedAt: Date.now() };
    const cleanup = draftConflict ? {} : { expectedMeta: { memoDraft }, meta: { memoDraft: null, memoDraftImages:null } };
    // A draft in another tab should survive even when this capture is posted.
    try { await saveFields(id, fields, { ...cleanup, attachments }); }
    catch (error) {
      if (error.code !== 'STALE' || draftConflict) throw error;
      await saveFields(id, fields, { attachments });
    }
    input.value = '';
    captureImages.reset();
    savedDraftImages = captureImages.images;
    $('draft-status').textContent = '';
    draftConflict = localIssues.has('memoDraft') || localIssues.has('memoDraftImages');
    memoDraft = undefined;
    if (tab === 'memos') {
      memoFilter = 'all';
      clearSearch();
    }
    if (plan) openTodoEditor(null, notes.get(id));
    else toast(t('已存为随笔'), '查看', () => openMemoEditor(id));
  } catch (error) {
    $('draft-status').textContent = failureText(error);
  } finally {
    postingMemo = false;
    input.readOnly = false;
    updateMemoSubmit();
    fitCapture();
  }
}
function focusTodoEditInput(row) {
  const input = row?.querySelector('input[type=text]');
  if (!input) return;
  input.focus();
  input.scrollIntoView({ block: 'nearest' });
}
function addTodoEditItem(item = { text: '', done: false }, position = {}) {
  const row = document.createElement('div');
  row.className = 'todo-edit-row';
  const insert = document.createElement('button');
  insert.type = 'button';
  insert.className = 'todo-edit-insert';
  insert.setAttribute('aria-label', '在上方插入一项');
  insert.title = '在上方插入一项';
  insert.append(icon('plus'));
  insert.onclick = () => focusTodoEditInput(addTodoEditItem(undefined, { before: row }));
  const check = document.createElement('input');
  check.type = 'checkbox';
  check.checked = item.done;
  check.setAttribute('aria-label', '完成此项');
  const input = document.createElement('input');
  input.type = 'text';
  input.value = item.text;
  input.placeholder = '输入待办，回车添加下一项';
  input.setAttribute('aria-label', '待办内容');
  input.onpaste = event => {
    const copied = event.clipboardData?.getData('text/plain');
    if (!copied || !/[\r\n]/.test(copied)) return;
    const lines = taskLines(copied);
    if (lines.length < 2) return;
    event.preventDefault();
    if (lines.length > 150) { $('todo-error').textContent = t('一次最多粘贴 150 项，请分段粘贴'); return; }
    const prefix = input.value.slice(0, input.selectionStart), suffix = input.value.slice(input.selectionEnd);
    const first = lines.shift();
    input.value = prefix + first.text;
    if (!prefix && !suffix) check.checked = first.done;
    lines.at(-1).text += suffix;
    let previous = row;
    for (const item of lines) previous = addTodoEditItem(item, { after: previous });
    focusTodoEditInput(previous);
    $('todo-error').textContent = '';
  };
  const removeStep = () => {
    const target = row.previousElementSibling || row.nextElementSibling;
    if (target) { row.remove(); syncTodoEditorLayout(); focusTodoEditInput(target); }
    else { input.value = ''; check.checked = false; input.focus(); }
  };
  const deleteEmptyStep = event => {
    if (input.value || event.isComposing || !event.cancelable || $('todo-edit-items').children.length < 2) return;
    event.preventDefault();
    $('first-step').hidden = true;
    removeStep();
  };
  // Mobile keyboards may send only beforeinput, without a Backspace keydown.
  input.onbeforeinput = event => {
    if (event.inputType === 'deleteContentBackward') deleteEmptyStep(event);
  };
  input.onkeydown = event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.altKey && ['ArrowUp','ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const up = event.key === 'ArrowUp';
      const target = up ? row.previousElementSibling : row.nextElementSibling;
      if (target) { if (up) target.before(row); else target.after(row); focusTodoEditInput(row); }
      return;
    }
    if (event.key === 'Enter' && !event.defaultPrevented) { event.preventDefault(); focusTodoEditInput(addTodoEditItem(undefined, { after: row })); }
    else if (event.key === 'Backspace') deleteEmptyStep(event);
  };
  const remove = button(t('删除此项'), removeStep, 'icon-button remove-step', 'close', true);
  row.append(insert, check, input, remove);
  if (position.after) $('first-step').hidden = true;
  if (position.before) position.before.before(row);
  else if (position.after) position.after.after(row);
  else $('todo-edit-items').append(row);
  syncTodoEditorLayout();
  return row;
}
function syncTodoEditorLayout() {
  const title = $('todo-title');
  const first = $('todo-edit-items').querySelector('input[type=text]')?.value.trim() || '';
  title.hidden = $('todo-edit-items').children.length < 2 && (!title.value.trim() || title.value.trim() === first);
  $('todo-dialog').classList.toggle('checklist', !title.hidden);
}
function dayOptions(node, field, time, plan) {
  field.value = plan.day;
  time.value = plan.time;
  const clear = time.parentElement.querySelector('.time-clear');
  const days = [['', '不指定'], [dayKey(), '今天'], [shiftDay(dayKey(), 1), '明天']];
  const refresh = () => {
    for (const item of node.children) item.setAttribute('aria-pressed', String(item.dataset.day === field.value));
    time.disabled = !field.value;
    if (time.disabled && !field.validity.badInput) time.value = '';
    clear.hidden = time.disabled || (!time.value && !time.validity.badInput);
  };
  node.replaceChildren(...days.map(([day, label]) => {
    const choice = button(t(label), () => { field.value = day; refresh(); });
    choice.dataset.day = day;
    return choice;
  }));
  clear.onclick = () => { time.value = ''; refresh(); time.focus(); };
  field.oninput = time.oninput = refresh;
  refresh();
}
function validSchedule(day, time) {
  // WebKit can report an invalid empty time after reusing a previously filled
  // picker even when validity.valid is true. Only report real input errors.
  for (const field of [day, time]) {
    if (!field.validity.valid) { field.reportValidity(); return false; }
  }
  return !day.value || validDay(day.value);
}
function undoTask(note, saved, fields, message) {
  const reverse = note ? Object.fromEntries(Object.keys(fields).map(name => [name, note[name]])) : { deleted: true, updatedAt: Date.now() };
  toast(t(message), '撤销', () => saveFields(saved.id, reverse, { expected: new Map([[saved.id, saved.stamps]]) }));
}
async function toggleTasks(note, items) {
  const fields = taskFields(note, { items });
  try {
    const saved = await saveFields(note.id, fields, { expected: new Map([[note.id, note.stamps]]) });
    const task = saved.get(note.id);
    undoTask(note, task, fields, todoDone(task) ? '待办已完成' : '待办已更新');
  } catch (error) { render(); toast(failureText(error)); }
}
function assignUnscheduled(day, candidates) {
  chooseUnscheduled(day, candidates, async selected => {
    const expected = new Map(selected.map(note => [note.id, note.stamps]));
    const changes = selected.map(note => ({ id:note.id, fields:{ background:planValue(note, { day }) } }));
    const saved = await saveGroup(changes, { expected });
    const count = selected.length;
    toast(locale() === 'en' ? count + (count === 1 ? ' task scheduled' : ' tasks scheduled') : '已安排 ' + count + ' 项待办', '撤销', () =>
      saveChanges(selected.map(note => ({ id:note.id, fields:{ background:note.background, updatedAt:note.updatedAt } })), {
        expected:new Map([...saved].map(([id, note]) => [id, note.stamps]))
      }));
  }, failureText);
}
function openSchedule(note) {
  const plan = planOf(note);
  $('schedule-title').textContent = note.title;
  $('schedule-error').textContent = '';
  dayOptions($('schedule-options'), $('schedule-date'), $('schedule-time'), plan);
  $('schedule-hint').textContent = t(note.reminderAt ? '不指定计划日时，按提醒日期显示。改期不会更改提醒。' : '计划时间不会发送通知，需要时可单独设置提醒。');
  const submit = $('schedule-save');
  submit.onclick = async () => {
    const day = $('schedule-date').value;
    const time = $('schedule-time').value;
    if (!validSchedule($('schedule-date'), $('schedule-time'))) return;
    if (plan.day === day && plan.time === time) return $('schedule-dialog').close();
    submit.disabled = true;
    try {
      const fields = { background: planValue(note, { day, time }), updatedAt: Date.now() };
      const result = await saveFields(note.id, fields, { expected: new Map([[note.id, note.stamps]]) });
      $('schedule-dialog').close();
      undoTask(note, result.get(note.id), fields, '安排已更新');
    } catch (error) { $('schedule-error').textContent = failureText(error); }
    finally { submit.disabled = false; }
  };
  $('schedule-dialog').showModal();
}
$('schedule-cancel').onclick = () => $('schedule-dialog').close();
function reminderInput(when) {
  return when ? new Date(when - new Date(when).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
}
function taskEditorState() {
  const items = [...$('todo-edit-items').children].map(row => ({
    done: row.querySelector('input[type=checkbox]').checked,
    text: row.querySelector('input[type=text]').value.trim()
  })).filter(item => item.text);
  const reminder = $('todo-reminder').value;
  // Keep the original instant (including seconds and DST offset) when only
  // the plan changed. The reminder picker itself has minute precision.
  const prior = todoOriginal?.reminderAt || 0;
  return {
    items, sourceId:todoSourceId, title: $('todo-title').hidden ? '' : $('todo-title').value.trim(), day: $('todo-day').value,
    time: $('todo-time').value, location: $('todo-location').value.trim(),
    importance: $('todo-importance').querySelector(':checked').value,
    urgency: $('todo-urgency').querySelector(':checked').value,
    reminderAt: reminder === reminderInput(prior) ? prior : reminder ? new Date(reminder).getTime() : 0,
    reminderRule: todoReminderRule, reminderLunar: todoReminderLunar
  };
}
let initialTaskState = '';
function requestTaskClose() {
  if ($('todo-done').disabled) return;
  if (JSON.stringify(taskEditorState()) === initialTaskState || confirm(t('要放弃未保存的待办修改吗？'))) $('todo-dialog').close();
}
function showTaskSource() {
  const origin = todoSource || availableSource(todoSourceId);
  const box = $('todo-source');
  box.hidden = !todoSourceId;
  $('link-source').hidden = !!todoSourceId || !!todoOriginal?.deleted;
  box.replaceChildren();
  if (box.hidden) return;
  const heading = el('div', 'source-heading');
  heading.append(el('strong', '', t(!origin ? '来源已移除' : noteKind(origin) === 'memo' ? '来自随笔' : '来自笔记')));
  if (!todoOriginal?.deleted) heading.append(button(t('更换来源'), linkTask, 'change-source'));
  box.append(heading);
  if (origin) box.append(userText(sourceLabel(origin)));
}
function linkTask() {
  const choices = Array.from(notes.values()).filter(note => availableSource(note.id));
  chooseSource(choices, todoSourceId, previewBody, source => {
    todoSource = source;
    todoSourceId = source?.id || '';
    showTaskSource();
  });
}
$('link-source').onclick = linkTask;
function openTodoEditor(id = null, source = null, selection = '') {
  const note = id ? notes.get(id) : null;
  if (id && (!note || note.purged)) return;
  editingTodoId = id;
  todoOriginal = note;
  todoSource = source;
  const plan = planOf(note);
  todoSourceId = source?.id || plan.sourceId;
  showTaskSource();
  $('todo-dialog-heading').textContent = note ? '编辑待办' : source ? '转为待办' : '新建待办';
  $('todo-error').textContent = '';
  $('todo-edit-items').replaceChildren();
  let items = note ? todoItems(note) : [];
  let title = note?.title || '';
  const extra = source && noteKind(source) === 'memo' && links.has(source.id);
  let firstLine = '';
  if (source && !extra) ({ items, title, firstLine = '' } = suggestTask(source, previewBody(source.body), selection));
  $('first-step').hidden = !firstLine;
  if (!items.length && title) items.push({ text: title, done: false });
  $('todo-title').value = items.length === 1 && title === items[0].text ? '' : title;
  for (const item of items.length ? items : [{ text: '', done: false }]) addTodoEditItem(item);
  syncTodoEditorLayout();
  if (firstLine) {
    const toggle = $('first-step');
    let included = true;
    const update = () => { toggle.textContent = t(included ? '首行改作标题' : '首行也算待办'); };
    update();
    toggle.onclick = () => {
      const head = $('todo-edit-items').firstElementChild;
      if (included) {
        $('todo-title').value = firstLine;
        head.remove();
      } else {
        $('todo-title').value = '';
        addTodoEditItem({ text:firstLine, done:false }, { before:head });
      }
      included = !included;
      syncTodoEditorLayout();
      update();
    };
  }
  if (!note) {
    plan.day = tab === 'todos' && calendarMode ? calendarDay :
      tab === 'todos' && planFilter === 'unscheduled' ? '' : dayKey();
  }
  dayOptions($('day-options'), $('todo-day'), $('todo-time'), plan);
  $('todo-location').value = plan.location;
  levelOptions($('todo-importance'), plan.importance);
  levelOptions($('todo-urgency'), plan.urgency);
  $('todo-reminder').value = reminderInput(note?.reminderAt);
  todoReminderRule = note?.reminderRule || 'none';
  todoReminderLunar = !!note?.reminderLunar;
  updateTodoDateText();
  $('start-focus').hidden = !note || note.archived || note.deleted || todoDone(note);
  $('focus-label').textContent = note && focusTimer.active(note.id) ? '查看计时' : '专注 25 分钟';
  $('todo-archive').hidden = !note || note.deleted;
  $('todo-archive').textContent = note?.archived ? '取消归档' : '归档';
  $('todo-delete').hidden = !note || note.deleted;
  $('todo-restore').hidden = !note?.deleted;
  initialTaskState = JSON.stringify(taskEditorState());
  $('todo-dialog').showModal();
  updateTodoViewport();
  const focus = $('todo-edit-items').querySelector('input[type=text]');
  if (!note) { focus?.focus(); if (source && focus) focus.select(); }
  else $('todo-close').focus({ preventScroll: true });
  $('todo-dialog').querySelector('.todo-scroll').scrollTop = 0;
}
function updateTodoDateText() {
  const value = $('todo-reminder').value;
  $('todo-date-text').textContent = value ? todoReminderText(new Date(value).getTime(), todoReminderRule, todoReminderLunar) : t('设置提醒');
}
function localNotifications() {
  if (macDesktop?.notifications) return macDesktop.notifications;
  const capacitor = window.Capacitor;
  if (!capacitor?.isNativePlatform?.()) return null;
  if (capacitor.Plugins?.LocalNotifications) return capacitor.Plugins.LocalNotifications;
  if (typeof capacitor.nativePromise !== 'function') return null;
  return Object.fromEntries(['checkPermissions', 'requestPermissions', 'checkExactNotificationSetting', 'changeExactNotificationSetting', 'getPending', 'cancel', 'schedule']
    .map(method => [method, (options = {}) => capacitor.nativePromise('LocalNotifications', method, options)]));
}
async function requestExactAlarmIfNeeded() {
  const plugin = localNotifications();
  if (!plugin?.checkExactNotificationSetting || exactAlarmSettingRequested) return;
  try {
    if ((await plugin.checkExactNotificationSetting()).exact_alarm !== 'granted') {
      exactAlarmSettingRequested = true;
      toast('请允许精确闹钟，以便准时提醒');
      await plugin.changeExactNotificationSetting();
      queueReminderSync();
    }
  } catch (error) { console.warn('无法打开精确提醒设置', error); }
}
async function ensureNotificationPermission() {
  const plugin = localNotifications();
  if (!plugin) return !window.Capacitor?.isNativePlatform?.();
  try {
    const status = await plugin.checkPermissions();
    if (status.display === 'granted') return true;
    const requested = await plugin.requestPermissions();
    if (requested.display === 'granted') return true;
    toast('请允许通知权限后再设置提醒');
  } catch (error) { console.warn(error); toast('无法启用系统通知'); }
  return false;
}
async function reconcileTodoNotifications() {
  const plugin = localNotifications();
  if (!plugin || !key || (await plugin.checkPermissions()).display !== 'granted') return;
  if (!plugin.replace) {
    const pending = (await plugin.getPending()).notifications || [];
    const previous = pending.filter(notification => notification.extra?.surgeTodoId);
    if (previous.length) await plugin.cancel({ notifications: previous.map(notification => ({ id: notification.id })) });
  }
  // Build notification text once per task. Only its title is shown on the
  // lock screen, alongside time and progress. Keep source and step text private.
  const upcoming = [...notes.values()].flatMap(note => {
    if (!note.reminderAt || note.deleted || note.purged || note.archived || noteKind(note) !== 'todo') return [];
    const items = todoItems(note);
    const completed = items.filter(item => item.done).length;
    if (completed === items.length) return [];
    const label = todoIsChecklist(note, items)
      ? t('待办清单提醒') + ' · ' + t('已完成') + ' ' + completed + '/' + items.length
      : t('待办提醒');
    return reminderOccurrences(note.reminderAt, note.reminderRule || 'none', !!note.reminderLunar)
      .map(when => ({ note, when, label }));
  }).sort((a, b) => a.when - b.when).slice(0, 500);
  const used = new Set();
  const time = new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const notifications = upcoming.map(({ note, when, label }) => {
    let id = reminderNotificationId(note.id, when);
    while (used.has(id)) id = id === 2147483647 ? 1 : id + 1;
    used.add(id);
    return {
      id, title: note.title?.trim() || t('未命名待办'), body: label + ' · ' + time.format(when),
      smallIcon: 'ic_surge_task', iconColor: '#30527E',
      schedule: { at: new Date(when), allowWhileIdle: true },
      autoCancel: true, extra: { surgeTodoId: note.id }
    };
  });
  if (plugin.replace) return plugin.replace(notifications);
  for (let index = 0; index < notifications.length; index += 50) await plugin.schedule({ notifications: notifications.slice(index, index + 50) });
}
function dispatchReminders() {
  clearTimeout(notificationSyncTimer);
  notificationSyncTimer = null;
  notificationSync = notificationSync.catch(() => {}).then(reconcileTodoNotifications).catch(error => {
    console.warn('待办通知调度失败', error);
    if (macDesktop) toast(locale() === 'en' ? 'Cannot schedule reminders. Check notification settings.' : '无法安排待办提醒，请检查通知设置。');
  });
}
function queueReminderSync() {
  if (!localNotifications()) return;
  clearTimeout(notificationSyncTimer);
  notificationSyncTimer = setTimeout(dispatchReminders, 400);
}
function renderReminderCalendar() {
  const year = reminderMonth.getFullYear(), month = reminderMonth.getMonth();
  $('reminder-month-label').textContent = new Intl.DateTimeFormat(locale(), { year: 'numeric', month: 'long' }).format(reminderMonth);
  const days = [];
  for (let index = 0; index < (new Date(year, month, 1).getDay() + 6) % 7; index++) days.push(document.createElement('span'));
  const count = new Date(year, month + 1, 0).getDate();
  for (let day = 1; day <= count; day++) {
    const date = new Date(year, month, day);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'reminder-day';
    button.classList.toggle('selected', date.toDateString() === reminderSelectedDate.toDateString());
    const number = document.createElement('span');
    number.textContent = String(day);
    button.append(number);
    if ($('reminder-lunar').checked) {
      const lunar = document.createElement('small');
      lunar.textContent = lunarDayLabel(date);
      button.append(lunar);
    }
    button.onclick = () => { reminderSelectedDate = date; renderReminderCalendar(); };
    days.push(button);
  }
  $('reminder-days').replaceChildren(...days);
}
function openReminderDialog() {
  const value = $('todo-reminder').value;
  const later = $('todo-day').value;
  const time = $('todo-time').value;
  const planned = later && time && new Date(later + 'T' + time);
  const selected = value ? new Date(value) : planned > Date.now() ? planned :
    later && later > dayKey() ? new Date(later + 'T09:00:00') : new Date(Date.now() + 10 * 60000);
  selected.setSeconds(0, 0);
  reminderSelectedDate = new Date(selected.getFullYear(), selected.getMonth(), selected.getDate());
  reminderMonth = new Date(selected.getFullYear(), selected.getMonth(), 1);
  $('reminder-time').value = `${String(selected.getHours()).padStart(2, '0')}:${String(selected.getMinutes()).padStart(2, '0')}`;
  $('reminder-repeat').value = todoReminderRule;
  $('reminder-lunar').checked = todoReminderLunar;
  $('web-reminder-hint').hidden = !!localNotifications();
  $('reminder-clear').hidden = !value;
  $('reminder-error').textContent = '';
  renderReminderCalendar();
  $('reminder-dialog').showModal();
}
// The tombstones, old operations and unshared attachments are changed in one
// transaction. Never discard a file still used in another live or trashed note.
function purgeSet(ids, survivors, prior) {
  if (!ids.size) return;
  const references = note => [...(note?.body || '').matchAll(/surge-blob:([a-f0-9-]{36})/g)].map(match => match[1]);
  const blobs = new Set();
  for (const id of ids) for (const blob of references(prior.get(id))) blobs.add(blob);
  if (blobs.size) for (const note of survivors.values()) {
    if (!note.purged && !ids.has(note.id)) for (const blob of references(note)) blobs.delete(blob);
  }
  return { ids, blobs };
}
async function purgeNotes(ids) {
  const selected = ids.map(id => notes.get(id)).filter(note => note?.deleted && !note.purged);
  if (!selected.length) return;
  const expected = new Map(selected.map(note => [note.id, note.stamps]));
  const changes = selected.map(({ id }) => ({ id, fields: { purged: true } }));
  await saveChanges(changes, { expected, purge: true });
}
function createForTab() {
  if (tab === 'todos') openTodoEditor();
  else if (tab === 'memos') {
    $('memo-input').focus();
    $('capture').scrollIntoView({ block: 'center' });
  } else {
    if (query) clearSearch();
    createNote();
  }
}
function setupEntries() {
  initEntries({
    failure: failureText,
    async saveShared(body) {
      const id = crypto.randomUUID();
      const result = await saveFields(id, { kind: 'memo', body, updatedAt: Date.now() });
      return result.get(id);
    },
    saved(note) { toast(t('已存为随笔'), '查看', () => openMemoEditor(note.id)); },
    plan(note) { openTodoEditor(null, note); },
    tooLong() { toast('分享内容过长，请分段分享'); },
    openRecord(id) {
      const note = notes.get(id);
      if (!note || id === draftId || isFolderRecord(note) || note.deleted || note.purged || note.archived) {
        toast(t('本机没有这条记录，或已移除、归档'));
        return;
      }
      openEditor(id);
    },
    notification(id) {
      const note = notes.get(id);
      if (!note || noteKind(note) !== 'todo' || note.archived || note.deleted || note.purged) {
        toast('这条待办已移除或已归档');
        return;
      }
      openTodoEditor(id);
    },
    navigate(action) {
      query = $('search').value = '';
      if (action === 'today') {
        setTab('todos');
      } else {
        memoFilter = action === 'inbox' ? 'inbox' : 'all';
        setTab('memos');
        if (action === 'capture') createForTab();
      }
    }
  });
}
function updateNoteLinks() {
  const source = availableSource(current);
  $('note-to-task').hidden = !source || !current || (!source.title.trim() && !source.body.trim());
  renderLinks($('note-links'), source ? links.get(current) : null, openTodoEditor);
}
$('note-to-task').onpointerdown = event => {
  if (document.getSelection()?.toString()) event.preventDefault();
};
$('note-to-task').onclick = async () => {
  const selected = document.getSelection();
  const body = $('note-body');
  const snippet = selected && body.contains(selected.anchorNode) && body.contains(selected.focusNode) ? selected.toString().trim() : '';
  if (!await editorReady(current)) return;
  const source = availableSource(current);
  if (source) openTodoEditor(null, source, snippet);
};
function openEditor(id, sourceCard = null) {
  const note = notes.get(id);
  if (!note) return;
  if (noteKind(note) === 'todo') { openTodoEditor(id); return; }
  if (noteKind(note) === 'memo') { openMemoEditor(id); return; }
  current = id;
  if (noteKind(note) === 'mindmap') { openMindmapEditor(null, null, id, true); return; }
  editorBaseline = note;
  editorConflict = false;
  $('retry-save').hidden = true;
  updateNoteLinks();
  closeCategoryPanel();
  $('editor').hidden = false;
  $('editor').dataset.background = backgroundColor(note);
  showEditorMenu();
  hideAttachmentActions();
  $('format-toolbar').hidden = true;
  $('editor-toolbar').hidden = false;
  $('create-mindmap-inline').hidden = !(draftId === id && draftUntouched && !note.title && !note.body);
  $('note-title').value = note.title;
  resizeNoteTitle();
  clearAttachmentUrls();
  renderMarkdown(note.body, $('note-body'));
  updateBodyHint();
  $('note-body').scrollTop = 0;
  $('note-title').scrollTop = 0;
  bodyRange = null;
  resetEditorHistory();
  $('edit-date').textContent = editDate(note.updatedAt, editorLength());
  $('pin-note').replaceChildren(icon('pin'), t(note.pinned ? '取消置顶' : '置顶'));
  $('pin-note').hidden = !!note.archived;
  $('move-note').hidden = !!note.archived;
  $('archive-note').replaceChildren(icon('archive'), t(note.archived ? '取消归档' : '归档'));
  $('archive-note').hidden = note.deleted;
  $('delete-note').hidden = note.deleted;
  $('restore-note').hidden = !note.deleted;
  updateFolderSelect();
  updateEditorViewport();
  renderAttachments(id);
  if (sourceCard && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const card = sourceCard.getBoundingClientRect();
    const box = $('editor').getBoundingClientRect();
    if (card.width && card.height && box.width && box.height) {
      const animation = transitionEditor(card, box, false);
      animation.finished.then(cancelEditorTransition, () => {});
    }
  }
}
function cancelEditorTransition() {
  for (const animation of editorTransition) animation.cancel();
  editorTransition = [];
}
function transitionEditor(card, box, closing) {
  cancelEditorTransition();
  const editor = $('editor');
  // A small movement towards the card preserves the spatial cue without
  // clipping and repainting the whole editor on every animation frame.
  const x = Math.max(-32, Math.min(32, (card.left + card.width / 2 - box.left - box.width / 2) * .08));
  const y = Math.max(-32, Math.min(32, (card.top + card.height / 2 - box.top - box.height / 2) * .08));
  const resting = { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 };
  const departing = { transform: `translate3d(${x}px, ${y}px, 0) scale(.985)`, opacity: 0 };
  const shell = editor.animate(closing ? [resting, departing] : [departing, resting], {
    duration: closing ? 200 : 240,
    easing: closing ? 'ease-in' : 'cubic-bezier(.2, .8, .2, 1)',
    fill: 'forwards'
  });
  editorTransition.push(shell);
  return shell;
}
// Blur commits the active caption. Attachment writes may then queue a
// Markdown save, so drain those writes before checking editor state.
async function editorReady(id) {
  if (!id || id !== current) return false;
  $('note-body').querySelector('.attachment-caption-input')?.blur();
  while (attachmentSaves.size) await Promise.allSettled([...attachmentSaves]);
  await attachmentWriteQueue;
  await writeQueue;
  if (id !== current || editorClosing || attachmentSaves.size) return false;
  const caption = $('note-body').querySelector('.attachment-caption-input');
  if (caption) { caption.focus(); return false; }
  if (retryEdits.has(id)) { showEditorMenu(); $('retry-save').focus(); return false; }
  return true;
}
async function closeEditor() {
  if (editorClosing) return;
  const id = current;
  if (!await editorReady(id)) return;
  showEditorMenu();
  hideAttachmentActions();
  discardDraft();
  current = null;
  render();
  const card = [...$('notes').querySelectorAll('.note-card')].find(item => item.dataset.noteId === id);
  const editor = $('editor');
  function finishClose() {
    if (current) return;
    editor.hidden = true;
    // Drop decrypted URLs, media players, undo snapshots and File references
    // as soon as the transition has finished, even if no other note opens.
    clearAttachmentUrls();
    $('note-body').replaceChildren();
    $('note-title').value = '';
    bodyRange = pickerTarget = cancelledInsertion = editorBaseline = null;
    editorHistory = [];
    editorHistoryIndex = -1;
  }
  const box = editor.getBoundingClientRect();
  const target = card?.getBoundingClientRect();
  if (!target || !target.width || !target.height || !box.width || !box.height || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    cancelEditorTransition();
    finishClose();
    return;
  }
  editorClosing = true;
  const animation = transitionEditor(target, box, true);
  animation.finished.then(() => {
    finishClose();
    cancelEditorTransition();
    editorClosing = false;
  }, () => { editorClosing = false; });
}
function visibleViewport() {
  const viewport = window.visualViewport;
  const layoutHeight = window.innerHeight;
  const visible = Math.min(viewport?.height || layoutHeight, nativeVisibleHeight);
  const offsetTop = viewport?.offsetTop || 0;
  // Android reports physical pixels divided by density. The result can be
  // just under innerHeight with the keyboard fully closed (e.g. 914.29 vs 915).
  const difference = layoutHeight - visible - offsetTop;
  return { layoutHeight, offsetTop, visible, inset: difference > 2 ? difference : 0 };
}
// The editor stays as tall as the layout viewport and reserves the keyboard
// area with padding. Shrinking the full-screen editor instead would expose the
// note list behind it while the keyboard slides in.
function applyKeyboardViewport(element, { layoutHeight, offsetTop, inset }) {
  element.style.top = offsetTop + 'px';
  element.style.height = Math.max(0, layoutHeight - offsetTop) + 'px';
  element.style.setProperty('--keyboard-inset', inset + 'px');
  element.classList.toggle('keyboard-open', inset > 0);
}
let revealFrame;
function revealEditorCaret() {
  // Limit adjustment to the editor. A mobile keyboard, a decoded image or a
  // resized title may move the caret after the browser's own focus scroll.
  cancelAnimationFrame(revealFrame);
  revealFrame = requestAnimationFrame(() => {
    const body = $('note-body'), input = document.activeElement;
    if (!current || !body.contains(input)) return;
    let rect;
    if (input.matches('.attachment-caption-input')) rect = input.getBoundingClientRect();
    else {
      const selected = getSelection();
      if (input !== body || !selected.isCollapsed || !selected.rangeCount || !body.contains(selected.anchorNode)) return;
      const range = selected.getRangeAt(0);
      rect = range.getBoundingClientRect();
      if (!rect.height) {
        const node = range.startContainer;
        const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
        if (element === body) return;
        rect = element.getBoundingClientRect();
      }
    }
    const view = body.getBoundingClientRect();
    if (rect.bottom > view.bottom - 10) body.scrollTop += rect.bottom - view.bottom + 10;
    else if (rect.top < view.top + 8) body.scrollTop -= view.top - rect.top + 8;
  });
}
function updateEditorViewport() {
  applyKeyboardViewport($('editor'), visibleViewport());
  if (attachmentTarget) positionAttachmentActions();
  if ($('editor').classList.contains('keyboard-open')) revealEditorCaret();
}
// Reflow of a panel after Android opens the IME happens after the
// browser's own focus scroll. Move the panel only, preserving page position.
function revealPanelInput() {
  const input = document.activeElement;
  if (!input?.matches('input:not([type=checkbox]), textarea')) return;
  const panel = input.closest('.settings-content,.todo-scroll,.review-body');
  if (!panel || !document.documentElement.classList.contains('ime-visible')) return;
  const view = panel.getBoundingClientRect(), field = input.getBoundingClientRect();
  const next = input.id === 'sync-passphrase' ? $('enable-sync').getBoundingClientRect() : null;
  const bottom = next?.height && next.bottom - field.top + 24 < view.height ? next.bottom : field.bottom;
  if (bottom + 12 > view.bottom) panel.scrollTop += bottom + 12 - view.bottom;
  else if (field.top < view.top + 10) panel.scrollTop -= view.top + 10 - field.top;
}
document.addEventListener('focusin', () => {
  if (document.documentElement.classList.contains('ime-visible')) requestAnimationFrame(revealPanelInput);
});
function updateTodoViewport() {
  const { visible, inset, offsetTop } = visibleViewport();
  const root = document.documentElement;
  root.classList.toggle('ime-visible', inset > 0);
  root.classList.toggle('ime-compact', inset > 0 && visible < 260);
  root.style.setProperty('--visible-height', visible + 'px');
  root.style.setProperty('--viewport-offset', offsetTop + 'px');
  root.style.setProperty('--viewport-bottom', inset + 'px');
  if (inset && document.activeElement?.closest('.settings-content,.todo-scroll,.review-body')) requestAnimationFrame(revealPanelInput);
  if (!$('todo-dialog').open) return;
  $('todo-dialog').style.bottom = inset + 'px';
  const safe = edge => parseFloat(getComputedStyle(root).getPropertyValue('--safe-' + edge)) || 0;
  const margin = root.classList.contains('native-app') ? safe('top') + (inset ? 0 : safe('bottom')) + 12 : 20;
  $('todo-dialog').style.maxHeight = Math.min(Math.max(0, visible - margin), 760) + 'px';
}
window.surgeSetVisibleHeight = (height, top, bottom, left, right) => {
  const root = document.documentElement;
  for (const [edge, value] of Object.entries({ top, bottom, left, right })) {
    if (Number.isFinite(value) && value >= 0) root.style.setProperty('--safe-' + edge, value + 'px');
  }
  nativeVisibleHeight = Number.isFinite(height) && height > 0 ? height : Infinity;
  updateEditorViewport();
  updateMindmapViewport();
  updateTodoViewport();
};
async function sync(forReset=false) {
  if(connecting || (resetting && forReset!==true)) return;
  if (!server || !token || !key) return;
  if (syncing) { syncQueued = true; return; }
  syncing = true;
  let completed = false;
  status('正在同步…');
  try {
    await writeQueue;
    const batch = await readSyncBatch(db);
    if (!sameVault(batch)) {
      status('同步口令已变更，请重新打开应用','error');
      return false;
    }
    for (const blob of batch.pendingBlobs) {
      await uploadBlob(server, token, blob, sessionSalt);
      await putBlobs(db, [{ ...blob, localPending: false }], vaultGuard());
    }
    const { pending, blocked } = planUploads(batch.ops);
    syncWarning(blocked);
    // IndexedDB returns random operation IDs. Send members before their
    // archive marker, including when a logical batch spans HTTP requests.
    pending.sort((a, b) => a.clock - b.clock);
    const result = await exchange(server, token, cursor, pending.map(cleanOp), sessionSalt);
    // Serialize only the local merge. Edits can continue during network I/O.
    await enqueueWrite(async () => {
      const snapshot = await readVault(db);
      if (!sameVault(snapshot)) throw staleWrite();
      const latest = snapshot.ops;
      const known = new Set(latest.map(op => op.id));
      const fresh = result.ops.filter(op => !known.has(op.id));
      const nextState = fresh.length || snapshot.clock !== revision ? await materialize([...latest, ...fresh], key) : null;
      const nextClock = fresh.length ? Math.max((snapshot.clock || 0) + 1, nextState.maxClock) : snapshot.clock;
      const purgedIds = new Set(nextState ? [...nextState.notes.values()].filter(note => note.purged).map(note => note.id) : []);
      const confirmed = pending.filter(op => known.has(op.id)).map(op => ({ ...op, localPending: false }));
      await commitOps(db, [...confirmed, ...fresh.filter(op => !purgedIds.has(op.noteId) || op.field === 'purged')], {
        ...vaultGuard(), purge: purgeSet(purgedIds, nextState?.notes, notes),
        expectedMeta: { clock: snapshot.clock, cursor: snapshot.cursor },
        meta: { cursor: result.cursor, ...(fresh.length && { clock: nextClock }) }
      });
      revision = nextClock;
      cursor = result.cursor;
      if (nextState) {
        for (const id of purgedIds) {
          const stamp = nextState.notes.get(id).stamps.purged;
          nextState.notes.set(id, { ...emptyNote(id), purged: true, stamps: { purged: stamp } });
        }
        if (draftId && notes.has(draftId)) nextState.notes.set(draftId, notes.get(draftId));
        notes = nextState.notes;
        clock = Math.max(clock, nextState.maxClock, revision || 0);
        render();
        queueReminderSync();
        macDesktop?.changed();
        if (current && !retryEdits.has(current) && !attachmentSaves.size && !$('editor').hidden &&
          !$('editor').contains(document.activeElement) && !document.querySelector('dialog[open]')) openEditor(current);
      }
    });
    completed = true;
  } catch (error) {
    if (error.name === 'OperationError' || error.code==='VAULT_CHANGED') {
      server = null;
      token = null;
      localStorage.setItem('surge-sync-enabled', '0');
      $('settings-sync-state').textContent='未开启';
      $('disable-sync').hidden=$('reset-sync').hidden=true;
      status('同步密钥不匹配', 'error');
      if(error.code==='VAULT_CHANGED') toast('同步口令已变更，请在设置中输入新口令并重新连接');
    } else {
      status(navigator.onLine ? '同步失败' : '离线可用', navigator.onLine ? 'error' : '');
    }
    console.warn(error);
  } finally {
    // Edits and attachments created while this sync was running were never in
    // its upload batch. Keep going so an image is not shown as synced while it
    // still only exists on this device.
    let pending = false;
    if (completed) {
      try {
        const remaining = await readSyncBatch(db);
        if (!sameVault(remaining)) throw staleWrite();
        const queue = planUploads(remaining.ops);
        pending = queue.pending.length > 0 || remaining.pendingBlobs.length > 0;
        syncWarning(queue.blocked);
        if (!server) status('仅本机');
        else if (queue.blocked.size) status('部分仅在本机', 'error');
        else if (pending) status('等待同步');
        else {
          status('已同步', 'online');
          if (queue.retained.length) $('sync-details-status').textContent = t('已同步，过长的旧版本仅保存在本机。');
        }
      } catch (error) {
        completed = false;
        status('同步失败', 'error');
        console.warn(error);
      }
    }
    syncing = false;
    if (completed && (pending || syncQueued)) scheduleSync();
    syncQueued = false;
  }
  return completed;
}
async function readLocal(value, name, validate) {
  if (!value) return;
  try {
    const decoded = await decryptValue(key, value);
    if (validate(decoded)) return decoded;
  } catch { /* Leave the unreadable ciphertext untouched. */ }
  localIssues.add(name);
}
async function activateVault(snapshot) {
  const { ops, deviceKey, folders } = snapshot;
  const state = await materialize(ops, deviceKey);
  key = deviceKey;
  generation = snapshot.generation;
  sessionSalt = snapshot.salt;
  notes = state.notes;
  revision = snapshot.clock;
  clock = Math.max(state.maxClock, revision || 0);
  actor = snapshot.actor;
  if (!actor) {
    actor = crypto.randomUUID();
    try {
      await commitOps(db, [], { ...vaultGuard(), expectedMeta:{ actor:undefined }, meta:{ actor } });
    } catch (error) {
      if (error.code === 'STALE') return activateVault(await readVault(db));
      throw error;
    }
  }
  cursor = snapshot.cursor || 0;
  localIssues.clear();
  if (folders) {
    // Retire the early local catalog in the same transaction as the new
    // category records. Preserve both the empty names and the old ciphertext
    // on failure so reopening under the same key can retry.
    const previous = await readLocal(folders, 'folders', names => Array.isArray(names) && names.every(name => typeof name === 'string'));
    if (previous?.length) {
      const changes = [...new Set(previous)].filter(name => name && !categoryRecords(name).length).map(name => newFolder(name));
      try { await saveGroup(changes, { expectedMeta: { folders }, meta: { folders: null } }); }
      catch (error) {
        if (error.code === 'STALE') return activateVault(await readVault(db));
        localIssues.add('folders');
      }
    }
  }
  server = syncConfigured() ? localStorage.getItem('surge-server') : null;
  token = syncConfigured() ? localStorage.getItem('surge-token') : null;
  memoDraft = snapshot.memoDraft;
  const draft = await readLocal(memoDraft, 'memoDraft', value => typeof value === 'string' ||
    (typeof value?.text === 'string' && Number.isInteger(value.imageCount) && value.imageCount > 0));
  const images = await readLocal(snapshot.memoDraftImages, 'memoDraftImages', value =>
    Array.isArray(value) && value.length === draft?.imageCount && value.every(photo =>
      photo?.kind === 'image' && typeof photo.name === 'string' && typeof photo.data === 'string' && typeof photo.mime === 'string'));
  if (draft?.imageCount && !images) localIssues.add('memoDraftImages');
  draftConflict = localIssues.has('memoDraft') || localIssues.has('memoDraftImages');
  $('memo-input').value = typeof draft === 'string' ? draft : draft?.text || '';
  captureImages.reset(images);
  savedDraftImages = captureImages.images;
  undoCipher = snapshot.aiUndo;
  aiUndo = await readLocal(undoCipher, 'aiUndo', value => Array.isArray(value?.entries) &&
    value.entries.every(entry => typeof entry?.id === 'string' && !!entry.stamps));
  $('local-warning').hidden = !localIssues.size;
  $('setup').hidden = true;
  $('app').hidden = false;
  updateTodoViewport();
  render();
  fitCapture();
  if (draft && !draftConflict) $('draft-status').textContent = '草稿已保存在本机';
  if (localNotifications() && [...notes.values()].some(note => !note.deleted && !note.purged && !note.archived && noteKind(note) === 'todo' && note.reminderAt && todoItems(note).some(item => !item.done))) {
    ensureNotificationPermission().then(allowed => { if (allowed) queueReminderSync(); });
  } else queueReminderSync();
  if (server && token) sync(); else status('仅本机');
  setupEntries();
  if (location.protocol === 'surgenotes:' && window.webkit?.messageHandlers?.surgeMac) {
    try {
      // Bundled only by the Mac app. No Web/Android calendar permissions.
      const { installDesktop } = await import('surgenotes://localhost/desktop.mjs');
      macDesktop = await installDesktop({
        sync, showSettings, setTab, setPlanFilter, createForTab, openTodoEditor, queueReminderSync,
        transaction: calendarTransaction,
        async prepareToQuit() {
          if (current && !await editorReady(current)) return false;
          await writeQueue;
          if (notificationSyncTimer) dispatchReminders();
          await notificationSync;
          if (resetting || connecting || draftConflict || retryEdits.size || pendingInsertions.size || pendingMemoSave()) return false;
          if ($('todo-dialog').open && JSON.stringify(taskEditorState()) !== initialTaskState) return false;
          return !document.querySelector('dialog[open]:not(#todo-dialog)');
        }
      });
      queueReminderSync();
    } catch (error) {
      console.error('Mac integration unavailable', error.name);
      toast('Mac 功能未能启动，请重新打开应用');
    }
  }
}

// Keep the calendar index local and encrypted. Incoming tasks and their
// EventKit IDs must commit together or a retry could duplicate the import.
function calendarTransaction(plan) {
  return enqueueWrite(async () => {
    if (!key || connecting || resetting || $('todo-dialog').open || $('schedule-dialog').open) throw staleWrite();
    const previous = await getMeta(db, 'macCalendar');
    const state = previous === undefined ? null : await decryptValue(key, previous);
    const { changes, next } = await plan(notes, state);
    if (!changes.length && JSON.stringify(state) === JSON.stringify(next)) return;
    const meta = { macCalendar:await encryptValue(key, next) };
    const expectedMeta = { macCalendar:previous };
    if (!changes.length) return commitOps(db, [], { ...vaultGuard(), meta, expectedMeta });
    const expected = new Map(changes.map(({ id }) => [id, notes.get(id)?.stamps]));
    return writeChanges(changes, { expected, meta, expectedMeta, fromCalendar:true });
  });
}
async function bootstrap() {
  db = await openDb();
  setGlass(localStorage.getItem('surge-glass-default-v2') === '1' ? localStorage.getItem('surge-glass') !== '0' : true);
  localStorage.setItem('surge-glass-default-v2', '1');
  const snapshot = await readVault(db);
  if (!snapshot.deviceKey) {
    if (snapshot.ops.length || snapshot.memoDraft || snapshot.memoDraftImages || snapshot.aiUndo || snapshot.macCalendar || snapshot.folders || (snapshot.salt && syncConfigured())) { showLegacy(); return; }
    const deviceKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    try {
      await commitOps(db, [], { expectedMeta: { deviceKey: undefined }, meta: { deviceKey } });
    } catch (error) {
      if (error.code !== 'STALE') throw error;
    }
    return activateVault(await readVault(db));
  }
  await activateVault(snapshot);
}
async function migrateLegacy() {
  $('setup-error').textContent = '';
  try {
    const passphrase = $('passphrase').value;
    if (!passphrase) throw new Error('请输入旧口令');
    const { salt, check, ops, generation } = await readVault(db);
    if (!salt) throw new Error('旧笔记缺少解密盐值');
    const candidateKey = await deriveKey(passphrase, salt);
    if (check && await decryptValue(candidateKey, check) !== vaultMarker) throw new Error('旧口令错误');
    await materialize(ops, candidateKey);
    await commitOps(db, [], { salt, generation, expectedMeta: { deviceKey:undefined }, meta: { deviceKey:candidateKey } });
    $('passphrase').value = '';
    await activateVault(await readVault(db));
  } catch (error) {
    $('setup-error').textContent = error.name === 'OperationError' ? '旧口令错误' : error.message;
  }
}
async function connectSync() {
  if (connecting || resetting) return;
  connecting = true;
  $('enable-sync').disabled = true;
  $('settings-error').textContent = '';
  try {
    if (syncing) throw new Error('请等待当前同步完成');
    if (localIssues.size) throw new Error('本机附加数据无法读取，请保留数据并检查备份。');
    const candidateServer = $('server').value.trim().replace(/\/$/, '');
    const candidateToken = $('token').value.trim();
    const passphrase = $('sync-passphrase').value;
    if (!candidateServer || candidateToken.length < 24 || !passphrase) throw new Error('请填写服务器、令牌和同步口令');
    await writeQueue;
    const info = await fetchInfo(candidateServer);
    const remoteKey = await deriveKey(passphrase, info.salt);
    const remote = await exchange(candidateServer, candidateToken, 0, [], info.salt);
    await materialize(remote.ops, remoteKey);
    await enqueueWrite(async () => {
      const ops = await allOps(db), blobs = await allBlobs(db);
      const migrated = await reencryptOps(ops, key, remoteKey);
      const migratedBlobs = [];
      for (const blob of blobs) migratedBlobs.push({ ...blob, ciphertext: await encryptValue(remoteKey, await decryptValue(key, blob.ciphertext)), localPending: true });
      const { before, after } = await reencryptLocalState(db, key, remoteKey);
      const nextGeneration = crypto.randomUUID();
      await replaceVault(db, migrated, { deviceKey: remoteKey, salt: info.salt, cursor: 0, generation: nextGeneration, ...after }, migratedBlobs,
        { ops: ops.length, blobs: blobs.length, salt: sessionSalt, meta: { ...before, generation } });
      generation = nextGeneration;
      key = remoteKey;
      if (memoDraft === before.memoDraft) memoDraft = after.memoDraft;
      if (undoCipher === before.aiUndo) undoCipher = after.aiUndo;
      sessionSalt = info.salt;
      cursor = 0;
    });
    server = candidateServer;
    token = candidateToken;
    localStorage.setItem('surge-server', server);
    localStorage.setItem('surge-token', token);
    localStorage.setItem('surge-sync-enabled', '1');
    $('sync-passphrase').value = '';
    $('settings-sync-state').textContent = '已开启';
    $('disable-sync').hidden = $('reset-sync').hidden = false;
    connecting = false;
    await sync();
  } catch (error) {
    $('settings-error').textContent = error.name === 'OperationError' ? '同步口令不匹配' : error.message;
  } finally {
    connecting = false;
    $('enable-sync').disabled = false;
  }
}
function disableSync() {
  server = null;
  syncWarning();
  token = null;
  clearTimeout(syncTimer);
  localStorage.setItem('surge-sync-enabled', '0');
  $('settings-sync-state').textContent = '未开启';
  $('disable-sync').hidden = $('reset-sync').hidden = true;
  status('仅本机');
}
async function submitReset(event) {
  event.preventDefault();
  if(resetting || connecting) return;
  const dialog=$('reset-dialog'), message=$('reset-message');
  const phrase=$('reset-new').value;
  if(phrase.length<8 || !phrase.trim()) { message.textContent='请设置至少 8 个字符的新口令'; return; }
  if(phrase!==$('reset-confirm').value) { message.textContent='两次口令不一致'; return; }
  if(syncing) { message.textContent='请等待当前同步完成后重试'; return; }
  resetting=true;
  clearTimeout(syncTimer);
  const controls=dialog.querySelectorAll('input,button');
  controls.forEach(el=>el.disabled=true);
  const progress=text=>{message.textContent=text;};
  try {
    if (localIssues.size) throw new Error('本机附加数据无法读取，请保留数据并检查备份。');
    progress('正在同步并检查本机数据…');
    if(!await sync(true)) throw new Error('同步未完成，请检查网络和同步设置后重试');
    await writeQueue;
    const ops=await allOps(db), blobs=await allBlobs(db);
    const result=await resetPassphrase({server,token,key,salt:sessionSalt,cursor,ops,blobs,folders:[],passphrase:phrase,progress});
    try {
      const {before,after} = await reencryptLocalState(db,key,result.meta.deviceKey);
      const nextGeneration = crypto.randomUUID();
      await replaceVault(db,result.ops,{...result.meta,...after,generation:nextGeneration},result.blobs,
        {ops:ops.length,blobs:blobs.length,salt:sessionSalt,meta:{ ...before, generation }});
      generation = nextGeneration;
      if (memoDraft === before.memoDraft) memoDraft = after.memoDraft;
      if (undoCipher === before.aiUndo) undoCipher = after.aiUndo;
    } catch {
      disableSync();
      throw new Error('服务器口令已更新，本机未切换。请保留本机数据，在同步设置中使用新口令重新连接。');
    }
    key=result.meta.deviceKey;
    sessionSalt=result.meta.salt;
    $('sync-passphrase').value='';
    dialog.close();
    $('settings-error').textContent='';
    $('reset-result').textContent=`已重置同步口令，校验了 ${cursor} 条历史记录和 ${result.attachments} 个附件。其他设备请使用新口令重新连接。`;
    status('已同步','online');
  } catch(error) {
    progress(error.name==='OperationError'?'无法解密全部数据，已停止重置。请保留本机数据。':error.message);
  } finally {
    resetting=false;
    controls.forEach(el=>el.disabled=false);
  }
}
function toast(message, label, action) {
  const element = $('toast');
  element.replaceChildren(el('span', '', message));
  if (action) element.append(button(t(label), async () => {
    element.hidden = true;
    try { await action(); } catch (error) { toast(failureText(error)); }
  }));
  element.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { element.hidden = true; }, action ? 6500 : 2800);
}
function editorRange() {
  const body = $('note-body');
  const selection = window.getSelection();
  if (selection?.rangeCount && body.contains(selection.getRangeAt(0).commonAncestorContainer)) return selection.getRangeAt(0).cloneRange();
  const range = bodyRange?.cloneRange();
  if (range && body.contains(range.commonAncestorContainer)) return range;
  const end = document.createRange();
  const last = body.lastElementChild;
  end.selectNodeContents(last?.matches('p, div, li, h1, h2, h3, h4, h5, h6, blockquote') ? last : body);
  end.collapse(false);
  return end;
}
function focusRange(range = editorRange()) {
  $('note-body').focus();
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}
function updateBodyHint() {
  const body = $('note-body'), first = body.firstChild;
  const empty = !first || (!first.nextSibling && (first.nodeName === 'BR' ||
    (first.matches?.('p,div') && !first.textContent && !first.querySelector(':not(br)') && first.childElementCount < 2)));
  body.toggleAttribute('data-empty', !composingBody && !!empty);
}
function editorLength() {
  const body = $('note-body');
  let length = body.textContent.length;
  for (const figure of body.querySelectorAll('figure')) length -= figure.textContent.length;
  return length;
}
function saveEditorBody() {
  updateBodyHint();
  if (current) return changeNote(current, 'body', serializeMarkdown($('note-body')));
}
const typingCommands = ['bold','italic','underline','strikeThrough'];
function caretSnapshot() {
  const title = $('note-title');
  if (document.activeElement === title) {
    return { title:true, start:title.selectionStart, end:title.selectionEnd, direction:title.selectionDirection };
  }
  const root = $('note-body');
  const range = currentEditorRange();
  function point(node, offset) {
    const path = [];
    for (; node && node !== root; node = node.parentNode) path.unshift([...node.parentNode.childNodes].indexOf(node));
    return { path, offset };
  }
  const selection = getSelection();
  const backwards = !range.collapsed && selection?.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
  const typing = range.collapsed && document.activeElement === root ?
    typingCommands.filter(command => document.queryCommandState(command)) : null;
  return { start:point(range.startContainer, range.startOffset), end:point(range.endContainer, range.endOffset), backwards, typing };
}
function restoreEditorCaret(snapshot) {
  if (snapshot?.title) {
    const title = $('note-title');
    title.focus({preventScroll:true});
    title.setSelectionRange(snapshot.start, snapshot.end, snapshot.direction);
    return;
  }
  const root = $('note-body');
  function point({ path, offset }) {
    let node = root;
    for (const index of path) node = node.childNodes[index];
    return [node, Math.min(offset, node.nodeType === Node.TEXT_NODE ? node.length : node.childNodes.length)];
  }
  try {
    const start = point(snapshot.start), end = point(snapshot.end);
    root.focus({preventScroll:true});
    const selection = getSelection();
    if (snapshot.backwards) selection.setBaseAndExtent(...end, ...start);
    else selection.setBaseAndExtent(...start, ...end);
    if (snapshot.typing && selection.isCollapsed) {
      for (const command of typingCommands) {
        if (document.queryCommandState(command) !== snapshot.typing.includes(command)) document.execCommand(command);
      }
    }
    bodyRange = selection.getRangeAt(0).cloneRange();
    revealEditorCaret();
  } catch { focusIn(root.lastElementChild || root, false); }
}
function rememberSelection() {
  if (historyRestoring || historyMutationDepth || !editorHistory[editorHistoryIndex]) return;
  editorHistory[editorHistoryIndex].caret = caretSnapshot();
}
function editorSnapshot() {
  const body = $('note-body');
  const clone = body.cloneNode(true);
  for (const card of clone.querySelectorAll('.rich-attachment[data-blob-id]')) {
    card.replaceChildren();
    delete card.dataset.loaded;
    delete card.dataset.failed;
    card.removeAttribute('aria-expanded');
    card.classList.remove('image-attachment');
    card.removeAttribute('style');
    card.removeAttribute('tabindex');
    card.removeAttribute('role');
    card.removeAttribute('aria-label');
  }
  const originals = body.querySelectorAll('input[type="checkbox"]');
  clone.querySelectorAll('input[type="checkbox"]').forEach((input, index) => {
    if (originals[index]?.checked) input.setAttribute('checked', '');
    else input.removeAttribute('checked');
  });
  return { title: $('note-title').value, html: clone.innerHTML, caret: caretSnapshot() };
}
function currentEditorRange() {
  const body = $('note-body');
  const selection = window.getSelection();
  if (selection?.rangeCount && body.contains(selection.getRangeAt(0).commonAncestorContainer)) return selection.getRangeAt(0).cloneRange();
  if (bodyRange && body.contains(bodyRange.commonAncestorContainer)) return bodyRange.cloneRange();
  const range = document.createRange();
  range.selectNodeContents(body.lastElementChild || body);
  range.collapse(false);
  return range;
}
function updateHistoryButtons() {
  const undo = $('edit-undo'), redo = $('edit-redo');
  if (!undo || !redo) return;
  const locked = !current || historyRestoring || $('editor').hidden;
  undo.disabled = locked || (!pendingInsertions.size && editorHistoryIndex <= 0);
  redo.disabled = locked || (!cancelledInsertion && editorHistoryIndex >= editorHistory.length - 1);
}
function pushEditorHistory() {
  if (historyRestoring || !current) return;
  const snapshot = editorSnapshot();
  const entry = editorHistory[editorHistoryIndex];
  if (entry && entry.html === snapshot.html && entry.title === snapshot.title) { entry.caret = snapshot.caret; updateHistoryButtons(); return; }
  cancelledInsertion = null;
  editorHistory = editorHistory.slice(0, editorHistoryIndex + 1);
  editorHistory.push(snapshot);
  if (editorHistory.length > 240) editorHistory.shift();
  editorHistoryIndex = editorHistory.length - 1;
  updateHistoryButtons();
}
function resetEditorHistory() {
  cancelledInsertion = null;
  historyMutationDepth = 0;
  editorHistory = [editorSnapshot()];
  editorHistoryIndex = 0;
  updateHistoryButtons();
}
function beginHistoryMutation() {
  if (historyRestoring) return;
  if (historyMutationDepth++ === 0) pushEditorHistory();
}
function endHistoryMutation() {
  if (historyRestoring) return;
  if (--historyMutationDepth <= 0) {
    historyMutationDepth = 0;
    pushEditorHistory();
  }
}
function restoreEditorSnapshot(entry) {
  if (!entry || !current) return;
  historyRestoring = true;
  try {
    const body = $('note-body');
    const title = $('note-title');
    const previousBody = serializeMarkdown(body);
    const nextTitle = entry.title ?? '';
    const titleChanged = title.value !== nextTitle;
    if (titleChanged) { title.value = nextTitle; resizeNoteTitle(); }
    cancelledInsertion = null;
    for (const job of pendingInsertions) job.controller.abort();
    pendingInsertions.clear();
    body.innerHTML = entry.html;
    updateBodyHint();
    clearAttachmentUrls();
    hideAttachmentActions();
    restoreEditorCaret(entry.caret);
    if (titleChanged) changeNote(current, 'title', nextTitle);
    if (serializeMarkdown(body) !== previousBody) saveEditorBody();
    renderAttachments(current);
  } finally {
    historyRestoring = false;
    updateHistoryButtons();
  }
}
function undoEditor() {
  if (!current || historyRestoring) return;
  const job = [...pendingInsertions].at(-1);
  if (job) {
    job.controller.abort();
    pendingInsertions.delete(job);
    cancelledInsertion = job;
    $('attachment-progress').hidden = !pendingInsertions.size;
    updateHistoryButtons();
    toast(t('已取消插入'));
    return;
  }
  pushEditorHistory();
  if (editorHistoryIndex <= 0) { updateHistoryButtons(); return; }
  editorHistoryIndex--;
  restoreEditorSnapshot(editorHistory[editorHistoryIndex]);
}
function redoEditor() {
  if (cancelledInsertion && cancelledInsertion.noteId === current) {
    storeFiles(cancelledInsertion.entries, cancelledInsertion);
    return;
  }
  if (!current || historyRestoring || editorHistoryIndex >= editorHistory.length - 1) { updateHistoryButtons(); return; }
  editorHistoryIndex++;
  restoreEditorSnapshot(editorHistory[editorHistoryIndex]);
}
function runHistoryShortcut(redo) {
  if (redo) redoEditor(); else undoEditor();
}
function handleHistoryKey(event) {
  if (event.isComposing || composingTitle || composingBody || event.keyCode === 229) return false;
  if (event.target?.closest?.('.attachment-caption-input')) return false;
  const modifier = event.metaKey || event.ctrlKey;
  if (!modifier || event.altKey) return false;
  const key = event.key.toLowerCase();
  if (key === 'z') {
    event.preventDefault();
    historyKeyHandled = true;
    setTimeout(() => { historyKeyHandled = false; }, 0);
    runHistoryShortcut(event.shiftKey);
    return true;
  }
  if (key === 'y') {
    event.preventDefault();
    historyKeyHandled = true;
    setTimeout(() => { historyKeyHandled = false; }, 0);
    runHistoryShortcut(true);
    return true;
  }
  return false;
}
function topLevelElement(node, offset = 0, fromEnd = false) {
  const body = $('note-body');
  if (node === body) {
    const children = [...body.childNodes];
    const index = fromEnd ? Math.max(0, Math.min(offset - 1, children.length - 1)) : Math.min(offset, children.length - 1);
    let child = children[index];
    while (child && child.nodeType !== Node.ELEMENT_NODE) child = fromEnd ? child?.previousSibling : child?.nextSibling;
    return child && child.nodeType === Node.ELEMENT_NODE ? child : null;
  }
  let current = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  while (current && current.parentElement !== body) current = current.parentElement;
  return current && current.parentElement === body ? current : null;
}
function closestListItem(node) {
  const body = $('note-body');
  const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  const item = element?.closest('li');
  return item && body.contains(item) ? item : null;
}
function listItemAtRange(range) {
  return closestListItem(range.startContainer);
}
function listItemAtBoundary(container, offset, fromEnd) {
  const body = $('note-body');
  const element = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
  const item = element?.closest('li');
  if (item && body.contains(item)) return item;
  if (container.nodeType === Node.ELEMENT_NODE && (container === body || container.matches('ul, ol'))) {
    const items = [...container.children].filter(child => child.tagName === 'LI');
    if (!items.length) return null;
    const index = fromEnd ? Math.max(0, Math.min(items.length - 1, offset - 1)) : Math.max(0, Math.min(items.length - 1, offset));
    const target = items[index];
    return fromEnd ? ([...target.querySelectorAll('li')].at(-1) || target) : target;
  }
  return null;
}
function selectedListItems(range) {
  const body = $('note-body');
  const startItem = listItemAtBoundary(range.startContainer, range.startOffset, false);
  if (!startItem) return [];
  if (range.collapsed) return [startItem];
  const endItem = listItemAtBoundary(range.endContainer, range.endOffset, true) || startItem;
  const all = [...body.querySelectorAll('li')];
  const startIndex = all.indexOf(startItem);
  const endIndex = all.indexOf(endItem);
  if (startIndex < 0) return [];
  const from = Math.min(startIndex, endIndex < 0 ? startIndex : endIndex);
  const to = Math.max(startIndex, endIndex);
  const selected = all.slice(from, to + 1);
  const selectedSet = new Set(selected);
  return selected.filter(item => {
    for (let ancestor = item.parentElement?.closest('li'); ancestor; ancestor = ancestor.parentElement?.closest('li')) {
      if (selectedSet.has(ancestor)) return false;
    }
    return true;
  });
}
function isNestedListItem(item) {
  const list = item?.parentElement;
  return /^(?:UL|OL)$/.test(list?.tagName || '') && list.parentElement?.tagName === 'LI';
}
function nestedListFor(parentItem, ordered) {
  const tag = ordered ? 'OL' : 'UL';
  const lists = [...parentItem.children].filter(child => /^(?:UL|OL)$/.test(child.tagName));
  const last = lists.at(-1);
  if (last?.tagName === tag) return last;
  const list = document.createElement(ordered ? 'ol' : 'ul');
  parentItem.append(list);
  return list;
}
function indentListItem(item) {
  const list = item.parentElement;
  if (!/^(?:UL|OL)$/.test(list?.tagName || '')) return false;
  const previous = item.previousElementSibling;
  if (!previous || previous.tagName !== 'LI') return false;
  nestedListFor(previous, list.tagName === 'OL').append(item);
  return true;
}
function outdentListItem(item) {
  const list = item.parentElement;
  if (!/^(?:UL|OL)$/.test(list?.tagName || '')) return false;
  const hostItem = list.parentElement;
  if (!hostItem || hostItem.tagName !== 'LI') return false;
  const hostList = hostItem.parentElement;
  if (!/^(?:UL|OL)$/.test(hostList?.tagName || '')) return false;
  const listTag = list.tagName;
  const following = [];
  for (let next = item.nextElementSibling; next; next = next.nextElementSibling) {
    if (next.tagName === 'LI') following.push(next);
  }
  item.remove();
  hostItem.after(item);
  if (following.length) {
    const nested = nestedListFor(item, listTag === 'OL');
    for (const sibling of following) nested.append(sibling);
  }
  if (!list.querySelector(':scope > li')) list.remove();
  return true;
}
function selectionPointWithinItem(container, offset) {
  const item = closestListItem(container);
  if (!item) return null;
  const path = [];
  let node = container;
  while (node && node !== item) {
    if (!node.parentNode) return null;
    path.unshift([...node.parentNode.childNodes].indexOf(node));
    node = node.parentNode;
  }
  return node === item ? { item, path, offset } : null;
}
function captureSelectionState(range) {
  return {
    start: selectionPointWithinItem(range.startContainer, range.startOffset),
    end: selectionPointWithinItem(range.endContainer, range.endOffset)
  };
}
function restoreSelectionState(state) {
  const body = $('note-body');
  const resolve = point => {
    if (!point || !body.contains(point.item)) return null;
    let node = point.item;
    for (const index of point.path) {
      node = node.childNodes[index];
      if (!node) return null;
    }
    const offset = Math.min(point.offset, node.nodeType === Node.TEXT_NODE ? node.length : node.childNodes.length);
    return { node, offset };
  };
  const start = resolve(state?.start);
  if (!start) return false;
  const end = resolve(state?.end) || start;
  try {
    const restored = document.createRange();
    restored.setStart(start.node, start.offset);
    restored.setEnd(end.node, end.offset);
    focusRange(restored);
    bodyRange = restored.cloneRange();
    return true;
  } catch { return false; }
}
function shiftSelectedListItems(direction) {
  const range = editorRange();
  const items = selectedListItems(range);
  if (!items.length) return false;
  const selectionState = captureSelectionState(range);
  let changed = false;
  for (const item of items) {
    if (!$('note-body').contains(item)) continue;
    if (direction > 0 ? indentListItem(item) : outdentListItem(item)) changed = true;
  }
  if (!changed) return false;
  restoreSelectionState(selectionState);
  return true;
}
function rangeTextBefore(range, node) {
  const before = document.createRange();
  before.selectNodeContents(node);
  before.setEnd(range.startContainer, range.startOffset);
  return (before.toString() || '').replace(/[\u00a0\u200b]/g, '').trim();
}
function rangeHasContentAfter(range, node) {
  const after = document.createRange();
  after.selectNodeContents(node);
  after.setStart(range.startContainer, range.startOffset);
  const fragment = after.cloneContents();
  for (const input of fragment.querySelectorAll('input')) input.remove();
  return !!(fragment.textContent || '').replace(/[\u00a0\u200b]/g, '').trim() || !!fragment.querySelector('.rich-attachment, img');
}
function checklistStart(checkbox) {
  // New items may share a text node with the spacer. Loaded items can
  // instead have a separate spacer followed by formatted text.
  const spacer = checkbox.nextSibling;
  const caret = document.createRange();
  if (spacer?.nodeType === Node.TEXT_NODE && /^[ \u00a0]/.test(spacer.data)) caret.setStart(spacer, 1);
  else caret.setStartAfter(checkbox);
  caret.collapse(true);
  return caret;
}
function focusItemStart(item) {
  if (!item) return;
  const checkbox = item.querySelector(':scope > input[type="checkbox"]');
  if (checkbox) focusRange(checklistStart(checkbox));
  else focusIn(item, true);
}
function splitListForInsert(list, item, range, node) {
  let rootList = list;
  while (rootList.parentElement?.tagName === 'LI') rootList = rootList.parentElement.parentElement;
  if (rootList !== list) {
    rootList.after(node);
    if (node.matches('.rich-attachment')) {
      const paragraph = document.createElement('p');
      node.after(paragraph);
      focusIn(paragraph, false);
    } else {
      const target = node.querySelector('td, li') || node;
      const caret = document.createRange();
      caret.selectNodeContents(target);
      caret.collapse(target.tagName !== 'LI');
      focusRange(caret);
    }
    return;
  }
  const items = [...list.children].filter(child => child.tagName === 'LI');
  const index = items.indexOf(item);
  const startNumber = list.tagName === 'OL' ? (Number(list.getAttribute('start')) || 1) : 1;
  const beforeText = rangeTextBefore(range, item);
  const afterContent = rangeHasContentAfter(range, item);
  const trailing = [];
  for (let next = item.nextSibling; next; next = next.nextSibling) trailing.push(next);
  const makeList = (startIndex, children) => {
    if (!children.length) return null;
    const clone = list.cloneNode(false);
    if (clone.tagName === 'OL') clone.start = startNumber + startIndex;
    for (const child of children) clone.append(child);
    return clone;
  };
  if (!beforeText && afterContent) {
    if (index === 0) {
      list.before(node);
      focusItemStart(item);
      return;
    }
    const following = list.cloneNode(false);
    if (following.tagName === 'OL') following.start = startNumber + index;
    following.append(item, ...trailing);
    list.after(node, following);
    focusItemStart(item);
    return;
  }
  if (!afterContent) {
    for (const sibling of trailing) sibling.remove();
    const following = makeList(index + 1, trailing);
    list.after(node);
    if (following) node.after(following);
    if (following) focusItemStart(following.firstChild);
    else {
      const paragraph = document.createElement('p');
      node.after(paragraph);
      focusIn(paragraph, false);
    }
    return;
  }
  // The caret is inside the item: split its content into two items.
  for (const sibling of trailing) sibling.remove();
  const checkbox = item.querySelector(':scope > input[type="checkbox"]');
  const tail = document.createRange();
  tail.selectNodeContents(item);
  tail.setStart(range.startContainer, range.startOffset);
  const remainder = tail.extractContents();
  if (!item.textContent && !item.querySelector('br, input, img')) item.append(document.createElement('br'));
  const nextItem = document.createElement('li');
  if (checkbox) {
    const nextCheckbox = document.createElement('input');
    nextCheckbox.type = 'checkbox';
    nextCheckbox.contentEditable = 'false';
    nextItem.append(nextCheckbox, document.createTextNode('\u00a0'));
  }
  nextItem.append(remainder);
  const following = makeList(index + 1, [nextItem, ...trailing]);
  list.after(node);
  if (following) node.after(following);
  focusItemStart(following?.firstChild || nextItem);
}
function insertBlock(node) {
  if (!current) return;
  const body = $('note-body');
  const range = editorRange();
  const item = listItemAtRange(range);
  beginHistoryMutation();
  try {
    if (item) {
      splitListForInsert(item.parentElement, item, range, node);
      return saveEditorBody();
    }
    const block = topLevelElement(range.startContainer, range.startOffset, false);
    if (block && /^(?:P|DIV)$/.test(block.tagName) && !block.textContent.trim()) block.replaceWith(node);
    else if (block) block.after(node);
    else body.append(node);
    const caret = document.createRange();
    const target = node.querySelector('td, li') || node;
    caret.selectNodeContents(target);
    caret.collapse(target.tagName !== 'LI');
    focusRange(caret);
    return saveEditorBody();
  } finally { endHistoryMutation(); }
}
function checkboxItem(text = '', done = false) {
  const item = document.createElement('li');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.contentEditable = 'false';
  checkbox.checked = done;
  item.append(checkbox, document.createTextNode('\u00a0' + text));
  return item;
}
function insertTask() {
  if (!current) return;
  const currentItem = listItemAtRange(editorRange());
  if (currentItem) {
    beginHistoryMutation();
    try {
      const item = checkboxItem();
      currentItem.after(item);
      focusItemStart(item);
      saveEditorBody();
    } finally { endHistoryMutation(); }
    return;
  }
  const list = document.createElement('ul');
  list.append(checkboxItem());
  insertBlock(list);
}

// A multi-line paste into a checkbox list should not produce plain bullets
// after the first line. Keep the current item's prefix and trailing content.
function insertChecklistLines(event, value) {
  if (!value || !/[\r\n]/.test(value) || !event.cancelable) return false;
  let range = editorRange();
  const item = listItemAtRange(range);
  const checkbox = item?.querySelector(':scope > input[type=checkbox]');
  if (!checkbox || closestListItem(range.endContainer) !== item || !range.collapsed) return false;
  const lines = taskLines(value);
  if (lines.length < 2) return false;
  const start = checklistStart(checkbox);
  if (range.compareBoundaryPoints(Range.START_TO_START, start) < 0) range = start;
  event.preventDefault();
  beginHistoryMutation();
  try {
    const tail = document.createRange();
    tail.selectNodeContents(item);
    const nested = item.querySelector(':scope > ul,:scope > ol');
    if (nested) tail.setEndBefore(nested);
    tail.setStart(range.startContainer,range.startOffset);
    const trailing = tail.extractContents();
    const first = lines.shift();
    if (first.done && !item.textContent.trim()) checkbox.checked = true;
    range.insertNode(document.createTextNode(first.text));
    const rows = lines.map(line => checkboxItem(line.text,line.done));
    item.after(...rows);
    const last = rows.at(-1);
    const text = last.lastChild;
    last.append(trailing);
    const caret = document.createRange();
    caret.setStart(text,text.length);
    caret.collapse(true);
    focusRange(caret);
    saveEditorBody();
  } finally { endHistoryMutation(); }
  return true;
}
function focusIn(node, atStart = false) {
  if (!node.textContent && !node.querySelector('*')) node.replaceChildren(document.createElement('br'));
  const caret = document.createRange();
  caret.selectNodeContents(node);
  caret.collapse(atStart);
  focusRange(caret);
}
// Backspacing the first empty checkbox should not leave an empty paragraph
// for every removed item. Reuse an adjacent caret position when available.
function removeFirstChecklistItem(item) {
  const list = item.parentElement;
  const next = item.nextElementSibling;
  if (next) {
    item.remove();
    focusItemStart(next);
    return true;
  }
  const adjacent = [list.previousElementSibling, list.nextElementSibling]
    .find(block => block?.matches('p,h1,h2,h3,h4,h5,h6'));
  if (!adjacent) return false;
  const atStart = adjacent === list.nextElementSibling;
  list.remove();
  focusIn(adjacent, atStart);
  return true;
}
function leaveStructuredBlock(item, preserveContent = false) {
  beginHistoryMutation();
  try {
    const container = item.parentElement;
    const containerStart = container.tagName === 'OL' ? (Number(container.getAttribute('start')) || 1) : 1;
    const index = [...container.children].indexOf(item);
    const following = container.cloneNode(false);
    if (following.tagName === 'OL') following.start = containerStart + index + 1;
    while (item.nextSibling) following.append(item.nextSibling);
    const paragraph = document.createElement('p');
    const nestedLists = [];
    if (preserveContent) {
      const checkbox = item.querySelector(':scope > input[type="checkbox"]');
      if (checkbox) {
        checkbox.remove();
        if (item.firstChild?.nodeType === Node.TEXT_NODE && /^[\u00a0 ]/.test(item.firstChild.textContent)) item.firstChild.textContent = item.firstChild.textContent.slice(1);
      }
      for (const child of [...item.children]) {
        if (/^(?:UL|OL)$/.test(child.tagName)) {
          nestedLists.push(child);
          child.remove();
        }
      }
      while (item.firstChild) paragraph.append(item.firstChild);
    }
    container.after(paragraph);
    let tail = paragraph;
    for (const nested of nestedLists) { tail.after(nested); tail = nested; }
    if (following.childNodes.length) tail.after(following);
    item.remove();
    if (!container.childNodes.length) container.remove();
    focusIn(paragraph, preserveContent);
    saveEditorBody();
  } finally { endHistoryMutation(); }
}
function visibleContent(value) {
  return (value.replace(/[\u00a0\u200b]/g, '').trim()) !== '';
}
function fragmentHasVisibleContent(fragment) {
  return visibleContent(fragment.textContent || '') || !!fragment.querySelector?.('img, input, .rich-attachment, table, figure');
}
function splitHeadingOnEnter(heading, range) {
  const headingHasContent = visibleContent(heading.textContent || '') || !!heading.querySelector('img, input, .rich-attachment, table, figure');
  if (!headingHasContent) {
    const paragraph = document.createElement('p');
    while (heading.firstChild) paragraph.append(heading.firstChild);
    if (!paragraph.firstChild) paragraph.append(document.createElement('br'));
    heading.replaceWith(paragraph);
    focusIn(paragraph, true);
    return;
  }
  const before = document.createRange();
  before.selectNodeContents(heading);
  before.setEnd(range.startContainer, range.startOffset);
  if (!fragmentHasVisibleContent(before.cloneContents())) {
    const paragraph = document.createElement('p');
    paragraph.append(document.createElement('br'));
    heading.before(paragraph);
    focusIn(paragraph, true);
    return;
  }
  const tail = document.createRange();
  tail.selectNodeContents(heading);
  tail.setStart(range.startContainer, range.startOffset);
  const remainder = tail.extractContents();
  if (heading.lastChild?.nodeName === 'BR' && visibleContent(heading.textContent || '')) heading.lastChild.remove();
  if (fragmentHasVisibleContent(remainder)) {
    const next = document.createElement(heading.tagName.toLowerCase());
    next.append(remainder);
    if (next.lastChild?.nodeName === 'BR' && visibleContent(next.textContent || '')) next.lastChild.remove();
    heading.after(next);
    focusIn(next, true);
    return;
  }
  const paragraph = document.createElement('p');
  paragraph.append(document.createElement('br'));
  heading.after(paragraph);
  focusIn(paragraph, true);
}
function handleStructuredEdit(event, action) {
  if (composingBody || event.isComposing || event.target.closest('input')) return;
  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const node = range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement;
  const heading = node?.closest('h1, h2, h3, h4, h5, h6');
  if (heading?.parentElement === $('note-body')) {
    if (action !== 'enter') return;
    event.preventDefault();
    beginHistoryMutation();
    try {
      splitHeadingOnEnter(heading, range);
      saveEditorBody();
    } finally { endHistoryMutation(); }
    return;
  }
  const item = node?.closest('li, blockquote > p');
  const container = item?.parentElement;
  if (!item || !$('note-body').contains(item) || !container?.matches('ul, ol, blockquote')) return;
  const checkbox = item.querySelector(':scope > input[type="checkbox"]');
  const empty = !(item.textContent || '').replace(/\u00a0|\u200b/g, '').trim();
  const before = document.createRange();
  before.selectNodeContents(item);
  before.setEnd(range.startContainer, range.startOffset);
  const atStart = !(before.toString() || '').replace(/\u00a0|\u200b/g, '').trim();
  if (action === 'backspace') {
    if (!atStart) return;
    event.preventDefault();
    beginHistoryMutation();
    try {
      if (empty && item.previousElementSibling) {
        const previous = item.previousElementSibling;
        item.remove();
        focusIn(previous);
        saveEditorBody();
      } else if (isNestedListItem(item)) {
        outdentListItem(item);
        focusItemStart(item);
        saveEditorBody();
      } else if (empty && checkbox && removeFirstChecklistItem(item)) saveEditorBody();
      else leaveStructuredBlock(item, !empty);
    } finally { endHistoryMutation(); }
    return;
  }
  if (empty) {
    event.preventDefault();
    beginHistoryMutation();
    try {
      if (isNestedListItem(item)) {
        outdentListItem(item);
        focusItemStart(item);
        saveEditorBody();
      } else leaveStructuredBlock(item);
    } finally { endHistoryMutation(); }
    return;
  }
  event.preventDefault();
  beginHistoryMutation();
  try {
    const tail = document.createRange();
    tail.selectNodeContents(item);
    const spacer = checkbox?.nextSibling;
    if (checkbox && range.startContainer === item && range.startOffset <= 1) {
      if (spacer?.nodeType === Node.TEXT_NODE) tail.setStart(spacer, spacer.length);
      else tail.setStartAfter(checkbox);
    } else tail.setStart(range.startContainer, range.startOffset);
    const remainder = tail.extractContents();
    // An empty list item needs a line box so vertical caret movement can reach it.
    if (!item.textContent && !item.querySelector('br, input, img')) item.append(document.createElement('br'));
    const next = document.createElement(item.tagName.toLowerCase());
    if (checkbox) {
      const nextCheckbox = document.createElement('input');
      nextCheckbox.type = 'checkbox';
      nextCheckbox.contentEditable = 'false';
      if (atStart) {
        nextCheckbox.checked = checkbox.checked;
        checkbox.checked = false;
      }
      next.append(nextCheckbox, document.createTextNode('\u00a0'));
    }
    next.append(remainder);
    item.after(next);
    if (checkbox) {
      const nextSpacer = next.childNodes[1];
      const caret = document.createRange();
      caret.setStart(nextSpacer, nextSpacer.length);
      caret.collapse(true);
      focusRange(caret);
    } else focusIn(next, true);
    saveEditorBody();
  } finally { endHistoryMutation(); }
}
function selectedFormatUnits(range) {
  const body = $('note-body');
  const startBlock = topLevelElement(range.startContainer, range.startOffset, false);
  const endBlock = topLevelElement(range.endContainer, range.endOffset, true);
  if (!startBlock) return [];
  const children = [...body.children];
  const startIndex = children.indexOf(startBlock);
  const endIndex = Math.max(startIndex, endBlock ? children.indexOf(endBlock) : startIndex);
  if (startIndex < 0) return [];
  const units = [];
  const locateItem = (list, container, offset, isEnd) => {
    const items = [...list.children].filter(child => child.tagName === 'LI');
    if (!items.length) return -1;
    if (container === list) {
      const index = isEnd ? offset - 1 : offset;
      return Math.max(0, Math.min(items.length - 1, index));
    }
    const node = container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement;
    const item = node?.closest('li');
    if (item) return item.parentElement === list ? items.indexOf(item) : -1;
    return isEnd ? items.length - 1 : 0;
  };
  const selectList = list => {
    const items = [...list.children].filter(child => child.tagName === 'LI');
    if (!items.length) return [];
    let from = 0, to = items.length - 1;
    if (range.collapsed) {
      const located = locateItem(list, range.startContainer, range.startOffset, false);
      if (located < 0) return [];
      from = to = located;
    } else {
      if (list === startBlock) {
        const located = locateItem(list, range.startContainer, range.startOffset, false);
        if (located < 0) return [];
        from = Math.max(0, located);
      }
      if (list === endBlock) {
        const located = locateItem(list, range.endContainer, range.endOffset, true);
        if (located < 0) return [];
        to = Math.min(items.length - 1, located);
      }
    }
    if (to < from) [from, to] = [to, from];
    const startNumber = list.tagName === 'OL' ? (Number(list.getAttribute('start')) || 1) : 1;
    return items.slice(from, to + 1).map((element, offset) => ({
      kind: 'li', el: element, list, listTag: list.tagName, listStart: startNumber,
      number: list.tagName === 'OL' ? startNumber + from + offset : 0,
      indexInList: from + offset
    }));
  };
  for (let index = startIndex; index <= Math.min(children.length - 1, endIndex); index++) {
    const child = children[index];
    if (child.tagName === 'OL' || child.tagName === 'UL') units.push(...selectList(child));
    else if (child.matches('blockquote') && child.querySelector(':scope > p, :scope > div')) {
      for (const paragraph of child.children) {
        if (paragraph.matches('p,div') && range.intersectsNode(paragraph)) units.push({kind:'block',el:paragraph,quote:child});
      }
    } else if (child.matches('p, div, h1, h2, h3, h4, h5, h6, blockquote')) units.push({ kind: 'block', el: child });
  }
  // Dragging to the start of the next line leaves that line unselected.
  // Browsers may report a text offset of 0 or the boundary of an element.
  if (!range.collapsed && units.length > 1) {
    const last = units.at(-1).el;
    if (last.contains(range.endContainer)) {
      const prefix = document.createRange();
      prefix.selectNodeContents(last);
      prefix.setEnd(range.endContainer, range.endOffset);
      if (!prefix.toString().trim()) units.pop();
    }
  }
  return units;
}
function nestedListSelection(range) {
  const startItem = listItemAtBoundary(range.startContainer, range.startOffset, false);
  if (!startItem) return null;
  const list = startItem.parentElement;
  if (!/^(?:UL|OL)$/.test(list?.tagName || '') || list.parentElement?.tagName !== 'LI') return null;
  if (range.collapsed) return { list, items: [startItem] };
  const endItem = listItemAtBoundary(range.endContainer, range.endOffset, true);
  if (!endItem || endItem.parentElement !== list) return null;
  const all = [...list.children].filter(child => child.tagName === 'LI');
  const startIndex = all.indexOf(startItem);
  const endIndex = all.indexOf(endItem);
  if (startIndex < 0 || endIndex < 0) return null;
  return { list, items: all.slice(Math.min(startIndex, endIndex), Math.max(startIndex, endIndex) + 1) };
}
function convertNestedListType(kind) {
  if (kind !== 'unordered' && kind !== 'ordered') return false;
  const range = editorRange();
  const selection = nestedListSelection(range);
  if (!selection) return false;
  const { list, items } = selection;
  const targetTag = kind === 'unordered' ? 'UL' : 'OL';
  if (list.tagName === targetTag) return false;
  const selectionState = captureSelectionState(range);
  const selected = new Set(items);
  const all = [...list.children].filter(child => child.tagName === 'LI');
  const startNumber = list.tagName === 'OL' ? (Number(list.getAttribute('start')) || 1) : 1;
  const replacement = [];
  let sameRun = [], sameStart = 0, convertedRun = [];
  const flushSame = () => {
    if (!sameRun.length) return;
    const clone = list.cloneNode(false);
    if (clone.tagName === 'OL') clone.start = startNumber + sameStart;
    for (const item of sameRun) clone.append(item);
    replacement.push(clone);
    sameRun = [];
  };
  const flushConverted = () => {
    if (!convertedRun.length) return;
    const converted = document.createElement(targetTag.toLowerCase());
    if (converted.tagName === 'OL') converted.start = 1;
    for (const item of convertedRun) converted.append(item);
    replacement.push(converted);
    convertedRun = [];
  };
  all.forEach((item, index) => {
    if (selected.has(item)) {
      flushSame();
      convertedRun.push(item);
    } else {
      flushConverted();
      if (!sameRun.length) sameStart = index;
      sameRun.push(item);
    }
  });
  flushSame();
  flushConverted();
  for (const node of replacement) list.before(node);
  list.remove();
  restoreSelectionState(selectionState);
  return true;
}
// Block conversions move the existing text nodes. A live Range collapses when
// its parent is detached. Retain the endpoints (including reverse selections)
// so another toolbar command can operate on the same text.
function rememberFormatRange(range) {
  const body = $('note-body');
  const point = (node, offset, end) => {
    if (node.nodeType === Node.TEXT_NODE) return [node, offset];
    let child = node.childNodes[offset - Number(end)];
    if (!child) return [node, offset];
    while (child.firstChild && !child.matches?.('figure,table')) child = end ? child.lastChild : child.firstChild;
    return [child, end ? child.length ?? child.childNodes.length : 0];
  };
  const start = point(range.startContainer, range.startOffset, false);
  const end = range.collapsed ? start : point(range.endContainer, range.endOffset, true);
  const selection = getSelection();
  const backwards = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
  return () => {
    if (!body.contains(start[0]) || !body.contains(end[0])) return false;
    body.focus({preventScroll:true});
    if (backwards) selection.setBaseAndExtent(...end, ...start);
    else selection.setBaseAndExtent(...start, ...end);
    bodyRange = selection.getRangeAt(0).cloneRange();
    return true;
  };
}
function convertSelection(kind) {
  if (convertNestedListType(kind)) return { focusTarget: null };
  const body = $('note-body');
  const units = selectedFormatUnits(editorRange());
  if (!units.length) return { focusTarget: null };
  const targetTag = kind === 'unordered' ? 'UL' : kind === 'ordered' ? 'OL' : kind === 'quote' ? 'BLOCKQUOTE' : kind.toUpperCase();
  const toggleOff = kind === 'quote'
    ? units.every(unit => unit.quote || unit.el.tagName === 'BLOCKQUOTE')
    : /^h[1-6]$/.test(kind)
      ? units.every(unit => unit.kind === 'block' && unit.el.tagName === targetTag)
      : units.every(unit => unit.kind === 'li' && unit.listTag === targetTag);
  const selectedByList = new Map();
  const selectedQuotes = new Set();
  const selectedBlocks = new Set();
  const unitMap = new Map();
  for (const unit of units) {
    unitMap.set(unit.el, unit);
    if (unit.kind === 'li') {
      if (!selectedByList.has(unit.list)) selectedByList.set(unit.list, new Set());
      selectedByList.get(unit.list).add(unit.el);
    } else if (unit.quote) selectedQuotes.add(unit.quote);
    else selectedBlocks.add(unit.el);
  }
  const entries = [];
  for (const child of [...body.childNodes]) {
    if (child.nodeType !== Node.ELEMENT_NODE) { entries.push({ node: child }); continue; }
    if (selectedQuotes.has(child)) {
      // Keep paragraphs outside the selection quoted and in their original order.
      let remainder;
      for (const paragraph of [...child.childNodes]) {
        if (unitMap.has(paragraph)) {
          entries.push({unit:unitMap.get(paragraph)});
          remainder = null;
        } else {
          if (!remainder) entries.push({node:remainder = child.cloneNode(false)});
          remainder.append(paragraph);
        }
      }
      continue;
    }
    const selectedItems = selectedByList.get(child);
    if (selectedItems?.size) {
      const items = [...child.children].filter(element => element.tagName === 'LI');
      const startNumber = child.tagName === 'OL' ? (Number(child.getAttribute('start')) || 1) : 1;
      let run = [], runStart = 0;
      const flushRun = () => {
        if (!run.length) return;
        const clone = child.cloneNode(false);
        if (clone.tagName === 'OL') clone.start = startNumber + runStart;
        for (const item of run) clone.append(item);
        entries.push({ node: clone });
        run = [];
      };
      items.forEach((item, index) => {
        if (selectedItems.has(item)) {
          flushRun();
          entries.push({ unit: unitMap.get(item) });
        } else {
          if (!run.length) runStart = index;
          run.push(item);
        }
      });
      flushRun();
    } else if (selectedBlocks.has(child)) entries.push({ unit: unitMap.get(child) });
    else entries.push({ node: child });
  }
  const nestedListsFrom = source => source.tagName === 'LI'
    ? [...source.children].filter(child => child.tagName === 'UL' || child.tagName === 'OL')
    : [];
  const inlineContentFrom = source => {
    const fragment = document.createDocumentFragment();
    if (source.tagName === 'LI') {
      const checkbox = source.querySelector(':scope > input[type="checkbox"]');
      let stripSpace = !!checkbox;
      for (const child of [...source.childNodes]) {
        if (child === checkbox) continue;
        if (child.nodeType === Node.ELEMENT_NODE && (child.tagName === 'UL' || child.tagName === 'OL')) continue;
        if (stripSpace) {
          stripSpace = false;
          if (child.nodeType === Node.TEXT_NODE && /^[\u00a0 ]/.test(child.textContent)) {
            const rest = child.textContent.slice(1);
            if (rest) fragment.append(document.createTextNode(rest));
            continue;
          }
        }
        fragment.append(child);
      }
    } else if (source.tagName === 'BLOCKQUOTE') {
      const paragraphs = [...source.children].filter(child => child.tagName === 'P');
      if (paragraphs.length) paragraphs.forEach((paragraph, index) => {
        if (index) fragment.append(document.createElement('br'));
        while (paragraph.firstChild) fragment.append(paragraph.firstChild);
      });
      else while (source.firstChild) fragment.append(source.firstChild);
    } else while (source.firstChild) fragment.append(source.firstChild);
    return fragment;
  };
  const paragraphFrom = source => {
    const paragraph = document.createElement('p');
    paragraph.append(inlineContentFrom(source));
    if (!paragraph.firstChild) paragraph.append(document.createElement('br'));
    return paragraph;
  };
  const output = [];
  let openList = null;
  let firstConverted = null;
  const flushList = () => { if (openList) { output.push(openList); openList = null; } };
  for (const entry of entries) {
    if (!entry.unit) { flushList(); output.push(entry.node); continue; }
    const unit = entry.unit;
    const source = unit.el;
    if (kind === 'unordered' || kind === 'ordered') {
      if (toggleOff) {
        flushList();
        const paragraph = paragraphFrom(source);
        if (!firstConverted) firstConverted = paragraph;
        output.push(paragraph, ...nestedListsFrom(source));
      } else {
        const item = unit.kind === 'li' ? source : document.createElement('li');
        if (unit.kind !== 'li') item.append(inlineContentFrom(source));
        if (!firstConverted) firstConverted = item;
        if (!openList) {
          openList = document.createElement(targetTag.toLowerCase());
          if (openList.tagName === 'OL') openList.start = unit.kind === 'li' && unit.listTag === 'OL' && unit.number ? unit.number : 1;
        }
        openList.append(item);
      }
    } else if (kind === 'quote') {
      flushList();
      if (toggleOff) {
        const paragraphs = [...source.children].filter(child => child.tagName === 'P');
        if (paragraphs.length) {
          if (!firstConverted) firstConverted = paragraphs[0];
          output.push(...paragraphs);
        } else {
          const paragraph = paragraphFrom(source);
          if (!firstConverted) firstConverted = paragraph;
          output.push(paragraph);
        }
      } else {
        const quote = document.createElement('blockquote');
        const paragraph = document.createElement('p');
        paragraph.append(inlineContentFrom(source));
        if (!paragraph.firstChild) paragraph.append(document.createElement('br'));
        quote.append(paragraph);
        if (!firstConverted) firstConverted = paragraph;
        output.push(quote, ...nestedListsFrom(source));
      }
    } else {
      flushList();
      if (toggleOff) {
        const paragraph = paragraphFrom(source);
        if (!firstConverted) firstConverted = paragraph;
        output.push(paragraph);
      } else {
        const heading = document.createElement(targetTag.toLowerCase());
        heading.append(inlineContentFrom(source));
        if (!heading.firstChild) heading.append(document.createElement('br'));
        if (!firstConverted) firstConverted = heading;
        output.push(heading, ...nestedListsFrom(source));
      }
    }
  }
  flushList();
  body.replaceChildren(...output);
  return { focusTarget: firstConverted };
}
function applyFormat(kind) {
  if (!current) return;
  if (kind === 'indent' || kind === 'outdent') {
    const range = editorRange();
    if (!listItemAtRange(range)) return;
    beginHistoryMutation();
    try {
      if (shiftSelectedListItems(kind === 'indent' ? 1 : -1)) saveEditorBody();
    } finally { endHistoryMutation(); }
    return;
  }
  if (['bold', 'italic', 'underline', 'strike'].includes(kind)) {
    focusRange();
    beginHistoryMutation();
    try {
      document.execCommand(kind === 'strike' ? 'strikeThrough' : kind);
      saveEditorBody();
    } finally { endHistoryMutation(); }
    return;
  }
  const range = editorRange();
  const block = topLevelElement(range.startContainer, range.startOffset);
  if (!block || (range.collapsed && block.matches('.rich-attachment, table'))) return;
  if (kind.startsWith('align-')) {
    const targets = selectedFormatUnits(range).map(unit => unit.el).filter(el => el.matches('p, div, h1, h2, h3, h4, h5, h6'));
    if (!targets.length) return;
    beginHistoryMutation();
    try {
      for (const target of targets) {
        if (kind === 'align-left') delete target.dataset.align;
        else target.dataset.align = kind.slice(6);
      }
      focusRange(range);
      saveEditorBody();
    } finally { endHistoryMutation(); }
    return;
  }
  if (kind === 'divider') {
    beginHistoryMutation();
    try {
      const divider = document.createElement('hr');
      const paragraph = document.createElement('p');
      block.after(divider, paragraph);
      focusIn(paragraph);
      saveEditorBody();
    } finally { endHistoryMutation(); }
    return;
  }
  if (kind === 'quote' || kind === 'unordered' || kind === 'ordered' || /^h[1-6]$/.test(kind)) {
    beginHistoryMutation();
    try {
      const restore = rememberFormatRange(range);
      const { focusTarget } = convertSelection(kind);
      if (focusTarget && !restore()) focusIn(focusTarget, false);
      saveEditorBody();
    } finally { endHistoryMutation(); }
  }
}
async function payloadFor(id) {
  const guard = vaultGuard();
  let blob = await getBlob(db, id);
  if (!blob && server && token) {
    blob = { id, ciphertext: await downloadBlob(server, token, id, sessionSalt), localPending: false };
    await putBlobs(db, [blob], guard);
  }
  if (!blob) throw new Error('附件暂不可用');
  return decryptValue(key, blob.ciphertext);
}
function clearAttachmentUrls() {
  for (const url of attachmentUrls) URL.revokeObjectURL(url);
  attachmentUrls = [];
}
function updatePhotoDetails(card, payload) {
  const image = card.querySelector('img');
  if (!image) return;
  image.alt = payload.caption || t(payload.kind === 'mindmap' ? '思维导图' : payload.kind === 'drawing' ? '绘图' : '图片');
  card.style.setProperty('--image-scale', String(payload.scale || 1));
  const caption = card.querySelector('figcaption');
  if (!payload.caption) caption?.remove();
  else if (caption) caption.textContent = payload.caption;
  else card.append(el('figcaption', '', payload.caption));
}
async function renderAttachments(id) {
  for (const card of $('note-body').querySelectorAll('.rich-attachment[data-blob-id]')) {
    const blobId = card.dataset.blobId;
    if (card.dataset.loaded || card.dataset.failed) continue;
    card.dataset.loaded = 'loading';
    if (card.dataset.marker.startsWith('!')) card.textContent = t('正在读取图片…');
    try {
      const payload = await payloadFor(blobId);
      if (current !== id) return;
      if (!card.isConnected || card.dataset.blobId !== blobId) continue;
      card.replaceChildren();
      card.dataset.loaded = 'true';
      if (payload.kind === 'password') {
        const label = document.createElement('span');
        label.textContent = payload.name || '密码条目';
        card.append(label);
        const account = document.createElement('small');
        account.textContent = payload.username || '';
        const copy = document.createElement('button');
        copy.textContent = '复制密码';
        copy.onclick = async () => { await navigator.clipboard.writeText(payload.secret); toast('已复制'); };
        card.append(account, copy);
        continue;
      }
      const file = new Blob([urlToBytes(payload.data)], { type: payload.mime || 'application/octet-stream' });
      const url = URL.createObjectURL(file);
      attachmentUrls.push(url);
      if (['image', 'camera', 'drawing', 'mindmap'].includes(payload.kind)) {
        card.classList.add('image-attachment');
        const image = document.createElement('img');
        image.draggable = false;
        image.onload = revealEditorCaret;
        image.onerror = () => {
          if (!card.contains(image)) return;
          if (attachmentTarget === card) hideAttachmentActions();
          card.classList.remove('image-attachment');
          card.removeAttribute('role');
          card.removeAttribute('tabindex');
          card.removeAttribute('aria-label');
          card.onpointerdown = card.onclick = card.onkeydown = null;
          const link = el('a', '', t('下载'));
          link.download = payload.name || 'image';
          link.href = url;
          card.replaceChildren(el('span', '', t('图片无法显示')), link);
        };
        image.src = url;
        card.append(image);
        updatePhotoDetails(card, payload);
        card.tabIndex = 0;
        card.setAttribute('role', 'button');
        card.setAttribute('aria-label', payload.kind === 'drawing' ? '绘图操作' : payload.kind === 'mindmap' ? '导图操作' : '图片操作');
        const ignoreCardPointer = event => event.target.closest('.attachment-caption-input, input, button, a, audio');
        card.onkeydown = event => {
          if (event.target !== card || !['Enter', ' '].includes(event.key)) return;
          event.preventDefault(); event.stopPropagation();
          showAttachmentActions(card, payload);
          if (!$('attachment-actions').hidden) $('attachment-actions').querySelector('button').focus({preventScroll:true});
        };
        card.onpointerdown = event => {
          if (ignoreCardPointer(event) || event.button !== 0) return;
          // A drag over an image should scroll. Let the browser distinguish a
          // tap from a pan and open controls only for a completed click.
          event.preventDefault();
        };
        card.onclick = event => {
          if (ignoreCardPointer(event)) return;
          event.preventDefault();
          event.stopPropagation();
          card.focus({preventScroll:true});
          showAttachmentActions(card, payload);
        };
      } else if (payload.kind === 'audio') {
        const label = document.createElement('span'); label.textContent = payload.name || '录音'; card.append(label);
        const player = document.createElement('audio');
        player.controls = true;
        player.src = url;
        card.append(player);
      } else {
        const label = document.createElement('span'); label.textContent = payload.name || '附件'; card.append(label);
        const link = document.createElement('a');
        link.href = url;
        link.download = payload.name || '附件';
        link.textContent = '下载';
        card.append(link);
      }
    } catch {
      if (current !== id || !card.isConnected || card.dataset.blobId !== blobId) continue;
      delete card.dataset.loaded;
      card.dataset.failed = 'true';
      card.replaceChildren(el('span', '', t('附件暂不可用')), button(t('重新加载'), () => {
        delete card.dataset.failed;
        renderAttachments(id);
      }));
    }
  }
}
function hideAttachmentActions() {
  $('attachment-actions').hidden = true;
  attachmentTarget?.removeAttribute('aria-expanded');
  attachmentTarget = attachmentPayload = null;
}
function showAttachmentActions(card, payload) {
  if (attachmentTarget === card && !$('attachment-actions').hidden) { hideAttachmentActions(); return; }
  hideAttachmentActions();
  attachmentTarget = card;
  card.setAttribute('aria-expanded', 'true');
  attachmentPayload = payload;
  const actions = $('attachment-actions');
  actions.hidden = false;
  actions.querySelector('[data-attachment-action="mindmap"]').hidden = payload.kind !== 'mindmap' || !payload.outline;
  positionAttachmentActions();
}
function positionAttachmentActions() {
  if (!attachmentTarget) return;
  const actions = $('attachment-actions');
  const rect = attachmentTarget.getBoundingClientRect();
  const width = actions.offsetWidth || 290;
  const height = actions.offsetHeight || 54;
  const { offsetTop, visible, layoutHeight } = visibleViewport();
  const viewTop = Math.max(8, offsetTop + 8);
  const visibleBottom = Math.min(layoutHeight, offsetTop + visible) - 8;
  const toolbar = [...document.querySelectorAll('#editor-toolbar, #format-toolbar')].find(element => !element.hidden);
  const toolbarTop = toolbar ? toolbar.getBoundingClientRect().top : Infinity;
  const viewBottom = Math.max(viewTop, Math.min(visibleBottom, toolbarTop > viewTop ? toolbarTop - 8 : visibleBottom));
  actions.style.left = Math.max(10, Math.min(rect.left, window.innerWidth - width - 10)) + 'px';
  const below = rect.bottom + 8;
  const above = rect.top - height - 8;
  const top = below + height <= viewBottom ? below : above >= viewTop ? above : Math.max(viewTop, viewBottom - height);
  actions.style.top = Math.max(viewTop, Math.min(top, viewBottom - height)) + 'px';
}
function replaceAttachmentPayload(card, payload, details = null) {
  const run = attachmentWriteQueue.catch(() => {}).then(async () => {
    if (!card?.isConnected || !current) return;
    const id = crypto.randomUUID();
    const guard = vaultGuard();
    const next = details ? { ...payload, ...details } : payload;
    await putBlobs(db, [{ id, ciphertext: await encryptValue(key, next), localPending: true }], guard);
    if (!card.isConnected || !current) return;
    const name = (payload.name || '图片').replace(/[\]\n]/g, '_');
    beginHistoryMutation();
    let saving;
    try {
      card.dataset.marker = `![${name}](surge-blob:${id})`;
      card.dataset.blobId = id;
      if (details) {
        // A new encrypted revision preserves undo, but changing just the
        // caption or scale does not require another full image decode.
        Object.assign(payload, details);
        updatePhotoDetails(card, payload);
      } else {
        delete card.dataset.loaded;
        card.classList.remove('image-attachment');
        card.replaceChildren();
      }
      hideAttachmentActions();
      saving = saveEditorBody();
    } finally { endHistoryMutation(); }
    await saving;
    if (!details) await renderAttachments(current);
    scheduleSync();
  });
  attachmentWriteQueue = run.catch(() => {});
  return run;
}
function insertionTarget() {
  return { noteId:current, range:editorRange() };
}

function insertAtTarget(target, nodes) {
  const body = $('note-body'), range = target.range;
  range.collapse(false);
  const samePosition = other => range.compareBoundaryPoints(Range.START_TO_START, other) === 0;
  // Another paste can arrive at the same caret before this file has been
  // decoded. Advance those destinations in order. Preserve later typing.
  const queued = [...pendingInsertions].filter(job => job !== target && job.noteId === current);
  const selected = document.activeElement === body ? editorRange() : null;
  const keep = selected && (!selected.collapsed || !samePosition(selected)) ? bookmarkRange(selected) : null;
  const bookmarks = queued.map(job => samePosition(job.range) ? null : bookmarkRange(job.range));
  let next;
  try {
    const item = listItemAtRange(range);
    if (item) {
      splitListForInsert(item.parentElement, item, range, nodes[0]);
      nodes[0].after(...nodes.slice(1));
    } else focusIn(insertMediaBlocks(body, range, nodes), true);
    next = editorRange();
  } finally {
    queued.forEach((job,i) => { job.range = bookmarks[i]?.() || next?.cloneRange() || job.range; });
    const restored = keep?.();
    if (restored && body.contains(restored.commonAncestorContainer)) focusRange(restored);
  }
  bodyRange = editorRange();
}

async function storePayloads(entries, target) {
  const { noteId, range } = target;
  if (!noteId || current !== noteId || editorClosing) throw staleWrite();
  const signal = target.controller?.signal;
  const guard = vaultGuard();
  const nodes = [], blobs = [];
  for (const { payload, text } of entries) {
    if (signal?.aborted) return;
    if (text) {
      const paragraph = document.createElement('p');
      paragraph.textContent = text.trim();
      nodes.push(paragraph);
      continue;
    }
    const id = crypto.randomUUID();
    blobs.push({ id, ciphertext:await encryptValue(key, payload), localPending:true });
    const name = (payload.name || '附件').replace(/[\]\r\n]/g, '_');
    const image = ['image', 'camera', 'drawing', 'mindmap'].includes(payload.kind);
    nodes.push(attachmentNode((image ? '!' : '') + '[' + name + '](surge-blob:' + id + ')'));
  }
  if (!nodes.length || signal?.aborted) return;
  const body = $('note-body');
  function checkTarget() {
    if (current !== noteId || editorClosing || !body.contains(range.commonAncestorContainer)) throw staleWrite();
  }
  // Splitting a live IME composition can discard the uncommitted text.
  // A cancelled job should never wait for the user to finish typing.
  const waitForText = () => new Promise(resolve => {
    body.addEventListener('compositionend',resolve,{once:true,signal});
    signal?.addEventListener('abort',resolve,{once:true});
  });
  if (composingBody) await waitForText();
  if (signal?.aborted) return;
  checkTarget();
  if (blobs.length) await putBlobs(db, blobs, { ...guard, signal });
  if (composingBody && !signal?.aborted) await waitForText();
  if (signal?.aborted) return;
  checkTarget();
  pendingInsertions.delete(target);
  beginHistoryMutation();
  let saving;
  try {
    insertAtTarget(target, nodes);
    saving = saveEditorBody();
  } finally { endHistoryMutation(); }
  await saving;
  if (current === noteId) await renderAttachments(noteId);
  revealEditorCaret();
}
function storePayload(payload, noteId = current) {
  return storePayloads([{payload}], { noteId, range:editorRange() });
}

// Capture both the destination and the entire job before the first await.
// Back, task conversion and the next editor must wait for all selected files.
function storeFiles(entries, target = insertionTarget()) {
  if (!target.noteId || target.noteId !== current || !entries.length) return;
  const progress = $('attachment-progress');
  target = { noteId:target.noteId, range:target.range.cloneRange(), entries, controller:new AbortController() };
  const { signal } = target.controller;
  target.range.collapse(false);
  pendingInsertions.add(target);
  $('create-mindmap-inline').hidden = true;
  cancelledInsertion = null;
  updateHistoryButtons();
  const run = attachmentWriteQueue.then(async () => {
    if (signal.aborted) return;
    const cancelled = new Promise(resolve => signal.addEventListener('abort',() => resolve(null),{once:true}));
    const ready = [];
    let compressed = false, failure;
    for (const entry of entries) {
      if (signal.aborted) return;
      if (entry.text) { ready.push(entry); continue; }
      try {
        const result = await Promise.race([filePayload(entry),cancelled]);
        if (!result) return;
        ready.push(result);
        compressed ||= result.compressed;
      } catch (error) { failure = error; }
    }
    if (ready.length && !signal.aborted) await storePayloads(ready, target);
    if (signal.aborted) return;
    if (failure) toast(t(failure.name === 'Error' ? failure.message : '附件保存失败'));
    else if (compressed) toast(t('已插入压缩副本，原图不变'));
  }).catch(error => { if (!signal.aborted) toast(failureText(error)); });
  attachmentWriteQueue = run;
  attachmentSaves.add(run);
  progress.textContent = t('正在插入附件…');
  progress.hidden = false;
  run.finally(() => {
    attachmentSaves.delete(run);
    pendingInsertions.delete(target);
    progress.hidden = !pendingInsertions.size;
    if (!attachmentSaves.size && draftId && draftId === current && draftUntouched) $('create-mindmap-inline').hidden = false;
    updateHistoryButtons();
  });
  return run;
}
function storeFile(file, kind) {
  return storeFiles([fileEntry(file, kind)]);
}
function outlineToSvg(items) {
  const escape = value => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const nodes = items.filter(item => item.text.trim()).slice(0, 80).map((item, index) => ({ level: Math.min(4, item.depth), label: item.text.trim().length > 12 ? item.text.trim().slice(0, 11) + '…' : item.text.trim(), y: 35 + index * 66 }));
  const width = 900, height = Math.max(180, nodes.length * 66 + 35);
  const edges = nodes.map((node, index) => {
    if (!index || !node.level) return '';
    const parent = nodes.slice(0, index).reverse().find(item => item.level < node.level);
    return parent ? `<path d="M${172 + parent.level * 170} ${parent.y + 17} H${25 + node.level * 170 - 12} V${node.y + 17} H${25 + node.level * 170}" stroke="#c8c8c8" stroke-width="2" fill="none"/>` : '';
  }).join('');
  const boxes = nodes.map(node => `<rect x="${25 + node.level * 170}" y="${node.y}" width="148" height="35" rx="11" fill="${node.level ? '#f8f8f8' : '#fff8df'}" stroke="${node.level ? '#e6e6e6' : '#f3d278'}"/><text x="${36 + node.level * 170}" y="${node.y + 23}" font-family="sans-serif" font-size="14" fill="#252525">${escape(node.label)}</text>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="white"/>${edges}${boxes}</svg>`;
}
let mindmapItems = [], mindmapTarget = null, mindmapActive = 0, mindmapMode = 'outline';
function outlineFromMindNote(note) {
  const items = [{ depth: 0, text: note?.title || '' }];
  for (const line of (note?.body || '').split('\n')) {
    const match = /^( *)(?:- )(.+)$/.exec(line);
    if (match) items.push({ depth: Math.max(1, Math.min(4, 1 + Math.floor(match[1].length / 2))), text: match[2] });
  }
  return items;
}
const mindNoteBody = items => items.slice(1).filter(item => item.text.trim()).map(item => `${'  '.repeat(Math.max(0, item.depth - 1))}- ${item.text.trim()}`).join('\n');
function updateMindmapViewport() {
  const dialog = $('mindmap-dialog');
  if (!dialog.open) return;
  applyKeyboardViewport(dialog, visibleViewport());
}
function focusMindmap(index) {
  const input = $('mindmap-items').children[index]?.querySelector('input');
  input?.focus();
  input?.setSelectionRange(input.value.length, input.value.length);
}
function updateMindmapOutlineButtons() {
  const root = mindmapActive === 0;
  $('mindmap-add-sibling').disabled = root;
  $('mindmap-outdent').disabled = root || mindmapItems[mindmapActive]?.depth <= 1;
  $('mindmap-add-child').disabled = mindmapItems[mindmapActive]?.depth >= 4;
  $('mindmap-indent').disabled = root || mindmapItems[mindmapActive]?.depth >= 4;
}
function renderMindmapItems(focusIndex = -1) {
  $('mindmap-items').replaceChildren(...mindmapItems.map((item, index) => {
    const row = document.createElement('div');
    row.className = 'mindmap-row';
    row.style.setProperty('--depth', item.depth);
    const dot = document.createElement('span'); dot.className = 'mindmap-dot'; dot.setAttribute('aria-hidden', 'true');
    const input = document.createElement('input');
    input.value = item.text;
    input.placeholder = index ? '新主题' : '中心主题';
    input.setAttribute('aria-label', `第 ${index + 1} 个主题`);
    input.onfocus = () => { mindmapActive = index; updateMindmapOutlineButtons(); };
    input.oninput = () => { item.text = input.value; };
    input.onkeydown = event => {
      if (event.key === 'Enter') { event.preventDefault(); addMindmapItem(index); }
      else if (event.key === 'Tab') { event.preventDefault(); shiftMindmapItem(index, event.shiftKey ? -1 : 1); }
      else if (event.key === 'Backspace' && !input.value && index > 0) {
        event.preventDefault(); deleteMindmapItem(index);
      } else if (event.key === 'ArrowUp' && index > 0 && input.selectionStart === 0) { event.preventDefault(); focusMindmap(index - 1); }
      else if (event.key === 'ArrowDown' && index < mindmapItems.length - 1 && input.selectionStart === input.value.length) { event.preventDefault(); focusMindmap(index + 1); }
    };
    row.append(dot, input);
    return row;
  }));
  updateMindmapOutlineButtons();
  if (focusIndex >= 0) focusMindmap(focusIndex);
}
function mindmapSubtreeEnd(index) {
  let end = index + 1;
  while (end < mindmapItems.length && mindmapItems[end].depth > mindmapItems[index].depth) end++;
  return end;
}
function addMindmapItem(after = mindmapActive, child = false) {
  if (!mindmapItems[after]) after = 0;
  if (after === 0) child = true;
  if (child && mindmapItems[after].depth >= 4) return;
  const index = child ? after + 1 : mindmapSubtreeEnd(after);
  const depth = child ? Math.min(4, mindmapItems[after].depth + 1) : mindmapItems[after].depth;
  mindmapItems.splice(index, 0, { depth, text: '' });
  mindmapActive = index;
  if (mindmapMode === 'map') { renderMindmapGraph(); editMindmapGraphNode(); }
  else renderMindmapItems(index);
}
function shiftMindmapItem(index, direction) {
  const item = mindmapItems[index];
  if (!item || index === 0) return;
  const nextDepth = Math.max(1, Math.min(4, mindmapItems[index - 1].depth + 1, item.depth + direction));
  const end = mindmapSubtreeEnd(index);
  const maxDescendantDepth = Math.max(...mindmapItems.slice(index, end).map(node => node.depth));
  const delta = Math.min(nextDepth - item.depth, 4 - maxDescendantDepth);
  for (let i = index; i < end; i++) mindmapItems[i].depth += delta;
  renderMindmapItems(index);
}
function deleteMindmapItem(index) {
  if (index === 0) return;
  mindmapItems.splice(index, mindmapSubtreeEnd(index) - index);
  mindmapActive = Math.max(0, Math.min(index - 1, mindmapItems.length - 1));
  if (mindmapMode === 'map') renderMindmapGraph();
  else renderMindmapItems(mindmapActive);
}
function revealMapNode(target, center = false) {
  const view = $('mindmap-map-view');
  const rect = target.getBoundingClientRect(), bounds = view.getBoundingClientRect();
  if (center) {
    view.scrollLeft += rect.left - bounds.left + (rect.width - view.clientWidth) / 2;
    view.scrollTop += rect.top - bounds.top + (rect.height - view.clientHeight) / 2;
    return;
  }
  const margin = 12;
  if (rect.left < bounds.left + margin) view.scrollLeft += rect.left - bounds.left - margin;
  else if (rect.right > bounds.left + view.clientWidth - margin) view.scrollLeft += rect.right - bounds.left - view.clientWidth + margin;
  if (rect.top < bounds.top + margin) view.scrollTop += rect.top - bounds.top - margin;
  else if (rect.bottom > bounds.top + view.clientHeight - margin) view.scrollTop += rect.bottom - bounds.top - view.clientHeight + margin;
}

function selectMapNode(index, center = false) {
  const container = $('mindmap-map-nodes');
  const target = container.querySelector('[data-index="' + index + '"]');
  if (!target) return;
  mindmapActive = index;
  const old = container.querySelector('.active');
  if (old) { old.classList.remove('active'); old.setAttribute('aria-pressed','false'); }
  target.classList.add('active');
  target.setAttribute('aria-pressed','true');
  $('mindmap-map-child').disabled = mindmapItems[index].depth >= 4;
  $('mindmap-map-sibling').disabled = index === 0;
  $('mindmap-delete-node').disabled = index === 0;
  revealMapNode(target, center);
}

function updateMapLabel(button, index) {
  const label = mindmapItems[index].text || t(index ? '新主题' : '中心主题');
  button.replaceChildren(userText(label));
  button.title = label;
  button.setAttribute('aria-label', t((index ? '主题：' : '中心主题：') + label));
}

function renderMindmapGraph(center = false) {
  const view = $('mindmap-map-view');
  if (!$('mindmap-dialog').open || view.hidden) return;
  const {width, height, nodeWidth, nodeHeight, nodes} = mindmapLayout(mindmapItems, view.clientWidth, view.clientHeight);
  const scene = $('mindmap-map-scene');
  scene.style.width = width + 'px';
  scene.style.height = height + 'px';
  scene.style.setProperty('--map-node-width', nodeWidth + 'px');
  scene.style.setProperty('--map-node-height', nodeHeight + 'px');
  const lines = $('mindmap-map-lines');
  lines.setAttribute('viewBox', `0 0 ${width} ${height}`);
  lines.setAttribute('width', width);
  lines.setAttribute('height', height);
  lines.replaceChildren(...nodes.filter(node => node.parent >= 0).map(node => {
    const parent = nodes[node.parent];
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const fromX = node.side < 0 ? parent.x : parent.x + nodeWidth;
    const toX = node.side < 0 ? node.x + nodeWidth : node.x;
    const middle = (fromX + toX) / 2;
    const fromY = parent.y + nodeHeight / 2, toY = node.y + nodeHeight / 2;
    path.setAttribute('d', `M${fromX} ${fromY} C${middle} ${fromY} ${middle} ${toY} ${toX} ${toY}`);
    return path;
  }));
  $('mindmap-map-nodes').replaceChildren(...nodes.map(node => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mindmap-map-node' + (node.index === 0 ? ' root' : '');
    button.style.left = node.x + 'px';
    button.style.top = node.y + 'px';
    button.dataset.index = node.index;
    button.setAttribute('aria-pressed', 'false');
    updateMapLabel(button, node.index);
    button.onclick = () => selectMapNode(node.index);
    button.ondblclick = () => { selectMapNode(node.index); editMindmapGraphNode(); };
    return button;
  }));
  if (center) revealMapNode($('mindmap-map-nodes').firstElementChild,true);
  selectMapNode(mindmapActive);
}

const mapSizeObserver = new ResizeObserver(() => {
  const view = $('mindmap-map-view');
  if (!$('mindmap-dialog').open || view.hidden) return;
  const input = view.querySelector('input');
  if (input) revealMapNode(input);
  else renderMindmapGraph(true);
});
mapSizeObserver.observe($('mindmap-map-view'));
function editMindmapGraphNode() {
  const button = $('mindmap-map-nodes').querySelector(`[data-index="${mindmapActive}"]`);
  if (!button) return;
  const index = mindmapActive;
  const original = mindmapItems[index].text;
  const input = document.createElement('input');
  input.className = 'mindmap-map-node mindmap-map-input active' + (index === 0 ? ' root' : '');
  input.style.left = button.style.left;
  input.style.top = button.style.top;
  input.value = original;
  input.placeholder = index ? '新主题' : '中心主题';
  input.setAttribute('aria-label', '编辑主题文字');
  input.oninput = () => {
    mindmapItems[index].text = input.value;
    // A long pasted title can scroll the outer map along with the caret.
    requestAnimationFrame(() => { if (input.isConnected) revealMapNode(input); });
  };
  input.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
    else if (event.key === 'Escape') { mindmapItems[index].text = original; input.blur(); }
  };
  input.onblur = () => {
    if (mindmapMode !== 'map' || !input.isConnected) return;
    updateMapLabel(button, index);
    input.replaceWith(button);
    revealMapNode(button);
  };
  button.replaceWith(input);
  input.focus({preventScroll:true});
  revealMapNode(input);
  input.select();
}
function setMindmapMode(mode) {
  mindmapMode = mode;
  const map = mode === 'map';
  $('mindmap-outline-view').hidden = map;
  $('mindmap-outline-tools').hidden = map;
  $('mindmap-map-view').hidden = !map;
  $('mindmap-map-tools').hidden = !map;
  $('mindmap-view-title').textContent = map ? '思维导图' : '大纲';
  $('mindmap-view-toggle').replaceChildren(icon(map ? 'list' : 'mindmap'));
  $('mindmap-view-toggle').setAttribute('aria-label', map ? '切换到大纲' : '切换到思维导图');
  $('mindmap-view-toggle').title = map ? '切换到大纲' : '切换到思维导图';
  if (map) { document.activeElement?.blur(); renderMindmapGraph(true); }
  else renderMindmapItems();
}
function openMindmapEditor(payload = null, card = null, noteId = current, standalone = false) {
  if (!noteId) return;
  document.activeElement?.blur();
  $('mindmap-error').textContent = '';
  mindmapTarget = standalone ? { noteId, standalone: true, original: notes.get(noteId) } : card ? { card, noteId, payload } : null;
  mindmapItems = standalone ? outlineFromMindNote(notes.get(noteId)) : payload?.outline?.length ? payload.outline.map(item => ({ depth: Number(item.depth) || 0, text: String(item.text || '') })) : [{ depth: 0, text: '' }];
  mindmapItems[0].depth = 0;
  for (let i = 1; i < mindmapItems.length; i++) mindmapItems[i].depth = Math.max(1, Math.min(4, mindmapItems[i - 1].depth + 1, mindmapItems[i].depth));
  mindmapOriginal = mindmapState();
  mindmapActive = 0;
  setMindmapMode(standalone ? 'map' : 'outline');
  const note = notes.get(noteId);
  $('mindmap-more').hidden = !standalone || draftId === noteId;
  $('mindmap-more-menu').hidden = true;
  $('mindmap-pin-note').replaceChildren(icon('pin'), t(note?.pinned ? '取消置顶' : '置顶'));
  $('mindmap-pin-note').hidden = !!note?.archived;
  $('mindmap-move-note').hidden = !!note?.archived;
  $('mindmap-archive-note').replaceChildren(icon('archive'), t(note?.archived ? '取消归档' : '归档'));
  $('mindmap-archive-note').hidden = !standalone || !!note?.deleted;
  $('mindmap-delete-note').hidden = !!note?.deleted;
  $('mindmap-restore-note').hidden = !note?.deleted;
  $('mindmap-map-view').tabIndex = -1;
  if (standalone) $('mindmap-map-view').setAttribute('autofocus', '');
  else $('mindmap-map-view').removeAttribute('autofocus');
  if (!$('mindmap-dialog').open) $('mindmap-dialog').showModal();
  updateMindmapViewport();
  if (standalone) { renderMindmapGraph(true); $('mindmap-map-view').tabIndex = -1; $('mindmap-map-view').focus({ preventScroll: true }); }
  else $('mindmap-cancel').focus({ preventScroll: true });
}
let mindmapOriginal = '';
const mindmapState = () => JSON.stringify(mindmapItems.map(item => [item.depth, item.text]));
function closeMindmapEditor() {
  if ($('mindmap-save').disabled) return;
  if (mindmapState() !== mindmapOriginal && !confirm(t('思维导图有未保存的更改，确定放弃吗？'))) return;
  $('mindmap-dialog').close();
}
async function showHistory() {
  if (!current) return;
  const id = current;
  if (!await editorReady(id)) return;
  const original = notes.get(id);
  const versions = await historyForNote(await allOps(db), key, id);
  if (id !== current) return;
  $('history-error').textContent = '';
  $('history-list').replaceChildren(...versions.map(version => {
    const article = document.createElement('article');
    const date = document.createElement('small');
    date.textContent = version.timestamp ? editDate(version.timestamp, version.body.length) : '较早版本';
    const title = document.createElement('h3');
    title.textContent = version.title || '未命名笔记';
    const preview = document.createElement('p');
    preview.textContent = previewBody(version.body) || (version.body.includes('surge-blob:') ? '附件' : '空白笔记');
    const restore = document.createElement('button');
    restore.textContent = '恢复此版本';
    restore.onclick = async () => {
      const isMap = $('mindmap-dialog').open;
      if (isMap && mindmapState() !== mindmapOriginal && !confirm(t('这会覆盖导图中尚未保存的修改，继续恢复吗？'))) return;
      const fields = {};
      if (original.title !== version.title) fields.title = version.title;
      if (original.body !== version.body) fields.body = version.body;
      restore.disabled = true;
      try {
        if (Object.keys(fields).length) {
          await saveFields(id, { ...fields, updatedAt: Date.now() }, { expected: new Map([[id, original.stamps]]) });
        }
        $('history').close();
        openEditor(id);
      } catch (error) { $('history-error').textContent = failureText(error); }
      finally { restore.disabled = false; }
    };
    article.append(date, title, preview, restore);
    return article;
  }));
  if (!versions.length) $('history-list').textContent = '还没有历史版本';
  showEditorMenu();
  $('mindmap-more-menu').hidden = true;
  $('history').showModal();
  $('history').scrollTop = 0;
}
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('/sw.js').catch(console.warn);
initPreviewStatus();
$('connect').onclick = migrateLegacy;
$('enable-sync').onclick = connectSync;
$('disable-sync').onclick = disableSync;
$('reset-sync').onclick=()=>{
  if(!server || server!==$('server').value.trim().replace(/\/$/,'') || token!==$('token').value.trim()) {
    $('settings-error').textContent='请先确认当前连接，请勿同时更换服务器或访问令牌';
    return;
  }
  $('reset-message').textContent=$('reset-result').textContent='';
  $('reset-dialog').showModal();
};
$('reset-form').onsubmit=submitReset;
$('reset-cancel').onclick=()=>$('reset-dialog').close();
$('reset-dialog').oncancel=event=>{ if(resetting) event.preventDefault(); };
$('reset-dialog').onclose=()=>$('reset-form').reset();
$('passphrase').onkeydown = event => { if (event.key === 'Enter') $('connect').click(); };
initializePreferences();
const importReview = initImportReview({
  state() {
    // Starting or pausing a focus session does not write any note fields.
    const protectedLinks = focusTimer.taskId ? new Map(links).set(focusTimer.taskId, []) : links;
    return { notes, links: protectedLinks, undo: aiUndo };
  },
  canImport: () => !localIssues.has('aiUndo') && !selectMode && !postingMemo &&
    !resetting && view !== 'trash' && view !== 'archived',
  source: availableSource, plain: editableBody, toast, closeSettings, failure: failureText,
  commit({ changes, expected }, undoing) {
    const options = { expected, expectedMeta: { aiUndo: undoCipher } };
    if (undoing) { options.meta = { aiUndo: null }; options.protectSources = true; }
    else options.remember = true;
    return saveChanges(changes, options);
  },
  navigate(target) {
    if (!$('editor').hidden || selectMode || !$('settings-panel').hidden || !$('category-panel').hidden) return;
    memoFilter = 'all';
    query = $('search').value = '';
    setTab(target, 'all');
  }
});
function openPreference(kind) {
  const dialog = $('preference-dialog');
  const options = kind === 'language' ? [['zh-CN', '简体中文'], ['en', 'English']] : [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']];
  const selected = kind === 'language' ? locale() : (localStorage.getItem('surge-theme') || 'system');
  $('preference-dialog-title').textContent = t(kind === 'language' ? '语言' : '主题');
  $('preference-options').replaceChildren(...options.map(([value, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'preference-option';
    button.setAttribute('role', 'radio');
    button.setAttribute('aria-checked', String(value === selected));
    const text = document.createElement('span'); text.textContent = t(label);
    const check = document.createElement('span'); check.className = 'preference-check'; check.setAttribute('aria-hidden', 'true');
    if (value === selected) check.append(icon('check'));
    if (kind === 'theme') button.append(icon({system:'monitor', light:'sun', dark:'moon'}[value]));
    button.append(text, check);
    button.onclick = () => {
      dialog.close();
      if (kind === 'language') { setLanguage(value); render(); }
      else setTheme(value);
    };
    return button;
  }));
  dialog.showModal();
}
$('language-select').onclick = () => openPreference('language');
$('theme-select').onclick = () => openPreference('theme');
$('preference-close').onclick = () => $('preference-dialog').close();
$('preference-dialog').onclick = event => { if (event.target === $('preference-dialog')) $('preference-dialog').close(); };
$('glass-toggle').onchange = event => setGlass(event.target.checked);
$('settings-back').onclick = closeSettings;
$('settings-panel').addEventListener('keydown', event => {
  if (event.key === 'Escape' && !event.isComposing) {
    event.preventDefault();
    closeSettings();
  }
});
$('settings-panel').onclick = event => { if (event.target === $('settings-panel')) closeSettings(); };
$('open-archive').onclick = () => { closeSettings(); setView('archived'); };
$('open-trash').onclick = () => { closeSettings(); setView('trash'); };
let updateUrl = null;
$('check-update').onclick = async () => {
  const statusNode = $('update-status');
  const button = $('check-update');
  updateUrl = null;
  $('open-update').hidden = true;
  button.disabled = true;
  statusNode.textContent = '正在检查…';
  try {
    const release = await latestRelease(DEFAULT_REPOSITORY);
    const comparison = compareVersions(release.version, APP_VERSION);
    if (comparison === null) statusNode.textContent = `最新版本：${release.version}`;
    else statusNode.textContent = comparison > 0 ? `发现新版本 ${release.version}` : `已是最新版本（${APP_VERSION}）`;
    if (comparison === null || comparison > 0) {
      updateUrl = release.apk || release.page;
      $('open-update').textContent = release.apk ? '下载 Android 安装包' : '查看 GitHub 版本';
      $('open-update').hidden = !updateUrl;
    }
  } catch (error) { statusNode.textContent = error.message || '检查失败，请确认网络连接'; }
  finally { button.disabled = false; }
};
$('open-update').onclick = async () => {
  if (!updateUrl) return;
  try {
    if (window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.Browser) await window.Capacitor.Plugins.Browser.open({ url: updateUrl });
    else window.open(updateUrl, '_blank', 'noopener,noreferrer');
  } catch { $('update-status').textContent = '无法打开下载页'; }
};
window.surgeHandleBack = () => {
  const modal = document.activeElement?.closest('dialog[open]') || [...document.querySelectorAll('dialog[open]')].at(-1);
  if (modal) {
    if (modal.id === 'category-archive-dialog' && $('category-archive-confirm').disabled) return true;
    if (modal.id === 'record-dialog' && recorder?.state === 'recording') $('record-cancel').click();
    else if (modal.id === 'ai-dialog') $('ai-close').click();
    else if (modal.id === 'todo-dialog') requestTaskClose();
    else if (modal.id === 'memo-dialog') requestMemoClose();
    else if (modal.id === 'share-dialog') $('share-cancel').click();
    else if (modal.id === 'mindmap-dialog') closeMindmapEditor();
    else if (modal.id === 'drawing-dialog') closeDrawingEditor();
    else modal.close();
    return true;
  }
  if (!$('settings-panel').hidden) { closeSettings(); return true; }
  if (!$('editor').hidden) {
    if (!$('background-strip').hidden || !$('more-menu').hidden) showEditorMenu();
    else if (attachmentTarget) hideAttachmentActions();
    else $('back').click();
    return true;
  }
  if (selectMode) { exitSelection(); render(); return true; }
  if (!$('category-panel').hidden) {
    if (categorySelectMode) { categorySelectMode = false; selectedCategories.clear(); renderCategoryPanel(allFolders()); }
    else closeCategoryPanel();
    return true;
  }
  if (query) { clearSearch(); return true; }
  if (tab === 'todos' && calendarMode) { setPlanFilter(calendarMode); return true; }
  if (tab !== 'notes') { setTab('notes'); return true; }
  if (archiveFolder) { setView('archived'); return true; }
  if (view === 'trash' || view === 'archived') { setView('all'); return true; }
  return false;
};
$('new-note').onclick = createForTab;
$('fab').onclick = createForTab;
$('create-mindmap-inline').onclick = convertDraftToMindmap;
$('clear-trash').onclick = async () => {
  const ids = [...notes.values()].filter(note => note.deleted && !note.purged && !isFolderRecord(note)).map(note => note.id);
  if (!ids.length || !confirm(t(`清空回收站中的 ${ids.length} 项？`))) return;
  try { await purgeNotes(ids); } catch (error) { toast(failureText(error)); }
};
$('start-focus').onclick = () => {
  if (!editingTodoId || !todoOriginal) return;
  if (JSON.stringify(taskEditorState()) !== initialTaskState) {
    $('todo-error').textContent = t('请先保存修改，再开始计时。');
    $('todo-error').scrollIntoView({ block: 'nearest' });
    return;
  }
  $('todo-dialog').close();
  focusTimer.start(editingTodoId);
};
$('todo-close').onclick = requestTaskClose;
const hideFirstLineOption = () => { $('first-step').hidden = true; };
$('todo-edit-items').addEventListener('input', hideFirstLineOption);
$('todo-edit-items').addEventListener('click', event => { if (event.target.closest('button')) hideFirstLineOption(); });
$('todo-edit-items').addEventListener('keydown', event => {
  if (event.altKey || ['Backspace', 'Enter'].includes(event.key)) hideFirstLineOption();
});
$('todo-title').addEventListener('input', hideFirstLineOption);
$('todo-dialog').oncancel = event => { event.preventDefault(); requestTaskClose(); };
$('todo-dialog').onclick = event => { if (event.target === $('todo-dialog')) requestTaskClose(); };
$('todo-dialog').addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
    event.preventDefault();
    $('todo-done').click();
  }
}, true);
$('todo-reminder-button').onclick = openReminderDialog;
$('reminder-prev').onclick = () => { reminderMonth = new Date(reminderMonth.getFullYear(), reminderMonth.getMonth() - 1, 1); renderReminderCalendar(); };
$('reminder-next').onclick = () => { reminderMonth = new Date(reminderMonth.getFullYear(), reminderMonth.getMonth() + 1, 1); renderReminderCalendar(); };
$('reminder-lunar').onchange = renderReminderCalendar;
$('reminder-cancel').onclick = () => $('reminder-dialog').close();
$('reminder-clear').onclick = () => {
  $('todo-reminder').value = '';
  todoReminderRule = 'none';
  todoReminderLunar = false;
  updateTodoDateText();
  $('reminder-dialog').close();
};
$('reminder-confirm').onclick = () => {
  const [hour, minute] = $('reminder-time').value.split(':').map(Number);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) { $('reminder-error').textContent = '选择提醒时间'; return; }
  const date = new Date(reminderSelectedDate.getFullYear(), reminderSelectedDate.getMonth(), reminderSelectedDate.getDate(), hour, minute);
  const rule = $('reminder-repeat').value;
  if (!reminderOccurrences(date.getTime(), rule, $('reminder-lunar').checked, Date.now(), 1).length) { $('reminder-error').textContent = '选择未来的提醒时间'; return; }
  $('todo-reminder').value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  todoReminderRule = rule;
  todoReminderLunar = $('reminder-lunar').checked;
  updateTodoDateText();
  $('reminder-dialog').close();
};
$('todo-add-item').onclick = () => { hideFirstLineOption(); focusTodoEditInput(addTodoEditItem()); };
async function saveTask(action) {
  const state = taskEditorState();
  const original = todoOriginal;
  const creating = !editingTodoId;
  const id = editingTodoId || crypto.randomUUID();
  const controls = $('todo-dialog').querySelectorAll('input:enabled,button:enabled');
  const dirty = JSON.stringify(state) !== initialTaskState;
  const edits = action === 'save' || (dirty && action === 'archive');
  if (edits && !validSchedule($('todo-day'), $('todo-time'))) return;
  if (action === 'save' && !creating && !dirty) return $('todo-dialog').close();
  if (edits && !state.items.length) {
    $('todo-error').textContent = t('请填写至少一项待办');
    return;
  }
  if (action === 'delete' && !confirm(t('将这条待办移至回收站？'))) return;
  const expected = new Map();
  if (original) expected.set(id, original.stamps);
  if (todoSource) expected.set(todoSource.id, todoSource.stamps);
  controls.forEach(control => control.disabled = true);
  try {
    const changedAlarm = state.reminderAt && state.reminderAt !== original?.reminderAt && action === 'save';
    if (changedAlarm && !await ensureNotificationPermission()) {
      $('todo-error').textContent = t('请允许通知权限，或移除提醒后保存');
      return;
    }
    const checklist = state.items.length > 1 || (state.title && state.title !== state.items[0]?.text);
    const title = checklist ? (state.title || t('待办清单')) : state.items[0]?.text;
    const fields = edits ? taskFields(original, { ...state, title }) : {};
    if (action === 'archive') fields.archived = !original.archived;
    if (action === 'delete' || action === 'restore') fields.deleted = action === 'delete';
    if (!Object.keys(fields).length) return $('todo-dialog').close();
    fields.updatedAt = Date.now();
    const result = await saveFields(id, fields, { expected });
    if (checklist) todoExpanded.add(id); else todoExpanded.delete(id);
    $('todo-dialog').close();
    if (creating && tab === 'todos') {
      const saved = result.get(id);
      if (query) query = $('search').value = '';
      const done = todoDone(saved);
      const day = done ? dayKey(planOf(saved).completedAt) : plannedDay(saved);
      if (calendarMode && day) calendarDay = day;
      else if (calendarMode || (planFilter === 'done' && !done) || (planFilter === 'unscheduled' && day) ||
               (planFilter === 'today' && (!day || day > dayKey()))) {
        calendarMode = '';
        planFilter = !day ? 'unscheduled' : day === dayKey() ? 'today' : 'all';
      }
      if (done) completedTodosOpen = true;
    }
    render();
    const message = action === 'delete' ? '已移至回收站' : action === 'restore' ? '已恢复' : action === 'archive' ?
      (original.archived ? '已取消归档' : '已归档') : creating ? (todoSourceId ? '已创建关联待办' : '已添加待办') : '待办已更新';
    undoTask(original, result.get(id), fields, message);
    if (changedAlarm) requestExactAlarmIfNeeded();
  } catch (error) {
    $('todo-error').textContent = failureText(error);
    $('todo-error').scrollIntoView({ block: 'nearest' });
  } finally { controls.forEach(control => control.disabled = false); }
}
$('todo-done').onclick = () => saveTask('save');
$('todo-archive').onclick = () => saveTask('archive');
$('todo-delete').onclick = () => saveTask('delete');
$('todo-restore').onclick = () => saveTask('restore');
$('back').onclick = closeEditor;
$('batch-cancel').onclick = () => { exitSelection(); render(); };
async function editSelection(field, value) {
  const changes = [...selectedNotes].filter(id => notes.has(id) && notes.get(id)[field] !== value)
    .map(id => ({ id, fields: { [field]: value } }));
  try {
    if (changes.length) {
      const before = changes.map(({ id }) => ({ id, fields: { [field]: notes.get(id)[field], updatedAt: notes.get(id).updatedAt } }));
      const undo = field === 'archived' && !value ? unarchiveUndo(archiveGroups,before) : before;
      const saved = await saveGroup(changes, undo !== before ? {previewRevision:revision} : {});
      const savedRevision = revision;
      const expected = new Map(undo.map(({id}) => [id, (saved.get(id) || notes.get(id)).stamps]));
      const message = field === 'pinned' ? (value ? '已置顶' : '已取消置顶') :
        field === 'archived' ? (value ? '已归档' : '已取消归档') : value ? '已移至回收站' : '已恢复';
      toast(t(message), '撤销', () => saveChanges(undo, {
        expected, ...(undo !== before && {previewRevision:savedRevision})
      }));
    }
    exitSelection(); render();
  } catch (error) { toast(failureText(error)); }
}
$('batch-pin').onclick = () => editSelection('pinned', ![...selectedNotes].every(id => notes.get(id)?.pinned));
$('batch-archive').onclick = () => editSelection('archived', view !== 'archived');
$('batch-move').onclick = () => openMoveDialog([...selectedNotes]);
$('batch-restore').onclick = () => editSelection('deleted', false);
$('batch-delete').onclick = async () => {
  if (view !== 'trash') return editSelection('deleted', true);
  const ids = [...selectedNotes];
  if (!confirm(t(`彻底删除选中的 ${ids.length} 项？此操作无法撤销。`))) return;
  try {
    await purgeNotes(ids);
    exitSelection(); render();
  } catch (error) { toast(failureText(error)); }
};
$('move-note').onclick = () => openMoveDialog([current]);
$('move-cancel').onclick = () => $('move-dialog').close();
$('move-save').onclick = async () => {
  const folder = $('move-folder').value;
  const ids = moveTargets.filter(id => notes.has(id) && notes.get(id).folder !== folder);
  const changes = ids.filter(id => id !== draftId).map(id => ({ id, fields: { folder } }));
  $('move-save').disabled = true;
  try {
    if (changes.length) {
      const result = await saveGroup(changes);
      if (mindmapTarget?.standalone && result.has(current)) mindmapTarget.original = result.get(current);
    }
    if (draftId && ids.includes(draftId)) await changeNote(draftId, 'folder', folder);
    $('move-dialog').close();
    moveTargets = [];
    exitSelection(); render();
  } catch (error) { $('move-error').textContent = failureText(error); }
  finally { $('move-save').disabled = false; }
};
for (const id of ['edit-undo', 'edit-redo', 'show-format', 'hide-format']) {
  $(id).addEventListener('pointerdown', event => event.preventDefault());
}
$('edit-undo').onclick = () => undoEditor();
$('edit-redo').onclick = () => redoEditor();
function updateFormatButtons() {
  if ($('format-toolbar').hidden) return;
  const range = editorRange();
  const node = range.startContainer;
  const block = (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('p,div,li,h1,h2,h3,h4,h5,h6');
  const list = block?.closest('ul,ol');
  const active = {
    unordered:list?.tagName === 'UL', ordered:list?.tagName === 'OL', quote:!!block?.closest('blockquote'),
    bold:document.queryCommandState('bold'), italic:document.queryCommandState('italic'),
    underline:document.queryCommandState('underline'), strike:document.queryCommandState('strikeThrough')
  };
  for (const button of $('format-toolbar').querySelectorAll('[data-format]')) {
    const kind = button.dataset.format;
    if (['indent','outdent','divider'].includes(kind)) continue;
    const pressed = kind.startsWith('align-') ? kind === 'align-' + (block?.dataset.align || 'left') :
      /^h[1-6]$/.test(kind) ? block?.tagName.toLowerCase() === kind : active[kind];
    button.setAttribute('aria-pressed', String(!!pressed));
  }
}
$('show-format').onclick = () => {
  $('editor-toolbar').hidden = true;
  $('format-toolbar').hidden = false;
  $('format-scroll').scrollLeft = 0;
  updateFormatButtons();
};
$('hide-format').onclick = () => { $('format-toolbar').hidden = true; $('editor-toolbar').hidden = false; };
document.querySelectorAll('[data-format]').forEach(button => {
  button.addEventListener('pointerdown', event => event.preventDefault());
  button.onclick = () => { applyFormat(button.dataset.format); updateFormatButtons(); };
});
function showEditorMenu(id = null) {
  for (const [menu, trigger] of [['more-menu', 'more'], ['background-strip', 'background-button']]) {
    $(menu).hidden = id !== menu;
    $(trigger).setAttribute('aria-expanded', String(id === menu));
  }
}
function toggleEditorMenu(id, event) {
  const open = $(id).hidden;
  showEditorMenu(open ? id : null);
  if (open && !event.detail) ($(id).querySelector('button.active') || $(id).querySelector('button:not([hidden])'))?.focus();
}
$('editor').addEventListener('pointerdown', event => {
  if (!event.target.closest('#more, #more-menu, #background-button, #background-strip')) showEditorMenu();
});
document.addEventListener('keydown', async event => {
  if ($('editor').hidden || !current || event.defaultPrevented || event.isComposing || composingTitle || composingBody ||
      event.keyCode === 229 || document.querySelector('dialog[open]')) return;
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault();
    const id = current;
    if (await editorReady(id) && id !== draftId) toast(t('已保存在本机'));
    return;
  }
  if (event.key !== 'Escape' || event.target.closest('.attachment-caption-input')) return;
  event.preventDefault();
  const trigger = $('editor').querySelector('.editor-top [aria-expanded="true"]');
  if (trigger) {
    showEditorMenu();
    trigger.focus();
  } else if (attachmentTarget) {
    attachmentTarget.focus({preventScroll:true});
    hideAttachmentActions();
  } else if (!$('format-toolbar').hidden) {
    $('hide-format').click();
    focusRange();
  } else closeEditor();
});
for (const [id, label] of backgrounds) {
  const button = document.createElement('button');
  button.type = 'button';
  button.dataset.background = id;
  button.append(icon('check'));
  button.setAttribute('aria-label', label);
  button.title = label;
  button.onclick = async () => {
    if (!current) return;
    const noteId = current;
    showEditorMenu();
    try {
      const note = notes.get(noteId);
      if (!note || backgroundColor(note) === id) return;
      const old = note.background;
      const background = old && typeof old === 'object' && !Array.isArray(old) ? { ...old, color:id } : id;
      await changeNote(noteId, 'background', background);
      if (current === noteId) $('editor').dataset.background = id;
    } catch { /* The prior background stays visible. changeNote reports the failure. */ }
  };
  $('background-strip').append(button);
}
$('background-button').onclick = event => {
  for (const button of $('background-strip').children) {
    const selected = button.dataset.background === $('editor').dataset.background;
    button.classList.toggle('active',selected);
    button.setAttribute('aria-pressed',String(selected));
  }
  toggleEditorMenu('background-strip', event);
};
// Closing a soft keyboard expands the body and can clamp its scrollTop.
// Keep the menu anchored through layout changes. Dismiss it on a user pan.
for (const type of ['touchmove', 'wheel']) {
  $('note-body').addEventListener(type, () => {
    if (attachmentTarget) hideAttachmentActions();
  }, { passive:true });
}
$('note-body').addEventListener('scroll', () => {
  if (!attachmentTarget) return;
  const view = $('note-body').getBoundingClientRect();
  const photo = attachmentTarget.getBoundingClientRect();
  if (photo.bottom <= view.top || photo.top >= view.bottom) hideAttachmentActions();
  else positionAttachmentActions();
});
$('note-body').addEventListener('click', event => { if (!event.target.closest('.rich-attachment')) hideAttachmentActions(); });
document.querySelectorAll('[data-attachment-action]').forEach(button => button.onclick = async () => {
  const card = attachmentTarget, payload = attachmentPayload;
  if (!card || !payload || !card.isConnected) return;
  const action = button.dataset.attachmentAction;
  if (action !== 'caption') {
    card.querySelector('.attachment-caption-input')?.blur();
    await attachmentWriteQueue;
    if (!card.isConnected || card.querySelector('.attachment-caption-input')) return;
  }
  hideAttachmentActions();
  if (action === 'preview') { viewImage(card); return; }
  if (action === 'caption') {
    const existing = card.querySelector('.attachment-caption-input');
    if (existing) { existing.focus(); return; }
    const input = document.createElement('input');
    input.className = 'attachment-caption-input';
    input.value = payload.caption || '';
    input.placeholder = '添加注释';
    input.setAttribute('aria-label', '图片注释');
    let committed = false;
    const removeInput = () => {
      input.onblur = null;
      try { if (input.parentNode) input.parentNode.removeChild(input); } catch {}
    };
    const commit = () => {
      if (committed) return;
      committed = true;
      const caption = input.value.trim();
      removeInput();
      if (caption !== (payload.caption || '')) {
        replaceAttachmentPayload(card, payload, { caption }).catch(error => {
          if (card.isConnected) {
            committed = false;
            card.append(input);
            input.onblur = commit;
            input.focus();
          }
          toast(failureText(error));
        });
      }
    };
    card.append(input);
    input.focus();
    revealEditorCaret();
    input.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
      else if (event.key === 'Escape') {
        event.preventDefault();
        committed = true;
        removeInput();
        card.focus({preventScroll:true});
      }
    };
    input.onblur = commit;
  } else if (action === 'draw') openDrawingEditor(payload, card, current);
  else if (action === 'mindmap') openMindmapEditor(payload, card, current);
  else if (action === 'resize') {
    const sizes = [1, .75, .5];
    const next = sizes[(sizes.indexOf(payload.scale || 1) + 1) % sizes.length];
    try {
      await replaceAttachmentPayload(card, payload, { scale:next });
      if (!retryEdits.has(current)) toast(`大小 ${Math.round(next * 100)}%`);
    } catch (error) { toast(failureText(error)); }
  } else if (action === 'copy') {
    beginHistoryMutation();
    let saving;
    try {
      const clone = attachmentNode(card.dataset.marker);
      const after = document.createElement('p');
      card.after(clone, after);
      const range = document.createRange(); range.selectNodeContents(after); range.collapse(true); focusRange(range);
      saving = saveEditorBody();
    } finally { endHistoryMutation(); }
    await saving;
    await renderAttachments(current);
  } else if (action === 'delete') {
    beginHistoryMutation();
    let saving;
    try {
      const after = card.nextElementSibling?.matches('p') ? card.nextElementSibling : document.createElement('p');
      if (!after.isConnected) card.after(after);
      card.remove();
      const range = document.createRange(); range.selectNodeContents(after); range.collapse(true); focusRange(range);
      saving = saveEditorBody();
    } finally { endHistoryMutation(); }
    await saving;
  }
});
$('trash-back').onclick = () => setView(archiveFolder ? 'archived' : 'all');
$('mobile-folders').onclick = openCategoryPanel;
$('mobile-settings').onclick = showSettings;
$('layout-toggle').onclick = () => { layout = layout === 'list' ? 'grid' : 'list'; localStorage.setItem('surge-layout', layout); render(); };
$('category-back').onclick = () => {
  if (categorySelectMode) { categorySelectMode = false; selectedCategories.clear(); renderCategoryPanel(allFolders()); }
  else closeCategoryPanel();
};
$('category-select-toggle').onclick = () => {
  const folders = allFolders();
  if (!categorySelectMode) categorySelectMode = true;
  else if (selectedCategories.size === folders.length) selectedCategories.clear();
  else selectedCategories = new Set(folders);
  renderCategoryPanel(folders);
};
$('category-create').onclick = () => openFolderDialog();
$('category-archives').onclick = () => setView('archived');
$('category-archive').onclick = () => {
  if (selectedCategories.size !== 1) return;
  const [name] = selectedCategories;
  openCategoryArchive(name, archiveGroups.has(name));
};
$('category-edit').onclick = () => { if (selectedCategories.size === 1) openFolderDialog('rename', [...selectedCategories][0]); };
$('category-delete').onclick = async () => {
  const folders = [...selectedCategories];
  if (!folders.length || !confirm(t(`删除选中的 ${folders.length} 个分类？其中的笔记会移到未分类。`))) return;
  try {
    await removeFolders(new Set(folders));
    categorySelectMode = false; selectedCategories.clear(); render();
  } catch (error) { toast(failureText(error)); }
};
$('category-pin').onclick = async () => {
  const folders = [...selectedCategories];
  if (!folders.length) return;
  const pinned = !folders.every(categoryPinned);
  const changes = folders.flatMap(name => {
    const records = categoryRecords(name);
    return records.length ? records.filter(note => !!note.pinned !== pinned).map(({ id }) => ({ id, fields: { pinned } })) : [newFolder(name, pinned)];
  });
  try {
    await saveGroup(changes);
    categorySelectMode = false; selectedCategories.clear(); render();
  } catch (error) { toast(failureText(error)); }
};
$('folder-manage-close').onclick = () => $('folder-manage-dialog').close();
let folderComposing = false, saveAfterComposition = false;
$('folder-name').addEventListener('compositionstart', () => { folderComposing = true; });
$('folder-name').addEventListener('compositionend', () => {
  folderComposing = false;
  if (saveAfterComposition) {
    saveAfterComposition = false;
    queueMicrotask(() => saveFolder(new Event('submit')));
  }
});
$('folder-dialog').querySelector('form').onsubmit = event => {
  if (folderComposing) { event.preventDefault(); saveAfterComposition = true; }
  else saveFolder(event);
};
$('folder-cancel').onclick = () => $('folder-dialog').close();
$('memo-input').addEventListener('input', persistDraft);
$('memo-input')?.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); $('memo-submit').click(); }
});
$('memo-submit').onclick = () => submitMemo();
$('memo-plan').onclick = () => submitMemo(true);
$('memo-edit-text').addEventListener('input', updateMemoEdit);
function requestMemoClose() {
  if (savingMemoEdit) return;
  const unchanged = !editImages.busy && memoOriginal?.body === composeMemo($('memo-edit-text').value, editImages.images).body;
  if (memoOriginal?.deleted || unchanged || confirm(t('要放弃未保存的随笔修改吗？'))) $('memo-dialog').close();
}
$('memo-edit-cancel').onclick = requestMemoClose;
$('memo-dialog').oncancel = event => { event.preventDefault(); requestMemoClose(); };
$('memo-dialog').onclick = event => { if (event.target === $('memo-dialog')) requestMemoClose(); };
$('memo-restore').onclick = async () => { if (await changeMemo(memoOriginal, 'deleted', false)) $('memo-dialog').close(); };
$('memo-unarchive').onclick = async () => { if (await changeMemo(memoOriginal, 'archived', false)) $('memo-dialog').close(); };
$('memo-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!editingMemoId || $('memo-form').querySelector('[type=submit]').disabled) return;
  const { body, attachments } = composeMemo($('memo-edit-text').value, editImages.images);
  savingMemoEdit = true;
  updateMemoEdit();
  try {
    if (memoOriginal.body !== body) await saveFields(editingMemoId, { body, updatedAt: Date.now() },
      { expected: new Map([[editingMemoId, memoOriginal.stamps]]), attachments });
    $('memo-dialog').close();
  } catch (error) { $('memo-error').textContent = failureText(error); }
  finally { savingMemoEdit = false; updateMemoEdit(); }
});
$('memo-dialog').addEventListener('close', () => {
  if ($('memo-dialog').open) return;
  editingMemoId = memoOriginal = null;
  editImages.reset();
});
updateMemoSubmit();
$('search').onfocus = closeCategoryPanel;
$('search').oninput = event => { query = event.target.value.toLowerCase().trim(); render(); };
document.querySelectorAll('.nav').forEach(button => { if (!button.dataset.tab) button.onclick = () => setView(button.dataset.view); });
document.querySelectorAll('[data-tab]').forEach(button => button.onclick = () => setTab(button.dataset.tab));
$('add-folder').onclick = () => openFolderDialog();
let composingTitle = false, composingBody = false;
function resizeNoteTitle() {
  const title = $('note-title');
  title.style.height = 'auto';
  title.style.height = title.scrollHeight + 'px';
}
// Rotation and the keyboard can change title wrapping without an input event.
let measuredTitleWidth = 0;
const titleSizeObserver = new ResizeObserver(([entry]) => {
  const width = entry.contentRect.width;
  if (width > 0 && Math.abs(width - measuredTitleWidth) > 0.5) {
    measuredTitleWidth = width;
    resizeNoteTitle();
  }
});
titleSizeObserver.observe($('note-title'));
function enterBody(event) {
  if (composingTitle || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  const body = $('note-body');
  const first = body.firstElementChild;
  if (first?.matches('figure,hr,table')) {
    const p = document.createElement('p');
    body.prepend(p);
    focusIn(p, true);
  } else if (first?.matches('ol,ul') && first.firstElementChild) focusItemStart(first.firstElementChild);
  else focusIn(first || body, true);
  revealEditorCaret();
}
$('note-title').addEventListener('keydown', event => {
  if (handleHistoryKey(event)) return;
  if (event.key === 'Enter') enterBody(event);
});

function applyMarkdownShortcut() {
  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.isCollapsed) return false;
  const caret = selection.getRangeAt(0);
  const anchor = caret.startContainer;
  if (anchor.nodeType === Node.TEXT_NODE && !/[ \u00a0*~)`]/.test(anchor.data[caret.startOffset - 1] || '')) return false;
  const element = anchor.nodeType === Node.ELEMENT_NODE ? anchor : anchor.parentElement;
  const block = element?.closest('p, div, li, h1, h2, h3, h4, h5, h6, td, th');
  const body = $('note-body');
  if (!block || block === body || !body.contains(block) || element.closest('figure,pre,[contenteditable=false]')) return false;
  // Never pair an inline delimiter across another block or embedded media.
  if (block.querySelector('figure,table,p,div,blockquote,ul,ol,pre')) return false;

  // Map DOM positions to text offsets, treating soft line breaks as line boundaries.
  const points = [];
  let text = '';
  const walk = node => {
    if (node.nodeType === Node.TEXT_NODE) {
      for (let i = 0; i < node.length; i++) { points.push([node, i]); text += node.data[i]; }
    } else if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BR') {
      const index = [...node.parentNode.childNodes].indexOf(node);
      points.push([node.parentNode, index]); text += '\n';
    } else if (node.nodeType === Node.ELEMENT_NODE && node.tagName !== 'INPUT') {
      node.childNodes.forEach(walk);
    }
  };
  walk(block);
  const before = document.createRange();
  before.selectNodeContents(block);
  before.setEnd(caret.startContainer, caret.startOffset);
  const prefixFragment = before.cloneContents();
  const prefixText = node => node.nodeType === Node.TEXT_NODE ? node.data : node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BR' ? '\n' : [...node.childNodes].map(prefixText).join('');
  const offset = prefixText(prefixFragment).length;
  const lineStart = text.lastIndexOf('\n', offset - 1) + 1;
  const prefix = text.slice(lineStart, offset).replace(/\u00a0/g, ' ');
  const list = /^([-*+]|\d+[.)]) $/.exec(prefix);
  const task = /^\[([ xX])\] $/.exec(prefix);
  const heading = /^(#{1,6}) $/.exec(prefix);
  const quote = prefix === '> ';
  if (block.tagName === 'LI' && task && lineStart === 0 && !block.querySelector('input')) {
    const marker = document.createRange();
    marker.setStart(...points[0]); marker.setEnd(caret.startContainer, caret.startOffset);
    marker.deleteContents();
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox'; checkbox.contentEditable = 'false'; checkbox.checked = task[1].toLowerCase() === 'x';
    block.prepend(checkbox, document.createTextNode(' '));
    const next = document.createRange(); next.setStart(block.childNodes[1], 1); next.collapse(true); focusRange(next);
    return true;
  }
  if (block.matches('p, div') && block.parentElement === body && (list || heading || quote)) {
    const markerStart = points[lineStart];
    if (!markerStart) return false;
    const lineEnd = text.indexOf('\n', offset);
    const tail = document.createRange();
    tail.setStart(caret.startContainer, caret.startOffset);
    if (lineEnd >= 0) tail.setEnd(...points[lineEnd]); else tail.setEnd(block, block.childNodes.length);
    const content = tail.extractContents();
    const marker = document.createRange(); marker.setStart(...markerStart); marker.setEnd(caret.startContainer, caret.startOffset); marker.deleteContents();
    // Split other soft lines into separate paragraphs around the transformed line.
    const afterRange = document.createRange(); afterRange.setStart(caret.startContainer, caret.startOffset); afterRange.setEnd(block, block.childNodes.length);
    const after = afterRange.extractContents();
    for (const child of [...after.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE && !child.textContent) child.remove();
    }
    if (after.firstChild?.nodeName === 'BR') after.firstChild.remove();
    const previous = points[lineStart - 1];
    if (previous?.[0].nodeType === Node.TEXT_NODE && previous[0].data[previous[1]] === '\n') {
      previous[0].deleteData(previous[1], 1);
    } else if (block.lastChild?.nodeName === 'BR') block.lastChild.remove();
    const replacement = document.createElement(list ? (/^\d/.test(list[1]) ? 'ol' : 'ul') : heading ? `h${heading[1].length}` : 'blockquote');
    if (list && replacement.tagName === 'OL') replacement.start = parseInt(list[1], 10);
    const target = list ? document.createElement('li') : quote ? document.createElement('p') : replacement;
    target.append(content);
    if (target !== replacement) replacement.append(target);
    block.after(replacement);
    if (after.childNodes.length) { const following = document.createElement('p'); following.append(after); replacement.after(following); }
    if (!block.textContent.trim() && !block.querySelector('img, input, .rich-attachment')) block.remove();
    focusIn(target, true);
    return true;
  }
  const token = /(?:(?<!\*)\*\*\*[^*]+\*\*\*|(?<!\*)\*\*[^*]+\*\*|(?<!\*)\*[^*]+\*|~~[^~]+~~|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)]+\))$/.exec(prefix)?.[0];
  if (token && points[offset - token.length] && !element.closest('code, a, figure')) {
    const typing = typingCommands.filter(command => !document.queryCommandState(command));
    const marker = document.createRange();
    marker.setStart(...points[offset - token.length]);
    marker.setEnd(caret.startContainer, caret.startOffset);
    if (marker.cloneContents().querySelector('*')) return false;
    const content = document.createDocumentFragment();
    renderInlineMarkdown(token, content);
    const last = content.lastChild;
    if (!last || last.nodeType !== Node.ELEMENT_NODE) return false;
    marker.deleteContents();
    marker.insertNode(content);
    marker.setStartAfter(last);
    marker.collapse(true);
    focusRange(marker);
    // Chromium inherits the style to the left even when the caret has left
    // the element. Keep subsequent typing in the original surrounding style.
    for (const command of typing) if (document.queryCommandState(command)) document.execCommand(command);
    return true;
  }
  return false;
}
$('note-title').addEventListener('compositionstart', () => { rememberSelection(); composingTitle = true; });
$('note-title').addEventListener('compositionend', event => { composingTitle = false; saveTitle(event.target); });
$('note-body').addEventListener('compositionstart', event => {
  if (event.target.closest('.attachment-caption-input')) return;
  rememberSelection();
  composingBody = true;
  updateBodyHint();
});
$('note-body').addEventListener('compositionend', event => {
  if (event.target.closest('.attachment-caption-input')) return;
  composingBody = false;
  applyMarkdownShortcut();
  saveEditorBody();
  pushEditorHistory();
});
function removeHeadingAtStart(event) {
  if (composingBody || event.isComposing) return false;
  const selection = window.getSelection();
  const range = selection?.rangeCount && selection.isCollapsed ? selection.getRangeAt(0) : null;
  const element = range && (range.startContainer.nodeType === Node.ELEMENT_NODE ? range.startContainer : range.startContainer.parentElement);
  const heading = element?.closest('h1, h2, h3, h4, h5, h6');
  if (heading?.parentElement !== $('note-body')) return false;
  const before = document.createRange();
  before.selectNodeContents(heading);
  before.setEnd(range.startContainer, range.startOffset);
  if (before.toString()) return false;
  event.preventDefault();
  beginHistoryMutation();
  try {
    const paragraph = document.createElement('p');
    while (heading.firstChild) paragraph.append(heading.firstChild);
    heading.replaceWith(paragraph);
    focusIn(paragraph, true);
    saveEditorBody();
  } finally { endHistoryMutation(); }
  return true;
}
$('note-body').addEventListener('keydown', event => {
  if (event.target.closest('.attachment-caption-input')) return;
  if (handleHistoryKey(event)) return;
  const modifier = event.metaKey || event.ctrlKey;
  if (event.key === 'Tab' && !modifier && !event.altKey && !event.isComposing) {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (range && listItemAtRange(range)) {
      event.preventDefault();
      applyFormat(event.shiftKey ? 'outdent' : 'indent');
      return;
    }
  }
  if (event.key === 'Backspace' && removeHeadingAtStart(event)) return;
  if (event.key === 'Enter' && !event.shiftKey) handleStructuredEdit(event, 'enter');
  else if (event.key === 'Backspace') handleStructuredEdit(event, 'backspace');
});
$('note-title').addEventListener('beforeinput', event => {
  if (event.inputType === 'insertLineBreak' || event.inputType === 'insertParagraph') return enterBody(event);
  if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') {
    if (!composingTitle && !event.isComposing) rememberSelection();
    return;
  }
  event.preventDefault();
  if (historyKeyHandled) return;
  runHistoryShortcut(event.inputType === 'historyRedo');
});
$('note-body').addEventListener('beforeinput', event => {
  if (event.target.closest('.attachment-caption-input')) return;
  if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
    event.preventDefault();
    if (historyKeyHandled) return;
    runHistoryShortcut(event.inputType === 'historyRedo');
  }
  else if (!composingBody && !event.isComposing) {
    rememberSelection();
    if (event.inputType === 'insertText' && insertChecklistLines(event,event.data)) return;
    if (event.inputType === 'insertParagraph') handleStructuredEdit(event, 'enter');
    else if (event.inputType === 'deleteContentBackward' && !removeHeadingAtStart(event)) handleStructuredEdit(event, 'backspace');
  }
});
document.addEventListener('selectionchange', () => {
  const selection = window.getSelection();
  if (selection.rangeCount && $('note-body').contains(selection.anchorNode)) {
    bodyRange = selection.getRangeAt(0).cloneRange();
    updateFormatButtons();
  }
});
$('note-body').addEventListener('change', event => {
  if (!event.target.matches('input[type="checkbox"]')) return;
  saveEditorBody();
  pushEditorHistory();
});
function caretRangeFromPoint(x, y) {
  let range = null;
  if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(x, y);
  else if (document.caretPositionFromPoint) {
    const position = document.caretPositionFromPoint(x, y);
    if (position) {
      range = document.createRange();
      range.setStart(position.offsetNode, position.offset);
      range.collapse(true);
    }
  }
  return range && $('note-body').contains(range.startContainer) ? range : null;
}
$('editor').addEventListener('paste', event => {
  if (!event.target.closest('#note-title, #note-body') || event.target.closest('.attachment-caption-input')) return;
  const entries = transferEntries(event.clipboardData);
  if (!entries.length) {
    if (event.target.closest('#note-body')) insertChecklistLines(event,event.clipboardData?.getData('text/plain'));
    return;
  }
  event.preventDefault();
  storeFiles(entries);
});
$('editor').addEventListener('dragover', event => {
  const types = [...(event.dataTransfer?.types || [])];
  if (!types.includes('Files') && !types.includes('text/html')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
$('editor').addEventListener('drop', event => {
  const entries = transferEntries(event.dataTransfer);
  const range = caretRangeFromPoint(event.clientX, event.clientY) || editorRange();
  if (!entries.length) {
    const text = event.dataTransfer?.getData('text/plain');
    if (!text || !event.dataTransfer.getData('text/html') || !event.target.closest('#note-body')) return;
    event.preventDefault();
    focusRange(range);
    if (!insertChecklistLines(event,text)) document.execCommand('insertText',false,text);
    return;
  }
  event.preventDefault();
  storeFiles(entries, { noteId:current, range });
});
// Never let a stray file drop replace the app with the dropped document.
window.addEventListener('dragover', event => { if ([...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault(); });
window.addEventListener('drop', event => { if ([...(event.dataTransfer?.types || [])].includes('Files')) event.preventDefault(); });
function saveTitle(input) {
  if (!composingTitle && /[\r\n]/.test(input.value)) input.value = input.value.replace(/[\r\n]+/g, ' ');
  resizeNoteTitle();
  if (!current || composingTitle) return;
  changeNote(current, 'title', input.value);
  pushEditorHistory();
}
$('note-title').oninput = event => saveTitle(event.target);
$('note-body').oninput = event => {
  if (!current || composingBody || event.isComposing || event.target.closest('.attachment-caption-input')) return;
  applyMarkdownShortcut();
  saveEditorBody();
  if (!historyMutationDepth) pushEditorHistory();
};
$('note-folder').onclick = openNoteFolderDialog;
$('note-folder-close').onclick = () => $('note-folder-dialog').close();
$('note-folder-dialog').onclick = event => { if (event.target === $('note-folder-dialog')) $('note-folder-dialog').close(); };
$('note-folder-create').onclick = () => {
  const id = current;
  $('note-folder-dialog').close();
  if (id) openFolderDialog('create', '', id);
};
async function noteMenuAction(field, value) {
  const id = current;
  if (!await editorReady(id)) return;
  showEditorMenu();
  try {
    await changeNote(id, field, value);
    if (id !== current) return;
    if (field === 'pinned') $('pin-note').replaceChildren(icon('pin'), t(value ? '取消置顶' : '置顶'));
    else if (field === 'deleted' && !value) openEditor(id);
    else closeEditor();
  } catch { /* changeNote reports the error without closing the editor. */ }
}
$('pin-note').onclick = () => noteMenuAction('pinned', !notes.get(current)?.pinned);
$('archive-note').onclick = () => noteMenuAction('archived', !notes.get(current)?.archived);
$('delete-note').onclick = () => noteMenuAction('deleted', true);
$('restore-note').onclick = () => noteMenuAction('deleted', false);
$('history-note').onclick = showHistory;
$('history-close').onclick = () => $('history').close();
$('more').onclick = event => toggleEditorMenu('more-menu', event);
$('sync-now').onclick = sync;
$('settings').onclick = showSettings;
for (const input of ['image', 'camera', 'file', 'audio']) {
  const picker = $('pick-' + input);
  picker.onclick = () => { picker.value = ''; };
  picker.onchange = () => {
    const entries = Array.from(picker.files || [], file => fileEntry(file, input));
    const pending = storeFiles(entries, pickerTarget || insertionTarget());
    pickerTarget = null;
    // Clearing the input before reading the file can release a picker URI.
    pending?.finally(() => { if (picker.files[0] === entries[0]?.file) picker.value = ''; });
  };
  picker.oncancel = () => { pickerTarget = null; };
}
document.querySelectorAll('[data-insert]').forEach(button => {
  button.addEventListener('pointerdown', event => event.preventDefault());
  button.onclick = () => {
    const action = button.dataset.insert;
    if (['image','file','audio'].includes(action)) pickerTarget = insertionTarget();
    if (['image', 'drawing', 'mindmap'].includes(action)) document.activeElement?.blur();
    if (action === 'text') focusRange();
    else if (action === 'task') insertTask();
    else if (action === 'table') insertBlock(tableNode());
    else if (action === 'image') $('image-source-dialog').showModal();
    else if (action === 'file') $('pick-file').click();
    else if (action === 'audio') $('record-dialog').showModal();
    else if (action === 'drawing') openDrawingEditor();
    else if (action === 'mindmap') openMindmapEditor();
  };
});
$('image-from-album').onclick = () => { $('image-source-dialog').close(); $('pick-image').click(); };
$('image-from-camera').onclick = () => { $('image-source-dialog').close(); $('pick-camera').click(); };
$('image-source-cancel').onclick = () => { pickerTarget = null; $('image-source-dialog').close(); };
$('mindmap-cancel').onclick = closeMindmapEditor;
$('mindmap-more').onclick = () => $('mindmap-more-menu').hidden = !$('mindmap-more-menu').hidden;
$('mindmap-history-note').onclick = showHistory;
$('mindmap-pin-note').onclick = async () => {
  if (!current || !mindmapTarget?.standalone) return;
  const { noteId: id, original } = mindmapTarget;
  try {
    const result = await saveFields(id, { pinned: !original.pinned, updatedAt: Date.now() }, { expected: new Map([[id, original.stamps]]) });
    if (id !== mindmapTarget?.noteId) return;
    mindmapTarget.original = result.get(id);
    $('mindmap-pin-note').replaceChildren(icon('pin'), t(notes.get(id).pinned ? '取消置顶' : '置顶'));
    $('mindmap-more-menu').hidden = true;
  } catch (error) { $('mindmap-error').textContent = failureText(error); }
};
$('mindmap-archive-note').onclick = () => saveMindmap({ archived: !mindmapTarget.original.archived });
$('mindmap-move-note').onclick = () => { $('mindmap-more-menu').hidden = true; openMoveDialog([current]); };
$('mindmap-delete-note').onclick = () => saveMindmap({ deleted: true });
$('mindmap-restore-note').onclick = () => saveMindmap({ deleted: false });
$('mindmap-add').onclick = () => addMindmapItem(mindmapActive, mindmapActive === 0);
$('mindmap-add-sibling').onclick = () => addMindmapItem(mindmapActive);
$('mindmap-add-child').onclick = () => addMindmapItem(mindmapActive, true);
$('mindmap-indent').onclick = () => shiftMindmapItem(mindmapActive, 1);
$('mindmap-outdent').onclick = () => shiftMindmapItem(mindmapActive, -1);
$('mindmap-view-toggle').onclick = () => setMindmapMode(mindmapMode === 'outline' ? 'map' : 'outline');
$('mindmap-edit-node').onclick = editMindmapGraphNode;
$('mindmap-center').onclick = () => selectMapNode(0, true);
$('mindmap-map-sibling').onclick = () => addMindmapItem(mindmapActive);
$('mindmap-map-child').onclick = () => addMindmapItem(mindmapActive, true);
$('mindmap-delete-node').onclick = () => deleteMindmapItem(mindmapActive);
async function saveMindmap(extra = {}) {
  const save = $('mindmap-save');
  if (save.disabled) return;
  if (!mindmapItems[0]?.text.trim()) { $('mindmap-error').textContent = '输入中心主题'; return; }
  const outline = mindmapItems.filter(item => item.text.trim()).map((item, index) => ({
    depth: index ? Math.max(1, item.depth) : 0, text: item.text.trim()
  }));
  const target = mindmapTarget;
  save.disabled = true;
  $('mindmap-more-menu').hidden = true;
  $('mindmap-error').textContent = '';
  try {
    if (target?.standalone) {
      const { noteId: id, original } = target;
      const creating = draftId === id;
      const fields = { ...extra };
      if (creating) {
        fields.kind = 'mindmap';
        if (original.folder) fields.folder = original.folder;
        if (original.pinned) fields.pinned = true;
        if (original.background !== 'paper') fields.background = original.background;
      }
      if (creating || mindmapState() !== mindmapOriginal) {
        if (original.title !== outline[0].text) fields.title = outline[0].text;
        const body = mindNoteBody(outline);
        if (original.body !== body) fields.body = body;
      }
      if (Object.keys(fields).length) {
        fields.updatedAt = Date.now();
        await saveFields(id, fields, { expected: new Map([[id, original.stamps]]) });
      }
      if (creating) draftId = null;
      current = null;
      render();
    } else {
      const data = bytesToUrl(new TextEncoder().encode(outlineToSvg(outline)));
      const payload = {
        kind: 'mindmap', name: '思维导图.svg', mime: 'image/svg+xml', data, outline,
        caption: target?.payload?.caption || '', scale: target?.payload?.scale || 1
      };
      if (target?.card) {
        if (!target.card.isConnected) throw staleWrite();
        await replaceAttachmentPayload(target.card, payload);
      } else await storePayload(payload, target?.noteId || current);
    }
    $('mindmap-dialog').close();
    mindmapTarget = null;
  } catch (error) { $('mindmap-error').textContent = failureText(error); }
  finally { save.disabled = false; }
}
$('mindmap-save').onclick = () => saveMindmap();
$('mindmap-dialog').addEventListener('close', () => {
  if (mindmapTarget?.standalone && draftId === mindmapTarget.noteId) { discardDraft(); current = null; render(); }
  mindmapTarget = null;
});
// Native back and Escape both pass through the same unsaved-change guard.
$('mindmap-dialog').addEventListener('cancel', event => { event.preventDefault(); closeMindmapEditor(); });
const canvas = $('drawing-canvas');
const context = canvas.getContext('2d');
let drawing = false, drawingTool = 'pencil', drawingTarget = null, drawingSource = null, drawingHistory = [], drawingHistoryIndex = -1, drawingRestoring = false;
function setDrawingPopover(name = null) {
  for (const type of ['color', 'size']) {
    const shown = name === type;
    $('drawing-' + type + '-popover').hidden = !shown;
    $('drawing-' + type + '-button').setAttribute('aria-expanded', String(shown));
    $('drawing-' + type + '-button').classList.toggle('active', shown);
  }
}
function setDrawingColor(value) {
  $('drawing-color').value = value;
  $('drawing-color-indicator').style.background = value;
  document.querySelectorAll('[data-drawing-color]').forEach(button => button.classList.toggle('active', button.dataset.drawingColor === value));
}
function setDrawingTool(tool) {
  drawingTool = tool;
  setDrawingPopover();
  document.querySelectorAll('[data-drawing-tool]').forEach(button => {
    const active = button.dataset.drawingTool === tool;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
}
function updateDrawingHistoryButtons() {
  $('drawing-undo').disabled = drawingHistoryIndex <= 0;
  $('drawing-redo').disabled = drawingHistoryIndex >= drawingHistory.length - 1;
}
function snapshotDrawing() {
  drawingHistory = drawingHistory.slice(0, drawingHistoryIndex + 1);
  drawingHistory.push(canvas.toDataURL('image/png'));
  if (drawingHistory.length > 16) drawingHistory.shift();
  drawingHistoryIndex = drawingHistory.length - 1;
  updateDrawingHistoryButtons();
}
function closeDrawingEditor() {
  if (drawingHistory[drawingHistoryIndex] !== drawingHistory[0] && !confirm(t('画板有未保存的更改，确定放弃吗？'))) return;
  $('drawing-dialog').close();
}
$('drawing-dialog').addEventListener('cancel', event => { event.preventDefault(); closeDrawingEditor(); });
async function restoreDrawing(index) {
  if (drawingRestoring || index < 0 || index >= drawingHistory.length) return;
  drawingRestoring = true;
  try {
    const image = new Image();
    image.src = drawingHistory[index];
    await image.decode();
    context.globalAlpha = 1;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0);
    drawingHistoryIndex = index;
    updateDrawingHistoryButtons();
  } finally { drawingRestoring = false; }
}
async function openDrawingEditor(payload = null, card = null, noteId = current) {
  if (!noteId) return;
  document.activeElement?.blur();
  drawingTarget = card ? { card, noteId, payload } : null;
  drawingSource = null;
  setDrawingTool('pencil');
  setDrawingColor($('drawing-color').value);
  await new Promise(resolve => setTimeout(resolve, 160));
  if (current !== noteId) return;
  $('drawing-dialog').showModal();
  await new Promise(requestAnimationFrame);
  const rect = document.querySelector('.drawing-canvas-shell').getBoundingClientRect();
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.max(1, Math.min(1800, Math.round(rect.width * scale)));
  canvas.height = Math.max(1, Math.min(2400, Math.round(rect.height * scale)));
  context.globalAlpha = 1;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  if (payload?.data) {
    const url = URL.createObjectURL(new Blob([urlToBytes(payload.data)], { type: payload.mime || 'image/png' }));
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const naturalWidth = image.naturalWidth || image.width;
      const naturalHeight = image.naturalHeight || image.height;
      const ratio = Math.min(canvas.width / naturalWidth, canvas.height / naturalHeight);
      const width = naturalWidth * ratio, height = naturalHeight * ratio;
      const x = (canvas.width - width) / 2, y = (canvas.height - height) / 2;
      context.drawImage(image, x, y, width, height);
      drawingSource = { width: naturalWidth, height: naturalHeight, rect: { x, y, width, height } };
    } catch { toast('绘图加载失败'); }
    finally { URL.revokeObjectURL(url); }
  }
  drawingHistory = [];
  drawingHistoryIndex = -1;
  snapshotDrawing();
}
const canvasPoint = event => {
  const rect = canvas.getBoundingClientRect();
  return { x: (event.clientX - rect.left) * canvas.width / rect.width, y: (event.clientY - rect.top) * canvas.height / rect.height };
};
canvas.onpointerdown = event => {
  if (drawingRestoring) return;
  event.preventDefault();
  drawing = true;
  canvas.setPointerCapture(event.pointerId);
  const point = canvasPoint(event);
  const styles = { pencil: { width: .7, alpha: .9 }, brush: { width: 2.4, alpha: .55 }, marker: { width: 3.5, alpha: .4 }, pen: { width: 1, alpha: 1 }, eraser: { width: 4, alpha: 1 } };
  const style = styles[drawingTool] || styles.pencil;
  context.globalAlpha = style.alpha;
  context.strokeStyle = drawingTool === 'eraser' ? '#fff' : $('drawing-color').value;
  context.fillStyle = context.strokeStyle;
  context.lineWidth = Number($('drawing-size').value) * style.width * canvas.width / canvas.getBoundingClientRect().width;
  context.lineCap = drawingTool === 'marker' ? 'square' : 'round';
  context.lineJoin = 'round';
  context.beginPath();
  context.arc(point.x, point.y, context.lineWidth / 2, 0, Math.PI * 2);
  context.fill();
  context.beginPath();
  context.moveTo(point.x, point.y);
};
canvas.onpointermove = event => {
  if (!drawing) return;
  event.preventDefault();
  const samples = event.getCoalescedEvents?.();
  for (const sample of samples?.length ? samples : [event]) {
    const point = canvasPoint(sample);
    context.lineTo(point.x, point.y);
    context.stroke();
  }
};
canvas.onpointerup = canvas.onpointercancel = () => { if (drawing) { drawing = false; context.globalAlpha = 1; snapshotDrawing(); } };
document.querySelectorAll('[data-drawing-tool]').forEach(button => button.onclick = () => setDrawingTool(button.dataset.drawingTool));
$('drawing-color-button').onclick = () => setDrawingPopover($('drawing-color-popover').hidden ? 'color' : null);
$('drawing-size-button').onclick = () => setDrawingPopover($('drawing-size-popover').hidden ? 'size' : null);
document.querySelectorAll('[data-drawing-color]').forEach(button => button.onclick = () => { setDrawingColor(button.dataset.drawingColor); setDrawingPopover(); });
$('drawing-color').oninput = event => { setDrawingColor(event.target.value); };
$('drawing-size').oninput = event => { $('drawing-size-value').textContent = event.target.value; };
$('drawing-undo').onclick = () => restoreDrawing(drawingHistoryIndex - 1);
$('drawing-redo').onclick = () => restoreDrawing(drawingHistoryIndex + 1);
$('drawing-clear').onclick = () => { context.globalAlpha = 1; context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); snapshotDrawing(); };
$('drawing-cancel').onclick = closeDrawingEditor;
$('drawing-save').onclick = async () => {
  const noteId = drawingTarget?.noteId || current;
  if (current !== noteId) { toast('请重新打开笔记'); return; }
  if (drawingTarget && drawingHistoryIndex === 0) { $('drawing-dialog').close(); return; }
  $('drawing-save').disabled = true;
  try {
    let exportCanvas = canvas;
    if (drawingTarget && drawingSource) {
      const scale = Math.min(1, 1800 / drawingSource.width, 2400 / drawingSource.height);
      const width = Math.max(1, Math.round(drawingSource.width * scale));
      const height = Math.max(1, Math.round(drawingSource.height * scale));
      exportCanvas = document.createElement('canvas');
      exportCanvas.width = width;
      exportCanvas.height = height;
      const exportContext = exportCanvas.getContext('2d');
      exportContext.fillStyle = '#fff';
      exportContext.fillRect(0, 0, width, height);
      const source = drawingSource.rect;
      exportContext.drawImage(canvas, source.x, source.y, source.width, source.height, 0, 0, width, height);
    }
    const blob = await new Promise(resolve => exportCanvas.toBlob(resolve, 'image/png'));
    if (!blob) { toast('绘图保存失败'); return; }
    if (blob.size > 5 * 1024 * 1024) { toast('绘图超过 5 MB'); return; }
    const data = bytesToUrl(new Uint8Array(await blob.arrayBuffer()));
    if (drawingTarget && !drawingTarget.card.isConnected) throw new Error('请重新打开笔记');
    if (drawingTarget) {
      const original = drawingTarget.payload || {};
      await replaceAttachmentPayload(drawingTarget.card, {
        ...original,
        kind: original.kind || 'drawing',
        name: original.name || '绘图.png',
        mime: 'image/png',
        data,
        caption: original.caption || '',
        scale: original.scale || 1
      });
    } else await storePayload({ kind: 'drawing', name: '绘图.png', mime: 'image/png', data }, noteId);
    $('drawing-dialog').close();
  } catch (error) { toast(error.message || '绘图保存失败'); }
  finally { $('drawing-save').disabled = false; }
};
let recorder = null, recordStream = null, recordChunks = [], recordCanceled = false;
$('record-start').onclick = async () => {
  try {
    recordStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recorder = new MediaRecorder(recordStream);
    recordChunks = [];
    recordCanceled = false;
    recorder.ondataavailable = event => { if (event.data.size) recordChunks.push(event.data); };
    recorder.onstop = async () => {
      recordStream?.getTracks().forEach(track => track.stop());
      if (!recordCanceled) {
        const type = recorder.mimeType || 'audio/webm';
        await storeFile(new File(recordChunks, '录音.webm', { type }), 'audio');
        $('record-dialog').close();
      }
      $('record-start').hidden = false;
      $('record-stop').hidden = true;
      $('record-status').textContent = '点击开始录音';
    };
    recorder.start();
    $('record-start').hidden = true;
    $('record-stop').hidden = false;
    $('record-status').textContent = '录音中…';
  } catch { toast('录音不可用，可选择音频文件'); }
};
$('record-stop').onclick = () => { if (recorder?.state === 'recording') recorder.stop(); };
$('record-cancel').onclick = () => {
  recordCanceled = true;
  if (recorder?.state === 'recording') recorder.stop();
  recordStream?.getTracks().forEach(track => track.stop());
  $('record-dialog').close();
};
$('record-pick').onclick = () => { $('record-dialog').close(); $('pick-audio').click(); };
window.visualViewport?.addEventListener('resize', () => { updateEditorViewport(); updateMindmapViewport(); updateTodoViewport(); });
window.visualViewport?.addEventListener('scroll', () => { updateEditorViewport(); updateMindmapViewport(); updateTodoViewport(); });
window.addEventListener('resize', () => { updateEditorViewport(); updateMindmapViewport(); updateTodoViewport(); });
window.addEventListener('online', sync);
window.addEventListener('popstate', () => setSettingsVisible(false));
document.addEventListener('visibilitychange', () => { if (!document.hidden) { sync(); queueReminderSync(); } });
setInterval(sync, 30000);
function refreshDay() {
  const minute = Math.floor(Date.now() / 60000);
  const refreshTimes = minute !== lastMinute && tab === 'todos' && !document.hidden && !document.querySelector('dialog[open]');
  lastMinute = minute;
  if (lastDay === dayKey()) {
    if (refreshTimes && key && !document.activeElement?.closest('#todos, #week, #filters')) render();
    return;
  }
  if (calendarDay === lastDay) calendarDay = dayKey();
  lastDay = dayKey();
  if (key) render();
}
setInterval(refreshDay, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshDay(); });
document.addEventListener('keydown', event => {
  if (event.isComposing || event.keyCode === 229 || !key || !$('editor').hidden || !$('settings-panel').hidden || !$('category-panel').hidden || document.querySelector('dialog[open]')) return;
  if (event.target.closest('input,textarea,[contenteditable]') || selectMode || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.key === 'Escape' && tab === 'todos' && calendarMode) { event.preventDefault(); setPlanFilter(calendarMode); }
  if (event.key === '/') { event.preventDefault(); $('search').focus(); }
  if (event.key.toLowerCase() === 'q') {
    event.preventDefault();
    if ($('capture').hidden) setTab('memos');
    $('memo-input').focus();
  }
});
try {
  await bootstrap();
} catch (error) {
  // Never present an empty workspace or create another key after a failed read.
  key = server = token = null;
  $('setup').hidden = $('app').hidden = true;
  $('load-failure').hidden = false;
  $('load-retry').onclick = () => location.reload();
  console.error('Failed to open local notebook', error.name);
}
