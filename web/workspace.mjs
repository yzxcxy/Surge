import { t, locale } from './preferences.mjs';
import { el, icon, button, userText } from './ui.mjs';
import { memoParts } from './memo-images.mjs';
import { dayKey, shiftDay, shiftMonth, groupTodos, weekSchedule, monthSchedule, reminderForDay, todoDone, todoItems, todoIsChecklist, noteKind, planOf, plannedDay, memoFiled, withoutAttachments } from './planner.mjs';

const $ = id => document.getElementById(id);
const en = () => locale() === 'en';
const date = day => new Date(day + 'T12:00:00');
const formatDay = (day, options) => new Intl.DateTimeFormat(locale(), options).format(date(day));
const levelLabels = { '':'未设', low:'低', medium:'中', high:'高' };
export function levelOptions(node, selected) {
  node.replaceChildren(...Object.entries(levelLabels).map(([value, label]) => {
    const option = el('label');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = node.id;
    radio.value = value;
    radio.checked = selected === value;
    option.append(radio, el('span', '', t(label)));
    return option;
  }));
}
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
    const label = task.archived ? t('已归档') : todoDone(task) ? t('已完成') :
      [dayLabel(plannedDay(task)), planOf(task).time].filter(Boolean).join(' ');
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
    if (id === 'week' || id === 'month') {
      choice.classList.add('calendar-toggle');
      choice.setAttribute('aria-controls', 'week');
      choice.setAttribute('aria-expanded', String(id === value));
      choice.title = t(id === value ? '收起日历' : label);
    }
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
    const { text, images } = memoParts(note.body);
    const body = el('div', 'memo-card-body', text);
    card.append(header, body);
    if (images.length) {
      const tray = el('div', 'memo-images');
      ui.gallery.show(tray, images);
      card.append(tray);
    }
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
    card.append(related, footer);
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
function renderCalendar(day, schedule, { filter, selectDay, setFilter }) {
  const today = dayKey();
  const month = filter === 'month';
  const calendar = $('week');
  calendar.classList.toggle('month', month);
  calendar.setAttribute('aria-label', t(month ? '月历' : '周历'));
  const header = el('header');
  const crossesMonth = !month && schedule.start.slice(0, 7) !== schedule.end.slice(0, 7);
  const range = crossesMonth
    ? [schedule.start, schedule.end].map(key => formatDay(key, { month:'short', day:'numeric' })).join('–')
    : formatDay(day, { year:'numeric', month:'long' });
  const title = el('strong', '', range);
  title.setAttribute('aria-live', 'polite');
  const choose = (key, focus = '[aria-pressed=true]') => {
    if (!key) return;
    selectDay(key);
    calendar.querySelector(focus)?.focus({ preventScroll:true });
  };
  const move = delta => month ? shiftMonth(day, delta) : shiftDay(day, delta * 7);
  function arrow(delta, label, name) {
    const next = move(delta);
    const control = button(t(label), () => choose(next, '.calendar-' + name), 'icon-button calendar-' + name, name, true);
    control.disabled = !next;
    return control;
  }
  header.append(title,
    button(t('回到今天'), () => choose(today, '.back-today'), 'back-today'),
    arrow(-1, month ? '上个月' : '上一周', 'prev'),
    arrow(1, month ? '下个月' : '下一周', 'next'),
    button(t('收起日历'), () => setFilter(filter), 'icon-button calendar-close', 'close', true));
  const row = el('div', 'week-days');
  if (month) {
    for (const label of ['一','二','三','四','五','六','日']) row.append(el('span', 'month-heading', t(label)));
  }
  const counts = new Map();
  for (const entry of schedule.entries) {
    if (!entry.completed) for (const key of entry.days) counts.set(key, (counts.get(key) || 0) + 1);
  }
  const weekdays = new Intl.DateTimeFormat(locale(), { weekday:'short' });
  for (const key of schedule.days) {
    const choice = button('', () => choose(key), 'week-day');
    choice.classList.toggle('outside-month', month && key.slice(0, 7) !== day.slice(0, 7));
    choice.dataset.day = key;
    choice.tabIndex = key === day ? 0 : -1;
    if (key === today) {
      choice.classList.add('today');
      choice.setAttribute('aria-current', 'date');
    }
    const count = counts.get(key) || 0;
    const weekday = weekdays.format(date(key));
    choice.setAttribute('aria-pressed', String(key === day));
    choice.setAttribute('aria-label', key + ' ' + weekday + ' · ' + count + ' ' + t('未完成'));
    if (!month) choice.append(el('span', '', key === today ? t('今天') : weekday));
    choice.append(el('strong', '', Number(key.slice(8))), el('i', count ? 'has-tasks' : ''));
    row.append(choice);
  }
  row.onkeydown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const steps = { ArrowLeft:-1, ArrowRight:1, ArrowUp:-7, ArrowDown:7 };
    if (Object.hasOwn(steps, event.key)) choose(shiftDay(day, steps[event.key]));
    else if (event.key === 'PageUp' || event.key === 'PageDown') choose(move(event.key === 'PageUp' ? -1 : 1));
    else return;
    event.preventDefault();
    calendar.querySelector('.week-day[aria-pressed=true]')?.scrollIntoView({ block:'nearest' });
  };
  calendar.replaceChildren(header, row);
}

function taskDetails(plan) {
  const details = el('span', 'task-details');
  for (const [value, label, glyph] of [[plan.importance, '重要性', 'flag'], [plan.urgency, '紧急度', 'bolt']]) {
    if (!value) continue;
    const text = en() ? t(levelLabels[value]) + ' ' + t(label) : label + ' ' + levelLabels[value];
    const badge = el('span', 'task-level level-' + value, text);
    badge.prepend(icon(glyph));
    details.append(badge);
  }
  if (plan.location) {
    const place = el('span', 'task-location');
    place.title = plan.location;
    place.append(icon('location'), userText(plan.location));
    details.append(place);
  }
  return details;
}
function taskCard(note, ui) {
  const items = todoItems(note);
  if (!items.length && note.title) items.push({ text: note.title, done: false });
  const done = items.filter(item => item.done).length;
  const complete = !!items.length && done === items.length;
  const checklist = todoIsChecklist(note, items);
  const plan = planOf(note);
  const calendarDay = ['week', 'month'].includes(ui.filter) && !plan.day ? ui.selectedDay : '';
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
  if (plan.location || plan.importance || plan.urgency) title.append(taskDetails(plan));
  if (complete && plan.completedAt) {
    const stamp = new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(plan.completedAt);
    title.append(el('small', '', t('已完成') + ' · ' + stamp));
  } else if (note.reminderAt && !complete) {
    const occurrence = calendarDay && note.reminderRule !== 'none' ? reminderForDay(note, date(calendarDay)) : 0;
    const reminder = el('small', '', ui.reminder(note.reminderAt, note.reminderRule, note.reminderLunar, false, occurrence));
    reminder.prepend(icon('bell'));
    title.append(reminder);
  }
  head.append(all, title);
  if (!complete) {
    const day = calendarDay || plannedDay(note);
    const planButton = button(day ? dayLabel(day) : t('安排'), () => ui.schedule(note), 'task-date', plan.time ? '' : 'calendar');
    if (plan.time) {
      const time = el('time', '', plan.time);
      time.dateTime = day + 'T' + plan.time;
      planButton.append(time);
    }
    planButton.classList.toggle('overdue', !!day && day < dayKey() && plannedDay(note) < dayKey());
    planButton.classList.toggle('today', day === dayKey());
    planButton.setAttribute('aria-label', t('安排日期和时间') + ' · ' + [day || t('未安排'), plan.time].filter(Boolean).join(' '));
    head.append(planButton);
  } else if (plan.time) {
    const time = el('time', 'task-planned', t('原计划') + ' · ' + dayLabel(plan.day) + ' ' + plan.time);
    time.dateTime = plan.day + 'T' + plan.time;
    title.append(time);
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
  const { filter, selectedDay, query, clear, setFilter, create } = ui;
  filters([['today', '今天', groups.today.length + groups.overdue.length], ['all', '全部'], ['unscheduled', '未安排', groups.unscheduled.length],
    ['done', '已完成'], ['week', '周历', undefined, 'calendar'], ['month','月历',undefined,'grid']], filter, setFilter);
  const schedule = filter === 'week' ? weekSchedule(list, selectedDay) : filter === 'month' ? monthSchedule(list, selectedDay) : null;
  $('week').hidden = !schedule;
  if (schedule) {
    renderCalendar(selectedDay, schedule, ui);
    if (groups.unscheduled.length) {
      const assign = button((en() ? 'Add unscheduled tasks' : '从未安排选入') + ' · ' + groups.unscheduled.length,
        () => ui.assign(selectedDay, groups.unscheduled), 'week-assign', 'plus');
      $('week').append(assign);
    }
  } else $('week').replaceChildren();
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
    const visible = schedule.entries.filter(row => row.days.includes(selectedDay)).map(row => row.note);
    // Sort each occurrence alongside that day's timed tasks, not by the first
    // day the repeating task appeared in the grid.
    const selected = groupTodos(visible, date(selectedDay));
    add('day', formatDay(selectedDay, { month: 'long', day: 'numeric', weekday: 'short' }), selected.today);
    add('done', en() ? 'Completed on this date' : '当天已完成', selected.done);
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
    else if (schedule) renderEmpty(en() ? 'No tasks on ' + dayLabel(selectedDay) : dayLabel(selectedDay) + '没有待办', '', 'calendar', '添加待办', create);
    else if (filter === 'today') renderEmpty('今天的清单已清空', '', 'check', '安排今天', create);
    else if (filter === 'unscheduled') renderEmpty('没有待安排的事项', '', 'calendar', '新建待办', create);
    else renderEmpty('还没有待办', '直接添加待办，或从随笔、笔记中提取下一步。', 'todo', '新建待办', create);
  }
}
