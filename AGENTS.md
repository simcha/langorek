# Project instructions

## Verification

- Run `bash scripts/verify.sh` before reporting work done. It finds Node (including nvm installs), checks JS syntax, runs `node:test` suites and runs the headless Chromium PWA smoke test.
- Individual commands:
  - `node --test tests/domain.test.mjs tests/server.test.mjs tests/pwa.test.mjs`
  - `node scripts/browser-smoke.mjs` (set `CHROME=/path/to/chrome` if auto-detection fails)
- Done means the relevant tests, syntax checks, and browser smoke test actually pass.
- Never claim success without passing output. If no verification exists, say so explicitly.

## Project

- IvritCards: static mobile-first Hebrew vocabulary PWA in vanilla JS (no build step), served by `server.mjs`.
- App shell: `index.html`, `manifest.webmanifest`, `sw.js`, `css/styles.css`, `js/`, `icons/`.
- Pure logic lives in `js/domain.js`; browser/network helpers in `js/ai.js`, `js/media.js`, `js/store.js`.
- Bundled frequency data: `js/frequency-data.js` (top 1000 words).
- Browser smoke test uses the cached Playwright Chromium headless shell; do not add npm dependencies for testing.
