import { t, locale } from './preferences.mjs';
import { el, icon, button, userText } from './ui.mjs';
import { dayKey, shiftDay, groupTodos, weekSchedule, reminderForDay, todoDone, todoItems, todoIsChecklist, noteKind, planOf, plannedDay, memoFiled, withoutAttachments } from './planner.mjs';

const $ = id => document.getElementById(id);
const en = () => locale() === 'en';
const date = day => new Date(day + 'T12:00:00');
const formatDay = (day, options) => new Intl.DateTimeFormat(locale(), options).format(date(day));
const weekday = day => formatDay(day, { weekday: 'short' });
export function dayLabel(day) {
  const today = dayKey();
  if (!day) return t('未安排');
  if (day === today) return t('今天');
  if (day === shiftDay(today, 1)) return t('明天');
  return formatDay(day, { year: day.slice(0,4) === today.slice(0,4) ? undefined : 'numeric', month: 'short', day: 'numeric' });
}
export function sourceLabel(source) {
  if (!source || source.deleted || source.purged) return t('来源已移除');
  const label = source.title || withoutAttachments(source.body).replace(/\s+/g, ' ').trim();
  return label || t(source.body.includes('surge-blob:') ? '附件' : '未命名笔记');
}
export function renderLinks(node, list, openTask) {
  node.hidden = !list?.length;
  node.replaceChildren(...(list || []).map(task => {
    const label = task.archived ? t('已归档') : todoDone(task) ? t('已完成') : dayLabel(plannedDay(task));
    const link = button('', () => openTask(task.id), 'related-task', todoDone(task) ? 'check' : 'link');
    link.append(userText(task.title), el('small', '', label));
    return link;
  }));
}
export function renderEmpty(message, hint, glyph, label, action) {
  const empty = $('empty');
  empty.hidden = false;
  const mark = glyph === 'note' ? $('first-note-art').content.cloneNode(true) : el('span', 'empty-mark');
  if (glyph !== 'note') mark.append(icon(glyph));
  empty.replaceChildren(mark, el('h2', '', t(message)));
  if (hint) empty.append(el('p', '', t(hint)));
  if (label) empty.append(button(t(label), action, 'quiet-action'));
}
export function noMatches(clear) {
  renderEmpty('没有匹配的结果', '换一个关键词，或清除搜索。', 'search', '清除搜索', clear);
}
function filters(options, value, change) {
  $('filters').replaceChildren(...options.map(([id, label, count, glyph]) => {
    const choice = button('', () => change(id), 'choice', glyph);
    choice.append(el('span', 'choice-label', t(label)));
    const short = en() && { unscheduled:'No date', done:'Done' }[id];
    if (short) {
      const compact = el('span', 'choice-short', short);
      compact.setAttribute('aria-hidden', 'true');
      choice.append(compact);
    }
    choice.dataset.filter = id;
    if (count !== undefined) choice.append(el('small', '', count));
    choice.setAttribute('aria-pressed', String(id === value));
    choice.setAttribute('aria-label', t(label) + (count === undefined ? '' : ' ' + count));
    return choice;
  }));
  const row = $('filters');
  const active = row.querySelector('[aria-pressed=true]');
  if (active && row.scrollWidth > row.clientWidth) {
    // Keep a selected filter in view without scrolling the page vertically.
    const bounds = row.getBoundingClientRect(), item = active.getBoundingClientRect();
    if (item.left < bounds.left) row.scrollLeft -= bounds.left - item.left;
    else if (item.right > bounds.right) row.scrollLeft += item.right - bounds.right;
  }
}
export function inInbox(note, links) {
  return !memoFiled(note) && !links.has(note.id);
}
export function renderMemos(list, ui) {
  const { filter, links, setFilter, openTask, change, edit, file, create, query, clear, time } = ui;
  const unfiled = list.filter(note => inInbox(note, links)).length;
  filters([['all', '全部随笔', list.length], ['inbox', '待整理', unfiled], ['filed', '已整理', list.length - unfiled]], filter, setFilter);
  const visible = list.filter(note => filter === 'all' || (filter === 'inbox') === inInbox(note, links));
  $('memo-list').replaceChildren();
  ui.appendCards($('memo-list'), 'memos', visible, note => {
    const card = el('article', 'memo-card' + (note.pinned ? ' pinned' : ''));
    card.dataset.noteId = note.id;
    const header = el('header');
    const timestamp = el('time', '', time(note.updatedAt));
    timestamp.dateTime = new Date(note.updatedAt || Date.now()).toISOString();
    const pin = button(t(note.pinned ? '取消置顶' : '置顶'), () => change(note, 'pinned', !note.pinned), 'icon-button', 'pin', true);
    pin.setAttribute('aria-pressed', String(!!note.pinned));
    header.append(timestamp, pin);
    const body = el('div', 'memo-card-body', note.body);
    const related = el('div', 'source-links');
    renderLinks(related, links.get(note.id), openTask);
    const footer = el('footer');
    const task = button(t(related.hidden ? '转为待办' : '再加待办'), () => create(note), 'make-task', 'todo');
    const actions = el('div', 'memo-actions');
    if (related.hidden) actions.append(button(t(memoFiled(note) ? '放回收件箱' : '标为已整理'), () => file(note), 'file-memo'));
    actions.append(button(t('编辑'), () => edit(note.id), 'edit-memo'));
    actions.append(button(t('删除'), () => {
      if (confirm(t('删除这条随笔？'))) change(note, 'deleted', true);
    }, 'memo-delete icon-button', 'trash', true));
    footer.append(task, actions);
    card.append(header, body, related, footer);
    return card;
  });
  $('empty').hidden = !!visible.length;
  if (!visible.length) {
    if (query) noMatches(clear);
    else if (filter === 'inbox') renderEmpty('收件箱已清空', '新随笔会出现在这里。', 'inbox');
    else if (filter === 'filed') renderEmpty('还没有已整理的随笔', '关联待办或标为已整理后，可以在这里回看。', 'archive');
    else renderEmpty('还没有随笔', '先记下想法，之后再决定是否安排成待办。', 'memo');
  }
}
function renderWeek(day, schedule, select) {
  const today = dayKey();
  const {days,start:first} = schedule;
  const week = $('week');
  const header = el('header');
  const last = days.at(-1);
  const range = first.slice(0, 7) === last.slice(0, 7)
    ? formatDay(first, { year: 'numeric', month: 'long' })
    : [first, last].map(key => formatDay(key, { month: 'short', day: 'numeric' })).join(' – ');
  header.append(el('strong', '', range),
    button(t('回到今天'), () => select(today), 'back-today'),
    button(t('上一周'), () => select(shiftDay(day, -7)), 'icon-button', 'prev', true),
    button(t('下一周'), () => select(shiftDay(day, 7)), 'icon-button', 'next', true));
  const row = el('div', 'week-days');
  const counts = new Map();
  for (const entry of schedule.entries) {
    if (!entry.completed) for (const key of entry.days) counts.set(key, (counts.get(key) || 0) + 1);
  }
  for (const key of days) {
    const choice = button('', () => select(key), 'week-day' + (key === today ? ' today' : ''));
    choice.dataset.day = key;
    const count = counts.get(key) || 0;
    choice.setAttribute('aria-pressed', String(key === day));
    choice.setAttribute('aria-label', key + ' · ' + count + ' ' + t('未完成'));
    choice.append(el('span', '', key === today ? t('今天') : weekday(key)), el('strong', '', date(key).getDate()), el('i', count ? 'has-tasks' : ''));
    row.append(choice);
  }
  week.replaceChildren(header, row);
}
function taskCard(note, ui) {
  const items = todoItems(note);
  if (!items.length && note.title) items.push({ text: note.title, done: false });
  const done = items.filter(item => item.done).length;
  const complete = !!items.length && done === items.length;
  const checklist = todoIsChecklist(note, items);
  const plan = planOf(note);
  const calendarDay = ui.filter === 'week' && !plan.day ? ui.selectedDay : '';
  const card = el('article', 'todo-card' + (checklist ? ' checklist' : ' simple') + (complete ? ' completed' : ''));
  card.dataset.noteId = note.id;
  const head = el('div', 'todo-card-head');
  const all = el('input');
  all.type = 'checkbox';
  all.checked = complete;
  all.indeterminate = done > 0 && done < items.length;
  all.setAttribute('aria-label', t(complete ? '重新打开待办' : checklist ? '完成整组待办' : '完成待办') + ' · ' + note.title);
  all.onchange = () => ui.check(note, items.map(item => ({ ...item, done: all.checked })));
  const title = button('', () => ui.openTask(note.id), 'todo-card-title');
  title.append(el('strong', '', note.title || t('未命名待办')));
  if (complete && plan.completedAt) {
    const stamp = new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(plan.completedAt);
    title.append(el('small', '', t('已完成') + ' · ' + stamp));
  } else if (note.reminderAt && !complete) {
    const occurrence = calendarDay && note.reminderRule !== 'none' ? reminderForDay(note, date(calendarDay)) : 0;
    const reminder = el('small', '', ui.reminder(note.reminderAt, note.reminderRule, note.reminderLunar, false, occurrence));
    reminder.prepend(icon('clock'));
    title.append(reminder);
  }
  head.append(all, title);
  if (!complete) {
    const day = calendarDay || plannedDay(note);
    const planButton = button(day ? dayLabel(day) : t('安排'), () => ui.schedule(note), 'task-date', 'calendar');
    planButton.classList.toggle('overdue', !!day && day < dayKey() && plannedDay(note) < dayKey());
    planButton.classList.toggle('today', day === dayKey());
    planButton.setAttribute('aria-label', t('安排计划日') + ' · ' + (day || t('未安排')));
    head.append(planButton);
  }
  const expanded = ui.expanded.has(note.id);
  if (checklist) {
    const toggle = button('', () => ui.expand(note.id), 'todo-expand');
    toggle.setAttribute('aria-label', t(expanded ? '收起待办' : '展开待办'));
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.append(el('span', 'todo-progress', done + '/' + items.length), icon('down'));
    head.append(toggle);
  }
  card.append(head);
  if (checklist && expanded) {
    const children = el('div', 'todo-card-items');
    items.forEach((item, index) => {
      const row = el('label');
      const check = el('input');
      check.type = 'checkbox';
      check.checked = item.done;
      check.onchange = () => ui.check(note, items.map((entry, i) => i === index ? { ...entry, done: check.checked } : entry));
      row.append(check, userText(item.text));
      children.append(row);
    });
    card.append(children);
  }
  if (plan.sourceId) {
    const source = ui.source(plan.sourceId);
    const sourceButton = button('', () => ui.openSource(source), 'task-source', 'link');
    sourceButton.disabled = !source;
    if (source) sourceButton.append(t(noteKind(source) === 'memo' ? '随笔' : '笔记') + ' · ');
    sourceButton.append(userText(sourceLabel(source)));
    card.append(sourceButton);
  }
  return card;
}

export function renderPlans(list, ui) {
  const groups = groupTodos(list);
  const { filter, selectedDay, query, clear, setFilter, selectDay, create } = ui;
  filters([['all', '全部'], ['today', '今天', groups.today.length + groups.overdue.length], ['unscheduled', '未安排', groups.unscheduled.length],
    ['done', '已完成'], ['week', '周历', undefined, 'calendar']], filter, setFilter);
  $('week').hidden = filter !== 'week';
  const schedule = filter === 'week' ? weekSchedule(list,selectedDay) : null;
  if (schedule) {
    renderWeek(selectedDay, schedule, selectDay);
    if (groups.unscheduled.length) {
      const assign = button((en() ? 'Add unscheduled tasks' : '从未安排选入') + ' · ' + groups.unscheduled.length,
        () => ui.assign(selectedDay, groups.unscheduled), 'week-assign', 'plus');
      $('week').append(assign);
    }
  }
  const sections = [];
  const add = (key, label, notes) => {
    if (!notes.length) return;
    const section = el('section', 'task-group group-' + key);
    const heading = el('h2', '', label);
    heading.append(el('small', '', notes.length));
    if (key === 'done' && !['today', 'done'].includes(filter) && !query) {
      const toggle = button('', ui.toggleDone, 'todo-completed-toggle');
      toggle.setAttribute('aria-expanded', String(ui.doneOpen));
      toggle.append(icon('down'), heading);
      section.append(toggle);
      if (!ui.doneOpen) { sections.push(section); return; }
    } else section.append(heading);
    ui.appendCards(section, key, notes, note => taskCard(note, ui));
    sections.push(section);
  };
  if (schedule) {
    const visible = schedule.entries.filter(row => row.days.includes(selectedDay));
    const matching = completed => visible.filter(row => row.completed === completed).map(row => row.note);
    add('day', formatDay(selectedDay, { month: 'long', day: 'numeric', weekday: 'short' }), matching(false));
    add('done', en() ? 'Completed on this date' : '当天已完成', matching(true));
  } else {
    if (filter === 'all' || filter === 'today') {
      add('overdue', t('已逾期'), groups.overdue);
      add('today', t('今天'), groups.today);
    }
    if (filter === 'all') add('upcoming', t('接下来'), groups.upcoming);
    if (filter === 'all' || filter === 'unscheduled') add('unscheduled', t('未安排'), groups.unscheduled);
    if (filter === 'all' || filter === 'done') add('done', t('已完成'), groups.done);
    if (filter === 'today') add('done', en() ? 'Completed today' : '今天已完成', groups.done.filter(note => dayKey(planOf(note).completedAt) === dayKey()));
  }
  $('todos').replaceChildren(...sections);
  $('empty').hidden = !!sections.length;
  if (!sections.length) {
    if (query) noMatches(clear);
    else if (filter === 'done') renderEmpty('还没有完成的待办', '勾选完成后，可以在这里回顾。', 'check');
    else if (filter === 'week') renderEmpty(en() ? 'No tasks on ' + dayLabel(selectedDay) : dayLabel(selectedDay) + '没有待办', '', 'calendar', '添加待办', create);
    else if (filter === 'today') renderEmpty('今天的清单已清空', '', 'check', '安排今天', create);
    else if (filter === 'unscheduled') renderEmpty('没有待安排的事项', '', 'calendar', '新建待办', create);
    else renderEmpty('还没有待办', '直接添加待办，或从随笔、笔记中提取下一步。', 'todo', '新建待办', create);
  }
}
