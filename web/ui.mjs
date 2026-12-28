// Only probe on demand. HEAD bypasses the GET-only offline fallback.
// A tab may contain unsaved edits or a timer, so never auto-reload it.
export function initPreviewStatus() {
  if (!document.documentElement.hasAttribute('data-offline-preview') ||
      window.Capacitor?.isNativePlatform?.()) return;
  const box = document.getElementById('preview-status');
  if (!box) return;
  const details = box.querySelector('details');
  const retry = box.querySelector('button');
  const message = box.querySelector('[role=status]');
  box.hidden = false;
  retry.onclick = async () => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    retry.disabled = true;
    try {
      const response = await fetch('/workspace.css', {
        method: 'HEAD', cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal
      });
      if (!response.ok || !response.headers.get('Content-Type')?.startsWith('text/css')) throw new Error();
      details.hidden = retry.hidden = true;
      message.textContent = '本地预览已连接，请保存输入后刷新此页。';
    } catch {
      details.open = true;
      message.textContent = '本地预览服务仍未连接。';
    } finally {
      clearTimeout(timeout);
      retry.disabled = false;
    }
  };
}

// Drawn on a 24-unit grid, with room at the edges for the round stroke.
// Keep each glyph a single static path so toolbar and card icons scale alike.
const paths = {
  // Notebook, capture and planning
  note: 'M4 6.5a4 4 0 0 1 4-4h8a4 4 0 0 1 4 4v7.8q0 1.3-.9 2.2l-4.1 4.1q-.9.9-2.2.9H8a4 4 0 0 1-4-4ZM13.5 21v-3.2a3 3 0 0 1 3-3h3.1M8 8h8M8 12h4',
  memo: 'm4.4 15.2 11.5-11.5a3 3 0 0 1 4.3 4.2L8.6 19.4a3 3 0 0 1-1.5.8l-4.2.9.8-4.3q.2-.9.7-1.6ZM13.8 5.8l4.3 4.3M13 20.5h8',
  inbox: 'M3 12.6 5.6 5.8A2.8 2.8 0 0 1 8.2 4h7.6a2.8 2.8 0 0 1 2.6 1.8l2.6 6.8q.5 1.2.5 2.5V17a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3v-1.9q0-1.3.5-2.5ZM3 12.5h4.6q.9 0 1.3 1a3.4 3.4 0 0 0 6.2 0q.4-1 1.3-1H21',
  todo: 'M3 8a5 5 0 0 1 5-5h8a5 5 0 0 1 5 5v8a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5ZM7.5 12l3 3.2 6.2-6.5',
  checklist: 'm3 6 1.8 2 3.4-3.6M12 6.5h9m-18 5 1.8 2 3.4-3.6M12 12h9M3 17l1.8 2 3.4-3.6M12 17.5h9',
  calendar: 'M7.5 2.5V7m9-4.5V7M3 10h18M6.5 4.5h11A3.5 3.5 0 0 1 21 8v9.5a3.5 3.5 0 0 1-3.5 3.5h-11A3.5 3.5 0 0 1 3 17.5V8a3.5 3.5 0 0 1 3.5-3.5ZM7.5 15.5h1.8m3.3 0h1.8',
  agenda: 'M8.5 4.5H7a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-11a3 3 0 0 0-3-3h-1.5M10 2.5h4A1.5 1.5 0 0 1 15.5 4v1.5A1.5 1.5 0 0 1 14 7h-4a1.5 1.5 0 0 1-1.5-1.5V4A1.5 1.5 0 0 1 10 2.5ZM8.5 12h7m-7 4.5H13',
  clock: 'M21.2 12a9.2 9.2 0 1 1-18.4 0 9.2 9.2 0 1 1 18.4 0ZM12 6.8V12l3.6 2.1',
  location: 'M19.5 10c0 5-7.5 11.5-7.5 11.5S4.5 15 4.5 10a7.5 7.5 0 1 1 15 0ZM14.8 10a2.8 2.8 0 1 1-5.6 0 2.8 2.8 0 1 1 5.6 0Z',
  flag: 'M5 21.5V4m0 1c5-5 9 3 15-1v10c-6 4-10-4-15 1',
  bolt: 'M14 2 4 14h7l-1 8 10-12h-7Z',
  timer: 'M20 13.5a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM9.5 2.5h5m-2.5 0v3m6 2.7 1.8-1.8M12 13.5l2.8-3.3',
  bell: 'M5.6 10a6.4 6.4 0 0 1 12.8 0c0 3.1.6 4.4 1.6 5.8.8 1.1 0 2.2-1.3 2.2H5.3c-1.3 0-2.1-1.1-1.3-2.2 1-1.4 1.6-2.7 1.6-5.8ZM12 2v1.6M10 21q2 1.5 4 0',
  play: 'M6.5 5.6c0-1.4 1.4-2.1 2.6-1.4l10 6.4c1 .7 1 2.1 0 2.8l-10 6.4c-1.2.7-2.6 0-2.6-1.4Z',
  pause: 'M8.5 5v14m7-14v14',

  // Library and layout
  folder: 'M2.5 7a3 3 0 0 1 3-3h3q1.1 0 1.9.8l1.5 1.6q.6.6 1.6.6h5a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3ZM2.5 10.5h19',
  archive: 'M4.5 9v8.5a3 3 0 0 0 3 3h9a3 3 0 0 0 3-3V9M5 3.5h14a2 2 0 0 1 2 2V7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5.5a2 2 0 0 1 2-2Zm5 10h4',
  trash: 'M3.5 6.5h17M9 6.5V5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v1.5M5.6 6.5l.8 11.7a3 3 0 0 0 3 2.8h5.2a3 3 0 0 0 3-2.8l.8-11.7M10 11v5.5m4-5.5v5.5',
  pin: 'm12.6 3.2 8.2 8.2M13.8 4.4 9.5 8.7q-3-.5-4.9 1.4l9.3 9.3q1.9-1.9 1.4-4.9l4.3-4.3M9.3 14.7 3 21',
  link: 'M10 13.8a4.5 4.5 0 0 1 0-6.4l3.5-3.5a4.5 4.5 0 0 1 6.4 6.4L18.2 12M14 10.2a4.5 4.5 0 0 1 0 6.4l-3.5 3.5a4.5 4.5 0 0 1-6.4-6.4L5.8 12',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Zm-2.2 5.3 5.2 5.2',
  settings: 'M10.5 1.9h3q.9 0 1.2 1l.4 1.5 2 1.2 1.6-.4q1-.3 1.5.6l1.4 2.5q.5.9-.2 1.6l-1.2 1v2.2l1.2 1q.7.7.2 1.6l-1.4 2.5q-.5.9-1.5.6l-1.6-.4-2 1.2-.4 1.5q-.3 1-1.2 1h-3q-.9 0-1.2-1l-.4-1.5-2-1.2-1.6.4q-1 .3-1.5-.6l-1.4-2.5q-.5-.9.2-1.6l1.2-1v-2.2l-1.2-1q-.7-.7-.2-1.6l1.4-2.5q.5-.9 1.5-.6l1.6.4 2-1.2.4-1.5q.3-1 1.2-1Zm5 10.1a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z',
  sync: 'M20.5 4.5v5h-5M3.8 10a8.5 8.5 0 0 1 14.6-3.6l2.1 3.1m-17 10v-5h5M20.2 14a8.5 8.5 0 0 1-14.6 3.6l-2.1-3.1',
  grid: 'M3 5a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm11 0a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2ZM3 16a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm11 0a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2h-3a2 2 0 0 1-2-2Z',
  list: 'M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13',
  layers: 'm3 7.5 9-5 9 5-9 5Zm0 4.5 9 5 9-5m-18 4.5 9 5 9-5',

  // Editing and attachments
  feather: 'M5.2 18.8v-5.4c0-1.9.8-3.7 2.1-5L11 4.7a6 6 0 0 1 8.4 8.5l-1 1h-4.8l2.2 2.2-.4.4a7 7 0 0 1-4.9 2ZM3 21 15.7 8.3',
  paperclip: 'm20 11.3-8.4 8.4A5.2 5.2 0 0 1 4.2 12.3l9.4-9.4a3.7 3.7 0 0 1 5.2 5.2l-9.4 9.4a2.1 2.1 0 0 1-3-3l8.5-8.4',
  image: 'M2.5 8a4 4 0 0 1 4-4h11a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4h-11a4 4 0 0 1-4-4ZM4 19l5.6-5.6q1.4-1.4 2.8 0l2.3 2.3 2.2-2.2q1.3-1.3 2.6 0l2 2M9.5 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0Z',
  audio: 'M3 10v4m4.5-8v12M12 3v18m4.5-14v10m4.5-7v4',
  drawing: 'm3 21 2-11 7.5-5 6.5 6.5-5 7.5ZM3 21l6-6m-.4-1.4a1.8 1.8 0 1 1 3.6 0 1.8 1.8 0 1 1-3.6 0Zm7-11.1 5.9 5.9',
  mindmap: 'M3 10h5v5H3Zm13-7h5v5h-5Zm0 13h5v5h-5ZM8 12.5h2a2 2 0 0 0 2-2v-3a2 2 0 0 1 2-2h2M10 12.5q2 0 2 2v2a2 2 0 0 0 2 2h2',
  camera: 'M8 5.5 9.4 3h5.2L16 5.5h2.5a3 3 0 0 1 3 3V17a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3V8.5a3 3 0 0 1 3-3ZM16 12.5a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z',
  table: 'M3 7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3ZM3 9h18M3 14.5h18M10 9v11',
  undo: 'M8 4 2.8 9.2 8 14.4M3.5 9.2h11.7a5.4 5.4 0 1 1 0 10.8h-2.7',
  redo: 'M16 4l5.2 5.2-5.2 5.2M20.5 9.2H8.8a5.4 5.4 0 1 0 0 10.8h2.7',
  history: 'M3 4v5h5M3.7 8.8a8.8 8.8 0 1 1-.3 5.4M12 7.5V12l3.2 2.1',
  share: 'M12 14.5v-12m-4.3 4.3L12 2.5l4.3 4.3M7 10H6a2 2 0 0 0-2 2v6a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-6a2 2 0 0 0-2-2h-1',

  caption: 'M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7l-6 3v-3a2 2 0 0 1-2-2V7a3 3 0 0 1 3-3ZM8 9h8m-8 4h5',
  expand: 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5',
  resize: 'M9 4H4v5m0-5 6 6m5 10h5v-5m0 5-6-6',
  copy: 'M8 11a3 3 0 0 1 3-3h7a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-7a3 3 0 0 1-3-3Zm-5 4V6a3 3 0 0 1 3-3h9',
  sibling: 'M5 3.5h3A1.5 1.5 0 0 1 9.5 5v3A1.5 1.5 0 0 1 8 9.5H5A1.5 1.5 0 0 1 3.5 8V5A1.5 1.5 0 0 1 5 3.5Zm0 11h3A1.5 1.5 0 0 1 9.5 16v3A1.5 1.5 0 0 1 8 20.5H5A1.5 1.5 0 0 1 3.5 19v-3A1.5 1.5 0 0 1 5 14.5ZM14 12h7m-3.5-3.5v7',
  child: 'M5 3.5h5A1.5 1.5 0 0 1 11.5 5v3A1.5 1.5 0 0 1 10 9.5H5A1.5 1.5 0 0 1 3.5 8V5A1.5 1.5 0 0 1 5 3.5ZM7.5 10v5a2 2 0 0 0 2 2h1.3m3.2 0h7m-3.5-3.5v7',
  center: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM12 2v4m0 12v4M2 12h4m12 0h4m-10 0h.01',
  outdent: 'M4 4h16M4 20h16m-9-11h9m-9 6h9M7 9l-3 3 3 3',
  indent: 'M4 4h16M4 20h16m-9-11h9m-9 6h9M4 9l3 3-3 3',
  // Appearance
  globe: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0ZM2.5 12h19M12 2.5C7 6.5 7 17.5 12 21.5c5-4 5-15 0-19Z',
  sunrise: 'M2.5 16.5h19m-15 0a5.5 5.5 0 1 1 11 0M12 3v3M3.8 8.2l1.8 1.7m12.8 0 1.8-1.7M8 21h8',
  sun: 'M16.5 12a4.5 4.5 0 1 1-9 0 4.5 4.5 0 1 1 9 0ZM12 2v2.2m0 15.6V22M2 12h2.2m15.6 0H22M5 5l1.5 1.5m11 11L19 19M19 5l-1.5 1.5m-11 11L5 19',
  moon: 'M20.8 14.3A9.2 9.2 0 1 1 9.7 3.2a8.3 8.3 0 0 0 11.1 11.1Z',
  monitor: 'M2.5 7a3 3 0 0 1 3-3h13a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3ZM12 18v3.5m-4 0h8',

  // Actions
  plus: 'M4.5 12h15M12 4.5v15',
  check: 'm4 12.5 5 5 11-11',
  close: 'm6 6 12 12M6 18 18 6',
  more: 'M5 12a.55.55 0 1 1-1.1 0 .55.55 0 1 1 1.1 0ZM12.55 12a.55.55 0 1 1-1.1 0 .55.55 0 1 1 1.1 0ZM20.1 12a.55.55 0 1 1-1.1 0 .55.55 0 1 1 1.1 0Z',
  prev: 'M14.8 5.8 8.6 12l6.2 6.2',
  next: 'm9.2 5.8 6.2 6.2-6.2 6.2',
  down: 'm5.8 9.2 6.2 6.2 6.2-6.2',
  back: 'M20.5 12h-17m7-7-7 7 7 7',
  send: 'M3.5 12h17m-7-7 7 7-7 7'
};
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.classList.add('glyph');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}
export function el(tag, className = '', text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
export function button(label, action, cls = '', glyph = '', iconOnly = false) {
  const node = el('button', cls);
  node.type = 'button';
  if (glyph) node.append(icon(glyph));
  if (iconOnly) { node.setAttribute('aria-label', label); node.title = label; }
  else node.append(label);
  node.onclick = action;
  return node;
}
export function userText(text, cls = '') {
  const span = el('span', cls, text);
  span.dataset.userContent = '';
  return span;
}
export function initIcons() {
  document.querySelectorAll('[data-icon]').forEach(node => node.prepend(icon(node.dataset.icon)));
}

// Counts and search always use the full filtered set. Limit initial DOM work,
// then append more cards as the reader scrolls. Retain the loaded depth when
// checking off a task or returning from the editor in the same view.
export function createPager(pageSize = 48) {
  const depths = new Map();
  const observers = new Set();
  let scope;
  return function start(nextScope, label) {
    for (const observer of observers) observer.disconnect();
    observers.clear();
    if (scope !== nextScope) depths.clear();
    scope = nextScope;
    return (container, key, rows, card) => {
      let count = 0;
      const more = button(label, () => append(pageSize), 'load-more quiet-action');
      let observer;
      function append(size) {
        const start = count;
        count = Math.min(count + size, rows.length);
        container.append(...rows.slice(start, count).map(card));
        depths.set(key, count);
        if (count >= rows.length) {
          more.remove();
          observer?.disconnect();
          if (observer) observers.delete(observer);
        } else container.append(more);
      }
      append(Math.max(pageSize, depths.get(key) || 0));
      if (count >= rows.length || !window.IntersectionObserver) return;
      observer = new IntersectionObserver(entries => {
        if (more.isConnected && entries.some(entry => entry.isIntersecting)) append(pageSize);
      }, { rootMargin: '650px 0px' });
      observers.add(observer);
      observer.observe(more);
    };
  };
}
