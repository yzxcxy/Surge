const idPattern = '[a-f0-9-]{36}';
const blobPattern = new RegExp(`(!?)\\[([^\\]\\n]*)\\]\\(surge-blob:(${idPattern})\\)`, 'g');
const safeSegment = value => {
  const segment = String(value || '').replace(/[^\p{L}\p{N}._ -]/gu, '_').trim().slice(0, 80);
  return !segment || segment === '.' || segment === '..' ? '未命名笔记' : segment;
};

export function normalizeOutputFolder(value) {
  const folder = String(value || '').trim().replace(/^\/+|\/+$/g, '');
  const parts = folder.split('/');
  if (!folder || parts.some(part => !part || part.startsWith('.') || /[\\:*?"<>|\[\]#^]/.test(part) || part !== part.trim())) {
    throw new Error('请输入库内文件夹路径，例如：资料/Surge；不能使用隐藏目录或特殊字符');
  }
  return parts.join('/');
}

export const isInside = (path, folder) => path.startsWith(`${folder}/`);

const normalizeRoot = value => String(value || '').trim().replace(/^\/+|\/+$/g, '');
const normalizeText = value => String(value ?? '').replace(/\r\n?/g, '\n');
const stripFrontmatter = text => text.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '');
const idInPathPattern = new RegExp(`--(${idPattern})\\.md$`);
export const surgeId = (text, path) => {
  const frontmatter = normalizeText(text).match(/^---\n([\s\S]*?)\n---(?:\n|$)/)?.[1];
  const property = frontmatter ? new RegExp(`^surge-id:\\s*["']?(${idPattern})["']?\\s*$`, 'm').exec(frontmatter)?.[1] : null;
  return property || idInPathPattern.exec(path)?.[1] || null;
};

export const ARCHIVE_FOLDER = '归档';
const frontmatterOf = text => normalizeText(text).match(/^---\n([\s\S]*?)\n---(?:\n|$)/)?.[1] || null;
const archiveProperty = text => {
  const match = /^surge-archived\s*:\s*["']?(true|false)["']?\s*$/mi.exec(frontmatterOf(text) || '');
  return match ? match[1].toLowerCase() === 'true' : null;
};
export const isArchivedPath = (path, root) => {
  const rootValue = normalizeRoot(root);
  const relative = path.startsWith(`${rootValue}/`) ? path.slice(rootValue.length + 1) : path;
  return relative.startsWith(`${ARCHIVE_FOLDER}/`);
};
export const localNoteArchived = (text, path = '', root = '') => {
  const property = archiveProperty(text);
  if (property !== null) return property;
  return Boolean(path && root && isArchivedPath(path, root));
};
export function setNoteArchived(content, archived, id = '') {
  const text = normalizeText(content);
  const match = text.match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (match) {
    const lines = match[1].split('\n').filter(line => !/^surge-archived\s*:/i.test(line));
    lines.push(`surge-archived: ${archived ? 'true' : 'false'}`);
    const body = text.slice(match[0].length);
    return `---\n${lines.join('\n')}\n---\n${body}`;
  }
  if (!archived) return text;
  const frontmatter = id ? `surge-id: ${id}\nsurge-archived: true` : 'surge-archived: true';
  return `---\n${frontmatter}\n---\n${text}`;
}

// Resolve a markdown link target relative to the note file inside the vault.
export function resolveVaultPath(fromPath, target) {
  const value = String(target || '').trim();
  if (!value || /^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('#')) return null;
  let decoded = value;
  try { decoded = decodeURIComponent(value); } catch {}
  const segments = value.startsWith('/') ? [] : String(fromPath || '').split('/').slice(0, -1);
  for (const part of decoded.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (!segments.length) return null; segments.pop(); }
    else segments.push(part);
  }
  return segments.join('/');
}

const blobIdFromLocalLink = (resolved, roots) => {
  if (!resolved) return null;
  for (const root of roots) {
    const prefix = `${normalizeRoot(root)}/_attachments/`;
    if (!resolved.startsWith(prefix)) continue;
    const match = new RegExp(`^(${idPattern})\\.[a-z0-9]+$`, 'i').exec(resolved.slice(prefix.length));
    if (match) return match[1];
  }
  return null;
};

export function localLinksToBlobs(body, filePath, roots = []) {
  return String(body || '').replace(/(!?)\[((?:\\.|[^\]\n])*)\]\(\s*<?([^)\n>]+?)>?\s*\)/g, (original, image, label, target) => {
    const id = blobIdFromLocalLink(resolveVaultPath(filePath, target), roots);
    if (!id) return original;
    const text = label.replace(/\\([\\\[\]])/g, '$1');
    return `${image}[${text}](surge-blob:${id})`;
  });
}

// Parse an Obsidian markdown file back into Surge note fields. The heading is
// the rendered title, while the filename and parent folders carry renames and
// category moves. Local `_attachments/<id>.<ext>` links become `surge-blob:`
// markers again so bodies round-trip without device-specific paths.
export function parseLocalNote(content, path, root, baseline = null, managedRoots = [root]) {
  const roots = [...new Set([root, ...(managedRoots || [])].map(normalizeRoot).filter(Boolean))];
  const folderRoot = roots.slice().sort((a, b) => b.length - a.length).find(value => path.startsWith(`${value}/`)) || normalizeRoot(root);
  const rawRelative = path.startsWith(`${folderRoot}/`) ? path.slice(folderRoot.length + 1) : path;
  const relative = rawRelative.startsWith(`${ARCHIVE_FOLDER}/`) ? rawRelative.slice(ARCHIVE_FOLDER.length + 1) : rawRelative;
  const slash = relative.lastIndexOf('/');
  const folder = slash >= 0 ? relative.slice(0, slash) : '';
  const filename = relative.slice(slash + 1);
  const stem = filename.replace(/\.md$/i, '');
  let rest = stripFrontmatter(normalizeText(content));
  let heading = null;
  if (rest.startsWith('# ')) {
    const newline = rest.indexOf('\n');
    if (newline < 0) { heading = rest.slice(2); rest = ''; }
    else {
      heading = rest.slice(2, newline).replace(/\r$/, '');
      rest = rest.slice(newline + 1);
      if (rest.startsWith('\n')) rest = rest.slice(1);
    }
  }
  if (rest.endsWith('\n')) rest = rest.slice(0, -1);
  const body = localLinksToBlobs(rest, path, roots);
  const archived = localNoteArchived(content, path, folderRoot);
  if (!baseline) return { title: heading !== null ? heading : stem, body, folder, archived };
  const renderedTitle = baseline.title || '未命名笔记';
  const legacy = path.endsWith(`--${baseline.id}.md`);
  const basePath = notePath(baseline, folderRoot);
  const baseStem = basePath.slice(basePath.lastIndexOf('/') + 1).replace(/\.md$/i, '');
  const numbered = stem.startsWith(`${baseStem} (`) && /^\d+\)$/.test(stem.slice(baseStem.length + 2));
  const filenameChanged = !legacy && stem !== baseStem && !numbered;
  const headingChanged = heading !== null && heading !== renderedTitle;
  const title = headingChanged ? heading : filenameChanged ? stem : baseline.title;
  return { title, body, folder, archived };
}

// Compare vault files with the last materialized history. Local edits, moves,
// renames and deletions become encrypted operations; files without an ID in
// the active output folder are adopted as new notes.
export function planLocalChanges(baselineNotes, knownNotes, files, root, managedRoots = [root], createId = () => crypto.randomUUID()) {
  const baseline = baselineNotes instanceof Map ? [...baselineNotes.values()] : [...baselineNotes];
  const active = new Map(activeNotes(baseline).map(note => [note.id, note]));
  const currentRoot = normalizeRoot(root);
  const roots = [...new Set([currentRoot, ...(managedRoots || [])].map(normalizeRoot).filter(Boolean))];
  const grouped = new Map();
  const outputFiles = [];
  const adoptions = new Map();
  const changes = [];
  for (const file of files) {
    const id = file.id || surgeId(file.content, file.path);
    if (id) {
      const entry = { ...file, id };
      outputFiles.push(entry);
      if (!grouped.has(id)) grouped.set(id, []);
      grouped.get(id).push(entry);
      continue;
    }
    const inCurrentRoot = isInside(file.path, currentRoot);
    const hidden = file.path.slice(currentRoot.length + 1).split('/').some(part => part.startsWith('.'));
    if (!inCurrentRoot || hidden || isManagedAttachment(file.path)) {
      outputFiles.push({ ...file, id: null });
      continue;
    }
    const parsed = parseLocalNote(file.content, file.path, currentRoot, null, roots);
    if (!parsed.title.trim() && !parsed.body.trim()) {
      outputFiles.push({ ...file, id: null });
      continue;
    }
    const newId = createId();
    const entry = { ...file, id: newId };
    adoptions.set(file.path, newId);
    outputFiles.push(entry);
    grouped.set(newId, [entry]);
    const fields = { title: parsed.title, body: parsed.body };
    if (parsed.folder) fields.folder = parsed.folder;
    if (parsed.archived) fields.archived = true;
    changes.push({ id: newId, path: file.path, fields });
  }
  for (const [id, note] of active) {
    const group = grouped.get(id);
    if (!group || !group.length) {
      changes.push({ id, fields: { deleted: true } });
      continue;
    }
    const expected = notePath(note, currentRoot);
    const expectedStem = expected.slice(0, -3);
    const chosen = group.find(file => file.path === expected)
      || group.find(file => file.path.startsWith(`${expectedStem} (`) && /^\d+\)\.md$/.test(file.path.slice(expectedStem.length + 2)))
      || group[0];
    const parsed = parseLocalNote(chosen.content, chosen.path, currentRoot, note, roots);
    const fields = {};
    if (parsed.title !== note.title) fields.title = parsed.title;
    if (parsed.body !== String(note.body ?? '')) fields.body = parsed.body;
    if (parsed.folder !== String(note.folder ?? '')) fields.folder = parsed.folder;
    if (parsed.archived !== !!note.archived) fields.archived = parsed.archived;
    if (Object.keys(fields).length) changes.push({ id, path: chosen.path, fields });
  }
  return { files: outputFiles, changes, adoptions };
}
export const activeNotes = notes => [...notes].filter(note => !note.deleted && !note.purged && (note.kind || 'note') === 'note' && note.body !== 'surge-internal-category-record-v1');
export const attachmentIds = notes => new Set(activeNotes(notes).flatMap(note => [...String(note.body || '').matchAll(/surge-blob:([a-f0-9-]{36})/g)].map(match => match[1])));
export const attachmentPath = (folder, id, extension) => `${normalizeOutputFolder(folder)}/_attachments/${id}.${extension}`;
export const isManagedAttachment = path => /\/_attachments\/[a-f0-9-]{36}\.[a-z0-9]+$/.test(path);
const mimeExtensions = {
  'image/png':'png', 'image/jpeg':'jpg', 'image/gif':'gif', 'image/webp':'webp', 'image/avif':'avif', 'image/svg+xml':'svg',
  'application/pdf':'pdf', 'audio/webm':'webm', 'audio/mpeg':'mp3', 'audio/mp4':'m4a', 'audio/wav':'wav', 'audio/ogg':'ogg',
  'video/mp4':'mp4', 'video/webm':'webm', 'text/plain':'txt'
};
const safeExtensions = new Set(['png','jpg','jpeg','gif','webp','avif','svg','heic','pdf','webm','mp3','m4a','wav','ogg','mp4','txt','md','csv','zip','docx','xlsx','pptx']);
export const extensionFor = payload => {
  const mime = String(payload.mime || '').split(';')[0].toLowerCase();
  if (mimeExtensions[mime]) return mimeExtensions[mime];
  const named = String(payload.name || '').match(/\.([a-z0-9]{1,8})$/i)?.[1]?.toLowerCase();
  return safeExtensions.has(named) ? named : 'bin';
};

export const notePath = (note, folder = 'Surge', number = 1) => {
  const category = String(note.folder || '').split('/').filter(Boolean).map(safeSegment);
  const archive = note.archived ? [ARCHIVE_FOLDER] : [];
  return [normalizeOutputFolder(folder), ...archive, ...category, `${safeSegment(note.title)}${number > 1 ? ` (${number})` : ''}.md`].join('/');
};

const relativePath = (from, to) => {
  const source = from.split('/').slice(0, -1);
  const target = to.split('/');
  while (source.length && target.length && source[0] === target[0]) { source.shift(); target.shift(); }
  return [...source.map(() => '..'), ...target].join('/');
};

export const renderNote = (note, folder = 'Surge', assets = new Map(), path = notePath(note, folder)) => {
  const body = String(note.body || '').replace(blobPattern, (original, image, label, id) => {
    const asset = assets.get(id);
    if (!asset) return original;
    const name = label.replace(/[\\[\]]/g, '\\$&');
    return `${image}[${name}](<${relativePath(path, asset.path)}>)`;
  });
  return `---\nsurge-id: ${note.id}\n---\n# ${note.title || '未命名笔记'}\n\n${body}${body ? '\n' : ''}`;
};

// Only files carrying a Surge ID inside a previously selected output folder are owned.
export function planSync(notes, files, folder = 'Surge', assets = new Map()) {
  const active = activeNotes(notes).sort((a, b) => a.id.localeCompare(b.id));
  const byId = new Map();
  for (const file of files) {
    if (!file.id) continue;
    if (!byId.has(file.id)) byId.set(file.id, []);
    byId.get(file.id).push(file);
  }

  // Keep an existing title-only filename where possible. Other notes take the
  // first available numbered name; IDs remain in frontmatter for stable matching.
  const pathKey = path => path.normalize('NFC').toLowerCase();
  const reserved = new Set(files.filter(file => !file.id).map(file => pathKey(file.path)));
  const paths = new Map();
  for (const note of active) {
    const base = notePath(note, folder);
    const stem = base.slice(0, -3);
    const normalizedStem = stem.normalize('NFC');
    const current = (byId.get(note.id) || []).find(file => {
      const path = file.path.normalize('NFC');
      return path === base.normalize('NFC') || (path.startsWith(`${normalizedStem} (`) && /^\d+\)\.md$/.test(path.slice(normalizedStem.length + 2)));
    });
    if (current && !reserved.has(pathKey(current.path))) { paths.set(note.id, current.path); reserved.add(pathKey(current.path)); }
  }
  for (const note of active) {
    if (paths.has(note.id)) continue;
    let number = 1, path;
    do { path = notePath(note, folder, number++); } while (reserved.has(pathKey(path)));
    paths.set(note.id, path); reserved.add(pathKey(path));
  }

  const desired = new Map();
  for (const note of active) {
    const path = paths.get(note.id);
    desired.set(note.id, { path, content: renderNote(note, folder, assets, path) });
  }

  const removes = [], moves = [], writes = [], creates = [];
  for (const [id, group] of byId) {
    const target = desired.get(id);
    if (!target) { removes.push(...group.map(file => file.path)); continue; }
    const keep = group.find(file => file.path === target.path) || group[0];
    removes.push(...group.filter(file => file !== keep).map(file => file.path));
    if (keep.path !== target.path) moves.push({ from: keep.path, to: target.path });
    if (keep.content !== target.content) writes.push({ path: target.path, content: target.content });
    desired.delete(id);
  }
  for (const target of desired.values()) creates.push(target);

  const vacated = new Set([...removes, ...moves.map(move => move.from)]);
  const occupied = new Set(files.map(file => file.path));
  for (const target of [...moves.map(move => move.to), ...creates.map(create => create.path)]) {
    if (occupied.has(target) && !vacated.has(target)) throw new Error(`目标路径已被其他文件占用：${target}`);
  }
  return { removes, moves, writes, creates };
}

export function planAttachments(assets, files) {
  const desired = new Map([...assets.values()].map(asset => [asset.path, asset]));
  const removes = [], writes = [], creates = [];
  for (const file of files) {
    const asset = desired.get(file.path);
    if (!asset) { removes.push(file.path); continue; }
    if (!bytesEqual(file.bytes, asset.bytes)) writes.push(asset);
    desired.delete(file.path);
  }
  creates.push(...desired.values());
  return { removes, writes, creates };
}

const bytesEqual = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
