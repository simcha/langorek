import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));

async function read(rel) {
  return readFile(path.join(ROOT, rel), 'utf8');
}

test('manifest is installable, mobile friendly and all icons exist as PNGs', async () => {
  const manifest = JSON.parse(await read('manifest.webmanifest'));
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.start_url, './');
  assert.equal(manifest.scope, './');
  assert.ok(manifest.theme_color);
  assert.ok(manifest.background_color);
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  const sizes = new Set();
  for (const icon of manifest.icons) {
    sizes.add(icon.sizes);
    const file = path.join(ROOT, icon.src.replace(/^\.\//, ''));
    const info = await stat(file);
    assert.ok(info.size > 1000, `${file} should not be empty`);
    const buf = await readFile(file);
    assert.deepEqual([...buf.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47], `${file} must be a PNG`);
    const [w, h] = buf.readUInt32BE(16) === 0 ? [0, 0] : [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    assert.equal(`${w}x${h}`, icon.sizes, `${file} dimensions must match manifest`);
  }
  assert.ok(sizes.has('192x192'));
  assert.ok(sizes.has('512x512'));
  assert.ok(manifest.icons.some((i) => i.purpose === 'maskable'));
});

test('index.html has PWA hooks, mobile viewport and mobile navigation', async () => {
  const html = await read('index.html');
  assert.match(html, /<meta name="viewport"[^>]*viewport-fit=cover/);
  assert.match(html, /<meta name="theme-color" content="#0f766e">/);
  assert.match(html, /rel="manifest" href="\.\/manifest\.webmanifest"/);
  assert.match(html, /apple-mobile-web-app-capable/);
  assert.match(html, /<script type="module" src="\.\/js\/app\.js"><\/script>/);
  for (const label of ['Study', 'Words', 'Library', 'Add', 'Settings']) assert.match(html, new RegExp(label));
  assert.match(html, /id="word-modal"/);
  assert.match(html, /id="media-modal"/);
  assert.match(html, /id="install-modal"/);
  const installBtnTag = html.match(/<button id="install-btn"[^>]*>/)?.[0] || '';
  assert.ok(installBtnTag.includes('Install'), 'install button should be always visible');
  assert.ok(!installBtnTag.includes('hidden'), 'install button must not start hidden');
  assert.match(html, /id="network-badge"/);
});

test('service worker caches the whole app shell and handles navigation + offline fallback', async () => {
  const sw = await read('sw.js');
  assert.match(sw, /addEventListener\('install'/);
  assert.match(sw, /addEventListener\('activate'/);
  assert.match(sw, /addEventListener\('fetch'/);
  assert.match(sw, /caches\.match\('\.\/index\.html'\)/);
  assert.match(sw, /skipWaiting/);
  assert.match(sw, /clients\.claim/);
  const shellMatch = sw.match(/const APP_SHELL = \[([\s\S]*?)\];/);
  assert.ok(shellMatch, 'APP_SHELL list missing');
  const entries = [...shellMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(entries.includes('./'));
  assert.ok(entries.includes('./index.html'));
  assert.ok(entries.includes('./js/frequency-data.js'));
  for (const entry of entries) {
    const rel = entry === './' ? 'index.html' : entry.replace(/^\.\//, '');
    const info = await stat(path.join(ROOT, rel));
    assert.ok(info.isFile(), `cached file missing: ${entry}`);
  }
});

test('app source wires the requested features', async () => {
  const app = await read('js/app.js');
  for (const snippet of [
    'prepareLesson',
    'renderSession',
    'Photo lab',
    'mark-known',
    'startReviewLesson',
    'requestPhotoLabelSuggestions',
    'openPicturePicker',
    'openInstallModal',
    'handleInstallClick',
    'show-install-help',
    'Add to Home Screen',
    'aiReasoningEffort',
    'more-picture-proposals',
    'chooseRemoteImage',
    'picker-photo-input',
    'picker-video-input',
    'use-emoji-picture',
    'mediaPreference',
    'saveMediaToWord',
    'savePhotoLab',
    'serviceWorker.register',
    'word-modal',
    'export-data',
    'import-file',
  ]) {
    assert.ok(app.includes(snippet), `app.js missing ${snippet}`);
  }
  const html = await read('index.html');
  assert.ok(html.includes('id="main"'));
  const css = await read('css/styles.css');
  for (const cls of ['.tabbar', '.flashcard', '.media-frame', '.hotspot', '.photo-canvas', '.word-row']) {
    assert.ok(css.includes(cls), `styles.css missing ${cls}`);
  }
});

test('README documents setup, phone use, AI and verification', async () => {
  const readme = await read('README.md');
  for (const text of ['node server.mjs', 'scripts/verify.sh', 'OpenRouter', 'Photo lab', '1000', 'HTTPS']) {
    assert.ok(readme.includes(text), `README missing ${text}`);
  }
});
