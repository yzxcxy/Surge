const enc = new TextEncoder();
const dec = new TextDecoder();
export const recordIdPattern = /^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$/;
export const fields = ['title', 'body', 'folder', 'pinned', 'archived', 'deleted', 'purged', 'kind', 'reminderAt', 'reminderRule', 'reminderLunar', 'background', 'updatedAt'];
export const bytesToUrl = bytes => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
export const urlToBytes = text => {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - text.length % 4) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};
export async function deriveKey(passphrase, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: urlToBytes(salt), iterations: 310000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export async function encryptValue(key, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(value))));
  const all = new Uint8Array(iv.length + encrypted.length);
  all.set(iv); all.set(encrypted, iv.length);
  return bytesToUrl(all);
}
export async function decryptValue(key, ciphertext) {
  const all = urlToBytes(ciphertext);
  return JSON.parse(dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, key, all.slice(12))));
}
export async function makeOp(key, actor, clock, noteId, field, value) {
  if (!fields.includes(field)) throw new Error('unknown field');
  return { id: crypto.randomUUID(), noteId, field, clock, actor, ciphertext: await encryptValue(key, value) };
}
export async function reencryptOps(ops, oldKey, newKey) {
  const result = [];
  for (const op of ops) result.push({ ...op, ciphertext: await encryptValue(newKey, await decryptValue(oldKey, op.ciphertext)), localPending: true });
  return result;
}
export async function historyForNote(ops, key, noteId) {
  const ordered = ops.filter(op => op.noteId === noteId).sort((a, b) => a.clock - b.clock || a.actor.localeCompare(b.actor) || a.id.localeCompare(b.id));
  let title = '', body = '', last;
  const versions = [];
  const pending = [];
  // One save can contain both a title and a body, followed by updatedAt.
  // Keep unmatched legacy edits separate. Never infer a batch across a
  // clock gap, repeated field, or another device's change.
  const flush = () => {
    versions.push(...pending);
    pending.length = 0;
  };
  for (const op of ordered) {
    if (last && (last.actor !== op.actor || op.clock !== last.clock + 1)) flush();
    last = op;
    if (op.field === 'updatedAt') {
      if (pending.length) {
        const timestamp = await decryptValue(key, op.ciphertext);
        const latest = pending[pending.length - 1];
        versions.push({ ...latest, timestamp });
        pending.length = 0;
      }
      continue;
    }
    if (op.field !== 'title' && op.field !== 'body') continue;
    const value = await decryptValue(key, op.ciphertext);
    if (op.field === 'title' ? value === title : value === body) continue;
    if (pending.some(version => version.field === op.field)) flush();
    if (op.field === 'title') title = value; else body = value;
    pending.push({ title, body, timestamp: 0, opId: op.id, field: op.field });
  }
  flush();
  return versions.reverse().map(({ title, body, timestamp, opId }) => ({ title, body, timestamp, opId }));
}
export function wins(next, prior) {
  return !prior || next.clock > prior.clock || (next.clock === prior.clock && next.actor > prior.actor);
}
export function emptyNote(id) {
  return { id, title: '', body: '', folder: '', pinned: false, archived: false, deleted: false, purged: false, kind: 'note', reminderAt: 0, reminderRule: 'none', reminderLunar: false, background: 'paper', updatedAt: 0, stamps: {} };
}
export async function materialize(ops, key) {
  const notes = new Map();
  const winners = new Map();
  let maxClock = 0;
  // Pick the winning encrypted value for each field before decrypting. The
  // complete operation log remains available for history and synchronization.
  for (const op of ops) {
    maxClock = Math.max(maxClock, op.clock);
    let note = notes.get(op.noteId);
    if (!note) {
      note = emptyNote(op.noteId);
      notes.set(op.noteId, note);
      winners.set(op.noteId, new Map());
    }
    if (wins(op, note.stamps[op.field])) {
      note.stamps[op.field] = { clock: op.clock, actor: op.actor };
      winners.get(op.noteId).set(op.field, op);
    }
  }
  const pending = [];
  for (const [id, fields] of winners) for (const [field, op] of fields) pending.push({ note: notes.get(id), field, ciphertext: op.ciphertext });
  // Bound parallel Web Crypto work so large vaults do not flood the device.
  for (let i = 0; i < pending.length; i += 32) {
    await Promise.all(pending.slice(i, i + 32).map(async item => {
      item.note[item.field] = await decryptValue(key, item.ciphertext);
    }));
  }
  for (const note of notes.values()) if (note.purged) { note.title = ''; note.body = ''; }
  return { notes, maxClock };
}
export async function fetchInfo(server) {
  const response = await fetch(server.replace(/\/$/, '') + '/api/info');
  if (!response.ok) throw new Error('Cannot reach server');
  const info = await response.json();
  if (info.protocol !== 1 || !info.salt) throw new Error('Incompatible server');
  return info;
}
export function vaultUrl(url,salt) {
  return salt ? url+(url.includes('?')?'&':'?')+'salt='+encodeURIComponent(salt) : url;
}
function checkGeneration(response) {
  if(response.status===409) throw Object.assign(new Error('同步口令已变更，请使用新口令重新连接'),{code:'VAULT_CHANGED'});
}
// Protocol v1 caps each encrypted field at 200,000 ASCII characters.
// A single oversized note must not block unrelated records or upload only
// its title. Once shortened, keep the older full revision in local history.
export function planUploads(ops) {
  const pending = ops.filter(op => op.localPending);
  const retained = pending.filter(op => op.ciphertext.length > 200_000);
  const blocked = new Set();
  if (!retained.length) return { pending, blocked, retained };
  const latest = new Map(retained.map(op => [op.noteId + '/' + op.field, null]));
  for (const op of ops) {
    const field = op.noteId + '/' + op.field;
    if (latest.has(field) && wins(op, latest.get(field))) latest.set(field, op);
  }
  for (const op of latest.values()) if (op.ciphertext.length > 200_000) blocked.add(op.noteId);
  return { pending:pending.filter(op => op.ciphertext.length <= 200_000 && !blocked.has(op.noteId)), blocked, retained };
}

export async function exchange(server, token, cursor, pending, salt) {
  const base = server.replace(/\/$/, '');
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  // The v1 service limits both operation count and request bytes. Ciphertext,
  // UUIDs and field names are ASCII. Leave room for the JSON envelope.
  for (let i = 0; i < pending.length;) {
    const ops = [];
    let size = 0;
    while (i < pending.length && ops.length < 100) {
      const bytes = JSON.stringify(pending[i]).length + 1;
      if (ops.length && size + bytes > 1_000_000) break;
      size += bytes;
      ops.push(pending[i++]);
    }
    const response = await fetch(vaultUrl(base + '/api/ops',salt), { method: 'POST', headers, body: JSON.stringify({ ops }) });
    checkGeneration(response);
    if (!response.ok) throw new Error('Upload failed: ' + response.status);
  }
  const received = [];
  let next = cursor, more;
  do {
    const response = await fetch(vaultUrl(base + '/api/ops?after=' + next,salt), { headers });
    checkGeneration(response);
    if (!response.ok) throw new Error('Download failed: ' + response.status);
    const page = await response.json();
    received.push(...page.ops);
    next = page.cursor; more = page.hasMore;
  } while (more);
  return { ops: received, cursor: next };
}
export async function uploadBlob(server, token, blob, salt) {
  const response = await fetch(vaultUrl(server.replace(/\/$/, '') + '/api/blobs/' + blob.id,salt), { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ ciphertext: blob.ciphertext }) });
  checkGeneration(response);
  if (!response.ok) throw new Error('Attachment upload failed: ' + response.status);
}
export async function downloadBlob(server, token, id, salt) {
  const response = await fetch(vaultUrl(server.replace(/\/$/, '') + '/api/blobs/' + id,salt), { headers: { Authorization: 'Bearer ' + token } });
  checkGeneration(response);
  if (!response.ok) throw new Error('Attachment download failed: ' + response.status);
  return (await response.json()).ciphertext;
}
