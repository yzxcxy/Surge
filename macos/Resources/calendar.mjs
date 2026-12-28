// The encrypted, device-local base is the last value acknowledged by BOTH
// stores. Never pick a winner by comparing clocks on two different devices.
const same = (left, right) => ['title', 'day', 'time', 'location'].every(k => left[k] === right[k]);
const inside = (row, range) => row.day >= range.start && row.day < range.end;
const ordered = ({ title, day, time, location }) => ({ title, day, time, location });

function merge(base, local, remote, choice) {
  const result = { ...local };
  // A time applies to a particular day. Do not make a new appointment by
  // combining two different edits to its date and clock time.
  for (const group of [['title'], ['day', 'time'], ['location']]) {
    const changed = (a, b) => group.some(k => a[k] !== b[k]);
    if (!changed(remote, base) || !changed(remote, local)) continue;
    if (changed(local, base)) {
      if (choice === 'surge') continue;
      if (choice !== 'calendar') return null;
    }
    for (const key of group) result[key] = remote[key];
  }
  return result;
}

function indexBy(rows, key) {
  const index = new Map();
  for (const row of rows) {
    if (!row[key]) continue;
    // Server-generated identifiers may be shared by several calendar
    // items. Only unique matches are safe for re-association.
    index.set(row[key], index.has(row[key]) ? null : row);
  }
  return index;
}

export function calendarPlan(tasks, prior, snapshot, decision = {}, uuid = () => crypto.randomUUID()) {
  const changes = [], edits = [], links = [], review = [];
  const previous = prior?.calendar === snapshot.calendar ? prior.links : [];
  const byID = indexBy(snapshot.events, 'id');
  const byExternal = indexBy(snapshot.events, 'external');
  const byTask = indexBy(snapshot.events, 'task');
  const occupied = new Set(), handled = new Set();
  let skipped = 0;
  function remember(id, event, base, detached = false) {
    links.push({ id, event:event?.id || '', external:event?.external || '', base:ordered(base), detached });
  }
  function ask(kind, id, local, remote, event, allowed) {
    const key = JSON.stringify([kind, id, ordered(local), ordered(remote), event?.id, event?.stamp]);
    if (decision.key === key && allowed.includes(decision.choice)) return decision.choice;
    review.push({ key, kind, local, remote });
  }
  function exportTask(id, fields, event) {
    edits.push({ task:id, previous:event?.id || '', fields });
    remember(id, event, fields);
  }
  function reconcile(link, task, event) {
    const { id, base } = link;
    const local = task?.fields, remote = event?.fields;
    if (event) occupied.add(event.id);
    handled.add(id);
    if (task?.state === 'blocked' || (event && !remote)) {
      skipped++;
      links.push(link);
      return;
    }
    if (task?.state === 'paused') { links.push(link); return; }
    if (!local) {
      if (!event) return;
      if (link.detached) { remember(id, event, base, true); return; }
      const choice = ask('removedTask', id, base, remote, event, ['remove', 'keep']);
      if (choice === 'remove') edits.push({ task:id, previous:event.id, fields:null });
      else remember(id, event, base, choice === 'keep');
      return;
    }
    if (!event) {
      // An account can be temporarily offline. A missing event is never
      // grounds for automatically moving a user's task to the trash.
      const choice = ask('missingEvent', id, local, base, null, ['recreate', 'unschedule', 'trash']);
      if (choice === 'recreate') exportTask(id, local);
      else if (choice) changes.push({ id, action:choice });
      else links.push(link);
      return;
    }
    let merged = merge(base, local, remote);
    if (!merged) {
      const choice = ask('changed', id, local, remote, event, ['surge', 'calendar']);
      if (!choice) { remember(id, event, base); return; }
      merged = merge(base, local, remote, choice);
    }
    if (!same(local, merged)) changes.push({ id, fields:merged });
    if (!same(remote, merged)) exportTask(id, merged, event);
    else remember(id, event, merged);
  }

  // Prefer the original EventKit ID. Only fall back to a unique external
  // identifier or the private link when the account has regenerated IDs.
  for (const link of previous) {
    const candidate = byID.get(link.event) || byExternal.get(link.external) || byTask.get(link.id);
    if (candidate && occupied.has(candidate.id)) { skipped++; handled.add(link.id); links.push(link); continue; }
    reconcile(link, tasks.get(link.id), candidate);
  }
  for (const event of snapshot.events) {
    if (occupied.has(event.id)) continue;
    if (!event.fields) { skipped++; continue; }
    if (!inside(event.fields, snapshot)) continue;
    if (event.task) {
      // A previous run may have committed EventKit and then quit before
      // IndexedDB committed. A URL on its own never authorizes a write.
      const task = tasks.get(event.task);
      if (!handled.has(event.task) && task?.fields && byTask.get(event.task) === event && same(task.fields, event.fields)) {
        remember(event.task, event, task.fields);
        handled.add(event.task);
      } else {
        skipped++;
        handled.add(event.task);
      }
      continue;
    }
    const id = uuid();
    changes.push({ id, fields:event.fields });
    remember(id, event, event.fields);
  }
  for (const [id, task] of tasks) {
    if (handled.has(id) || task.state !== 'live' || !task.fields || !inside(task.fields, snapshot)) continue;
    exportTask(id, task.fields);
  }
  links.sort((a, b) => a.id.localeCompare(b.id));
  return { changes, edits, review, skipped, state:{ version:1, calendar:snapshot.calendar, links } };
}

// Never associate a write with the wrong calendar item. An uncertain
// result causes a fresh scan on the next sync, without a local mutation.
export function recordedLinks(plan, saved) {
  const writes = new Set(plan.edits.filter(edit => edit.fields).map(edit => edit.task));
  const links = plan.state.links.map(link => {
    if (!writes.has(link.id)) return link;
    const event = saved[link.id];
    if (!event?.id || !event.fields) throw new Error('staleEvent');
    return { ...link, event:event.id, external:event.external || '' };
  });
  return { ...plan.state, links };
}
