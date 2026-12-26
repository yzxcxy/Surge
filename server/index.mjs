import { activeVault, rotation } from './rekey.mjs';
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { link, mkdir, readFile, open, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../web/', import.meta.url)));
const dataDir = process.env.SURGE_DATA_DIR || resolve('data');

const token = process.env.SURGE_TOKEN;
if (!token || token.length < 24) throw new Error('SURGE_TOKEN must have at least 24 characters');
const readToken = process.env.SURGE_READ_TOKEN;
if (readToken && (readToken.length < 24 || readToken === token)) {
  throw new Error('SURGE_READ_TOKEN must be distinct from SURGE_TOKEN and have at least 24 characters');
}
await mkdir(dataDir, { recursive: true });
const active=await activeVault(dataDir);
let previousSalts=active.previousSalts;
const rotate=rotation(dataDir);
let blobDir=join(active.dir,'blobs');
await mkdir(blobDir, { recursive: true });
const saltFile = join(active.dir, 'salt');
let salt;
try { salt = (await readFile(saltFile, 'utf8')).trim(); }
catch (e) { if (e.code!=='ENOENT' || previousSalts.length) throw e; salt = randomBytes(16).toString('base64url'); await writeFile(saltFile, salt, { mode: 0o600, flag: 'wx' }); }

const logFile = join(active.dir, 'ops.jsonl');
let ops = [];
const ids = new Set();
let log;
try { log = await readFile(logFile); } catch(e) { if(e.code!=='ENOENT' || previousSalts.length) throw e; log = Buffer.alloc(0); }
let appendNewline = false;
for (let start = 0, line = 1; start < log.length; line++) {
  const end = log.indexOf(10, start);
  let op;
  try {
    op = JSON.parse(log.subarray(start, end < 0 ? log.length : end).toString());
  } catch {
    if (end >= 0) throw new Error(`Invalid JSON in ops.jsonl line ${line}. Log left unchanged. Back up the data directory and inspect the log before restarting.`);
    // Only a torn, unterminated final write can be recovered automatically.
    // Preserve the original file *before* atomically publishing its complete
    // prefix. If the filesystem cannot preserve it, fail without truncation.
    const backup = logFile + '.recovery-' + randomBytes(12).toString('hex') + '.bak';
    const temp = backup + '.tmp';
    await link(logFile, backup);
    const directory = await open(active.dir, 'r');
    try {
      await directory.sync();
      await writeFile(temp, log.subarray(0, start), { flag:'wx', mode:0o600, flush:true });
      await rename(temp, logFile);
      await directory.sync();
    } finally { await directory.close(); }
    console.warn(`Incomplete final write in ops.jsonl line ${line}. Original log preserved at ${backup}.`);
    break;
  }
  if (!validOp(op)) throw new Error(`Invalid or unsupported operation in ops.jsonl line ${line}. Log left unchanged. Check the server version and back up the data directory before recovery.`);
  if (!ids.has(op.id)) { ops.push(op); ids.add(op.id); }
  if (end < 0) { appendNewline = true; break; }
  start = end + 1;
}
let handle = await open(logFile, 'a+');
// A valid final operation without LF is still part of the history. Separate
// it from subsequent appends so the next restart can read both operations.
if (appendNewline) { await handle.writeFile('\n'); await handle.sync(); }
let writeQueue = Promise.resolve();
function queued(expected, fn) {
  return writeQueue=writeQueue.catch(()=>{}).then(async()=>{
    if(expected!==salt) throw new Error('vault changed');
    return fn();
  });
}

function validId(value) {
  return typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
}
function validOp(op) {
  return op && typeof op === 'object' &&
    validId(op.id) && validId(op.noteId) && validId(op.actor) &&
    ['title','body','folder','pinned','archived','deleted','purged','kind','reminderAt','reminderRule','reminderLunar','background','updatedAt'].includes(op.field) &&
    Number.isSafeInteger(op.clock) && op.clock > 0 && op.clock < 1e15 &&
    typeof op.ciphertext === 'string' && /^[A-Za-z0-9_-]{16,200000}$/.test(op.ciphertext);
}
function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Access-Control-Allow-Origin':'*', 'Access-Control-Allow-Headers':'Authorization, Content-Type', 'Access-Control-Allow-Methods':'GET, POST, OPTIONS' });
  res.end(JSON.stringify(value));
}
function authorized(req, expected = token) {
  const given = req.headers.authorization?.replace(/^Bearer /, '') || '';
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
async function body(req, limit = 1048576) {
  let total = 0; const chunks = [];
  for await (const chunk of req) { total += chunk.length; if (total > limit) throw new Error('body too large'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
const mime = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.mjs':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.webmanifest':'application/manifest+json' };
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/') && req.method === 'OPTIONS') { res.writeHead(204, { 'Access-Control-Allow-Origin':'*', 'Access-Control-Allow-Headers':'Authorization, Content-Type', 'Access-Control-Allow-Methods':'GET, POST, OPTIONS' }); return res.end(); }
    if (url.pathname === '/api/health') return json(res, 200, { ok: true });
    if (url.pathname === '/api/info') return json(res, 200, { protocol: 1, salt, rekey:1, previousSalts });
    if (url.pathname.startsWith('/api/')) {
      // A separate reader may fetch only encrypted operation pages. No blob
      // downloads, changes, or passphrase rotation with this credential.
      const readOps = readToken && req.method === 'GET' && url.pathname === '/api/ops' && authorized(req, readToken);
      if (!readOps && !authorized(req)) return json(res, 401, { error: 'unauthorized' });
      const expected=url.searchParams.get('salt');
      if((expected!==null || previousSalts.length) && expected!==salt) return json(res,409,{error:'sync passphrase changed'});
      const action=url.pathname.match(/^\/api\/rekey\/(start|ops|blob|commit)$/)?.[1];
      if(action && req.method==='POST') {
        if(!expected) return json(res,409,{error:'missing vault version'});
        const data=await body(req,action==='blob'?12*1024*1024:1048576);
        const result=await queued(expected,async()=>{
          const next=await rotate(action,data,{ops,salt,blobDir,previousSalts});
          if(action!=='commit') return next;
          const old=handle;
          ({ops,salt,handle,blobDir,previousSalts}=next);
          await old.close().catch(()=>{});
          return {salt,cursor:ops.length};
        });
        return json(res,200,result);
      }
      const requestSalt=salt;
      const blobMatch = /^\/api\/blobs\/([a-f0-9-]{36})$/.exec(url.pathname);
      if (blobMatch && req.method === 'GET') {
        try { return json(res, 200, { ciphertext: await readFile(join(blobDir, blobMatch[1]), 'utf8') }); }
        catch (error) { if (error.code === 'ENOENT') return json(res, 404, { error: 'not found' }); throw error; }
      }
      if (blobMatch && req.method === 'POST') {
        const parsed = await body(req, 12 * 1024 * 1024);
        if (typeof parsed.ciphertext !== 'string' || !/^[A-Za-z0-9_-]{16,12000000}$/.test(parsed.ciphertext)) return json(res, 400, { error: 'invalid blob' });
        await queued(requestSalt,async()=>{
          try { await writeFile(join(blobDir, blobMatch[1]), parsed.ciphertext, { flag:'wx', mode:0o600 }); }
          catch(error) { if(error.code!=='EEXIST') throw error; }
        });
        return json(res, 200, { ok: true });
      }
      if (url.pathname === '/api/ops' && req.method === 'GET') {
        const after = Number(url.searchParams.get('after') || 0);
        if (!Number.isSafeInteger(after) || after < 0) return json(res, 400, { error: 'invalid cursor' });
        const page = ops.slice(after, after + 200);
        return json(res, 200, { ops: page, cursor: after + page.length, hasMore: after + page.length < ops.length });
      }
      if (url.pathname === '/api/ops' && req.method === 'POST') {
        const parsed = await body(req);
        if (!Array.isArray(parsed.ops) || parsed.ops.length > 100 || !parsed.ops.every(validOp)) return json(res, 400, { error: 'invalid operations' });
        const result = await queued(requestSalt,async () => {
          // Duplicate IDs inside one request must not advance the cursor twice.
          // Startup replays each ID once, so the cursor must agree before restart.
          const fresh = [], batch = new Set();
          for (const { id, noteId, field, clock, actor, ciphertext } of parsed.ops) {
            if (ids.has(id) || batch.has(id)) continue;
            batch.add(id);
            fresh.push({ id, noteId, field, clock, actor, ciphertext });
          }
          if (fresh.length) {
            await handle.writeFile(fresh.map(op => JSON.stringify(op) + '\n').join(''));
            await handle.sync();
            for (const op of fresh) { ids.add(op.id); ops.push(op); }
          }
          return { accepted: fresh.length };
        });
        return json(res, 200, result);
      }
      return json(res, 404, { error: 'not found' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'method not allowed' });
    let path = decodeURIComponent(url.pathname);
    if (path === '/') path = '/index.html';
    const file = resolve(root, '.' + path);
    if (!file.startsWith(root + '/')) return json(res, 403, { error: 'forbidden' });
    const content = await readFile(file);
    const ext = file.slice(file.lastIndexOf('.'));
    res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : content);
  } catch (e) { json(res, e.message === 'body too large' ? 413 : 400, { error: e.message }); }
});
if (process.env.NODE_ENV !== 'test') server.listen(Number(process.env.PORT || 8787), '0.0.0.0', () => console.log('Surge on port ' + (process.env.PORT || 8787)));
export { server };
