import { bytesToUrl, urlToBytes } from './core.mjs';

const limit = 5 * 1024 * 1024;
const imageType = file => file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|svg|avif|heic)$/i.test(file.name);
export const fileEntry = (file, kind = imageType(file) ? 'image' : 'file') => ({ file, kind });

// Photo-only notes have no first line to use as a summary. Decode one
// visible local cover at a time, keeping only a small canvas in the list.
// Never initiate a sync download just to draw a card.
export function photoCovers(readLocal) {
  const jobs = new WeakMap();
  const visible = new Set();
  let loading = false;
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (isIntersecting) visible.add(target);
      else visible.delete(target);
    }
    drawNext();
  });
  async function drawNext() {
    if (loading) return;
    loading = true;
    for (const cover of visible) {
      visible.delete(cover);
      observer.unobserve(cover);
      if (!cover.isConnected) continue;
      let url;
      try {
        const { id, title } = jobs.get(cover);
        const payload = await readLocal(id);
        if (!cover.isConnected || !['image','camera','drawing','mindmap'].includes(payload?.kind)) continue;
        if (title && typeof payload.caption === 'string' && payload.caption.trim()) title.textContent = payload.caption.trim();
        url = URL.createObjectURL(new Blob([urlToBytes(payload.data)], {type:payload.mime}));
        const image = new Image();
        image.src = url;
        await image.decode();
        if (!cover.isConnected || !cover.clientWidth || !cover.clientHeight) continue;
        const canvas = document.createElement('canvas');
        canvas.width = Math.min(480,cover.clientWidth * 2);
        canvas.height = cover.clientHeight * 2;
        const scale = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
        const w = image.naturalWidth * scale, h = image.naturalHeight * scale;
        canvas.getContext('2d').drawImage(image, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
        cover.replaceChildren(canvas);
      } catch { /* An unavailable photo keeps its icon and count. */ }
      finally { if (url) URL.revokeObjectURL(url); }
    }
    loading = false;
  }
  return {
    watch(cover, id, title) { jobs.set(cover,{id,title}); observer.observe(cover); },
    reset() { observer.disconnect(); visible.clear(); }
  };
}

// Copy DataTransfer synchronously. Browsers revoke access to its items once
// the paste/drop handler returns. Use only local bytes, never fetch a web URL.
export function transferEntries(data) {
  if (!data) return [];
  let files = Array.from(data.items || []).filter(item => item.kind === 'file')
    .map(item => item.getAsFile()).filter(Boolean);
  if (!files.length) files = Array.from(data.files || []);
  const html = data.getData('text/html');
  const plain = data.getData('text/plain');
  const entries = [];
  const addText = text => {
    if (text?.trim() && !/^(data:image\/|blob:)/i.test(text)) entries.push({ text });
  };
  if (/<img\b/i.test(html)) {
    // Template content is inert. Copy only text and local image sources, in
    // order, and prefer a native file over a duplicate HTML representation.
    const template = document.createElement('template');
    template.innerHTML = html;
    let text = '', index = 0;
    function visit(node) {
      if (node.nodeType === Node.TEXT_NODE) { text += node.data; return; }
      if (node.matches?.('script,style,head,template,noscript')) return;
      if (node.nodeName === 'IMG') {
        addText(text);
        text = '';
        const source = node.getAttribute('src') || '';
        const file = files.findIndex(imageType);
        if (file >= 0) entries.push(fileEntry(files.splice(file, 1)[0]));
        else if (/^(data:image\/|blob:)/i.test(source)) entries.push({ source, index: ++index });
        else entries.push({ unavailable:true });
        return;
      }
      for (const child of node.childNodes) visit(child);
      if (node.matches?.('br,p,div,li,h1,h2,h3,h4,h5,h6')) text += '\n';
    }
    visit(template.content);
    addText(text);
    if (!entries.some(item => item.text) && plain && entries.every(item => item.unavailable)) addText(plain);
  } else if (files.length) addText(plain);
  return entries.concat(files.map(file => fileEntry(file)));
}

async function readFileBytes(file, image = false) {
  // Some Android providers need a moment before a chosen file can be read.
  for (let attempt = 0; ; attempt++) {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (image && !bytes.length) throw new Error('图片无法读取，可改用附件添加');
      if (file.size && bytes.length !== file.size) throw new Error('附件保存失败');
      return bytes;
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 120));
    }
  }
}

async function prepareImage(file, bytes) {
  const large = bytes.length > limit;
  if (large && (bytes.length > 32 * 1024 * 1024 || !/^image\/(jpeg|png|webp)$/i.test(file.type))) {
    throw new Error('图片过大，请缩小后再插入');
  }
  const image = new Image();
  // Android's photo picker can hand out short-lived content URIs. Decode a
  // private snapshot of precisely the bytes that will be encrypted.
  const url = URL.createObjectURL(new Blob([bytes], {type:file.type}));
  try {
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error();
    if (!large) return file;
    // Keep the original unchanged. Resize only oversized photos. WebP also
    // preserves transparency in large screenshots.
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 2560 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const format = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp';
    for (const quality of [.88, .72, .55]) {
      const result = await new Promise(resolve => canvas.toBlob(resolve, format, quality));
      if (result?.size && result.size <= limit) {
        const ext = result.type === 'image/jpeg' ? 'jpg' : result.type.split('/')[1];
        return new File([result], (file.name || 'image').replace(/\.[^.]*$/, '') + '.' + ext, { type:result.type });
      }
    }
    throw new Error();
  } catch {
    throw new Error('图片无法读取，可改用附件添加');
  } finally { URL.revokeObjectURL(url); }
}

export async function filePayload(entry) {
  if (entry.unavailable) throw new Error('请先将网络图片保存到本机再插入');
  let { file, kind } = entry;
  if (entry.source) {
    if (!/^(data:image\/|blob:)/i.test(entry.source)) throw new Error('图片无法读取，可改用附件添加');
    const result = await fetch(entry.source, { redirect:'error' });
    if (!result.ok) throw new Error('图片无法读取，可改用附件添加');
    const blob = await result.blob();
    const ext = ({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/svg+xml':'svg'})[blob.type] || 'img';
    file = new File([blob], '图片 ' + entry.index + '.' + ext, { type: blob.type });
    kind = 'image';
  }
  const image = ['image','camera'].includes(kind);
  if (image && file.size > 32 * 1024 * 1024) throw new Error('图片过大，请缩小后再插入');
  if (!image && file.size > limit) throw new Error('单个文件不超过 5 MB');
  const bytes = await readFileBytes(file, image);
  const prepared = image ? await prepareImage(file, bytes) : file;
  return {
    payload: { kind, name:prepared.name || kind, mime:prepared.type || 'application/octet-stream',
      data:bytesToUrl(prepared === file ? bytes : await readFileBytes(prepared, true)) },
    compressed: prepared !== file
  };
}

// Reuse the decrypted local object URLs. Zoom only changes the viewer,
// leaving the saved image, caption, and scale in the note untouched.
export function initImageViewer($, t) {
  const dialog = $('image-viewer'), stage = $('image-stage'), full = $('image-full');
  const prev = $('image-prev'), next = $('image-next'), zoom = $('image-zoom');
  let photos = [], index = 0;
  function fitPhoto() {
    if (!dialog.open || stage.classList.contains('zoomed')) return;
    const source = photos[index];
    if (!source?.naturalWidth) return;
    const width = stage.clientHeight * source.naturalWidth / source.naturalHeight;
    full.style.width = Math.min(width, stage.clientWidth) + 'px';
  }
  new ResizeObserver(fitPhoto).observe(stage);
  full.onload = fitPhoto;
  function setZoom(on, point) {
    if (on && stage.classList.contains('zoomed')) return;
    const rect = full.getBoundingClientRect();
    const x = point ? (point.clientX - rect.left) / rect.width : .5;
    const y = point ? (point.clientY - rect.top) / rect.height : .5;
    zoom.setAttribute('aria-pressed', String(on));
    zoom.textContent = t(on ? '适应窗口' : '放大');
    stage.classList.toggle('zoomed', on);
    if (on) full.style.width = Math.max(full.naturalWidth, rect.width * 2) + 'px';
    else fitPhoto();
    stage.scrollLeft = on ? x * full.offsetWidth - stage.clientWidth / 2 : 0;
    stage.scrollTop = on ? y * full.offsetHeight - stage.clientHeight / 2 : 0;
  }
  function show(i) {
    if (!photos[i]) return;
    index = i;
    const photo = photos[index];
    full.src = photo.src;
    full.alt = photo.alt;
    const figure = photo.closest('figure');
    $('image-name').textContent = figure?.querySelector('figcaption')?.textContent ||
      figure?.dataset.marker.split(']')[0].slice(2) || photo.alt;
    $('image-count').textContent = (index + 1) + ' / ' + photos.length;
    prev.disabled = !index;
    next.disabled = index === photos.length - 1;
    dialog.querySelector('footer').hidden = photos.length === 1;
    setZoom(false);
  }
  zoom.onclick = () => setZoom(!stage.classList.contains('zoomed'));
  full.onclick = event => setZoom(!stage.classList.contains('zoomed'), event);
  prev.onclick = () => show(index - 1);
  next.onclick = () => show(index + 1);
  $('image-close').onclick = () => dialog.close();
  dialog.onkeydown = event => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '+' || event.key === '=') setZoom(true);
    else if (event.key === '-' || event.key === '0') setZoom(false);
    else if (stage.classList.contains('zoomed')) return;
    else if (event.key === 'ArrowLeft') show(index - 1);
    else if (event.key === 'ArrowRight') show(index + 1);
    else return;
    event.preventDefault();
  };
  dialog.onclose = () => {
    full.removeAttribute('src');
    full.style.width = '';
    full.alt = $('image-name').textContent = '';
    photos = [];
  };
  return (card, scope = $('note-body')) => {
    const selected = card.querySelector('img');
    photos = [...scope.querySelectorAll('figure img, .memo-photo-open img')].filter(img => img === selected || img.naturalWidth);
    if (!photos.includes(selected)) return;
    card.focus({preventScroll:true});
    dialog.showModal();
    show(photos.indexOf(selected));
  };
}
