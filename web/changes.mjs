import { emptyNote, makeOp, encryptValue, decryptValue } from './core.mjs';
import { getMeta } from './db.mjs';
import { noteKind, todoDone, planOf, planValue, todoBody } from './planner.mjs';

// Build the complete encrypted batch before opening an IndexedDB transaction.
// Keep the editor and the persisted operation log in agreement on each stamp.
export async function prepareChanges(notes, changes, key, actor, clock) {
  const next = new Map();
  const pending = [];
  for (const { id, fields } of changes) {
    const prior = next.get(id) || notes.get(id) || emptyNote(id);
    const note = { ...prior, stamps: { ...prior.stamps } };
    for (const [field, value] of Object.entries(fields)) {
      if (value === undefined) throw new TypeError('Missing field value');
      const stamp = { actor, clock: ++clock };
      pending.push(makeOp(key, actor, stamp.clock, id, field, value));
      note[field] = value;
      note.stamps[field] = stamp;
    }
    next.set(id, note);
  }
  const ops = (await Promise.all(pending)).map(op => ({ ...op, localPending: true }));
  return { next, ops, clock };
}

export function taskFields(note, state, now = Date.now()) {
  const { items, title, reminderAt, reminderRule, reminderLunar } = state;
  const fields = {};
  if (!note || !note.stamps?.kind) fields.kind = 'todo';
  const old = note || emptyNote('');
  const plan = planOf(old);
  const body = todoBody(items);
  const done = items.length > 0 && items.every(item => item.done);
  const patch = {};
  for (const name of ['day', 'time', 'location', 'importance', 'urgency', 'sourceId']) {
    if (state[name] !== undefined && state[name] !== plan[name]) patch[name] = state[name];
  }
  if (done !== todoDone(old)) patch.completedAt = done ? now : 0;
  if (Object.keys(patch).length) fields.background = planValue(old, patch);
  for (const [name, value] of Object.entries({ title, body, reminderAt, reminderRule, reminderLunar })) {
    if (value !== undefined && value !== old[name]) fields[name] = value;
  }
  if (Object.keys(fields).length) fields.updatedAt = now;
  return fields;
}

export function indexLinks(notes) {
  const links = new Map();
  for (const note of notes.values()) {
    if (note.deleted || note.purged || noteKind(note) !== 'todo') continue;
    const { sourceId } = planOf(note);
    if (!sourceId) continue;
    if (!links.has(sourceId)) links.set(sourceId, []);
    links.get(sourceId).push(note);
  }
  for (const list of links.values()) list.sort((a, b) => Number(a.archived) - Number(b.archived) || b.updatedAt - a.updatedAt);
  return links;
}

// Local-only encrypted state is never exported by exchange(). Rotate it with
// the vault key and verify it has not changed before replacing the snapshot.
export async function reencryptLocalState(db, oldKey, newKey) {
  const before = {}, after = {};
  for (const name of ['memoDraft', 'memoDraftImages', 'aiUndo', 'folders', 'macCalendar']) {
    before[name] = await getMeta(db, name);
    if (before[name] !== undefined) after[name] = await encryptValue(newKey, await decryptValue(oldKey, before[name]));
  }
  return { before, after };
}
