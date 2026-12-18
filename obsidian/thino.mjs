// Helpers for appending Surge memos to Thino's journal markdown files.
const pads = value => String(value).padStart(2, '0');
const weekdayNames = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];

function isoWeek(date) {
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const weekday = day.getDay() || 7;
  day.setDate(day.getDate() + 4 - weekday);
  const year = day.getFullYear();
  const first = new Date(year, 0, 1);
  const week = Math.ceil((((day - first) / 86400000) + 1) / 7);
  return { year, week };
}

export function formatThinoDate(timestamp, format = 'YYYY-MM-DD') {
  const date = new Date(Number(timestamp) || Date.now());
  const week = isoWeek(date);
  const tokens = {
    YYYY: String(date.getFullYear()), YY: String(date.getFullYear()).slice(-2),
    MM: pads(date.getMonth() + 1), M: String(date.getMonth() + 1),
    DD: pads(date.getDate()), D: String(date.getDate()),
    HH: pads(date.getHours()), mm: pads(date.getMinutes()), ss: pads(date.getSeconds()),
    dddd: weekdayNames[date.getDay()],
    gggg: String(week.year), ww: pads(week.week)
  };
  const source = String(format || '');
  const names = ['YYYY', 'gggg', 'dddd', 'YY', 'MM', 'DD', 'HH', 'mm', 'ss', 'ww', 'M', 'D'];
  let output = '', index = 0;
  while (index < source.length) {
    if (source[index] === '[') {
      const end = source.indexOf(']', index);
      if (end >= 0) { output += source.slice(index + 1, end); index = end + 1; continue; }
    }
    const token = names.find(name => source.startsWith(name, index));
    if (token) { output += tokens[token]; index += token.length; }
    else { output += source[index++]; }
  }
  return output;
}

const defaultFormats = { year: 'YYYY', month: 'YYYY-MM', week: 'gggg-[W]ww', day: 'YYYY-MM-DD' };

export function thinoSettingsFromPluginData(data = {}) {
  const journal = data.JournalSettings && typeof data.JournalSettings === 'object' ? data.JournalSettings : {};
  const granularity = ['year', 'month', 'week', 'day'].includes(journal.granularity) ? journal.granularity : 'year';
  const granularityKey = { year: 'yearly', month: 'monthly', week: 'weekly', day: 'daily' }[granularity];
  const selected = journal[granularityKey] && typeof journal[granularityKey] === 'object' ? journal[granularityKey] : {};
  const location = String(data.MemoSaveLocation || 'JOURNAL').toUpperCase();
  if (location !== 'JOURNAL') {
    const other = data.MemoOtherSaveLocation && typeof data.MemoOtherSaveLocation === 'object' ? data.MemoOtherSaveLocation : {};
    const single = String(other.MemoDefaultSingleFilePath || 'basic.thino.md').replace(/^\/+/, '');
    const slash = single.lastIndexOf('/');
    return {
      mode: 'single', granularity: 'day',
      folder: slash >= 0 ? single.slice(0, slash) : '',
      fileFormat: slash >= 0 ? single.slice(slash + 1) : single,
      timeFormat: data.DefaultTimePrefix || 'HH:mm:ss',
      headingFormat: journal.headingDateFormat || 'YYYY-MM-DD dddd',
      useJournal: false
    };
  }
  return {
    mode: 'journal',
    granularity,
    folder: String(selected.folder ?? 'inbox/Thino').replace(/^\/+|\/+$/g, ''),
    fileFormat: selected.format || defaultFormats[granularity],
    timeFormat: data.DefaultTimePrefix || 'HH:mm:ss',
    headingFormat: journal.headingDateFormat || 'YYYY-MM-DD dddd',
    useJournal: true
  };
}

export function thinoTargetPath(timestamp, settings) {
  const folder = String(settings.folder || '').replace(/^\/+|\/+$/g, '');
  if (settings.mode === 'single') return [folder, settings.fileFormat || 'basic.thino.md'].filter(Boolean).join('/');
  const filename = formatThinoDate(timestamp, settings.fileFormat || 'YYYY') + '.md';
  return [folder, filename].filter(Boolean).join('/');
}

export function thinoPeriodRange(timestamp, granularity = 'year') {
  const date = new Date(Number(timestamp) || Date.now());
  if (granularity === 'month') {
    return { start: new Date(date.getFullYear(), date.getMonth(), 1, 0, 0), end: new Date(date.getFullYear(), date.getMonth() + 1, 0, 23, 59) };
  }
  if (granularity === 'week') {
    const monday = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    monday.setDate(monday.getDate() - ((monday.getDay() || 7) - 1));
    const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6, 23, 59);
    return { start: monday, end: sunday };
  }
  if (granularity === 'day') {
    return { start: new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, 0), end: new Date(date.getFullYear(), date.getMonth(), date.getDate(), 23, 59) };
  }
  return { start: new Date(date.getFullYear(), 0, 1, 0, 0), end: new Date(date.getFullYear(), 11, 31, 23, 59) };
}

export function thinoFileTemplate(timestamp, granularity = 'year') {
  const { start, end } = thinoPeriodRange(timestamp, granularity);
  return `---\ncreated: ${formatThinoDate(start, 'YYYY-MM-DDTHH:mm')}\nupdated: ${formatThinoDate(end, 'YYYY-MM-DDTHH:mm')}\n---\n`;
}

export function thinoMemoBlock(timestamp, body, settings = {}) {
  const lines = String(body ?? '').replace(/\r\n?/g, '\n').replace(/^\s*\n+/, '').trimEnd().split('\n');
  if (!lines.some(line => line.trim())) return '';
  const time = formatThinoDate(timestamp, settings.timeFormat || 'HH:mm:ss');
  if (lines.length === 1) return `- ${time} ${lines[0]}`;
  return `- ${time}\n${lines.map(line => `\t${line}`).join('\n')}`;
}

export function insertThinoMemo(markdown, timestamp, body, settings = {}) {
  const text = String(markdown || '').replace(/\r\n?/g, '\n');
  const block = thinoMemoBlock(timestamp, body, settings);
  if (!block) return text;
  const date = formatThinoDate(timestamp, 'YYYY-MM-DD');
  const weekday = formatThinoDate(timestamp, 'dddd');
  const heading = `## ${date} ${weekday}`;
  const blockLines = block.split('\n');
  let lines = text ? text.replace(/\n+$/, '').split('\n') : [];
  const dateOf = line => /^##\s+(\d{4}-\d{2}-\d{2})\b/.exec(line)?.[1] || null;
  const headingIndexes = [];
  for (let i = 0; i < lines.length; i++) if (/^##\s+/.test(lines[i])) headingIndexes.push(i);
  const exact = lines.findIndex(line => dateOf(line) === date);
  if (exact >= 0) {
    const end = headingIndexes.find(index => index > exact) ?? lines.length;
    const inner = lines.slice(exact + 1, end);
    while (inner.length && !inner[0].trim()) inner.shift();
    while (inner.length && !inner[inner.length - 1].trim()) inner.pop();
    const section = [lines[exact], '', ...inner, ...blockLines];
    lines.splice(exact, end - exact, ...section);
    if (exact + section.length < lines.length) lines.splice(exact + section.length, 0, '');
  } else {
    const insertAt = headingIndexes.find(index => { const value = dateOf(lines[index]); return value && value > date; });
    const section = [heading, '', ...blockLines];
    if (insertAt !== undefined) {
      if (insertAt > 0 && lines[insertAt - 1].trim() && lines[insertAt - 1] !== '---') section.unshift('');
      lines.splice(insertAt, 0, ...section, '');
    } else if (lines.length) {
      if (lines[lines.length - 1].trim() && lines[lines.length - 1] !== '---') lines.push('');
      lines.push(...section);
    } else {
      lines = [...section];
    }
  }
  return lines.join('\n').replace(/\n+$/, '') + '\n';
}
