import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../server.mjs';

const ROOT = path.dirname(fileURLToPath(new URL('../package.json', import.meta.url)));

function findChrome() {
  if (process.env.CHROME && existsSync(process.env.CHROME)) return process.env.CHROME;
  const base = path.join(process.env.HOME || '', '.cache', 'ms-playwright');
  if (!existsSync(base)) return null;
  const entries = readdirSync(base).sort().reverse();
  for (const entry of entries) {
    const candidates = [
      path.join(base, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
      path.join(base, entry, 'chrome-linux64', 'chrome'),
      path.join(base, entry, 'chrome-linux', 'chrome'),
    ];
    for (const candidate of candidates) if (existsSync(candidate)) return candidate;
  }
  return null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function startMockAiServer() {
  return new Promise((resolve) => {
    let lastRequest = null;
    const server = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        try {
          const payload = JSON.parse(body || '{}');
          lastRequest = payload;
          const userText = payload.messages?.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n') || '';
          const ids = [...new Set([...userText.matchAll(/"id":"((?:freq|custom)-[^"]+)"/g)].map((m) => m[1]))].slice(0, 25);
          const words = ids.map((id, index) => ({
            id,
            emoji: '🧪',
            mediaType: 'image',
            mediaQuery: 'mock visual query',
            transliteration: `test-${index}`,
            exampleHebrew: 'אני הולך',
            exampleEnglish: 'I go',
            infinitive: 'ללכת',
            presentMasculine: 'הולך',
            presentFeminine: 'הולכת',
            presentMasculinePlural: 'הולכים',
            presentFemininePlural: 'הולכות',
          }));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ words }) } }] }));
        } catch (error) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: String(error?.message || error) } }));
        }
      });
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, getLastRequest: () => lastRequest }));
  });
}

class CDP {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.handlers = new Map();
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', () => reject(new Error(`CDP websocket failed: ${this.wsUrl}`)), { once: true });
    });
    this.ws.addEventListener('message', (event) => {
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg.id) {
        const pending = this.pending.get(msg.id);
        if (!pending) return;
        this.pending.delete(msg.id);
        if (msg.error) pending.reject(new Error(`${pending.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
        else pending.resolve(msg.result);
      } else if (msg.method) {
        for (const handler of this.handlers.get(msg.method) || []) handler(msg.params);
      }
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 15000);
      this.pending.set(id, {
        method,
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(handler);
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function launchChrome(chromePath, userDir) {
  const args = [
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--disable-component-update',
    '--no-first-run',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDir}`,
    '--window-size=390,844',
    'about:blank',
  ];
  const proc = spawn(chromePath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Chrome did not expose DevTools port. stderr:\n${stderr.slice(0, 2000)}`)), 15000);
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
    proc.on('error', (error) => { clearTimeout(timer); reject(error); });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early with code ${code}. stderr:\n${stderr.slice(0, 2000)}`));
    });
  });
  proc.removeAllListeners('exit');
  return { proc, port, stderr: () => stderr };
}

async function findPageTarget(port) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page');
      if (page?.webSocketDebuggerUrl) return page;
    } catch {}
    await sleep(100);
  }
  throw new Error('Could not find a CDP page target');
}

async function main() {
  const chromePath = findChrome();
  if (!chromePath) throw new Error('No Chrome/Chromium binary found. Set CHROME=/path/to/chrome.');
  const userDir = mkdtempSync(path.join(tmpdir(), 'ivritcards-smoke-'));
  const { server, url } = await startServer({ root: ROOT, port: 0, host: '127.0.0.1' });
  const mockAi = await startMockAiServer();
  let chrome;
  let cdp;
  const consoleErrors = [];
  const pictureRequests = [];
  try {
    chrome = await launchChrome(chromePath, userDir);
    const target = await findPageTarget(chrome.port);
    cdp = new CDP(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('DOM.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    cdp.on('Runtime.exceptionThrown', (params) => {
      consoleErrors.push(params?.exceptionDetails?.text || 'runtime exception');
    });
    cdp.on('Page.javascriptDialogOpening', () => {
      cdp.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*api.wikimedia.org*', requestStage: 'Request' }] });
    cdp.on('Fetch.requestPaused', (params) => {
      (async () => {
        try {
          if (params.request.method === 'OPTIONS') {
            await cdp.send('Fetch.fulfillRequest', {
              requestId: params.requestId,
              responseCode: 204,
              responseHeaders: [
                { name: 'Access-Control-Allow-Origin', value: '*' },
                { name: 'Access-Control-Allow-Headers', value: 'accept, content-type' },
                { name: 'Access-Control-Allow-Methods', value: 'GET, OPTIONS' },
              ],
            });
            return;
          }
          const url = new URL(params.request.url);
          const q = url.searchParams.get('q') || '';
          const limit = Math.max(1, Math.min(12, Number(url.searchParams.get('limit') || '12')));
          pictureRequests.push({ q, limit });
          const pages = Array.from({ length: limit }, (_, i) => {
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="250" height="200"><rect width="100%" height="100%" fill="hsl(${(i * 37) % 360},60%,55%)"/><text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" font-size="48" fill="white">${i + 1}</text></svg>`;
            return {
              id: `${q}-${i}`,
              title: `File:${q} picture #${i + 1}.jpg`,
              description: 'test picture',
              thumbnail: { mimetype: 'image/svg+xml', width: 250, height: 200, url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` },
            };
          });
          await cdp.send('Fetch.fulfillRequest', {
            requestId: params.requestId,
            responseCode: 200,
            responseHeaders: [
              { name: 'Content-Type', value: 'application/json' },
              { name: 'Access-Control-Allow-Origin', value: '*' },
            ],
            body: Buffer.from(JSON.stringify({ pages })).toString('base64'),
          });
        } catch {
          try { await cdp.send('Fetch.continueRequest', { requestId: params.requestId }); } catch {}
        }
      })();
    });

    const evaluate = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (result.exceptionDetails) {
        throw new Error(`Page evaluation failed: ${result.exceptionDetails.exception?.description || result.exceptionDetails.text}`);
      }
      return result.result.value;
    };
    const waitFor = async (expression, timeout = 10000, label = expression) => {
      const deadline = Date.now() + timeout;
      let lastError;
      while (Date.now() < deadline) {
        try {
          if (await evaluate(`(async()=>{ try { return Boolean(${expression}); } catch { return false; } })()`)) return;
        } catch (error) {
          lastError = error;
        }
        await sleep(60);
      }
      throw new Error(`Timed out waiting for ${label}${lastError ? ` (${lastError.message})` : ''}`);
    };
    const click = async (selector) => {
      const ok = await evaluate(`(()=>{ const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
      assert.equal(ok, true, `missing clickable element: ${selector}`);
    };
    const setInput = async (selector, value) => {
      const ok = await evaluate(`(()=>{ const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
      assert.equal(ok, true, `missing input: ${selector}`);
    };
    const getState = async () => evaluate(`JSON.parse(localStorage.getItem('ivritcards.state.v1') || '{}')`);

    await cdp.send('Page.navigate', { url });
    await waitFor("document.readyState === 'complete'", 10000, 'page load');
    await waitFor("document.querySelector('.brand-cards')?.textContent === 'Cards' && document.querySelector('#main .panel')", 10000, 'app render');

    assert.match(await evaluate('document.title'), /IvritCards/);
    assert.equal(await evaluate("document.querySelector('link[rel=manifest]')?.getAttribute('href')"), './manifest.webmanifest');
    assert.equal(await evaluate("document.querySelectorAll('.tab-btn').length"), 5);
    assert.equal(await evaluate("(()=>{ const b = document.getElementById('install-btn'); return Boolean(b && !b.hidden && b.textContent.includes('Install') && !b.disabled); })()"), true, 'install button should be visible before install');

    // Service worker registration and control.
    const swActive = await evaluate(`(async()=>{ if (!('serviceWorker' in navigator)) return false; const reg = await navigator.serviceWorker.ready; return Boolean(reg && reg.active); })()`);
    assert.equal(swActive, true, 'service worker should become active');
    const cacheNames = await evaluate(`caches.keys()`);
    assert.ok(cacheNames.includes('ivritcards-shell-v4'), 'app shell cache should exist');
    await waitFor("!!navigator.serviceWorker.controller", 8000, 'service worker controller');

    // Words list: search, quick mark known, mark ignored.
    await click('[data-nav="words"]');
    await waitFor("document.querySelectorAll('.word-row').length > 0", 8000, 'word rows');
    const initialRows = await evaluate("document.querySelectorAll('.word-row').length");
    assert.ok(initialRows >= 20, 'expected a paginated list of words');
    await setInput('#words-search', 'table');
    await waitFor("document.querySelector('.word-row .word-hebrew')?.textContent.includes('שולחן')", 5000, 'search result table');
    await click('.word-row [data-action="mark-known"]');
    await waitFor(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); return Object.values(s.wordState || {}).some(x => x.status === 'known'); })()`, 5000, 'known word persisted');

    await setInput('#words-search', 'door');
    await waitFor("document.querySelector('.word-row .word-hebrew')?.textContent.includes('דלת')", 5000, 'search result door');
    await click('.word-row [data-action="mark-ignore"]');
    await waitFor(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); const door = Object.entries(s.wordState || {}).find(([k,v]) => v.status === 'ignored'); return Boolean(door); })()`, 5000, 'ignored word persisted');

    // Library: ignored list and revive action.
    await click('[data-nav="library"]');
    await waitFor("document.querySelector('.chip')", 5000, 'library filters');
    await evaluate(`(()=>{ const b = [...document.querySelectorAll('.chip')].find(x => x.textContent.startsWith('Ignored')); b?.click(); })()`);
    await waitFor("document.querySelector('.word-row .word-hebrew')?.textContent.includes('דלת')", 5000, 'ignored door in library');
    await click('.word-row [data-action="revive"]');
    await waitFor(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); return Object.values(s.wordState || {}).some(x => x.status === 'learning'); })()`, 5000, 'revived word learned?');

    // Study: prepare 25-word local lesson, reveal, grade.
    await click('[data-nav="study"]');
    await waitFor("document.querySelector('[data-action=\"prepare-lesson\"]')", 5000, 'prepare lesson button');
    await click('[data-action="prepare-lesson"]');
    await waitFor("document.querySelector('.flashcard .card-hebrew')", 12000, 'first flashcard');
    let stateLesson = (await getState()).lesson;
    assert.equal(stateLesson.wordIds.length, 25, 'lesson should have 25 words');
    assert.equal(stateLesson.wordIds.length, new Set(stateLesson.wordIds).size, 'lesson words must be unique');
    const firstCardHebrew = await evaluate("document.querySelector('.card-hebrew').textContent.trim()");
    assert.ok(firstCardHebrew.length > 0);
    assert.equal(await evaluate("Boolean(document.querySelector('.card-answer'))"), false, 'answer hidden before reveal');
    await click('[data-action="reveal"]');
    await waitFor("Boolean(document.querySelector('.card-answer'))", 5000, 'answer reveal');
    assert.ok(await evaluate("document.querySelector('.card-english').textContent.trim().length > 0"));
    await click('[data-action="grade"][data-grade="good"]');
    await waitFor(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); return (s.lesson?.completed || []).length >= 1; })()`, 5000, 'grade persisted');
    assert.equal(await evaluate("Boolean(document.querySelector('.card-hebrew'))"), true, 'next flashcard should render');
    await click('[data-action="exit-session"]');
    await waitFor("Boolean(document.querySelector('[data-action=\"prepare-lesson\"]'))", 5000, 'study overview after exit');

    // Add custom word.
    await click('[data-nav="add"]');
    await waitFor("Boolean(document.querySelector('#add-word-form'))", 5000, 'add word form');
    await setInput('#add-word-form [name="hebrew"]', 'בדיקה');
    await setInput('#add-word-form [name="english"]', 'test word');
    await setInput('#add-word-form [name="transliteration"]', 'bdika');
    await setInput('#add-word-form [name="emoji"]', '🧪');
    await evaluate("document.querySelector('#add-word-form').requestSubmit()");
    await waitFor(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); return (s.customWords || []).some(w => w.hebrew === 'בדיקה' && w.english === 'test word'); })()`, 5000, 'custom word persisted');

    // Add a custom lamed verb with present-tense forms and verify the card renders them.
    await setInput('#add-word-form [name="hebrew"]', 'ללכת');
    await setInput('#add-word-form [name="english"]', 'to go');
    await setInput('#add-word-form [name="category"]', 'verb');
    await setInput('#add-word-form [name="infinitive"]', 'ללכת');
    await setInput('#add-word-form [name="presentMasc"]', 'הולך');
    await setInput('#add-word-form [name="presentFem"]', 'הולכת');
    await setInput('#add-word-form [name="presentMascPlural"]', 'הולכים');
    await setInput('#add-word-form [name="presentFemPlural"]', 'הולכות');
    await evaluate("document.querySelector('#add-word-form').requestSubmit()");
    await waitFor(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); return (s.customWords || []).some(w => w.hebrew === 'ללכת' && w.category === 'verb'); })()`, 5000, 'custom verb persisted');

    await click('[data-nav="library"]');
    await waitFor("Boolean(document.querySelector('.chip'))", 5000, 'library chips');
    await evaluate(`(()=>{ const b = [...document.querySelectorAll('.chip')].find(x => x.textContent.startsWith('Custom')); b?.click(); })()`);
    await waitFor("(()=>[...document.querySelectorAll('.word-row .word-hebrew')].some(x => x.textContent.trim() === 'ללכת'))()", 5000, 'custom verb in library');
    await evaluate(`(()=>{ const row = [...document.querySelectorAll('.word-row')].find(r => r.querySelector('.word-hebrew')?.textContent.trim() === 'ללכת'); row.querySelector('[data-action="study-word"]').click(); })()`);
    await waitFor("document.querySelector('.flashcard .card-hebrew')?.textContent.trim() === 'ללכת'", 12000, 'custom verb first card');
    await click('[data-action="reveal"]');
    await waitFor("Boolean(document.querySelector('.form-box'))", 5000, 'verb forms rendered');
    const formsText = await evaluate("document.querySelector('.flashcard').innerText");
    for (const expected of ['infinitive', 'ללכת', 'הולך', 'הולכת', 'הולכים', 'הולכות', 'אני הולך', 'היא הולכת']) {
      assert.ok(formsText.toLowerCase().includes(expected.toLowerCase()), `verb card should render ${expected}`);
    }
    await click('[data-action="exit-session"]');
    await waitFor("Boolean(document.querySelector('[data-action=\"prepare-lesson\"]'))", 5000, 'study overview after verb check');

    await click('[data-nav="add"]');
    await waitFor("Boolean(document.querySelector('#add-word-form'))", 5000, 'add view again');

    // Photo lab: upload photo, choose word, place marker, save to IndexedDB + metadata.
    const iconPath = path.join(ROOT, 'icons', 'icon-192.png');
    const root = await cdp.send('DOM.getDocument', { depth: -1 });
    const photoInput = await cdp.send('DOM.querySelector', { nodeId: root.root.nodeId, selector: '#photo-input' });
    assert.ok(photoInput.nodeId, 'photo input must exist');
    await cdp.send('DOM.setFileInputFiles', { files: [iconPath], nodeId: photoInput.nodeId });
    await evaluate(`document.getElementById('photo-input').dispatchEvent(new Event('change', { bubbles: true }))`);
    await waitFor("Boolean(document.querySelector('#photo-stage-img'))", 8000, 'photo preview');
    await setInput('#photo-word-search', 'דלת');
    await waitFor(`(()=>{ const input = document.getElementById('photo-word-search'); const list = input?.closest('label')?.nextElementSibling; return [...(list?.querySelectorAll('.picker-item') || [])].some(x => x.textContent.includes('דלת')); })()`, 5000, 'photo word picker result');
    await evaluate(`(()=>{ const input = document.getElementById('photo-word-search'); const list = input.closest('label').nextElementSibling; list.querySelector('.picker-item').click(); })()`);
    await waitFor("document.querySelector('.selected-word')?.textContent.includes('דלת')", 5000, 'selected word for photo');
    await evaluate(`(()=>{ const img = document.getElementById('photo-stage-img'); const r = img.getBoundingClientRect(); img.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: r.left + r.width * 0.5, clientY: r.top + r.height * 0.5 })); })()`);
    await waitFor("Boolean(document.querySelector('.photo-marker'))", 5000, 'photo marker');
    await click('[data-action="save-photo"]');
    await waitFor(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); return (s.media || []).some(m => m.wordId && m.hotspot && m.blobId); })()`, 8000, 'photo media metadata');
    const mediaRecord = await evaluate(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); return (s.media || []).find(m => m.hotspot); })()`);
    assert.ok(mediaRecord && mediaRecord.hotspot.x > 0 && mediaRecord.hotspot.x < 100);
    const blobOk = await evaluate(`(async()=>{ const id = ${JSON.stringify(mediaRecord.blobId)}; return await new Promise((resolve) => { const req = indexedDB.open('ivritcards-media', 1); req.onerror = () => resolve(false); req.onsuccess = () => { const db = req.result; try { const tx = db.transaction('blobs', 'readonly'); const get = tx.objectStore('blobs').get(id); get.onsuccess = () => resolve(Boolean(get.result && get.result.size > 0)); get.onerror = () => resolve(false); } catch { resolve(false); } }; }); })()`);
    assert.equal(blobOk, true, 'photo blob should be stored in IndexedDB');

    // Settings renders and saves; then the AI lesson planner uses the configured endpoint.
    await click('[data-nav="settings"]');
    await waitFor("Boolean(document.querySelector('#settings-form'))", 5000, 'settings form');
    assert.equal(await evaluate("document.querySelector('#settings-form [name=\"aiModel\"]').value"), 'deepseek/deepseek-v4.1-flash-1214');
    assert.equal(await evaluate("document.querySelector('#settings-form [name=\"aiReasoningEffort\"]').value"), 'low');
    await click('[data-action="show-install-help"]');
    await waitFor("document.getElementById('install-modal')?.open", 5000, 'install instructions modal');
    assert.match(await evaluate("document.getElementById('install-modal').innerText"), /Install/i);
    await click('[data-action="close-install-modal"]');
    await waitFor("!document.getElementById('install-modal').open", 5000, 'install instructions modal closed');
    await setInput('#settings-form [name="aiBaseUrl"]', `http://127.0.0.1:${mockAi.port}/v1`);
    await setInput('#settings-form [name="aiKey"]', 'test-key');
    await evaluate("document.querySelector('#settings-form').requestSubmit()");
    await waitFor(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); return s.settings?.aiModel === 'deepseek/deepseek-v4.1-flash-1214' && s.settings?.aiReasoningEffort === 'low' && s.settings?.aiKey === 'test-key' && s.settings?.aiBaseUrl.includes('/v1'); })()`, 5000, 'settings persisted');

    await click('[data-nav="study"]');
    await waitFor("Boolean(document.querySelector('[data-action=\"prepare-lesson\"]'))", 5000, 'study AI lesson button');
    await click('[data-action="prepare-lesson"]');
    await waitFor(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); return s.lesson?.usedAi === true && s.lesson?.source === 'ai' && s.lesson?.wordIds?.length === 25; })()`, 12000, 'AI lesson created');
    const aiRequest = mockAi.getLastRequest();
    assert.equal(aiRequest.model, 'deepseek/deepseek-v4.1-flash-1214');
    assert.equal(aiRequest.reasoning?.effort, 'low');
    await waitFor("document.querySelector('.flashcard .card-hebrew')", 8000, 'AI lesson card');
    const aiLesson = await evaluate(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); const id = s.lesson.wordIds[0]; return { wordId: id, usedAi: s.lesson.usedAi, source: s.lesson.source, detail: s.wordDetails[id] || null }; })()`);
    assert.equal(aiLesson.usedAi, true);
    assert.equal(aiLesson.source, 'ai');
    assert.match(aiLesson.detail.transliteration, /^test-\d+$/);
    assert.equal(aiLesson.detail.forms.present.feminineSingular, 'הולכת');
    await click('[data-action="reveal"]');
    await waitFor("Boolean(document.querySelector('.card-answer'))", 5000, 'AI lesson answer');
    assert.ok((await evaluate("document.querySelector('.flashcard').innerText")).includes(aiLesson.detail.transliteration));

    // Change-picture picker: 4 proposals, another 4, choose one, then emoji fallback.
    await click('[data-action="open-picture-picker"]');
    await waitFor("document.getElementById('media-modal')?.open && document.querySelectorAll('#media-modal .picture-proposal').length === 4", 8000, '4 picture proposals');
    const pickerControls = await evaluate(`(()=>{ const m = document.getElementById('media-modal'); return { photo: !!m.querySelector('#picker-photo-input'), gallery: !!m.querySelector('#picker-gallery-input'), video: !!m.querySelector('#picker-video-input'), videoGallery: !!m.querySelector('#picker-video-gallery-input'), more: !!m.querySelector('[data-action="more-picture-proposals"]') }; })()`);
    assert.deepEqual(pickerControls, { photo: true, gallery: true, video: true, videoGallery: true, more: true });
    assert.ok(pictureRequests.some((r) => r.limit === 12), 'picker should request up to 12 proposals at once');
    const requestsBeforeMore = pictureRequests.length;
    await click('[data-action="more-picture-proposals"]');
    await waitFor("document.querySelectorAll('#media-modal .picture-proposal').length === 4 && [...document.querySelectorAll('#media-modal .picture-proposal')].some(x => x.textContent.includes('#5'))", 8000, 'another 4 proposals');
    assert.equal(pictureRequests.length, requestsBeforeMore, 'another 4 should reuse cached proposals without another request');
    await click('#media-modal .picture-proposal');
    await waitFor(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); const d = s.wordDetails[${JSON.stringify(aiLesson.wordId)}]; return d?.mediaPreference === 'remote' && Boolean(d?.remoteImage?.query); })()`, 5000, 'remote picture chosen');
    await waitFor("!document.getElementById('media-modal').open", 5000, 'media modal closed after choosing picture');
    await click('[data-action="open-picture-picker"]');
    await waitFor("document.getElementById('media-modal')?.open && document.querySelectorAll('#media-modal .picture-proposal').length === 4", 8000, 'picture picker reopened');
    await click('[data-action="use-emoji-picture"]');
    await waitFor(`(()=>{ const s = JSON.parse(localStorage.getItem('ivritcards.state.v1')); return s.wordDetails[${JSON.stringify(aiLesson.wordId)}]?.mediaPreference === 'emoji'; })()`, 5000, 'emoji picture preference');
    await waitFor("!document.getElementById('media-modal').open", 5000, 'media modal closed after emoji');
    await click('[data-action="exit-session"]');

    // PWA offline reload: service worker should serve the app shell.
    await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await cdp.send('Page.reload', { ignoreCache: false });
    await waitFor("document.readyState === 'complete' && Boolean(document.querySelector('.brand-cards')) && Boolean(document.querySelector('#main .panel'))", 10000, 'offline PWA reload');
    assert.match(await evaluate('document.title'), /IvritCards/);
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

    assert.deepEqual(consoleErrors, [], `unexpected runtime exceptions: ${consoleErrors.join('; ')}`);
    console.log('Browser smoke passed: PWA shell, service worker, offline reload, install button/modal, DeepSeek 1214 low AI planner, 25-word local + AI lessons, lamed verb forms, custom word, Wikimedia picture proposals (4 + another 4 cached + emoji), photo lab + IndexedDB, settings.');
  } finally {
    cdp?.close();
    if (chrome?.proc) {
      chrome.proc.kill('SIGTERM');
      await sleep(100);
    }
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => mockAi.server.close(resolve));
    try { rmSync(userDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exit(1);
});
