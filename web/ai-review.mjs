import { t, locale } from './preferences.mjs';
import { MAX_PROPOSAL_BYTES } from './proposals.mjs';
import { chooseSource } from './chooser.mjs';
import { dayKey } from './planner.mjs';
import { el, button, userText } from './ui.mjs';
import { sourceLabel } from './workspace.mjs';
import { previewProposal, createFromPreview, undoCandidates, undoChanges } from './review.mjs';

const $ = id => document.getElementById(id);
const en = () => locale() === 'en';
const tr = (zh, english) => en() ? english : zh;
const text = (zh, english) => el('p', 'review-copy', tr(zh, english));
const heading = (zh, english) => el('h3', '', tr(zh, english));
function control(id, label, action, primary = false) {
  const item = button(label, action, primary ? 'primary' : 'quiet-action');
  item.id = id;
  return item;
}
function checkbox(change) {
  const input = el('input');
  input.type = 'checkbox';
  input.onchange = change;
  return input;
}

export function initImportReview(ui) {
  const dialog = $('ai-dialog'), body = $('ai-body'), actions = $('ai-actions'), status = $('ai-status');
  const undoButton = $('undo-import');
  const cancel = () => control('ai-cancel', t('取消'), () => dialog.close());
  let busy = false, request = 0;
  function reset(...children) {
    body.replaceChildren(...children);
    actions.replaceChildren();
    status.textContent = '';
    body.scrollTop = 0;
  }
  function setBusy(value) {
    busy = value;
    dialog.toggleAttribute('aria-busy', value);
    for (const item of dialog.querySelectorAll('button,input,textarea')) {
      if (value && !item.disabled) { item.disabled = true; item.dataset.busy = '1'; }
      if (!value && item.dataset.busy) { item.disabled = false; delete item.dataset.busy; }
    }
  }
  async function write(batch, undoing) {
    if (busy) return;
    setBusy(true);
    try {
      await ui.commit(batch, undoing);
      dialog.close();
      if (undoing) {
        ui.closeSettings();
        ui.toast(tr('已撤销，记录可从回收站恢复', 'Undone. You can restore the records from Trash.'));
      } else {
        const count = batch.changes.length;
        ui.navigate(batch.changes.some(change => change.fields.kind === 'todo') ? 'todos' : 'memos');
        ui.toast(tr('已导入 ' + count + ' 项', 'Imported ' + count + (count === 1 ? ' item' : ' items')), '撤销', showUndo);
      }
    } catch (error) {
      status.textContent = error.code === 'STALE' ?
        tr('记录或撤销历史已变化。本次未写入，请刷新后重新核对。', 'The records or undo history changed. Nothing was written. Reload and review again.') :
        ui.failure(error);
    } finally { setBusy(false); }
  }
  // The global drop guard in app.mjs keeps a dropped file from navigating
  // away. Leave the editor's own attachment handling completely independent.
  function canDrop() {
    return !busy && !window.Capacitor?.isNativePlatform?.() && !$('app').hidden &&
      $('editor').hidden && $('settings-panel').hidden && $('category-panel').hidden &&
      !document.querySelector('dialog[open]') && ui.canImport() &&
      !(document.activeElement === $('memo-input') && $('memo-input').value.trim());
  }
  document.addEventListener('drop', async event => {
    const files = event.dataTransfer?.files;
    if (!files?.length) return;
    const ticket = ++request;
    if (files.length !== 1 || !/\.json$/i.test(files[0].name) || !canDrop() ||
        event.target.closest?.('textarea, input, [contenteditable], dialog')) return;
    event.preventDefault();
    const file = files[0];
    if (file.size > MAX_PROPOSAL_BYTES) {
      ui.toast(tr('计划文件不能超过 64 KiB。', 'Choose a plan file no larger than 64 KiB.'));
      return;
    }
    let value;
    try {
      value = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      if (ticket === request && canDrop()) ui.toast(tr('无法读取文件，请使用 UTF-8 编码。', 'Could not read the file. Use UTF-8 text.'));
      return;
    }
    // A second drop, editor or dialog may arrive while the file is read.
    if (ticket !== request || !canDrop()) return;
    let rows;
    try {
      if (!value.trimStart().startsWith('{')) throw new Error('请提供有效的 JSON 计划文件。');
      rows = previewProposal(value, ui.state().notes, ui.source);
    } catch (error) {
      ui.toast(tr(error.message.replaceAll('提案', '计划文件'), 'Invalid plan file. Check the JSON format, version, fields and dates.'));
      return;
    }
    $('ai-heading').textContent = t('导入计划');
    showPreview(rows);
    dialog.showModal();
  });

  function describeSource(detail, source) {
    const name = ui.plain(source.title || '').trim();
    const excerpt = ui.plain(source.body || '').replace(/\s+/g, ' ').trim();
    detail.append(userText('↳ ' + (name || excerpt || t('未命名笔记')), 'source-snippet'));
    if (name && excerpt && name !== excerpt) detail.append(userText(excerpt, 'source-snippet review-excerpt'));
  }
  function editPreview(rows, index, selected, scroll) {
    const row = rows[index], action = row.action;
    const task = action.type === 'todo';
    const cancel = control('ai-edit-cancel', t('取消'), () => showPreview(rows, selected, scroll));
    reset(heading(task ? tr('调整待办', 'Edit task') : tr('调整随笔', 'Edit memo')),
      text('修改只在预览中生效，更新后请重新勾选这项。', 'Changes only affect this preview. Select this item again after editing.'));
    function field(id, caption, type, value) {
      const label = el('label', 'proposal-field', caption);
      const node = el(type === 'textarea' ? 'textarea' : 'input');
      if (type !== 'textarea') node.type = type;
      node.id = 'ai-edit-' + id;
      node.autocomplete = 'off';
      node.value = value || '';
      label.append(node);
      body.append(label);
      return node;
    }
    const main = task ? field('title', t('标题'), 'text', action.title) : field('body', t('随笔内容'), 'textarea', action.body);
    let steps, date, source = row.source, sourceId = action.sourceId;
    if (task) {
      steps = field('steps', tr('步骤，每行一项', 'Steps, one per line'), 'textarea', action.items?.join('\n'));
      date = field('date', t('计划日'), 'date', action.day);
      date.max = '9999-12-31';
      const link = el('div', 'proposal-link');
      function renderSource() {
        const change = control('ai-edit-link', t(sourceId ? '更换来源' : '关联笔记或随笔'), () => {
          const records = Array.from(ui.state().notes.values()).filter(note => ui.source(note.id));
          chooseSource(records, sourceId, ui.plain, next => {
            source = next;
            sourceId = next?.id;
            renderSource();
          });
        });
        link.replaceChildren(change);
        if (sourceId) link.prepend(userText(sourceLabel(source), 'source-snippet'));
      }
      renderSource();
      body.append(link);
    }
    const update = control('ai-edit-save', tr('更新预览', 'Update preview'), () => {
      if (date && !date.validity.valid) return date.reportValidity();
      const edit = task ? { type:'todo', title:main.value } : { type:'memo', body:main.value };
      const items = steps?.value.split('\n').filter(line => line.trim());
      if (items?.length) edit.items = items;
      if (date?.value) edit.day = date.value;
      if (sourceId) edit.sourceId = sourceId;
      try {
        // Keep the source versions that the user previewed. Editing another
        // row must never refresh a stale reference behind their back.
        const frozen = new Map(rows.filter(entry => entry.source).map(entry => [entry.source.id, entry.source]));
        if (source && !frozen.has(sourceId)) frozen.set(sourceId, source);
        const json = JSON.stringify({ version:1, actions:rows.map((entry, i) => i === index ? edit : entry.action) });
        const next = previewProposal(json, ui.state().notes, id => frozen.get(id));
        selected[index] = false;
        showPreview(next, selected.map((value, i) => value && (!next[i].duplicate || rows[i].duplicate)), scroll);
      } catch (error) {
        status.textContent = tr(error.message.replaceAll('提案', '计划文件'), 'Check text, date, steps and length. Only plain text is supported.');
      }
    }, true);
    actions.append(cancel, update);
  }
  function showPreview(rows, checked = [], scroll = 0) {
    reset(heading('确认要添加的内容', 'Choose items to add'),
      text('只会新增勾选的项目。计划日不会开启系统通知。', 'Only checked items will be created. Dates do not schedule notifications.'));
    const state = ui.state();
    if (state.undo) body.append(text('应用后将替换本机上一次的撤销记录。', 'Applying will replace the previous undo record on this device.'));
    const checks = [];
    const selected = () => rows.filter((_, i) => checks[i].checked);
    const apply = control('ai-apply', '', () => write(createFromPreview(selected()), false), true);
    const update = () => {
      const count = selected().length;
      apply.disabled = count === 0;
      apply.textContent = tr('确认添加', 'Add selected') + ' (' + count + ')';
    };
    const choices = el('div', 'review-list');
    rows.forEach((row, index) => {
      const { action, source, unavailable, duplicate } = row;
      const box = checkbox(update);
      checks.push(box);
      box.disabled = unavailable;
      box.checked = !unavailable && !!checked[index];
      const detail = el('div');
      detail.append(el('small', '', action.type === 'memo' ? t('随笔') : t('待办') + ' · ' + (action.day || t('未安排'))),
        userText(action.title || action.body, 'review-title'));
      if (action.items) {
        const items = el('ul');
        for (const item of action.items) { const li = el('li'); li.append(userText(item)); items.append(li); }
        detail.append(items);
      }
      if (unavailable) detail.append(el('small', 'review-warning', tr('来源不可用，请检查编号或归档状态。', 'Source unavailable. Check the ID or archive.')));
      else if (source) describeSource(detail, source);
      if (duplicate) detail.append(el('small', 'review-warning', tr('内容重复，请确认是否仍要添加。', 'Duplicate. Check before adding again.')));
      if (action.day && action.day < dayKey()) detail.append(el('small', 'review-warning', tr('日期已过', 'Date in the past')));
      const card = el('div', 'review-option review-editable');
      const label = el('label');
      label.append(box, detail);
      const adjust = button(tr('调整', 'Edit'), () => editPreview(rows, index, checks.map(item => item.checked), body.scrollTop), 'adjust-proposal');
      adjust.setAttribute('aria-label', tr('调整第 ' + (index + 1) + ' 项', 'Edit item ' + (index + 1)));
      card.append(label, adjust);
      choices.append(card);
    });
    const selectLabel = tr('选择全部非重复项', 'Select all new items');
    body.append(control('ai-all', selectLabel, () => {
      checks.forEach((box, i) => { box.checked = !box.disabled && !rows[i].duplicate; });
      update();
    }), choices);
    update();
    actions.append(cancel(), apply);
    body.scrollTop = scroll;
  }
  function candidates() {
    const { undo, notes, links } = ui.state();
    return undoCandidates(undo, notes, links);
  }
  function updateUndo() {
    undoButton.hidden = !candidates().some(row => row.safe);
  }
  function showUndo() {
    if (busy || document.querySelector('dialog[open]')) return;
    const rows = candidates(), safe = rows.filter(row => row.safe);
    if (!safe.length) {
      undoButton.hidden = true;
      ui.toast(tr('没有可撤销的导入记录。', 'No imported records can be undone.'));
      return;
    }
    $('ai-heading').textContent = t('撤销上次导入');
    reset(text('未改动的项目将移至回收站。已编辑、已删除、被待办关联或本页正在计时的记录会保留。', 'Unchanged items will move to Trash. Edited or deleted records, sources linked to tasks, and the task in this tab’s focus timer are protected.'));
    const list = el('div', 'review-list');
    for (const { note, safe } of rows) {
      const detail = el('div', 'review-option');
      detail.append(userText(sourceLabel(note)), el('small', safe ? '' : 'review-warning', safe ? t('移至回收站') : tr('跳过', 'Skip')));
      list.append(detail);
    }
    body.append(list);
    const apply = control('ai-confirm-undo', tr('确认撤销', 'Confirm undo') + ' (' + safe.length + ')', () => write(undoChanges(safe), true), true);
    actions.append(cancel(), apply);
    dialog.showModal();
  }
  undoButton.onclick = showUndo;
  function dismiss() {
    if (busy) return;
    const cancel = $('ai-edit-cancel');
    if (cancel) cancel.click();
    else dialog.close();
  }
  $('ai-close').onclick = dismiss;
  dialog.oncancel = event => { event.preventDefault(); dismiss(); };
  dialog.onclose = () => {
    if (dialog.open) return;
    reset();
  };
  return { updateUndo };
}
