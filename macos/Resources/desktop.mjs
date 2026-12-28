import { el, button, icon } from './ui.mjs';
import { locale } from './preferences.mjs';
import { noteKind, planOf, planValue, todoBody, todoDone, todoIsChecklist, todoItems } from './planner.mjs';
import { calendarPlan, recordedLinks } from './calendar.mjs';

const $ = id => document.getElementById(id);
const tr = (zh, en) => locale() === 'en' ? en : zh;
const bridge = window.webkit.messageHandlers.surgeMac;
async function native(method, args = {}) {
  const response = await bridge.postMessage({ method, ...args });
  if (response.error) throw new Error(response.error);
  return response;
}

function tasksForCalendar(notes) {
  const tasks = new Map();
  for (const [id, note] of notes) {
    if (note.deleted || note.purged) continue;
    if (noteKind(note) !== 'todo') { tasks.set(id, { state:'blocked' }); continue; }
    const { day, time, location } = planOf(note);
    const title = note.title.trim() || todoItems(note)[0]?.text.trim();
    if (!title || title.length > 6000 || location.length > 6000) { tasks.set(id, { state:'blocked' }); continue; }
    tasks.set(id, { state:note.archived || todoDone(note) ? 'paused' : 'live',
      fields:day ? { title, day, time, location } : null });
  }
  return tasks;
}

function incoming(notes, { id, fields, action }) {
  const note = notes.get(id);
  const patch = { updatedAt:Date.now() };
  if (action === 'trash') patch.deleted = true;
  else if (action === 'unschedule') patch.background = planValue(note, { day:'', time:'' });
  else {
    const { title, day, time, location } = fields;
    if (!note || !note.stamps?.kind) patch.kind = 'todo';
    if (!note || note.title !== title) {
      patch.title = title;
      if (!note || !todoIsChecklist(note)) patch.body = todoBody([{ text:title, done:false }]);
    }
    const before = planOf(note);
    if (before.day !== day || before.time !== time || before.location !== location) {
      patch.background = planValue(note, { day, time, location });
    }
  }
  return { id, fields:patch };
}

function errorLabel(code) {
  const messages = {
    permission:['请在「系统设置 → 隐私与安全性 → 日历」中允许 Surge 笔记完全访问。', 'Allow full access for Surge Notes in System Settings → Privacy & Security → Calendars.'],
    noAccount:['未找到可用账户。请先在系统日历中添加可写账户。', 'Add a writable account in Apple Calendar first.'],
    missingCalendar:['找不到原来的日历。请检查账户是否在线，或创建新的专用日历。', 'Calendar not found. Check the account or create a new dedicated calendar.'],
    readOnly:['日历为只读。已停止写入，请检查日历账户。', 'This calendar is read-only. Check your calendar account.'],
    invalidTime:['某个时间在当前时区不存在。请检查夏令时切换当天的安排。', 'A time does not exist in this time zone. Check tasks during the daylight saving transition.'],
    staleEvent:['日程刚刚有更新。请重新同步后确认。', 'An event just changed. Sync again to review.'],
    localIndex:['日历关联记录无法读取。已停止同步，请保留本机数据。', 'Cannot read local links. Sync stopped. Keep your local data.'],
    calendarError:['同步未完成。请确认账户可写后重试，或选择其他账户。', 'Sync did not finish. Check write access or try a different account.']
  };
  return tr(...(messages[code] || messages.calendarError));
}

export async function installDesktop(api) {
  const styles = el('link');
  styles.rel = 'stylesheet';
  styles.href = '/desktop.css';
  document.head.append(styles);
  // The shared release button downloads Android APKs. This app uses the
  // version in its signed bundle and macOS's standard About window.
  $('check-update').closest('.settings-group').hidden = true;
  const shortcut = button('', showCalendar, 'mac-calendar-link', 'calendar');
  shortcut.id = 'mac-calendar-link';
  const shortcutLabel = el('span'), badge = el('small');
  shortcut.append(shortcutLabel, badge);
  document.querySelector('.library').append(shortcut);
  const services = el('div', 'settings-group mac-services');
  const section = el('details');
  section.id = 'mac-calendar';
  section.dataset.userContent = '';
  const summary = el('summary'), label = el('strong'), status = el('span', 'mac-status');
  const arrow = el('span', 'summary-chevron');
  arrow.append(icon('next'));
  summary.append(icon('calendar'), label, status, arrow);
  const body = el('div', 'mac-body');
  section.append(summary, body);
  services.append(section);
  document.querySelector('.appearance-group').after(services);

  const alerts = button('', async () => {
    if (alertStatus === 'prompt') {
      await notifications.requestPermissions();
      api.queueReminderSync();
    } else await native('notificationSettings');
  }, 'setting-row mac-notifications', 'bell');
  alerts.id = 'mac-notifications';
  alerts.dataset.userContent = '';
  const alertLabel = el('span'), alertValue = el('span', 'mac-status');
  alerts.append(alertLabel, alertValue);
  services.append(alerts);
  let alertStatus = 'prompt';
  function showAlertStatus() {
    alertLabel.textContent = tr('待办通知', 'Task notifications');
    alertValue.textContent = alertStatus === 'granted' ? tr('已开启','On') :
      alertStatus === 'denied' ? tr('系统设置','System Settings') : tr('允许通知','Allow');
  }
  async function permissions(method) {
    const result = await native(method).catch(() => ({ display:'denied' }));
    alertStatus = result.display;
    showAlertStatus();
    return result;
  }
  const notifications = {
    checkPermissions:() => permissions('notificationStatus'),
    requestPermissions:() => permissions('requestNotifications'),
    replace:items => native('replaceNotifications', { alarms:items.slice(0, 60).map(item => ({
      task:item.extra.surgeTodoId, when:item.schedule.at.getTime(), title:item.title, body:item.body
    })) })
  };

  let config = await native('status');
  let sources, selectedSource, last, problem = '', busy = false, queued = false, timer;
  let pendingTask = '';
  const isEditing = () => $('todo-dialog').open || $('schedule-dialog').open;
  function showCalendar() {
    api.showSettings();
    section.open = true;
    summary.focus({ preventScroll:true });
    services.scrollIntoView({ block:'nearest' });
  }
  const detail = text => body.append(el('p', 'mac-detail', text));
  function action(id, text, handler, cls = 'quiet-action') {
    const node = button(text, () => perform(handler), cls);
    node.id = 'mac-' + id;
    node.disabled = busy;
    return node;
  }
  function showReview(issue) {
    const box = el('article', 'mac-review');
    const { kind, local, remote, key } = issue;
    const description = {
      changed:tr('两边都有修改', 'Both versions changed'),
      missingEvent:tr('日历中未找到这条日程', 'Event missing from calendar'),
      removedTask:tr('待办已删除或取消安排', 'Task deleted or unscheduled')
    };
    box.append(el('strong', '', description[kind]));
    const describe = fields => [fields.title, fields.day, fields.time || tr('全天','All day'), fields.location].filter(Boolean).join(' · ');
    if (kind !== 'removedTask') box.append(el('p', '', 'Surge · ' + describe(local)));
    if (kind !== 'missingEvent') box.append(el('p', '', tr('日历 · ', 'Calendar · ') + describe(remote)));
    const options = kind === 'changed' ?
      [['surge', tr('用 Surge 的修改','Use Surge')], ['calendar', tr('用日历的修改','Use Calendar')]] :
      kind === 'removedTask' ?
      [['keep', tr('保留日程','Keep event')], ['remove', tr('移除日程','Remove event')]] :
      [['recreate', tr('补回日程','Recreate event')], ['unschedule', tr('取消安排','Unschedule')], ['trash', tr('移至回收站','Trash task')]];
    const actions = el('div', 'mac-actions');
    for (const [choice, text] of options) {
      const destructive = ['remove', 'trash'].includes(choice);
      actions.append(action('choose-' + choice, text, () => {
        if (destructive && !confirm(text + ' · ' + (choice === 'remove' ? remote.title : local.title) + '?')) return;
        return synchronize({ key, choice });
      }, destructive ? 'quiet-action mac-danger' : 'quiet-action'));
    }
    box.append(actions);
    body.append(box);
  }
  function render() {
    const pending = last?.review.length || 0;
    label.textContent = shortcutLabel.textContent = tr('Apple 日历', 'Apple Calendar');
    const state = problem ? tr('需处理', 'Check') : config.enabled ?
      (pending ? tr(pending + ' 项待确认', pending + ' to review') : tr('已开启', 'On')) :
      config.calendar ? tr('已暂停','Paused') : tr('未开启', 'Off');
    badge.textContent = problem ? '!' : config.enabled && pending ? pending : config.enabled ? tr('已连接', 'On') : config.calendar ? tr('暂停','Paused') : tr('连接', 'Connect');
    shortcut.classList.toggle('attention', Boolean(problem || config.enabled && pending));
    status.textContent = busy ? tr('正在处理…', 'Working…') : state;
    body.replaceChildren();
    if (problem) {
      const error = el('p', 'error', errorLabel(problem));
      error.setAttribute('role', 'alert');
      body.append(error);
      if (problem === 'permission') body.append(action('privacy', tr('打开隐私设置', 'Privacy Settings'), () => native('privacy')));
    }
    if (sources) {
      const select = el('select');
      select.id = 'mac-account';
      for (const item of sources) select.append(new Option(item.local ? tr('我的 Mac 上', 'On My Mac') : item.name, item.id));
      select.value = selectedSource;
      select.onchange = () => { selectedSource = select.value; };
      const field = el('label', '', tr('创建专用日历的账户', 'Account for the new calendar'));
      field.append(select);
      body.append(field);
      detail(tr('会新建一个独立的 Surge 日历。选择云账户后，日程也会存到该账户。', 'A new Surge calendar will be created. A cloud account also stores your events with that provider.'));
      body.append(action('enable', tr('创建日历并开启同步','Create Calendar and Sync'), async () => {
        config = await native('enable', { source:selectedSource, calendar:config.calendar });
        sources = null;
        last = null;
        await synchronize();
      }, 'primary'), action('cancel', tr('取消','Cancel'), () => { sources = null; }));
      return;
    }
    if (config.enabled && last) {
      const linked = last.state.links.filter(link => !link.detached).length;
      const clock = last.at.toLocaleTimeString(locale(), { hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
      body.append(el('strong', 'mac-account-label', [last.name, last.account].filter(Boolean).join(' · ')));
      detail(tr('已关联 ' + linked + ' 项 · 上次检查 ' + clock, linked + ' linked · Last checked ' + clock));
      if (last.skipped) detail(tr('已跳过 ' + last.skipped + ' 项重复、邀请或无法匹配的日程。', last.skipped + ' recurring, invited or unmatched events skipped.'));
      if (pending) showReview(last.review[0]);
    }
    if (!config.enabled || problem === 'missingCalendar') {
      detail(tr('只同步专用日历与有计划日的未完成待办。双方都能修改标题、日期、时间和地点。删除需要你确认。',
        'Sync scheduled open tasks with a dedicated calendar. Edit title, date, time and location on either side. Confirm deletions individually.'));
      detail(tr('授权后再选择账户。查找过去一年至未来两年的事项，跳过重复日程和会议邀请。',
        'Choose an account after granting access. Discovery spans the past year and next two years. Recurring events and invitations are skipped.'));
      if (config.calendar && !problem) detail(tr('暂停期间，日程和待办都会保留。', 'Pausing preserves both events and tasks.'));
      const reconnect = config.calendar && problem !== 'missingCalendar';
      body.append(action('connect', reconnect ? tr('恢复双向同步','Resume Sync') :
        config.calendar ? tr('新建专用日历','Create Another Calendar') : tr('授权并选择账户','Allow Access and Choose Account'), async () => {
        if (reconnect) {
          if (!config.authorized) await native('authorize');
          config = await native('enable', { calendar:config.calendar });
          await synchronize();
        } else {
          sources = (await native('authorize')).sources;
          selectedSource = sources[0].id;
        }
      }, 'primary'));
    }
    if (config.enabled) {
      const row = el('div', 'mac-actions');
      row.append(action('now', tr('立即同步','Sync Now'), () => synchronize()),
        action('open', tr('打开日历','Open Calendar'), () => native('openCalendar')),
        action('pause', tr('暂停同步','Pause'), async () => { config = await native('pause'); last = null; }));
      body.append(row);
      detail(tr('应用运行时自动同步，完成或归档后保留原日程。', 'Sync runs while Surge is open. Completed and archived tasks keep their events.'));
    }
  }

  async function synchronize(decision) {
    if (!config.enabled) return;
    if (isEditing()) { queued = true; return; }
    let result;
    await api.transaction(async (notes, state) => {
      if (state && (state.version !== 1 || !Array.isArray(state.links))) throw new Error('localIndex');
      const known = state?.calendar === config.calendar ? state.links.map(row => row.event) : [];
      const snapshot = await native('snapshot', { calendar:config.calendar, known });
      const plan = calendarPlan(tasksForCalendar(notes), state, snapshot, decision);
      const changes = plan.changes.map(change => incoming(notes, change));
      const { saved } = plan.edits.length ? await native('apply', {
        calendar:config.calendar, token:snapshot.token, changes:plan.edits
      }) : { saved:{} };
      const next = recordedLinks(plan, saved);
      result = { name:snapshot.name, account:snapshot.account, at:new Date(),
        state:next, review:plan.review, skipped:plan.skipped };
      return { changes, next };
    });
    last = result;
    problem = '';
  }

  async function perform(run) {
    if (busy) return;
    busy = true;
    render();
    try {
      await run();
      if (!config.enabled || sources) problem = '';
    } catch (error) {
      if (error.code === 'STALE') queued = true;
      else problem = error.name === 'OperationError' ? 'localIndex' : error.message;
    } finally {
      busy = false;
      render();
      if (queued && !isEditing()) { queued = false; changed(); }
    }
  }
  function changed() {
    if (!config.enabled || sources) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (busy || isEditing()) { queued = true; return; }
      perform(() => synchronize());
    }, 600);
  }

  const blocked = () => !$('editor').hidden || !$('settings-panel').hidden || !$('category-panel').hidden ||
    !$('batch-bar').hidden || document.querySelector('dialog[open]');
  function drainTask() {
    if (!pendingTask || blocked()) return;
    const id = pendingTask;
    pendingTask = '';
    // Reuse the app's UUID-only navigation path, including the missing
    // record and archived-record checks. No note text goes into a URL.
    location.hash = 'record/' + id;
  }
  const observer = new MutationObserver(drainTask);
  for (const id of ['editor', 'settings-panel', 'category-panel', 'batch-bar']) {
    observer.observe($(id), { attributes:true, attributeFilter:['hidden'] });
  }
  document.addEventListener('close', () => {
    if (queued) { queued = false; changed(); }
    drainTask();
  }, true);

  window.surgeMacCommand = async (command, detail) => {
    if (command === 'quit') return !busy && await api.prepareToQuit();
    if (command === 'calendarChanged') { changed(); return true; }
    if (command === 'activate') {
      api.queueReminderSync();
      const current = await native('status');
      if (!busy) {
        if (current.authorized && problem === 'permission') problem = '';
        config = current;
        changed();
        if (!sources) render();
      }
      return true;
    }
    if (command === 'task') { pendingTask = detail; drainTask(); return true; }
    if (command === 'sync') { await api.sync(); await perform(() => synchronize()); return true; }
    if (command === 'calendar' && !$('settings-panel').hidden) { showCalendar(); return true; }
    if (blocked()) return false;
    if (command === 'settings') api.showSettings();
    else if (command === 'calendar') showCalendar();
    else if (command === 'search') { $('search').focus(); $('search').select(); }
    else if (command === 'newTask') {
      if ($('app').dataset.section !== 'todos') api.setTab('todos');
      api.openTodoEditor();
    } else if (command === 'newNote' || command === 'capture') {
      api.setTab(command === 'newNote' ? 'notes' : 'memos');
      api.createForTab();
    } else if (command === 'month' || command === 'week') {
      if ($('app').dataset.section !== 'todos') api.setTab('todos');
      api.setPlanFilter(command);
    } else if (['notes', 'memos', 'todos'].includes(command)) api.setTab(command);
    return true;
  };
  function appearance() {
    native('appearance', { dark:document.documentElement.dataset.theme === 'dark', english:locale() === 'en' });
    showAlertStatus();
    render();
  }
  new MutationObserver(appearance).observe(document.documentElement, { attributes:true, attributeFilter:['data-theme', 'lang'] });
  appearance();
  await native('ready');
  if (config.enabled && !config.authorized) { problem = 'permission'; render(); }
  else changed();
  // EventKit changes, foregrounding and committed task edits are the usual
  // triggers. A slow refresh also catches account changes after wake.
  setInterval(changed, 180000);
  return { changed, notifications };
}
