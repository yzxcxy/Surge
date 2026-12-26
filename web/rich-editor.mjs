const markerPattern = /^!?\[([^\]]*)\]\(surge-blob:([a-f0-9-]{36})\)$/;
const inlinePattern = /!?\[[^\]\n]*\]\(surge-blob:[a-f0-9-]{36}\)|\[[^\]\n]+\]\(https?:\/\/[^)\n]+\)|`[^`\n]+`|<\/?u>|~~|\*+/g;
const blockStart = line => /^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s|```|~~~|---\s*$)/.test(line) || /^\|/.test(line) || /^<(?:p|h[1-6]) align="(?:center|right)">/.test(line) || markerPattern.test(line.trim());

function appendTextWithBreaks(parent, text) {
  text.split('\n').forEach((part, index) => {
    if (index) parent.append(document.createElement('br'));
    if (part) parent.append(document.createTextNode(part));
  });
}

export function attachmentNode(marker) {
  const match = markerPattern.exec(marker.trim());
  const figure = document.createElement('figure');
  figure.className = 'rich-attachment';
  figure.contentEditable = 'false';
  figure.dataset.marker = marker.trim();
  figure.dataset.blobId = match?.[2] || '';
  const label = document.createElement('span');
  label.textContent = marker.startsWith('!') ? '' : (match?.[1] || '附件');
  if (marker.startsWith('!')) label.hidden = true;
  figure.append(label);
  return figure;
}

// Parse a small, explicit set of inline markers. The DOM is built from
// text nodes and approved elements only. Keep incomplete pairs literal.
function appendInline(parent, source) {
  const stack = [];
  const target = () => stack.at(-1)?.node || parent;
  function open(mark, tag) {
    if (stack.length >= 12) { target().append(mark); return; }
    stack.push({ mark, node:document.createElement(tag) });
  }
  function close(mark) {
    if (stack.at(-1)?.mark !== mark) return false;
    const { node } = stack.pop();
    target().append(node);
    return true;
  }
  let start = 0;
  for (const match of source.matchAll(inlinePattern)) {
    appendTextWithBreaks(target(), source.slice(start, match.index));
    const token = match[0];
    start = match.index + token.length;
    if (markerPattern.test(token)) {
      target().append(attachmentNode(token));
    } else if (token[0] === '*') {
      let size = token.length;
      const canClose = match.index && !/\s/.test(source[match.index - 1]);
      const canOpen = start < source.length && !/\s/.test(source[start]);
      // A double marker inside *italic* can start a nested bold span.
      while (size && canClose) {
        const top = stack.at(-1)?.mark;
        if (top === '**' && size >= 2) { close(top); size -= 2; }
        else if (top === '*' && (size !== 2 || !canOpen)) { close(top); size--; }
        else break;
      }
      if (!size) continue;
      if (!canOpen || size > 3) { target().append('*'.repeat(size)); continue; }
      if (size === 3) {
        const next = source.indexOf('*', start);
        if (next >= 0 && source[next + 1] === '*') { open('*', 'em'); size--; }
      }
      if (size >= 2) open('**', 'strong');
      if (size % 2) open('*', 'em');
    } else if (token === '~~') {
      if (!close(token)) open(token, 's');
    } else if (token === '<u>') {
      open(token, 'u');
    } else if (token === '</u>') {
      if (!close('<u>')) target().append(token);
    } else if (token.startsWith('`')) {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      target().append(code);
    } else {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/.exec(token);
      if (!link) { target().append(token); continue; }
      const anchor = document.createElement('a');
      appendInline(anchor, link[1]);
      anchor.href = link[2];
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      target().append(anchor);
    }
  }
  appendTextWithBreaks(target(), source.slice(start));
  while (stack.length) {
    const { mark, node } = stack.pop();
    target().append(mark);
    while (node.firstChild) target().append(node.firstChild);
  }
}

export function renderInlineMarkdown(source, root) {
  root.replaceChildren();
  appendInline(root, source);
}

export function tableNode(rows = [['项目', '内容'], ['', '']]) {
  const table = document.createElement('table');
  table.className = 'rich-table';
  const columnCount = Math.max(1, rows[0]?.length || 0);
  const thead = document.createElement('thead');
  const header = document.createElement('tr');
  for (const value of rows[0] || []) {
    const cell = document.createElement('th');
    appendInline(cell, softLines(value));
    header.append(cell);
  }
  thead.append(header);
  table.append(thead);
  const tbody = document.createElement('tbody');
  for (const row of rows.slice(1)) {
    const tr = document.createElement('tr');
    for (let column = 0; column < columnCount; column++) {
      const cell = document.createElement('td');
      appendInline(cell, softLines(row[column] || ''));
      tr.append(cell);
    }
    tbody.append(tr);
  }
  table.append(tbody);
  return table;
}

function tableCells(line) {
  const source = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return source.split(/(?<!\\)\|/).map(cell => cell.trim().replace(/(?:<br>)+$/g, '').replace(/\\\|/g, '|'));
}

// Only compact recognized Markdown tables in card previews. Leave pipes in
// ordinary sentences untouched, including escaped pipes within cells.
export function compactTablePreview(text) {
  if (!text.includes('|') || !text.includes('---')) return text;
  const lines = text.split('\n');
  const out = [];
  for (let i = 0; i < lines.length;) {
    if (!lines[i].startsWith('|') || !/^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?$/.test(lines[i + 1] || '')) {
      out.push(lines[i++]);
      continue;
    }
    const header = tableCells(lines[i]);
    out.push(header.filter(Boolean).join(' · '));
    i += 2;
    while (i < lines.length && lines[i].startsWith('|')) {
      const row = readTableRow(lines, i, header.length);
      out.push(row.cells.filter(Boolean).join(' · ').replace(/<br>/gi, ' '));
      i = row.next;
    }
  }
  return out.join('\n').trim();
}

function readTableRow(lines, start, columns) {
  let source = lines[start];
  let next = start + 1;
  // Older notes could contain literal newlines inside a cell. Rejoin that row
  // before parsing its columns so the following empty cell is not lost.
  while (tableCells(source).length < columns && !/(?<!\\)\|\s*$/.test(source) && next < lines.length) {
    if (!lines.slice(next, next + 4).some(line => /(?<!\\)\|\s*$/.test(line))) break;
    source += '<br>' + lines[next].trim();
    next++;
  }
  return { cells: tableCells(source), next };
}

function matchListLine(line) {
  const match = /^([ \t]*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
  if (!match) return null;
  const ordered = /^\d/.test(match[2]);
  return {
    indent: match[1].replace(/\t/g, '    ').length,
    ordered,
    number: ordered ? parseInt(match[2], 10) : undefined,
    text: match[3]
  };
}

function makeList(ordered, number = 1) {
  const list = document.createElement(ordered ? 'ol' : 'ul');
  if (ordered) list.start = number || 1;
  return list;
}

function createListItem(value) {
  const li = document.createElement('li');
  const task = /^\[([ xX])\] (.*)$/.exec(value);
  if (task) {
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = task[1].toLowerCase() === 'x';
    checkbox.contentEditable = 'false';
    li.append(checkbox, document.createTextNode(' '));
    appendInline(li, task[2]);
  } else {
    appendInline(li, value);
    if (!li.firstChild) li.append(document.createElement('br'));
  }
  return li;
}

const softLines = text => text.replace(/<br\s*\/?>/gi, '\n');

function alignedBlock(line) {
  const match = /^<(p|h[1-6]) align="(center|right)">([\s\S]*)<\/\1>$/.exec(line);
  if (!match) return null;
  const node = document.createElement(match[1]);
  node.dataset.align = match[2];
  appendInline(node, softLines(match[3]));
  return node;
}

function emptyParagraph() {
  const p = document.createElement('p');
  p.append(document.createElement('br'));
  return p;
}

export function renderMarkdown(source, root) {
  root.replaceChildren();
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) {
      const start = i;
      while (i < lines.length && !lines[i].trim()) i++;
      // A paragraph separator already accounts for one empty Markdown line.
      if (i < lines.length) {
        for (let n = 0; n < Math.floor((i - start) / 2); n++) root.append(emptyParagraph());
      }
      continue;
    }
    if (markerPattern.test(line.trim())) { root.append(attachmentNode(line)); i++; continue; }
    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) { root.append(document.createElement('hr')); i++; continue; }
    const alignStart = /^<(p|h[1-6]) align="(?:center|right)">/.exec(line);
    if (alignStart) {
      // Earlier saves used literal newlines inside aligned paragraphs.
      let end = i;
      while (!lines[end].endsWith('</' + alignStart[1] + '>') && lines[end + 1]?.trim() && !blockStart(lines[end + 1])) end++;
      const aligned = alignedBlock(lines.slice(i,end + 1).join('\n'));
      if (aligned) {
        root.append(aligned);
        i = end + 1;
        continue;
      }
    }
    const fence = /^(\s*)(```|~~~)(.*)$/.exec(line);
    if (fence) {
      const sourceLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[2])) sourceLines.push(lines[i++]);
      if (i < lines.length) i++;
      const pre = document.createElement('pre');
      pre.dataset.fence = fence[2];
      pre.dataset.info = fence[3];
      const code = document.createElement('code');
      code.textContent = sourceLines.join('\n');
      pre.append(code);
      root.append(pre);
      continue;
    }
    if (/^\|/.test(line) && i + 1 < lines.length && /^\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const rows = [tableCells(line)];
      i += 2;
      while (i < lines.length && /^\|/.test(lines[i])) {
        const row = readTableRow(lines, i, rows[0].length);
        rows.push(row.cells);
        i = row.next;
      }
      root.append(tableNode(rows));
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const node = document.createElement('h' + heading[1].length);
      appendInline(node, softLines(heading[2]));
      root.append(node);
      i++;
      continue;
    }
    const firstItem = matchListLine(line);
    if (firstItem) {
      const baseIndent = firstItem.indent;
      const rootList = makeList(firstItem.ordered, firstItem.number);
      const stack = [{ list: rootList, indent: baseIndent, parentItem: null, lastItem: null }];
      while (i < lines.length) {
        const current = lines[i];
        // Older saves could contain an indented empty line from a caret placeholder.
        // Keep the following item in the same list when that is the only separator.
        if (/^ {2,}$/.test(current) && matchListLine(lines[i + 1] || '')) { i++; continue; }
        if (/^ {2,}$/.test(current) && /^ {2,}/.test(lines[i+1] || '') && stack.at(-1).lastItem) {
          stack.at(-1).lastItem.append(document.createElement('br'));
          i++;
          continue;
        }
        if (!current.trim()) break;
        const marker = matchListLine(current);
        if (!marker) {
          const owner = stack[stack.length - 1].lastItem;
          if (!owner || !/^ {2,}\S/.test(current) || /^\s*(?:---|\*\*\*|___)\s*$/.test(current)) break;
          owner.append(document.createElement('br'));
          appendInline(owner, current.trimStart());
          i++;
          continue;
        }
        if (marker.indent < baseIndent) break;
        while (stack.length > 1 && marker.indent < stack[stack.length - 1].indent) stack.pop();
        let frame = stack[stack.length - 1];
        if (marker.indent > frame.indent) {
          const parentItem = frame.lastItem;
          if (!parentItem) break;
          const nested = makeList(marker.ordered, marker.number);
          parentItem.append(nested);
          const inlineNodes = [...parentItem.childNodes].filter(child => child !== nested);
          if (inlineNodes.length === 1 && inlineNodes[0].nodeName === 'BR') inlineNodes[0].remove();
          frame = { list: nested, indent: marker.indent, parentItem, lastItem: null };
          stack.push(frame);
        } else if (marker.ordered !== (frame.list.tagName === 'OL')) {
          // A different list type at the same level starts an adjacent list.
          if (!frame.parentItem) break;
          const fresh = makeList(marker.ordered, marker.number);
          frame.parentItem.append(fresh);
          frame.list = fresh;
          frame.lastItem = null;
        }
        const item = createListItem(marker.text);
        frame.list.append(item);
        frame.lastItem = item;
        i++;
      }
      root.append(rootList);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quote = document.createElement('blockquote');
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        const value = lines[i++].replace(/^>\s?/, '');
        if (value.startsWith('  ') && quote.lastElementChild) {
          quote.lastElementChild.append(document.createElement('br'));
          appendInline(quote.lastElementChild, value.slice(2));
          continue;
        }
        const aligned = alignedBlock(value);
        const paragraph = aligned?.tagName === 'P' ? aligned : document.createElement('p');
        if (paragraph !== aligned) appendInline(paragraph, value);
        quote.append(paragraph);
      }
      root.append(quote);
      continue;
    }
    const paragraph = document.createElement('p');
    const text = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !blockStart(lines[i])) text.push(lines[i++]);
    appendInline(paragraph, text.join('\n'));
    root.append(paragraph);
  }
  if (!root.childNodes.length || root.lastElementChild?.matches('.rich-attachment')) {
    root.append(emptyParagraph());
  }
}

function inlineMarkdown(node, inCode = false) {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent || '';
    return inCode === true ? text.split('\n').map(line => line ? '`' + line + '`' : '').join('\n') : text;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') return '\n';
  if (node.dataset?.marker) return node.dataset.marker;
  if (tag === 'input' && node.type === 'checkbox') return '';
  let value = [...node.childNodes].map(child => inlineMarkdown(child, inCode === true || tag === 'code')).join('');
  // Editing a formatted line can leave an empty wrapper at the caret.
  if (!value && tag !== 'a') return '';
  // Keep spaces outside the delimiter, including the NBSP after a task box.
  const wrap = (open, close = open) => value.split('\n').map(line => {
    const core = line.trim();
    if (!core) return line;
    const offset = line.indexOf(core);
    return line.slice(0,offset) + open + core + close + line.slice(offset + core.length);
  }).join('\n');
  // Chromium may express combinations as e.g. <strong style="font-style:italic">.
  const {fontWeight, fontStyle, textDecorationLine} = node.style;
  if (tag === 'b' || tag === 'strong' || fontWeight === 'bold' || Number(fontWeight) >= 600) value = wrap('**');
  if (tag === 'i' || tag === 'em' || fontStyle === 'italic') value = wrap('*');
  if (tag === 'u' || textDecorationLine.includes('underline')) value = wrap('<u>', '</u>');
  if (['s','strike','del'].includes(tag) || textDecorationLine.includes('line-through')) value = wrap('~~');
  if (tag === 'a' && /^https?:\/\//.test(node.href)) return `[${value}](${node.href})`;
  return value;
}

function serializeList(node, indent = '') {
  const ordered = node.tagName === 'OL';
  const start = ordered ? (Number(node.getAttribute('start')) || 1) : 1;
  const lines = [];
  let index = 0;
  for (const li of [...node.children].filter(child => child.tagName === 'LI')) {
    const checkbox = li.querySelector(':scope > input[type="checkbox"]');
    const nested = [...li.children].filter(child => child.tagName === 'UL' || child.tagName === 'OL');
    const children = [...li.childNodes].filter(child => child !== checkbox && !nested.includes(child));
    // A trailing BR is the browser's caret placeholder, not an extra line of text.
    // Two trailing BRs, however, represent an intentional final line break.
    if (children.at(-1)?.nodeName === 'BR' && children.at(-2)?.nodeName !== 'BR') children.pop();
    const raw = children.map(child => inlineMarkdown(child)).join('');
    const text = checkbox ? raw.replace(/^[\u00a0 ]/, '') : raw;
    const prefix = (ordered ? `${start + index}. ` : '- ') + (checkbox ? `[${checkbox.checked ? 'x' : ' '}] ` : '');
    index++;
    const textLines = text.split('\n');
    lines.push(indent + prefix + textLines[0]);
    for (let lineIndex = 1; lineIndex < textLines.length; lineIndex++) lines.push(indent + '    ' + textLines[lineIndex]);
    for (const child of nested) lines.push(serializeList(child, indent + '    '));
  }
  return lines.join('\n');
}

function codeText(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.data;
  if (node.nodeName === 'BR') return '\n';
  return [...node.childNodes].map((child,index) =>
    (index && child.matches?.('div,p') ? '\n' : '') + codeText(child)).join('');
}

// Pasted HTML can contain a mix of text, P and DIV siblings. Collect every
// run in order instead of silently dropping everything except P elements.
function childBlocks(node) {
  const blocks = [];
  let inline = '';
  for (const child of node.childNodes) {
    if (child.matches?.('p,div,h1,h2,h3,h4,h5,h6,blockquote,ol,ul,pre,table,figure')) {
      if (inline) blocks.push(inline);
      inline = '';
      blocks.push(serializeBlock(child));
    } else inline += inlineMarkdown(child);
  }
  if (inline) blocks.push(inline);
  return blocks;
}

function serializeBlock(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName.toLowerCase();
  if (node.dataset?.marker) return node.dataset.marker;
  if (tag === 'hr') return '---';
  if (tag === 'pre') return `${node.dataset.fence || '```'}${node.dataset.info || ''}\n${codeText(node)}\n${node.dataset.fence || '```'}`;
  if (tag === 'ul' || tag === 'ol') return serializeList(node);
  if (tag === 'table') {
    const rows = [...node.rows].map(row => [...row.cells].map(cell => inlineMarkdown(cell).replace(/\|/g, '\\|').replace(/\n+/g, '<br>')));
    if (!rows.length) return '';
    const rowText = row => '| ' + row.join(' | ') + ' |';
    return [rowText(rows[0]), rowText(rows[0].map(() => '---')), ...rows.slice(1).map(rowText)].join('\n');
  }
  if (node.dataset?.align && /^(?:p|div|h[1-6])$/.test(tag)) {
    const name = tag === 'div' ? 'p' : tag;
    return '<' + name + ' align="' + node.dataset.align + '">' + inlineMarkdown(node).replace(/\n/g, '<br>') + '</' + name + '>';
  }
  if (/^h[1-6]$/.test(tag)) return '#'.repeat(Number(tag[1])) + ' ' + inlineMarkdown(node).replace(/\n/g, '<br>');
  if (tag === 'blockquote') return childBlocks(node).flatMap(block =>
    block.split('\n').map((line, index) => '> ' + (index ? '  ' : '') + line)).join('\n');
  if (tag === 'div' && node.querySelector('p,div,ol,ul,blockquote,table,pre')) return childBlocks(node).join('\n\n');
  const text = inlineMarkdown(node);
  return /^\n*$/.test(text) ? '' : text;
}

export function serializeMarkdown(root) {
  const blocks = [...root.childNodes].map(serializeBlock);
  // Ignore trailing caret placeholders. Preserve interior empty paragraphs
  // and the exact line breaks inside code fences.
  while (blocks.at(-1) === '') blocks.pop();
  return blocks.join('\n\n');
}

// Insert a group as one edit. Keep the right-hand text, including inline
// formatting, available to type into. Never consume the following paragraph.
export function insertMediaBlocks(root, range, nodes) {
  range.collapse(false);
  let block = range.startContainer;
  while (block !== root && block.parentNode !== root) block = block.parentNode;
  const editableLine = block !== root && block.matches?.('p,div,h1,h2,h3,h4,h5,h6');
  if (editableLine) {
    const split = document.createRange();
    split.selectNodeContents(block);
    split.setStart(range.startContainer, range.startOffset);
    const tail = split.extractContents();
    const hasContent = node => node.textContent.length || node.querySelector('figure, input, img, table, br + br, [data-editor-bookmark]');
    const after = hasContent(tail) ? block.cloneNode(false) : emptyParagraph();
    if (hasContent(tail)) after.append(tail);
    if (hasContent(block)) block.after(...nodes, after);
    else block.replaceWith(...nodes, after);
    return after;
  }
  if (block === root || block.nodeType === Node.TEXT_NODE) {
    // Select-all + typing may leave an unwrapped text node in contenteditable.
    const fragment = document.createDocumentFragment();
    const after = emptyParagraph();
    fragment.append(...nodes, after);
    range.insertNode(fragment);
    if (after.nextSibling?.nodeType === Node.TEXT_NODE && after.nextSibling.length) {
      after.replaceChildren(after.nextSibling);
    }
    return after;
  }
  // Tables, embedded media, code fences and quotes are indivisible blocks.
  const after = emptyParagraph();
  block.after(...nodes, after);
  return after;
}

// extractContents() moves the right half of a paragraph to a new parent,
// collapsing live Ranges in that half. Mark their endpoints only for the
// duration of the synchronous edit, never in saved Markdown or undo history.
export function bookmarkRange(range) {
  function mark(end) {
    const boundary = range.cloneRange();
    boundary.collapse(!end);
    const marker = document.createElement('span');
    marker.dataset.editorBookmark = '';
    boundary.insertNode(marker);
    return marker;
  }
  const end = range.collapsed ? null : mark(true);
  const start = mark(false);
  return () => {
    const result = document.createRange();
    if (start.isConnected && (!end || end.isConnected)) {
      result.setStartBefore(start);
      result.setEndBefore(end || start);
    }
    const parents = new Set([start.parentElement, end?.parentElement]);
    start.remove();
    end?.remove();
    for (const parent of parents) parent?.normalize();
    return result;
  };
}
