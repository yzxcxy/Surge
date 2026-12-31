const CACHE = 'surge-v50';
const ASSETS = [
  '/', '/index.html', '/style.css', '/workspace.css', '/icon-192.png', '/icon-512.png',
  '/manifest.webmanifest', '/app.mjs', '/preferences.mjs', '/core.mjs', '/rekey.mjs',
  '/db.mjs', '/rich-editor.mjs', '/attachments.mjs', '/memo-images.mjs', '/categories.mjs', '/updates.mjs', '/todo-reminders.mjs', '/entrypoints.mjs',
  '/ui.mjs', '/workspace.mjs', '/mindmap-layout.mjs', '/changes.mjs', '/planner.mjs', '/proposals.mjs',
  '/review.mjs', '/chooser.mjs', '/focus.mjs', '/ai-review.mjs',
  '/codex.html', '/library-bridge.mjs', '/library-tools.mjs'
];

self.addEventListener('install', event => event.waitUntil(
  caches.open(CACHE).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting())
));
self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(key => /^surge-v\d+$/.test(key) && key !== CACHE)
    .map(key => caches.delete(key)))).then(() => self.clients.claim())
));

// Only a real offline navigation on loopback needs this indicator. Mark the
// returned copy, never the stored HTML, and keep the normal online path free
// of extra requests. A stopped preview server doesn't change navigator.onLine.
async function fallback(cache, url, request, failure) {
  const cached = await cache.match(url.pathname);
  if (!cached) return failure;
  if (request.mode !== 'navigate' || !['/', '/index.html'].includes(url.pathname) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
      !cached.headers.get('content-type')?.startsWith('text/html')) return cached;
  const headers = new Headers(cached.headers);
  for (const field of ['content-encoding', 'content-length', 'etag']) headers.delete(field);
  const html = (await cached.text()).replace('<html ', '<html data-offline-preview ');
  return new Response(html, {headers});
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== location.origin || !ASSETS.includes(url.pathname)) return;
  // Use a fixed key even for shortcut launches. Never put shared material,
  // query strings, sync responses or unrelated pages in this offline cache.
  if (url.search && url.pathname !== '/' && url.pathname !== '/index.html') return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(request);
      if (response.ok && !url.search && !response.redirected) {
        try { await cache.put(url.pathname, response.clone()); }
        catch { /* Storage pressure must not break an online launch. */ }
      }
      if (response.status < 500) return response;
      return fallback(cache, url, request, response);
    } catch {
      return fallback(cache, url, request, Response.error());
    }
  })());
});
