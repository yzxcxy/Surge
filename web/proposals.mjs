import { recordIdPattern } from './core.mjs';
import { validDay } from './planner.mjs';

export const MAX_PROPOSAL_BYTES = 64 * 1024;
const encoder = new TextEncoder();
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function onlyKeys(value, allowed, label) {
  if (!isRecord(value)) throw new Error(label + '应为 JSON 对象');
  if (Object.keys(value).some(key => !allowed.includes(key))) {
    throw new Error(label + '含有不支持的字段，只能使用 ' + allowed.join('、'));
  }
}

function plainText(value, label, limit, multiline = false) {
  if (typeof value !== 'string') throw new Error(label + '应为纯文本');
  if ([...value].length > limit) throw new Error(label + '最多 ' + limit + ' 个字符');
  const text = value.replace(/\r\n/g, '\n');
  if (!multiline && text.includes('\n')) throw new Error(label + '只能写一行');
  // Keep joiners for languages and emoji that use them. Reject invisible-only
  // labels, bidi overrides, lone surrogates and hidden controls before trimming.
  const visible = text.replace(/[\n\u200c\u200d]/g, '');
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(visible)) throw new Error(label + '含有控制字符');
  if (!/[^\s\u2800\p{M}\p{Default_Ignorable_Code_Point}]/u.test(visible)) throw new Error(label + '需要可见文字');
  const result = text.trim();
  if (/surge-(?:blob\s*:|internal-category-record-v1|vault-v1)/i.test(result)) {
    throw new Error(label + '不能包含 Surge 内部标记或附件引用');
  }
  if (/<(?:!|\/?[a-z])[^<>]*>|```|~~~|(?:java|vb)script\s*:|data:\s*(?:text\/html|image\/svg\+xml|application\/(?:javascript|xhtml\+xml))/i.test(result)) {
    throw new Error(label + '只支持纯文本，请移除 HTML、代码块或脚本链接');
  }
  return result;
}

function parseAction(action, index) {
  const label = '第 ' + (index + 1) + ' 项';
  if (action?.type === 'memo') {
    onlyKeys(action, ['type', 'body'], label);
    return { type: 'memo', body: plainText(action.body, label + '随笔', 4000, true) };
  }
  if (action?.type !== 'todo') throw new Error(label + '仅支持新增随笔（memo）或待办（todo）');
  onlyKeys(action, ['type', 'title', 'items', 'day', 'sourceId'], label);
  const todo = { type: 'todo', title: plainText(action.title, label + '标题', 160) };
  if (Object.hasOwn(action, 'items')) {
    if (!Array.isArray(action.items) || !action.items.length || action.items.length > 30) {
      throw new Error(label + '步骤应为 1 至 30 条文本，没有步骤时请省略 items');
    }
    todo.items = action.items.map((item, i) => plainText(item, label + '第 ' + (i + 1) + ' 步', 240));
  }
  if (Object.hasOwn(action, 'day')) {
    if (!validDay(action.day)) throw new Error(label + '需要有效的计划日期（YYYY-MM-DD）');
    todo.day = action.day;
  }
  if (Object.hasOwn(action, 'sourceId')) {
    if (typeof action.sourceId !== 'string' || !recordIdPattern.test(action.sourceId)) throw new Error(label + '来源编号应为 UUID');
    todo.sourceId = action.sourceId.toLowerCase();
  }
  return todo;
}

// No storage, network or execution here. Both the app and the optional local
// connector validate untrusted input. Only the app can check a source's state.
export function parseProposal(text) {
  if (typeof text !== 'string') throw new Error('请提供 JSON 文本');
  if (text.length > MAX_PROPOSAL_BYTES || encoder.encode(text).length > MAX_PROPOSAL_BYTES) {
    throw new Error('提案不能超过 64 KiB，请分批整理');
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(text)) throw new Error('提案含有控制字符');
  let source = text.trim();
  if (!source) throw new Error('请粘贴 JSON 提案或选择提案文件');
  if (source.startsWith('```')) {
    const fence = /^```json[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(source);
    if (!fence) throw new Error('请只粘贴完整的 JSON 代码块');
    source = fence[1];
  }
  let proposal;
  try { proposal = JSON.parse(source); }
  catch { throw new Error('无法解析 JSON，请检查引号、逗号和括号，并移除说明文字'); }
  onlyKeys(proposal, ['version', 'actions'], '提案');
  if (proposal.version !== 1) throw new Error('只支持版本号为 1 的提案');
  if (!Array.isArray(proposal.actions) || !proposal.actions.length || proposal.actions.length > 20) {
    throw new Error('每份提案应包含 1 至 20 项建议');
  }
  const actions = proposal.actions.map(parseAction);
  // JSON.parse keeps only the last value of a repeated key. In this flat schema
  // every colon outside a quoted string must correspond to one surviving key.
  const keys = actions.reduce((count, action) => count + Object.keys(action).length, 2);
  const separators = source.match(/"(?:[^"\\]|\\.)*"|:/g).filter(token => token === ':').length;
  if (separators !== keys) throw new Error('提案含有重复字段，请为每个字段只保留一个值');
  return { version: 1, actions };
}
