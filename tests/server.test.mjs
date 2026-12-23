import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, resolveSafePath } from '../server.mjs';

const ROOT = path.dirname(fileURLToPath(new URL('../server.mjs', import.meta.url)));

test('static server serves the PWA shell with correct MIME types', async (t) => {
  const { server, url } = await startServer({ root: ROOT, port: 0, host: '127.0.0.1' });
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const index = await fetch(url);
  assert.equal(index.status, 200);
  assert.match(index.headers.get('content-type'), /text\/html/);
  const html = await index.text();
  assert.match(html, /IvritCards/);
  assert.match(html, /manifest\.webmanifest/);
  assert.match(html, /type="module" src="\.\/js\/app\.js"/);

  const manifest = await fetch(new URL('./manifest.webmanifest', url));
  assert.equal(manifest.status, 200);
  assert.match(manifest.headers.get('content-type'), /application\/manifest\+json/);
  const parsed = await manifest.json();
  assert.equal(parsed.name, 'IvritCards — Hebrew vocabulary');
  assert.equal(parsed.display, 'standalone');

  const sw = await fetch(new URL('./sw.js', url));
  assert.equal(sw.status, 200);
  assert.match(sw.headers.get('content-type'), /javascript/);
  assert.match(sw.headers.get('service-worker-allowed') || '', /\//);
  assert.match(await sw.text(), /ivritcards-shell/);

  const js = await fetch(new URL('./js/domain.js', url));
  assert.equal(js.status, 200);
  assert.match(js.headers.get('content-type'), /javascript/);

  const icon = await fetch(new URL('./icons/icon-192.png', url));
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get('content-type'), /image\/png/);
  const bytes = new Uint8Array(await icon.arrayBuffer());
  assert.deepEqual([...bytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

  const missing = await fetch(new URL('./does-not-exist', url));
  assert.equal(missing.status, 404);

  const head = await fetch(url, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');

  const post = await fetch(url, { method: 'POST' });
  assert.equal(post.status, 405);
});

test('path resolver blocks traversal and escapes', () => {
  const root = '/tmp/ivrit-root';
  assert.equal(resolveSafePath('/', root), path.resolve(root, 'index.html'));
  assert.equal(resolveSafePath('/js/app.js?x=1', root), path.resolve(root, 'js/app.js'));
  assert.equal(resolveSafePath('/..%2fsecret.txt', root), null);
  for (const raw of ['/%2e%2e/%2e%2e/etc/passwd', '/../../etc/passwd']) {
    const resolved = resolveSafePath(raw, root);
    assert.ok(resolved === null || resolved.startsWith(path.resolve(root) + path.sep), `${raw} escaped root as ${resolved}`);
  }
  assert.equal(resolveSafePath('/..%2f..%2fetc%2fpasswd', root), null);
});
