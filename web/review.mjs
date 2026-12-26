import { parseProposal } from './proposals.mjs';
import { noteKind, planOf, todoBody, todoItems } from './planner.mjs';
import { taskFields } from './changes.mjs';

// All IDs used for writes are allocated here. A source ID is a read-only
// reference, never a write target. Preview does not generate storage ops.
function identity(note) {
  if (noteKind(note) === 'memo') return JSON.stringify(['memo', note.body.trim()]);
  if (noteKind(note) !== 'todo') return null;
  const { day, sourceId } = planOf(note);
  return JSON.stringify(['todo', note.title.trim(), todoBody(todoItems(note).map(({ text }) => ({ text }))), day, sourceId]);
}
export function previewProposal(text, notes, findSource) {
  const { actions } = parseProposal(text);
  const seen = new Set();
  for (const note of notes.values()) if (!note.deleted && !note.purged) seen.add(identity(note));
  return actions.map(action => {
    const source = action.sourceId ? findSource(action.sourceId) : null;
    const fields = action.type === 'memo' ? { kind: 'memo', body: action.body } :
      taskFields(null, {
        title: action.title, items: (action.items || [action.title]).map(text => ({ text, done: false })),
        day: action.day, sourceId: action.sourceId
      }, 0);
    const fingerprint = identity(fields);
    const duplicate = seen.has(fingerprint);
    seen.add(fingerprint);
    return { action, fields, source, duplicate, unavailable: !!action.sourceId && (!source || source.archived) };
  });
}

export function createFromPreview(rows, now = Date.now()) {
  if (!rows.length || rows.some(row => row.unavailable)) throw new Error('Select valid items');
  const expected = new Map();
  const changes = rows.map(({ source, fields }) => {
    if (source) expected.set(source.id, source.stamps);
    return { id: crypto.randomUUID(), fields: { ...fields, updatedAt: now } };
  });
  return { changes, expected };
}

function matches(note, stamps) {
  return !!note && !note.deleted && !note.purged && Object.keys(note.stamps).length === Object.keys(stamps).length &&
    Object.entries(stamps).every(([field, stamp]) =>
      stamp && note.stamps[field] && note.stamps[field].actor === stamp.actor && note.stamps[field].clock === stamp.clock);
}
export function undoCandidates(undo, notes, links) {
  return (undo?.entries || []).map(({ id, stamps }) => {
    const note = notes.get(id);
    return { id, stamps, note, safe: matches(note, stamps) && !links.has(id) };
  });
}
export function undoChanges(rows, now = Date.now()) {
  if (!rows.length || rows.some(row => !row.safe)) throw new Error('No unchanged entries selected');
  return {
    expected: new Map(rows.map(row => [row.id, row.stamps])),
    changes: rows.map(({ id }) => ({ id, fields: { deleted: true, updatedAt: now } }))
  };
}
