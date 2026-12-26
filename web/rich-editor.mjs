const markerPattern = /^!?\[([^\]]*)\]\(surge-blob:([a-f0-9-]{36})\)$/;
const inlinePattern = /(!?\[[^\]]*\]\(surge-blob:[a-f0-9-]{36}\)|\*\*[^*\n]+\*\*|\*[^*\n]+\*|~~[^~\n]+~~|<u>[^<>\n]+<\/u>|`[^`\n]+`|\[[^\]]+\]\(https?:\/\/[^)]+\))/g;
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

function appendInline(parent, source) {
  let start = 0;
  for (const match of source.matchAll(inlinePattern)) {
    appendTextWithBreaks(parent, source.slice(start, match.index));
    const token = match[0];
    if (markerPattern.test(token)) {
      parent.append(attachmentNode(token));
    } else if (token.startsWith('**')) {
      const strong = document.createElement('strong');
      strong.textContent = token.slice(2, -2);
      parent.append(strong);
    } else if (token.startsWith('*')) {
      const emphasis = document.createElement('em');
      emphasis.textContent = token.slice(1, -1);
      parent.append(emphasis);
    } else if (token.startsWith('~~')) {
      const strike = document.createElement('s');
      strike.textContent = token.slice(2, -2);
      parent.append(strike);
    } else if (token.startsWith('<u>')) {
      const underline = document.createElement('u');
      underline.textContent = token.slice(3, -4);
      parent.append(underline);
    } else if (token.startsWith('`')) {
      const code = document.createElement('code');
      code.textContent = token.slice(1, -1);
      parent.append(code);
    } else {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/.exec(token);
      if (link) {
        const anchor = document.createElement('a');
        anchor.textContent = link[1];
        anchor.href = link[2];
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        parent.append(anchor);
      } else appendTextWithBreaks(parent, token);
    }
    start = match.index + token.length;
  }
  appendTextWithBreaks(parent, source.slice(start));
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
    appendInline(cell, value);
    header.append(cell);
  }
  thead.append(header);
  table.append(thead);
  const tbody = document.createElement('tbody');
  for (const row of rows.slice(1)) {
    const tr = document.createElement('tr');
    for (let column = 0; column < columnCount; column++) {
      const cell = document.createElement('td');
      appendInline(cell, (row[column] || '').replace(/<br\s*\/?>/gi, '\n'));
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

export function renderMarkdown(source, root) {
  root.replaceChildren();
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (markerPattern.test(line.trim())) { root.append(attachmentNode(line)); i++; continue; }
    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) { root.append(document.createElement('hr')); i++; continue; }
    const aligned = /^<(p|h[1-6]) align="(center|right)">(.*)<\/\1>$/.exec(line);
    if (aligned) {
      const node = document.createElement(aligned[1]);
      node.dataset.align = aligned[2];
      appendInline(node, aligned[3]);
      root.append(node);
      i++;
      continue;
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
      appendInline(node, heading[2]);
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
        const paragraph = document.createElement('p');
        appendInline(paragraph, value);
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
    const paragraph = document.createElement('p');
    paragraph.append(document.createElement('br'));
    root.append(paragraph);
  }
}

function inlineMarkdown(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName.toLowerCase();
  if (tag === 'br') return '\n';
  if (node.dataset?.marker) return node.dataset.marker;
  if (tag === 'input' && node.type === 'checkbox') return '';
  const value = [...node.childNodes].map(inlineMarkdown).join('');
  // Editing a formatted line can leave an empty wrapper at the caret.
  if (!value && tag !== 'a') return '';
  if (tag === 'b' || tag === 'strong') return '**' + value + '**';
  if (tag === 'i' || tag === 'em') return '*' + value + '*';
  if (tag === 'u') return '<u>' + value + '</u>';
  if (tag === 's' || tag === 'strike' || tag === 'del') return '~~' + value + '~~';
  if (tag === 'code') return '`' + value + '`';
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
    const raw = children.map(inlineMarkdown).join('');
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

function serializeBlock(node) {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const tag = node.tagName.toLowerCase();
  if (node.dataset?.marker) return node.dataset.marker;
  if (tag === 'hr') return '---';
  if (tag === 'pre') return `${node.dataset.fence || '```'}${node.dataset.info || ''}\n${node.textContent || ''}\n${node.dataset.fence || '```'}`;
  if (tag === 'ul' || tag === 'ol') return serializeList(node);
  if (tag === 'table') {
    const rows = [...node.rows].map(row => [...row.cells].map(cell => inlineMarkdown(cell).replace(/\|/g, '\\|').replace(/\n+/g, '<br>')));
    if (!rows.length) return '';
    const rowText = row => '| ' + row.join(' | ') + ' |';
    return [rowText(rows[0]), rowText(rows[0].map(() => '---')), ...rows.slice(1).map(rowText)].join('\n');
  }
  if (node.dataset?.align && /^(?:p|h[1-6])$/.test(tag)) return `<${tag} align="${node.dataset.align}">${inlineMarkdown(node)}</${tag}>`;
  if (/^h[1-6]$/.test(tag)) return '#'.repeat(Number(tag[1])) + ' ' + inlineMarkdown(node);
  if (tag === 'blockquote') return [...node.children].filter(child => child.tagName === 'P').flatMap(child => inlineMarkdown(child).split('\n').map((line, index) => '> ' + (index ? '  ' : '') + line)).join('\n') || inlineMarkdown(node).split('\n').map(line => '> ' + line).join('\n');
  return inlineMarkdown(node);
}

export function serializeMarkdown(root) {
  return [...root.childNodes].map(serializeBlock).filter(value => value !== '').join('\n\n').replace(/\n{3,}/g, '\n\n');
}
