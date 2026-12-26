import { noteKind } from './planner.mjs';

export const folderRecordBody = 'surge-internal-category-record-v1';
export const isFolderRecord = note => note.kind === 'note' && note.body === folderRecordBody;
const byId = (a,b) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1;
export const canFile = note => !isFolderRecord(note) && ['note', 'mindmap'].includes(noteKind(note));

export function folderRecords(notes, name) {
  return [...notes.values()].filter(n => !n.deleted && !n.purged && isFolderRecord(n) && n.title === name);
}

export function newFolder(name, pinned = false) {
  return { id:crypto.randomUUID(), fields:{ body:folderRecordBody, title:name, ...(pinned && { pinned }) } };
}

// Every member gets the standard archived boolean. Old clients, Obsidian,
// and read-only tools see the same archive. Only the hidden category record
// keeps the scope of the action. The range covers exactly the preceding
// one-field writes by this actor, not a list of IDs with an unbounded size.
function paired(marker) {
  const size = marker.background?.archiveCount;
  const {archived, background} = marker.stamps;
  return Number.isSafeInteger(size) && size >= 0 && !!archived && !!background &&
    archived.actor === background.actor && archived.clock + 1 === background.clock;
}

function belongsToArchive(note, marker) {
  const count = marker.background?.archiveCount;
  const end = marker.stamps?.archived;
  const saved = note.stamps?.archived;
  return paired(marker) && saved &&
    end.actor === saved.actor && saved.clock < end.clock && saved.clock >= end.clock - count;
}

export function archivedCategories(notes) {
  const groups = new Map();
  for (const note of notes.values()) {
    if (!note.archived || note.deleted || note.purged || !isFolderRecord(note) || !note.title) continue;
    if (!groups.has(note.title)) groups.set(note.title, { name:note.title, markers:[], members:[], incomplete:false });
    const group = groups.get(note.title);
    group.markers.push(note);
    // The two fields may arrive in separate sync requests. Never associate
    // the *previous* batch size with the new archived stamp.
    if (!paired(note)) group.incomplete = true;
  }
  if (groups.size) for (const note of notes.values()) {
    const group = groups.get(note.folder);
    if (!group || !note.archived || note.deleted || note.purged || !canFile(note)) continue;
    if (group.markers.some(marker => belongsToArchive(note, marker))) group.members.push(note);
  }
  return groups;
}

function metadata(record, count) {
  const old = record?.background;
  const value = old && typeof old === 'object' && !Array.isArray(old) ? { ...old } : {};
  if (count === null) delete value.archiveCount;
  else value.archiveCount = count;
  return Object.keys(value).length ? value : 'paper';
}

function archivePatches(members, records, restore, now) {
  // Use stable ID order so two offline clients archiving the same set give
  // each member the same relative clock. Keep the marker fields adjacent.
  const changes = [...members].sort(byId).map(note => ({id:note.id, fields:{archived:!restore}}));
  const markers = [...records].sort(byId);
  markers.forEach((record, i) => {
    if (restore && !record.archived) return;
    changes.push({id:record.id, fields:{
      archived:!restore, background:metadata(record, restore ? null : i ? 0 : members.length),
      ...(record.fields || {}), ...(now !== undefined && {updatedAt:now})
    }});
  });
  return changes;
}

export function planCategoryArchive(notes, name, { restore = false, draftId = null, now = Date.now() } = {}) {
  if (!name) return null;
  const records = folderRecords(notes, name);
  const group = archivedCategories(notes).get(name);
  if (restore !== !!group || group?.incomplete) return null;
  const members = restore ? group.members : [...notes.values()].filter(note => note.id !== draftId &&
    note.folder === name && !note.deleted && !note.purged && !note.archived && canFile(note));
  if (!records.length && !members.length) return null;
  const changes = archivePatches(members, records.length ? records : [newFolder(name)], restore, now);
  const expected = new Map([...records, ...members].map(note => [note.id,note.stamps]));
  return { name, restore, count:members.length, changes, expected };
}

// Undo of a batch unarchive must also restore the original membership.
// Rebuild only the affected groups, with their original modification dates.
// The caller binds this undo to the version immediately after the action.
export function unarchiveUndo(groups, before) {
  const selected = new Set(before.map(row => row.id));
  const grouped = new Set(), changes = [];
  for (const group of groups.values()) {
    if (group.incomplete || !group.members.some(note => selected.has(note.id))) continue;
    for (const note of group.members) grouped.add(note.id);
    changes.push(...archivePatches(group.members, group.markers, false));
  }
  if (!changes.length) return before;
  for (const row of before) changes.push(grouped.has(row.id)
    ? {id:row.id,fields:{updatedAt:row.fields.updatedAt}} : row);
  return changes;
}
