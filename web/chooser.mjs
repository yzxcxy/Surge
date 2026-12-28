import { t, locale } from './preferences.mjs';
import { button, createPager, el, icon, userText } from './ui.mjs';
import { noteKind, planOf, todoItems } from './planner.mjs';
import { dayLabel } from './workspace.mjs';

const en = () => locale() === 'en';

// Both pickers hold the original records until confirmation. A list rerender
// or background sync must not silently substitute a different version.
function choose({ title, placeholder, rows, current, multiple, apply, failure }) {
  const dialog = el('dialog', 'review-dialog chooser');
  dialog.id = 'record-chooser';
  dialog.setAttribute('aria-labelledby', 'chooser-heading');
  const header = el('header'), body = el('div', 'review-body'), footer = el('footer');
  const heading = el('h2', '', title);
  heading.id = 'chooser-heading';
  heading.prepend(icon(multiple ? 'calendar' : 'link'));
  const cancel = button(t('取消'), () => dialog.close(), 'quiet-action');
  const search = el('input');
  search.type = 'search';
  search.placeholder = placeholder;
  search.setAttribute('aria-label', placeholder);
  const list = el('div', 'review-list');
  const notice = el('p', 'form-error');
  notice.setAttribute('role', 'alert');
  const selected = new Set();
  const submit = button('', async () => {
    if (submit.disabled) return;
    cancel.disabled = submit.disabled = true;
    body.inert = true;
    try {
      await apply(Array.from(selected));
      dialog.close();
    } catch (error) {
      notice.textContent = failure(error);
    } finally {
      cancel.disabled = body.inert = false;
      update();
    }
  }, 'primary');
  submit.id = 'chooser-save';
  function update() {
    submit.disabled = !selected.size;
    submit.textContent = multiple ? (en() ? 'Schedule' : '安排') + ' (' + selected.size + ')' : t('确定');
  }
  function makeChoice({ note, label, text, detail }) {
    const row = el('label', 'review-option');
    const control = el('input');
    control.type = multiple ? 'checkbox' : 'radio';
    control.name = 'select-record';
    control.checked = selected.has(note);
    control.onchange = () => {
      if (!multiple) selected.clear();
      if (control.checked) selected.add(note);
      else selected.delete(note);
      update();
    };
    const description = el('div');
    if (label) description.append(el('small', '', label));
    description.append(userText(text, 'source-snippet'));
    if (detail) description.append(userText(detail, 'source-snippet review-excerpt'));
    row.append(control, description);
    return row;
  }
  const pager = createPager(36);
  function filter() {
    const term = search.value.trim().toLowerCase();
    const matches = rows.filter(row => !term || (row.text + '\n' + row.detail).toLowerCase().includes(term));
    list.replaceChildren();
    pager(term, t('加载更多'))(list, 'candidates', matches, makeChoice);
    if (!matches.length) list.append(el('p', 'review-copy', t('没有匹配的结果')));
    body.scrollTop = 0;
  }
  if (current) {
    const unlink = button(en() ? 'Unlink' : '解除关联', () => {
      apply([]);
      dialog.close();
    }, 'quiet-action');
    unlink.id = 'unlink-source';
    footer.append(unlink);
  }
  header.append(heading);
  body.append(search, list);
  footer.append(cancel, submit);
  dialog.append(header, body, notice, footer);
  document.getElementById('app').append(dialog);
  dialog.oncancel = event => { if (cancel.disabled) event.preventDefault(); };
  dialog.onclose = () => { pager(null, ''); dialog.remove(); };
  search.oninput = filter;
  filter();
  update();
  // Keep the soft keyboard tucked away until the user actually searches.
  cancel.autofocus = true;
  dialog.showModal();
}

export function chooseUnscheduled(day, notes, apply, failure) {
  choose({
    title: (en() ? 'Plan for ' : '安排到') + dayLabel(day),
    placeholder: en() ? 'Search unscheduled tasks' : '搜索未安排的待办',
    rows: notes.map(note => {
      const items = todoItems(note);
      const steps = items.length === 1 && items[0].text === note.title ? '' : items.map(item => item.text).join(' · ');
      const detail = [planOf(note).location, steps].filter(Boolean).join(' · ');
      return { note, text: note.title || t('未命名待办'), detail };
    }),
    multiple: true, apply, failure
  });
}

export function chooseSource(notes, current, preview, apply) {
  choose({
    title: en() ? 'Link a memo or note' : '关联笔记或随笔',
    placeholder: en() ? 'Search memos and notes' : '搜索随笔或笔记',
    rows: notes.filter(note => !note.archived && note.id !== current)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(note => {
        const body = preview(note.body).replace(/\s+/g, ' ').trim();
        return {
          note, label:t(noteKind(note) === 'memo' ? '随笔' : '笔记'),
          text:note.title || body || t('未命名笔记'), detail:note.title ? body : ''
        };
      }),
    current, apply: ([source]) => apply(source || null)
  });
}
