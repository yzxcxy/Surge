import { deriveKey, fields, materialize } from '../web/core.mjs';
import { readTools, runReadTool, validateReadTool } from '../web/library-tools.mjs';

export { readTools };

// Bound each complete read, including decompressed response bodies. Never
// reuse a partial download or a plaintext snapshot from an earlier tool call.
const maxPages = 500, maxBytes = 64 * 1024 * 1024, maxTime = 30_000;
const local = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:\/|$)/i;
const invalidData = '同步数据不完整或格式不兼容，未返回结果。';
const changed = '同步库已变更。请检查同步配置并重新启动连接器。';
const tooLarge = '同步数据超过单次读取上限，未返回部分结果。';
class ReadError extends Error {}

function endpoint(server, token, passphrase) {
  const invalid = new ReadError('请在连接器进程中配置有效的同步地址、访问令牌和同步口令。');
  if (!server || /[\s\\?#]/.test(server) || !/^https?:\/\/[^/@]+(?:\/|$)/i.test(server) ||
      !token || !/^[!-~]+$/.test(token) || !passphrase) throw invalid;
  let url;
  try { url = new URL(server); } catch { throw invalid; }
  if (url.username || url.password || (url.protocol !== 'https:' && !local.test(server))) throw invalid;
  // Do not let a DNS or hosts-file override turn localhost into a remote HTTP target.
  if (url.protocol === 'http:' && url.hostname === 'localhost') url.hostname = '127.0.0.1';
  return url.href.replace(/\/+$/, '');
}

function validOp(op) {
  const identifier = value => typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
  return op && identifier(op.id) && identifier(op.actor) && identifier(op.noteId) &&
    fields.includes(op.field) && Number.isSafeInteger(op.clock) && op.clock > 0 && op.clock < 1e15 &&
    typeof op.ciphertext === 'string' && /^[A-Za-z0-9_-]{16,200000}$/.test(op.ciphertext);
}

async function snapshot(base, token, passphrase, generation) {
  const signal = AbortSignal.timeout(maxTime);
  let remaining = maxBytes;
  async function get(path, authorized = false) {
    signal.throwIfAborted();
    const headers = authorized ? { Authorization: 'Bearer ' + token } : {};
    const response = await fetch(base + path, { method: 'GET', headers, redirect: 'error', cache: 'no-store', signal });
    if (response.status !== 200 || response.redirected) {
      await response.body?.cancel();
      if (response.status === 409) throw new ReadError(changed);
      if ([401, 403].includes(response.status)) throw new ReadError('同步服务拒绝访问，请检查读取权限。');
      throw new ReadError('同步服务未返回有效响应。');
    }
    let size = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      signal.throwIfAborted();
      size += chunk.length;
      if (size > remaining || (!authorized && size > 65_536)) throw new ReadError(tooLarge);
      chunks.push(chunk);
    }
    signal.throwIfAborted();
    remaining -= size;
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
  }
  async function currentSalt() {
    const info = await get('/api/info');
    if (info?.protocol !== 1 || typeof info.salt !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(info.salt)) {
      throw new ReadError(invalidData);
    }
    return info.salt;
  }
  const salt = await currentSalt();
  if (generation && generation !== salt) throw new ReadError(changed);
  const ops = [], seen = new Set();
  for (let page = 0; ; page++) {
    if (page >= maxPages) throw new ReadError(tooLarge);
    const data = await get('/api/ops?after=' + ops.length + '&salt=' + salt, true);
    if (!Array.isArray(data?.ops) || data.ops.length > 200 || typeof data.hasMore !== 'boolean' ||
        (!data.ops.length && (data.hasMore || ops.length > 0)) || data.cursor !== ops.length + data.ops.length) {
      throw new ReadError(invalidData);
    }
    for (const op of data.ops) {
      if (!validOp(op) || seen.has(op.id)) throw new ReadError(invalidData);
      seen.add(op.id);
      ops.push(op);
    }
    if (!data.hasMore) break;
  }
  const { notes } = await materialize(ops, await deriveKey(passphrase, salt));
  if (await currentSalt() !== salt) throw new ReadError(changed);
  return { notes, salt };
}

export function createReader({ SURGE_MCP_SERVER: server, SURGE_MCP_TOKEN: token, SURGE_MCP_PASSPHRASE: passphrase }) {
  let generation;
  return async (name, args) => {
    const fail = text => ({ isError: true, content: [{ type: 'text', text }] });
    try { validateReadTool(name, args); }
    catch { return fail('读取参数无效，请核对工具说明。'); }
    try {
      const base = endpoint(server, token, passphrase);
      const { notes, salt } = await snapshot(base, token, passphrase, generation);
      generation = salt;
      const result = runReadTool(name, args, notes);
      return { isError: false, content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
    } catch (error) {
      // Errors from fetch, decryption and untrusted records can contain private
      // material. Only messages defined here are suitable for an MCP response.
      return fail(error instanceof ReadError ? error.message : '无法读取同步记录，请检查连接、同步口令及数据状态。');
    }
  };
}
