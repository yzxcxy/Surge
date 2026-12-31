import { reminderOccurrences } from './todo-reminders.mjs';

// Older stand-alone tasks had no kind operation. A checkbox inside a note
// with an explicit kind stamp must stay in that note.
export function noteKind(note) {
  if (['todo', 'mindmap', 'memo'].includes(note.kind)) return note.kind;
  return !note.stamps?.kind && /^- \[[ xX]\] [^\n]+$/.test(note.body) && note.title === note.body.slice(6)
    ? 'todo' : 'note';
}

export function withoutAttachments(value = '') {
  return value.replace(/\n?!?\[[^\]\n]*\]\(surge-blob:[a-f0-9-]{36}\)/gi, '');
}

// Parse a copied list without treating decimal numbers, dates or negative
// amounts as list markers. Explicit check marks survive manual paste.
export function taskLines(value) {
  const rows = [];
  for (const raw of value.split(/\r\n?|\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const marker = line.match(/^(?:[-*+•]\s+|\d{1,3}[.)]\s+|\d{1,3}、\s*)/);
    const rest = marker ? line.slice(marker[0].length) : line;
    const check = rest.match(/^(?:\[([ xX])\]|([☐☑✅]))\s*/);
    const text = (check ? rest.slice(check[0].length) : rest).trim();
    if (text) rows.push({ text, listed: !!(marker || check), done: !!check && (check[1] ? check[1] !== ' ' : check[2] !== '☐') });
  }
  return rows;
}

export function suggestTask(source, preview, selection = '') {
  const lines = taskLines(selection || preview);
  // A link shared from a browser belongs in the source. Do not turn a URL
  // following the title into an extra action. A URL on its own stays usable.
  const meaningful = lines.filter(row => row.listed || !/^https?:\/\/\S+$/i.test(row.text));
  const rows = meaningful.length ? meaningful : lines;
  const steps = rows.filter(row => row.listed && !row.done);
  const first = rows.find(row => !row.listed)?.text || '';
  let title = selection ? '' : source.title.trim();
  let items = [];
  if (steps.length) {
    title ||= first;
    items = steps;
  } else if (selection) {
    items = rows.filter(row => !row.done);
    if (items.length > 1) title = source.title.trim();
  } else {
    title ||= first;
    if (noteKind(source) === 'memo') {
      // A plain multi-line capture may be a checklist with no heading. Keep
      // all its lines actionable until the author elects to use a title.
      if (rows.length > 1 && rows.every(row => !row.listed)) {
        return { title:'', firstLine:rows[0].text, items:rows.map(({ text }) => ({ text, done:false })) };
      }
      items = rows.filter(row => !row.listed).slice(1);
    }
  }
  if (!items.length && title) items = [{ text:title }];
  return { title, items: items.map(({text}) => ({ text, done:false })) };
}

export function todoItems(note) {
  return [...(note.body || '').matchAll(/^- \[([ xX])\] (.*)$/gm)]
    .map(([, mark, text]) => ({ done: mark !== ' ', text }));
}

export function todoBody(items) {
  return items.filter(item => item.text.trim()).map(item => `- [${item.done ? 'x' : ' '}] ${item.text.trim()}`).join('\n');
}

export function todoIsChecklist(note, items = todoItems(note)) {
  return items.length > 1 || (items.length === 1 && !!note.title && note.title.trim() !== items[0].text.trim());
}

export function todoDone(note) {
  const items = todoItems(note);
  return items.length > 0 && items.every(item => item.done);
}

// A planned date is a civil day. Use the device's local calendar to assign an
// instant to a day, then UTC only for arithmetic on the date-only strings.
export function validDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function dayKey(date = new Date()) {
  if (typeof date === 'string') return validDay(date) ? date : '';
  if (typeof date === 'number') date = new Date(date);
  if (!(date instanceof Date) || !(date.getFullYear() > 0 && date.getFullYear() < 10000)) return '';
  return [String(date.getFullYear()).padStart(4, '0'), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function shiftDay(day, delta) {
  if (!validDay(day) || !Number.isInteger(delta)) return '';
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + delta);
  return date.getUTCFullYear() > 0 && date.getUTCFullYear() < 10000 ? date.toISOString().slice(0, 10) : '';
}

// Clamp to the destination's last day so January 31 cannot skip February.
export function shiftMonth(day, delta) {
  if (!validDay(day) || !Number.isInteger(delta)) return '';
  const end = new Date(day + 'T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + delta + 1, 0);
  if (!(end.getUTCFullYear() > 0 && end.getUTCFullYear() < 10000)) return '';
  end.setUTCDate(Math.min(Number(day.slice(8)), end.getUTCDate()));
  return end.toISOString().slice(0, 10);
}

// An unset rating is neutral. Explicitly low priorities follow it.
const levels = ['low', '', 'medium', 'high'];
const level = value => levels.includes(value) ? value : '';
const record = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const timestamp = value => Number.isSafeInteger(value) && value > 0 && value <= 8.64e15 ? value : 0;

export function backgroundColor(note) {
  const color = typeof note?.background === 'string' ? note.background : note?.background?.color;
  return typeof color === 'string' && color ? color : 'paper';
}

function readPlan(plan) {
  const day = validDay(plan.day) ? plan.day : '';
  return {
    day,
    // A local wall time belongs to the plan date. Only reminderAt is an alarm.
    time: day && typeof plan.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(plan.time) ? plan.time : '',
    location: typeof plan.location === 'string' ? plan.location.trim() : '',
    importance: level(plan.importance),
    urgency: level(plan.urgency),
    sourceId: typeof plan.sourceId === 'string' ? plan.sourceId.trim() : '',
    completedAt: timestamp(plan.completedAt)
  };
}

export function planOf(note) {
  return readPlan(record(note?.background?.plan));
}

// The server accepts the existing encrypted background field. Store the
// metadata alongside the old color and retain unrecognized keys on updates.
// The sync protocol resolves concurrent changes to this field as a unit.
function withMetadata(note, name, fields) {
  const background = record(note?.background);
  return {
    ...background,
    color: backgroundColor(note),
    [name]: { version: 1, ...record(background[name]), ...fields }
  };
}

export function planValue(note, patch) {
  return withMetadata(note, 'plan', readPlan({ ...record(note?.background?.plan), ...patch }));
}

export function memoFiled(note) {
  return note?.background?.memo?.filed === true;
}

export function memoFileValue(note, filed) {
  return withMetadata(note, 'memo', { filed: filed === true });
}

// Lunar recurrence walks the Chinese calendar. Reuse the result on rerenders
// without retaining removed notes or mutating the caller's data.
const lunarSchedule = new WeakMap();
const repeats = rule => ['daily', 'weekly', 'monthly', 'yearly'].includes(rule);

export function reminderForDay(note, now) {
  const when = timestamp(note.reminderAt);
  const rule = note.reminderRule;
  if (!when || !repeats(rule)) return when;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (when >= start.getTime()) return when;

  // Start at local midnight so tasks stay visible after today's alarm.
  const midnight = start.getTime();
  const cached = note.reminderLunar && lunarSchedule.get(note);
  if (cached && cached.midnight === midnight && cached.when === when && cached.rule === rule) return cached.next;
  // reminderOccurrences excludes the first second when scheduling alarms.
  const next = reminderOccurrences(when, rule, !!note.reminderLunar, midnight - 1000, 1)[0] || 0;
  if (note.reminderLunar) lunarSchedule.set(note, { midnight, when, rule, next });
  return next;
}

export function plannedDay(note, now = Date.now()) {
  const { day } = planOf(note);
  if (day) return day;
  const when = reminderForDay(note, now);
  return when ? dayKey(when) : '';
}

// Use full Monday–Sunday rows for both calendars, including adjacent months.
// Arithmetic stays on civil days even across DST and year boundaries.
function calendarDays(day, month) {
  if (!validDay(day)) throw new TypeError('Invalid calendar day');
  const first = month ? day.slice(0, 8) + '01' : day;
  const date = new Date(first + 'T00:00:00Z');
  const offset = (date.getUTCDay() + 6) % 7;
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  const size = month ? Math.ceil((offset + date.getUTCDate()) / 7) * 7 : 7;
  return Array.from({ length: size }, (_, i) => shiftDay(first, i - offset)).filter(Boolean);
}

// Each task has a single entry, even when a repeating alarm falls on several
// days of the grid. An explicit plan date always overrides reminder dates.
function calendarSchedule(list, days) {
  const start = days[0];
  const end = days.at(-1);
  const reference = new Date(start + 'T12:00:00').getTime();
  const from = new Date(start + 'T00:00:00').getTime();
  const until = new Date(end + 'T23:59:59.999').getTime();
  const rows = [];
  for (const note of list) {
    if (!activeTask(note)) continue;
    const plan = planOf(note);
    const completed = todoDone(note);
    if (completed || plan.day) {
      if (completed && !plan.completedAt) continue;
      const key = completed ? dayKey(plan.completedAt) : plan.day;
      if (key < start || key > end) continue;
      const when = !completed && !plan.time && note.reminderAt ? reminderForDay(note, new Date(key + 'T12:00:00')) : 0;
      rows.push({ ...taskRow(note, key, plan, when), days: [key], completed });
      continue;
    }
    if (!timestamp(note.reminderAt)) continue;
    const rule = repeats(note.reminderRule) ? note.reminderRule : 'none';
    const times = reminderOccurrences(note.reminderAt, rule, note.reminderLunar, from - 1000, days.length, until);
    if (!times.length) continue;
    const dates = times.map(dayKey);
    rows.push({ ...taskRow(note, dates[0], plan, times[0]), days: dates, completed: false });
  }
  rows.sort(compareTasks);
  const entries = rows.map(({ note, days, completed }) => ({ note, days, completed }));
  return { start, end, days, reference, entries };
}

export function weekSchedule(list, day) {
  return calendarSchedule(list, calendarDays(day, false));
}

export function monthSchedule(list, day) {
  return calendarSchedule(list, calendarDays(day, true));
}

function activeTask(note) {
  return !note.deleted && !note.purged && !note.archived && noteKind(note) === 'todo';
}

function taskRow(note, day, plan, when) {
  const reminder = when && day === dayKey(when) ? new Date(when) : null;
  const time = plan.time ? Number(plan.time.slice(0, 2)) * 60 + Number(plan.time.slice(3)) :
    reminder ? reminder.getHours() * 60 + reminder.getMinutes() : 24 * 60;
  return {
    note, day, time, updated:timestamp(note.updatedAt),
    urgency:levels.indexOf(plan.urgency), importance:levels.indexOf(plan.importance)
  };
}

const recent = (a, b) => b.updated - a.updated || String(a.note.id).localeCompare(String(b.note.id));
const compareTasks = (a, b) => a.day.localeCompare(b.day) || Number(!!a.completed) - Number(!!b.completed) || a.time - b.time ||
  Number(!!b.note.pinned) - Number(!!a.note.pinned) || b.urgency - a.urgency || b.importance - a.importance || recent(a, b);

export function groupTodos(list, now = Date.now()) {
  const today = dayKey(now);
  const groups = { overdue: [], today: [], upcoming: [], unscheduled: [], done: [] };
  for (const note of list) {
    if (!activeTask(note)) continue;
    const plan = planOf(note);
    if (todoDone(note)) {
      const updated = timestamp(note.updatedAt);
      groups.done.push({ note, completed: plan.completedAt || updated, updated });
      continue;
    }
    const when = reminderForDay(note, now);
    const reminderDay = when ? dayKey(when) : '';
    const day = plan.day || reminderDay;
    const section = !day ? 'unscheduled' : day < today ? 'overdue' : day === today ? 'today' : 'upcoming';
    groups[section].push(taskRow(note, day, plan, when));
  }
  const completed = (a, b) => b.completed - a.completed || recent(a, b);
  for (const [name, rows] of Object.entries(groups)) {
    groups[name] = rows.sort(name === 'done' ? completed : compareTasks).map(row => row.note);
  }
  return groups;
}
