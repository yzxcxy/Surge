import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const origin = 'https://surge.test';
const root = new URL('../web/', import.meta.url);
const file = path => readFileSync(new URL(path === '/' ? 'index.html' : path.slice(1), root));

// Walk the files reachable from the launch page and the opt-in reader independently of sw.js.
// This includes literal dynamic imports, CSS dependencies and shortcut icons.
function dependencies() {
  const paths = new Set(['/', '/index.html', '/codex.html']);
  for (const path of paths) {
    const add = ref => {
      const url = new URL(ref, origin + path);
      if (url.origin === origin) paths.add(url.pathname + url.search);
    };
    if (path.endsWith('.webmanifest')) {
      const manifest = JSON.parse(file(path));
      for (const entry of [manifest, ...(manifest.shortcuts || [])]) {
        for (const icon of entry.icons || []) add(icon.src);
      }
      continue;
    }
    const pattern = path.endsWith('.html') ? /<(?:link|script|img)\b[^>]*\s(?:src|href)\s*=\s*["']([^"']+)["']/gi :
      path.endsWith('.css') ? /(?:@import\s+|url\(\s*)["']?([^"')\s]+)/gi :
      /\.m?js$/.test(path) ? /\b(?:from|import)\s*(?:\(\s*)?["']((?:\/|\.\.?\/)[^"']+)["']/g : null;
    if (pattern) for (const match of file(path).toString().matchAll(pattern)) add(match[1]);
  }
  return paths;
}

async function worker(site = origin) {
  const handlers = {}, assets = new Map(), writes = [];
  const cache = {
    async addAll(paths) {
      for (const path of paths) {
        assert.match(path, /^\/[^?#]*$/, 'Precached files must use clean local paths');
        assets.set(path, new Response(file(path)));
      }
    },
    async match(path) { return assets.get(path)?.clone(); },
    async put(path, response) { writes.push(path); assets.set(path, response); }
  };
  let network;
  runInNewContext(file('/sw.js').toString(), {
    URL, Response, Headers, location: { origin:site },
    self: { addEventListener(type, listener) { handlers[type] = listener; }, skipWaiting() {} },
    caches: { async open() { return cache; } },
    async fetch() {
      if (network) return network.clone();
      throw new TypeError('Offline');
    }
  }, { filename: 'web/sw.js' });
  let installed;
  handlers.install({ waitUntil(promise) { installed = promise; } });
  await installed;
  return {
    writes, assets,
    online(response) { network = response; },
    async request(path, method = 'GET', navigation = false) {
      let result;
      const request = new Request(new URL(path, site), { method });
      if (navigation) Object.defineProperty(request, 'mode', {value:'navigate'});
      handlers.fetch({ request, respondWith(promise) { result = promise; } });
      return result;
    }
  };
}

test('a local offline navigation marks only its own HTML copy, never the cache or a deployed site', async () => {
  const html = file('/').toString();
  const headers = { 'content-type':'text/html; charset=utf-8', 'content-length':'15', 'content-encoding':'gzip', 'x-content-type-options':'nosniff' };
  const sw = await worker('http://localhost:8788');
  sw.assets.set('/', new Response(html,{headers}));
  assert.equal(await (await sw.request('/')).text(),html);
  for (const page of ['/', '/?capture=1']) {
    const offline = await sw.request(page,'GET',true);
    assert.match(await offline.text(), /<html data-offline-preview /);
    assert.equal(offline.headers.get('content-encoding'), null);
    assert.equal(offline.headers.get('content-length'), null);
    assert.equal(offline.headers.get('x-content-type-options'),'nosniff');
  }
  assert.equal(await (await sw.request('/')).text(),html);
  assert.deepEqual(sw.writes,[]);
  assert.equal(await sw.request('/workspace.css','HEAD'), undefined);
  sw.online(new Response(html,{headers}));
  assert.equal(await (await sw.request('/','GET',true)).text(),html);
  const deployed = await worker();
  deployed.assets.set('/',new Response(html,{headers}));
  assert.equal(await (await deployed.request('/','GET',true)).text(),html);
});

test('offline install covers the application graph and opens the home page from shortcuts', async () => {
  const sw = await worker();
  for (const path of dependencies()) {
    const response = await sw.request(path);
    assert.ok(response?.ok, 'Unavailable offline: ' + path);
    assert.ok(file(path).equals(Buffer.from(await response.arrayBuffer())), 'Wrong cached bytes: ' + path);
  }
  const manifest = JSON.parse(file('/manifest.webmanifest'));
  for (const path of [manifest.start_url, ...manifest.shortcuts.map(item => item.url), '/?capture=1', '/index.html?view=today']) {
    assert.equal(await (await sw.request(path)).text(), file('/').toString(), path);
  }
  assert.deepEqual(sw.writes, []);
});

test('only static same-origin GETs update the cache, never query data or API responses', async () => {
  const sw = await worker();
  sw.online(new Response('private'));
  for (const path of ['/api/ops?after=1', '/api/info', '/api/blobs/example', '/notes/1', '/app.mjs?private=1',
    '/icon-source.png', 'https://other.test/app.mjs']) {
    assert.equal(await sw.request(path), undefined, path);
  }
  assert.equal(await sw.request('/index.html', 'POST'), undefined);
  for (const path of ['/?share=private', '/index.html?share=private']) {
    assert.equal(await (await sw.request(path)).text(), 'private');
  }
  assert.deepEqual(sw.writes, []);
  sw.online(new Response('new version'));
  await sw.request('/style.css');
  assert.deepEqual(sw.writes, ['/style.css']);
  sw.online(new Response('server error', { status: 503 }));
  assert.equal(await (await sw.request('/style.css')).text(), 'new version');
  sw.online(null);
  assert.equal(await (await sw.request('/?share=other')).text(), file('/').toString());
  assert.equal(await (await sw.request('/index.html')).text(), file('/').toString());
  assert.ok([...sw.assets.keys()].every(key => !key.includes('?') && !key.startsWith('/api/')));
});
