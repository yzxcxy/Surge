import { urlToBytes } from './core.mjs';
import { fileEntry, filePayload, transferEntries } from './attachments.mjs';
import { t } from './preferences.mjs';
import { el, button, icon } from './ui.mjs';

// A memo remains plain text followed by one standard attachment per line.
// Leave any other Markdown, including ordinary web images, as literal text.
export function memoParts(body) {
  const lines = body.split('\n'), images = [];
  while (lines.length) {
    const match = lines.at(-1).match(/^!\[([^\]]*)\]\(surge-blob:([a-f0-9-]{36})\)$/i);
    if (!match) break;
    images.push({ marker:lines.pop(), name:match[1], id:match[2] });
  }
  return { text:lines.join('\n'), images:images.reverse() };
}

export function composeMemo(text, images) {
  const attachments = [];
  const markers = images.map(image => {
    if (image.marker) return image.marker;
    const id = crypto.randomUUID();
    attachments.push({ id, payload:image });
    return '![' + image.name.replace(/[\]\r\n]/g, '_') + '](surge-blob:' + id + ')';
  });
  return { body:[text.trim(), ...markers].filter(Boolean).join('\n'), attachments };
}

// A long timeline shouldn't decrypt every photo at once. Keep object URLs
// only for galleries near the viewport, and discard late results on redraw.
export function memoGallery(read, view) {
  const viewer = document.getElementById('image-viewer');
  const loads = new WeakMap();
  function release(tile) {
    loads.delete(tile);
    const image = tile.querySelector('img');
    if (image) {
      // Sync may rebuild the list while the viewer still needs its photos.
      const revoke = () => URL.revokeObjectURL(image.src);
      if (viewer.open) viewer.addEventListener('close', revoke, { once:true });
      else revoke();
    }
    tile.replaceChildren(icon('image'));
    tile.disabled = true;
    tile.classList.remove('failed');
    tile.onclick = null;
  }
  async function load(tile) {
    if (loads.has(tile)) return;
    const ticket = {};
    loads.set(tile, ticket);
    const active = () => loads.get(tile) === ticket && tile.isConnected;
    const photo = tile.photo;
    tile.disabled = true;
    tile.classList.remove('failed');
    tile.setAttribute('aria-label', t('正在读取图片…'));
    try {
      const payload = photo.id ? await read(photo.id) : photo;
      if (!active()) return;
      if (!['image','camera','drawing','mindmap'].includes(payload.kind)) throw new Error();
      const img = new Image();
      img.alt = photo.name || t('图片');
      img.draggable = false;
      img.src = URL.createObjectURL(new Blob([urlToBytes(payload.data)], { type:payload.mime }));
      tile.replaceChildren(img);
      await img.decode();
      if (!active()) return;
      tile.setAttribute('aria-label', t('查看大图') + ' · ' + img.alt);
      tile.onclick = () => view(tile, tile.closest('.memo-images'));
    } catch {
      if (!active()) return;
      release(tile);
      tile.classList.add('failed');
      tile.textContent = t('重新加载');
      tile.setAttribute('aria-label', t('图片无法显示') + ' · ' + t('重新加载'));
      tile.onclick = () => load(tile);
    }
    tile.disabled = false;
  }
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      if (!target.isConnected) continue;
      for (const tile of target.querySelectorAll('.memo-photo-open')) {
        if (isIntersecting) load(tile);
        else release(tile);
      }
    }
  }, { rootMargin:'240px 0px' });
  function clear(root) {
    for (const gallery of root.querySelectorAll('.memo-images')) {
      observer.unobserve(gallery);
      for (const tile of gallery.querySelectorAll('.memo-photo-open')) release(tile);
      gallery.replaceChildren();
    }
  }
  function show(gallery, images, remove) {
    for (const photo of images) {
      const frame = el('div', 'memo-photo');
      const tile = button(t('查看大图'), null, 'memo-photo-open', 'image', true);
      tile.photo = photo;
      if (photo.id) tile.dataset.blobId = photo.id;
      tile.disabled = true;
      frame.append(tile);
      if (remove) frame.append(button(t('删除图片'), () => remove(photo), 'memo-remove-image', 'close', true));
      gallery.append(frame);
    }
    if (images.length) observer.observe(gallery);
  }
  return { show, clear };
}

// The quick capture and the edit dialog own separate queues. A slow paste
// or picker result must never land in the next memo opened in the dialog.
export function bindMemoImages(root, gallery, { changed, update, message }) {
  const input = root.querySelector('textarea'), add = root.querySelector('[data-icon=image]');
  const picker = root.querySelector('input[type=file]'), tray = root.querySelector('.memo-images');
  let images = [], queue = Promise.resolve(), pending = 0, session = 0;
  function draw() {
    gallery.clear(root);
    gallery.show(tray, images, add.hidden ? null : photo => {
      if (input.readOnly) return;
      images = images.filter(item => item !== photo);
      draw();
      changed();
    });
  }
  function insert(entries) {
    if (input.readOnly || !entries.length) return;
    const current = session;
    pending++;
    update();
    message(t('正在读取图片…'));
    queue = queue.then(async () => {
      const ready = [];
      let failure, compressed = false;
      for (const entry of entries) {
        if (current !== session) return;
        try {
          if (entry.kind === 'file') throw new Error('请选择图片文件');
          const result = await filePayload(entry);
          ready.push(result.payload);
          compressed ||= result.compressed;
        } catch (error) {
          failure = t(error.message === '图片无法读取，可改用附件添加' || error.name !== 'Error' ?
            '图片无法读取，请换一张重试' : error.message);
        }
      }
      if (current !== session) return;
      pending--;
      message(pending ? t('正在读取图片…') : '', failure || (compressed && t('已插入压缩副本，原图不变')));
      if (ready.length) {
        images = images.concat(ready);
        draw();
        changed();
      } else update();
    });
    return queue;
  }
  add.onclick = () => picker.click();
  picker.onchange = () => {
    const entries = Array.from(picker.files, file => fileEntry(file));
    // Android may revoke the selected URI as soon as its input is cleared.
    insert(entries)?.finally(() => {
      if (picker.files[0] === entries[0]?.file) picker.value = '';
    });
  };
  function transfer(event) {
    const entries = transferEntries(event.clipboardData || event.dataTransfer);
    if (!entries.length || (event.type === 'drop' && entries.every(entry => entry.kind === 'file'))) return;
    event.preventDefault();
    if (input.readOnly) return;
    const text = entries.filter(entry => entry.text).map(entry => entry.text).join('');
    if (text) {
      input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end');
      input.dispatchEvent(new Event('input', {bubbles:true}));
    }
    insert(entries.filter(entry => !entry.text));
  }
  root.addEventListener('paste', transfer);
  root.addEventListener('drop', transfer);
  root.addEventListener('dragover', event => {
    if ([...event.dataTransfer.types].some(type => type === 'Files' || type === 'text/html')) event.preventDefault();
  });
  return {
    get images() { return images; },
    get busy() { return pending > 0; },
    reset(next = [], readOnly = false) {
      session++;
      queue = Promise.resolve();
      pending = 0;
      add.hidden = readOnly;
      images = next;
      draw();
    }
  };
}
