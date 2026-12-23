# IvritCards — Hebrew vocabulary PWA

A phone-first, offline-capable Progressive Web App for learning common Hebrew words with flashcards, pictures, your own short videos and labelled photos.

## What it does

- **1000 most common Hebrew words** bundled locally with English meaning, part of speech, category and level. Includes household nouns like `שולחן` (table), `כיור` (sink) and `דלת` (door).
- **Nouns first, then verbs, then other words** lesson planning. The `verbs-first` and `mixed` priorities are also available.
- **Quick known/ignore marking** in the 1000-word list, plus search and category/status filters.
- **25-word lessons** with flashcards:
  - Hebrew prompt, reveal English + transliteration + example + verb forms.
  - Curated present-tense forms for common lamed verbs (e.g. `ללכת` → `הולך / הולכת / הולכים / הולכות`) with I / you / he / she examples.
  - Grade buttons: **Again**, **Good**, **Know it**, **Ignore**.
- **Optional AI lesson planner** using any cheap OpenAI-compatible chat-completions endpoint (OpenRouter by default). The AI receives only the candidate word list (Hebrew, English, category), picks 25 easy-to-visualise words and suggests emoji/media queries. If no API key is set, the app uses a local picker instead.
- **Library / review list** of learned, ignored, learning, known and custom words. `Revive` puts a word back into Learning; `Review 25` builds a lesson from learned/ignored/learning words.
- **Add your own words**, including optional lamed verb forms.
- **Add photos and short videos** from your phone camera or gallery; media is stored locally in IndexedDB.
- **Photo lab**: take or choose a photo, choose a Hebrew/English word, tap the photo to place a label marker. Label several objects on one photo; each marker is shown on that word's flashcard.
- **Optional AI photo label suggestions** using a vision-capable model (same AI settings).
- **Change picture** on every flashcard: open 4 proposed Wikimedia Commons pictures, ask for **another 4**, choose one, switch to emoji, or take/choose your own photo or short video directly from the picker.
- **Small pictures via Wikimedia Commons** (optional, network): when a word has no custom media and auto-images is enabled, a small thumbnail is fetched and cached as its remote URL. (Openverse anonymous search is now limited to ~10 searches/day per IP, so Wikimedia Commons is the keyless default.)
- **Export/import JSON** for text data and progress. Binary media stays in the browser's IndexedDB on that device.

## Quick start

Node is needed for the tiny static dev server. In this environment Node may live under nvm; `scripts/verify.sh` finds it automatically.

```sh
node server.mjs
# open http://127.0.0.1:4173/
```

On a phone on the same Wi-Fi for local testing:

```sh
HOST=0.0.0.0 node server.mjs
# open http://<your-computer-lan-ip>:4173/ on the phone
```

Note that **PWA installation and camera/service-worker access on phones require HTTPS** (or localhost). For real phone use, deploy the static files to any HTTPS static host (GitHub Pages, Cloudflare Pages, Netlify, etc.) or use an HTTPS tunnel. No build step is required: `index.html`, `css/`, `js/`, `icons/`, `manifest.webmanifest` and `sw.js` are the whole app.

## AI settings

Open **Settings** in the app:

- **Base URL**: `https://openrouter.ai/api/v1` (or another OpenAI-compatible base URL, e.g. local Ollama/LM Studio `/v1`).
- **Model**: default `deepseek/deepseek-v4.1-flash-1214` — cheap and supports text + image input.
- **Reasoning effort**: default `low` (OpenRouter accepts `max`, `high`, `low`, `none`; `default` omits the field and lets the provider choose). DeepSeek 1214 defaults to `high` if omitted, so `low` is sent explicitly for cheap lesson planning.
- **API key**: stored in this browser's local storage; sent only to the configured endpoint.
- **Auto images**: toggles Wikimedia Commons thumbnail lookup for cards without custom media.

The default OpenRouter URL with no API key uses the local lesson picker — nothing is sent over the network.

## Deploying to GitHub Pages

Publishing uses a dedicated **`public`** branch so `main` and test branches can keep tests, scripts and docs without serving them:

- `main` — development branch: app, tests, `server.mjs`, scripts, docs.
- `public` — deployable static app shell only (`index.html`, `manifest.webmanifest`, `sw.js`, `css/`, `js/`, `icons/`, `.nojekyll`, `LICENSE`).

GitHub Pages source should be **Deploy from a branch → `public` → `/ (root)`**. After changing the app on `main` and passing verification, publish with:

```sh
bash scripts/publish.sh
```

The script syncs only the app shell files to `public`, commits and pushes; GitHub Pages then redeploys automatically. The app URL is `https://<user>.github.io/langorek/`.

## Install on phone

1. Serve the app over HTTPS.
2. Open it in Chrome/Safari on the phone.
3. Tap the always-visible **📲 Install** button in the top bar. If the browser offers a native install prompt it opens that; otherwise the app shows step-by-step instructions for iPhone Safari, Android Chrome, desktop or Firefox.
4. You can also use the browser menu: **Install app** / **Add to Home Screen** (iOS Safari: Share → Add to Home Screen).
5. The service worker caches the app shell so it opens offline; words/progress live in localStorage and media in IndexedDB.

## Verification

Run all checks (syntax, unit tests, PWA/static checks and headless-browser smoke test):

```sh
bash scripts/verify.sh
```

Or individually:

```sh
node --test tests/domain.test.mjs tests/server.test.mjs tests/pwa.test.mjs
node scripts/browser-smoke.mjs
```

The browser smoke test launches the cached Playwright Chromium headless shell if present (or set `CHROME=/path/to/chrome`). It uses a local mock OpenAI-compatible endpoint and verifies service-worker registration, cached shell, offline reload, 25-word local and AI lesson generation, reveal/grading, lamed verb forms, custom words, Photo lab marker saving into IndexedDB and settings persistence.

## Project layout

```
index.html                mobile app shell
manifest.webmanifest      PWA manifest (standalone, icons)
sw.js                     offline app-shell service worker
css/styles.css            mobile-first styles
js/app.js                 UI, rendering and interactions
js/domain.js              pure lesson/progress/media logic
js/store.js               localStorage state + IndexedDB media blobs
js/ai.js                  OpenAI-compatible lesson + vision label calls
js/media.js               Wikimedia Commons thumbnail lookup + file helpers
js/visuals.js             emoji hints + curated lamed verb forms
js/frequency-data.js      bundled top-1000 Hebrew frequency list
icons/                    generated PWA icons
server.mjs                tiny static dev server
tests/                    node:test unit/static/PWA tests
scripts/verify.sh         verification entry point
scripts/publish.sh        sync app shell to the public Pages branch
scripts/browser-smoke.mjs headless Chromium end-to-end check
```

## Attribution

The bundled frequency list (1000 Hebrew words with English, part of speech and CEFR-like level) is based on Lenguia's "1000 Most Common Hebrew Words" list. Emoji/visual hints and curated verb forms are local teaching aids.

App icon artwork uses the Microsoft Fluent Emoji "Books" graphic (MIT License, Microsoft Corporation); the source SVG and license are in `icons/source/`.
