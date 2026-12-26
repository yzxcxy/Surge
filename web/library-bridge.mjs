// A separate, opt-in document. The normal notebook never imports this file.
import { readExistingLibrary } from './db.mjs';
import { materialize } from './core.mjs';
import { readTools, runReadTool, validateReadTool } from './library-tools.mjs';

const status = document.getElementById('status');
const scope = document.getElementById('scope');
const local = () => window === window.top && window.isSecureContext &&
  ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) &&
  location.pathname === '/codex.html' && !window.Capacitor?.isNativePlatform?.();

function result(text, isError = false) {
  return {content:[{type:'text',text}], isError};
}

async function query(name, input, signal) {
  if (!local() || signal?.aborted) return result('当前会话不可用。', true);
  try { validateReadTool(name,input); }
  catch { return result('查询参数无效。', true); }
  try {
    const {deviceKey,ops} = await readExistingLibrary();
    const {notes} = await materialize(ops, deviceKey);
    if (!local() || signal?.aborted) return result('查询已取消。', true);
    const recordUrl = id => location.origin + '/#record/' + id;
    return result(JSON.stringify(runReadTool(name,input,notes,Date.now(),recordUrl)));
  } catch {
    return result('无法读取本机库。请确认在同一浏览器、同一主机和端口打开过 Surge，并已完成旧版迁移。请勿清除站点数据。', true);
  }
}

async function register() {
  if (!local()) {
    status.textContent = '本页仅支持本机浏览器';
    scope.textContent = '请使用与 Surge 本机库相同的地址和端口，单独打开此页。';
    return;
  }
  const context = document.modelContext ?? navigator.modelContext;
  if (!context?.registerTool) {
    status.textContent = '当前浏览器不支持 WebMCP';
    scope.textContent = '可在支持网页工具的 Codex 内置浏览器中打开此页。尚未读取任何笔记。';
    return;
  }
  for (const {name, description, inputSchema} of readTools) {
    await context.registerTool({
      name, description:description + ' Use the returned local url to cite a record.', inputSchema,
      annotations: {readOnlyHint:true, untrustedContentHint:true},
      execute: (args, client) => query(name, args, client?.signal)
    });
  }
  status.textContent = '本机只读工具已就绪';
}

register().catch(() => { status.textContent = '工具注册未完成，请关闭此页后重试。'; });
