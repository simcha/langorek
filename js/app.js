import { FREQUENCY_WORDS } from './frequency-data.js';
import * as D from './domain.js';
import * as Store from './store.js';
import * as AI from './ai.js';
import * as Media from './media.js';
import { curatedDetails } from './visuals.js';

let state = Store.loadState();
state.createdAt = state.createdAt || Date.now();

const ui = {
  view: 'study',
  session: false,
  reveal: false,
  aiBusy: false,
  lessonError: '',
  words: { query: '', category: 'all', status: 'all', limit: 80 },
  library: { filter: 'learned', limit: 80 },
  add: {
    mediaWordQuery: '',
    mediaWordId: null,
    mediaBlob: null,
    mediaUrl: null,
    mediaType: null,
    mediaCaption: '',
    photoBlob: null,
    photoUrl: null,
    photoHotspots: [],
    photoWordId: null,
    photoWordQuery: '',
    photoCaption: '',
    photoSuggestions: [],
    photoAiBusy: false,
  },
  picturePicker: {
    wordId: null,
    query: '',
    page: 1,
    images: [],
    allImages: [],
    loading: false,
    hasMore: false,
    error: '',
    message: '',
  },
  settingsMessage: '',
};

const mediaUrls = new Map(); // blobId -> object URL
const pendingMediaUrls = new Set();
const pendingRemoteImages = new Set();
const failedRemoteImages = new Set();
let deferredInstallPrompt = null;
let toastTimer = null;
let prepareLessonRun = 0;
let picturePickerRun = 0;

const $main = () => document.getElementById('main');
const $modal = () => document.getElementById('word-modal');
const $mediaModal = () => document.getElementById('media-modal');
const $installModal = () => document.getElementById('install-modal');

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

function allWords() {
  return D.getAllWords(FREQUENCY_WORDS, state);
}

function wordMap() {
  return new Map(allWords().map((w) => [w.id, w]));
}

function withCurated(word) {
  if (!word) return null;
  const curated = curatedDetails(word);
  return {
    ...word,
    emoji: word.emoji || curated.emoji,
    forms: word.forms || curated.forms,
  };
}

function getWordForDisplay(id) {
  return withCurated(wordMap().get(id));
}

function activeLesson() {
  return state.lesson && !state.lesson.finishedAt && Array.isArray(state.lesson.queue) && state.lesson.queue.length > 0;
}

function isAiConfigured(settings = state.settings) {
  if (!settings.aiBaseUrl || !settings.aiModel) return false;
  if (String(settings.aiKey || '').trim()) return true;
  return !/openrouter\.ai/i.test(String(settings.aiBaseUrl));
}

function save() {
  Store.saveState(state);
}

function commit() {
  save();
  render();
}

function showToast(message, type = '') {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.className = `toast ${type}`.trim();
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
}

function speakHebrew(text) {
  if (!text || !('speechSynthesis' in window)) {
    showToast('Speech synthesis is not available on this device', 'error');
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'he-IL';
    utter.rate = 0.85;
    const voices = window.speechSynthesis.getVoices?.() || [];
    const hebrew = voices.find((v) => /^he/i.test(v.lang));
    if (hebrew) utter.voice = hebrew;
    window.speechSynthesis.speak(utter);
  } catch {
    showToast('Could not play audio', 'error');
  }
}

function statusPill(status) {
  const label = status.charAt(0).toUpperCase() + status.slice(1);
  return `<span class="pill pill-${esc(status)}">${esc(label)}</span>`;
}

function categoryPill(category) {
  return `<span class="pill pill-${esc(category)}">${esc(category)}</span>`;
}

function formatRank(word) {
  if (word.custom) return 'custom';
  return word.rank ? `#${word.rank}` : '—';
}

function lessonProgressPct(lesson) {
  if (!lesson || !lesson.wordIds?.length) return 0;
  return Math.round((lesson.completed.length / lesson.wordIds.length) * 100);
}

function render() {
  const main = $main();
  if (!main) return;
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    const active = btn.dataset.nav === ui.view;
    btn.classList.toggle('active', active);
    if (active) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
  if (ui.view === 'study') {
    if (ui.session && activeLesson()) renderSession(main);
    else renderStudy(main);
  } else if (ui.view === 'words') renderWords(main);
  else if (ui.view === 'library') renderLibrary(main);
  else if (ui.view === 'add') renderAdd(main);
  else if (ui.view === 'settings') renderSettings(main);
}

// ---------- Study overview ----------

function renderStudy(main) {
  const words = allWords();
  const counts = D.countByStatus(words, state);
  const active = activeLesson();
  const lesson = state.lesson;
  const aiReady = isAiConfigured();
  const priority = state.settings.priority || 'nouns-first';
  const size = state.settings.lessonSize || 25;
  const busy = ui.aiBusy;

  main.innerHTML = `
    <div class="hero">
      <h1>Learn Hebrew that sticks</h1>
      <p>Start with everyday nouns, then lamed verbs, then the rest of the 1000 most useful words — with pictures, your own photos and short videos.</p>
    </div>

    <section class="panel">
      <div class="stats-grid">
        <div class="stat"><strong>${counts.new}</strong><span>New</span></div>
        <div class="stat"><strong>${counts.learning}</strong><span>Learning</span></div>
        <div class="stat"><strong>${counts.learned}</strong><span>Learned</span></div>
        <div class="stat"><strong>${counts.known + counts.ignored}</strong><span>Known + ignored</span></div>
      </div>
    </section>

    ${active ? `
      <section class="panel">
        <div class="panel-head">
          <h2>Lesson in progress</h2>
          <span class="pill pill-learning">${lesson.completed.length}/${lesson.wordIds.length}</span>
        </div>
        <div class="progress" aria-label="Lesson progress"><span style="width:${lessonProgressPct(lesson)}%"></span></div>
        <p class="hint" style="margin-top:10px">${lesson.wordIds.length - lesson.completed.length} words left in this lesson · ${lesson.usedAi ? 'AI-picked words' : 'local picker'} · priority: ${esc(lesson.priority || 'nouns-first')}</p>
        <div class="row wrap" style="margin-top:10px">
          <button class="btn grow" type="button" data-action="continue-lesson">Continue lesson</button>
          <button class="btn btn-secondary" type="button" data-action="prepare-lesson" ${busy ? 'disabled' : ''}>New lesson</button>
        </div>
      </section>
    ` : `
      <section class="panel">
        <div class="panel-head">
          <h2>Prepare a ${size}-word lesson</h2>
          ${aiReady ? '<span class="pill pill-known">AI planner</span>' : '<span class="pill">Local planner</span>'}
        </div>
        <p class="hint">${aiReady
          ? `AI will pick visual-friendly words from your unknown list using ${esc(state.settings.aiModel)}. It only sends the candidate word list, not your media.`
          : 'No AI key configured, so the built-in picker chooses the highest-priority unknown words. Add a cheap OpenAI-compatible endpoint in Settings to let AI choose easy visual words.'}</p>
        <div class="form-grid cols-2" style="margin-top:10px">
          <label class="field">Start with
            <select id="study-priority">
              <option value="nouns-first" ${priority === 'nouns-first' ? 'selected' : ''}>Nouns first, then verbs, then other</option>
              <option value="verbs-first" ${priority === 'verbs-first' ? 'selected' : ''}>Verbs first, then nouns</option>
              <option value="mixed" ${priority === 'mixed' ? 'selected' : ''}>Mixed frequency (A1 first)</option>
            </select>
          </label>
          <label class="field">Words in lesson
            <input id="study-size" type="number" min="1" max="50" value="${size}" inputmode="numeric">
          </label>
        </div>
        <button class="btn btn-wide" type="button" data-action="prepare-lesson" style="margin-top:12px" ${busy ? 'disabled' : ''}>
          ${busy ? 'Planning lesson…' : (aiReady ? 'Prepare lesson with AI' : 'Prepare lesson')}
        </button>
        ${busy ? '<p class="hint" style="margin-top:8px">Asking the planner for easy visual words…</p>' : ''}
        ${ui.lessonError ? `<p class="hint" style="margin-top:8px;color:var(--danger)">Last AI error: ${esc(ui.lessonError)}</p>` : ''}
      </section>
    `}

    ${lesson && lesson.finishedAt ? `
      <section class="panel">
        <div class="panel-head"><h2>Last lesson</h2><span class="pill pill-learned">Complete</span></div>
        <div class="kv"><span>Words in lesson</span><strong>${lesson.wordIds.length}</strong></div>
        <div class="kv"><span>Completed</span><strong>${lesson.completed.length}</strong></div>
        <div class="kv"><span>Learned</span><strong>${lesson.goodIds.length}</strong></div>
        <div class="row wrap" style="margin-top:10px">
          <button class="btn btn-secondary" type="button" data-action="start-review">Review learned / ignored</button>
        </div>
      </section>
    ` : ''}

    <section class="panel tight">
      <div class="row between wrap">
        <span class="hint">Know the basics? Quickly mark the easy words as known in the frequency list.</span>
        <button class="btn btn-ghost btn-small" type="button" data-action="goto-words">Open 1000 words</button>
      </div>
    </section>
  `;

  document.getElementById('study-priority')?.addEventListener('change', (e) => {
    state.settings.priority = e.target.value;
    save();
  });
  document.getElementById('study-size')?.addEventListener('change', (e) => {
    const val = Math.max(1, Math.min(50, Number(e.target.value) || 25));
    state.settings.lessonSize = val;
    save();
  });
}

async function prepareLesson() {
  if (ui.aiBusy) return;
  if (activeLesson() && !window.confirm('A lesson is in progress. Replace it with a new lesson?')) return;
  const priorityEl = document.getElementById('study-priority');
  const sizeEl = document.getElementById('study-size');
  const priority = priorityEl?.value || state.settings.priority || 'nouns-first';
  const size = Math.max(1, Math.min(50, Number(sizeEl?.value) || state.settings.lessonSize || 25));
  state.settings.priority = priority;
  state.settings.lessonSize = size;
  save();

  const words = allWords();
  const candidates = D.buildLessonCandidates(words, state, { priority, size, maxCandidates: 120 });
  if (!candidates.length) {
    showToast('No new words left for this priority. Try another priority or add custom words.', 'error');
    return;
  }

  const run = ++prepareLessonRun;
  ui.aiBusy = true;
  ui.lessonError = '';
  render();

  let selected = null;
  let aiDetails = {};
  let usedAi = false;
  let source = 'local';

  if (isAiConfigured()) {
    try {
      const items = await AI.requestAiLesson(state.settings, candidates, { size });
      const applied = D.applyAiLesson(items, candidates, size);
      if (applied.selected.length) {
        selected = applied.selected;
        aiDetails = applied.details;
        usedAi = true;
        source = 'ai';
      }
    } catch (error) {
      ui.lessonError = error?.message || String(error);
      showToast(`AI plan failed: ${ui.lessonError}. Using local picker.`, 'error');
    }
  }

  if (run !== prepareLessonRun) return;
  if (!selected || !selected.length) {
    selected = D.buildLocalLesson(words, state, { size, priority });
    source = 'local';
    usedAi = false;
  }
  if (!selected.length) {
    ui.aiBusy = false;
    render();
    showToast('No new words available for a lesson.', 'error');
    return;
  }

  const details = {};
  for (const word of selected) {
    const curated = curatedDetails(word);
    const ai = aiDetails[word.id] || {};
    const merged = { ...curated, ...ai };
    if (ai.forms) merged.forms = ai.forms;
    details[word.id] = merged;
  }

  D.createLesson(state, words, {
    selected,
    details,
    source,
    usedAi,
    priority,
    size,
  });
  save();
  ui.aiBusy = false;
  ui.session = true;
  ui.reveal = false;
  render();
  showToast(`Lesson ready: ${selected.length} words${usedAi ? ' (AI picked)' : ' (local picker)'}`, 'success');
}

// ---------- Study session ----------

function mediaRecordsForWord(wordId) {
  return state.media.filter((m) => m.wordId === wordId).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

function ensureMediaUrl(blobId) {
  if (!blobId || mediaUrls.has(blobId) || pendingMediaUrls.has(blobId)) return;
  pendingMediaUrls.add(blobId);
  Store.getMediaBlob(blobId)
    .then((blob) => {
      if (blob) {
        mediaUrls.set(blobId, URL.createObjectURL(blob));
        if (ui.view === 'study' && ui.session && activeLesson()) render();
      }
    })
    .catch(() => {})
    .finally(() => pendingMediaUrls.delete(blobId));
}

function maybeFetchRemoteImage(word) {
  if (!word || !state.settings.autoImages) return;
  if (word.mediaPreference === 'emoji') return;
  if (pendingRemoteImages.has(word.id) || failedRemoteImages.has(word.id)) return;
  if (word.remoteImage) return;
  if (word.mediaType === 'video') return;
  const query = (word.mediaQuery || String(word.english || '').split(';')[0].replace(/^to\s+/i, '')).trim();
  if (!query) {
    failedRemoteImages.add(word.id);
    return;
  }
  pendingRemoteImages.add(word.id);
  Media.searchCommonsImage(query)
    .then((image) => {
      if (image) {
        state.wordDetails[word.id] = { ...(state.wordDetails[word.id] || {}), remoteImage: { ...image, query, fetchedAt: Date.now() } };
        save();
      } else {
        failedRemoteImages.add(word.id);
      }
    })
    .catch(() => { failedRemoteImages.add(word.id); })
    .finally(() => {
      pendingRemoteImages.delete(word.id);
      if (ui.view === 'study' && ui.session && activeLesson() && D.currentLessonWord(state) === word.id) render();
    });
}

function renderMediaForWord(word, options = {}) {
  const reveal = Boolean(options.reveal);
  const custom = mediaRecordsForWord(word.id)[0];
  const preference = word.mediaPreference;
  if (custom && preference !== 'remote' && preference !== 'emoji') {
    const url = mediaUrls.get(custom.blobId);
    if (!url) {
      ensureMediaUrl(custom.blobId);
      return `<div class="media-frame emoji" aria-label="Loading media">⏳</div>`;
    }
    const hotspot = custom.hotspot;
    const marker = hotspot
      ? `<span class="hotspot" style="left:${hotspot.x}%;top:${hotspot.y}%">${reveal ? `<span class="hotspot-label">${esc(word.english)}</span>` : ''}</span>`
      : '';
    if (custom.type === 'video') {
      return `<div class="media-frame"><video src="${esc(url)}" controls playsinline muted preload="metadata"></video>${marker}</div>`;
    }
    return `<div class="media-frame"><img src="${esc(url)}" alt="${esc(custom.caption || word.english)}">${marker}</div>`;
  }
  if (preference !== 'emoji' && word.remoteImage?.url) {
    const source = word.remoteImage.source ? `<a href="${esc(word.remoteImage.source)}" target="_blank" rel="noreferrer">Wikimedia Commons</a>` : 'Wikimedia Commons';
    return `<div><div class="media-frame"><img src="${esc(word.remoteImage.url)}" alt="${esc(word.english)}" data-remote-image="${esc(word.remoteImage.fallbackUrl || '')}"></div><div class="media-attribution">Picture: ${source}${word.remoteImage.license ? ` · ${esc(word.remoteImage.license)}` : ''}</div></div>`;
  }
  const emoji = word.emoji || '📘';
  if (preference !== 'emoji' && state.settings.autoImages) maybeFetchRemoteImage(word);
  return `<div class="media-frame emoji" aria-label="Picture hint">${esc(emoji)}</div>`;
}

function renderMediaBlock(word, options = {}) {
  return `
    <div class="media-block">
      ${renderMediaForWord(word, options)}
      <div class="media-actions">
        <button class="btn btn-ghost btn-small" type="button" data-action="open-picture-picker" data-id="${esc(word.id)}">🖼️ Change picture</button>
      </div>
    </div>
  `;
}

function renderVerbForms(word) {
  const forms = word.forms;
  if (!forms) return '';
  const present = forms.present || {};
  const boxes = [
    ['Masc. singular', present.masculineSingular],
    ['Fem. singular', present.feminineSingular],
    ['Masc. plural', present.masculinePlural],
    ['Fem. plural', present.femininePlural],
  ].filter(([, value]) => value);
  if (!forms.infinitive && !boxes.length && !(forms.examples?.length)) return '';
  let examples = Array.isArray(forms.examples) ? forms.examples : [];
  if (!examples.length && present.masculineSingular) {
    const base = String(word.english || '').split(';')[0].replace(/^to\s+/i, '').trim();
    examples = [
      { hebrew: `אני ${present.masculineSingular}`, english: `I ${base}` },
      { hebrew: `אתה ${present.masculineSingular}`, english: `You (m.) ${base}` },
      { hebrew: `הוא ${present.masculineSingular}`, english: `He ${base}` },
      ...(present.feminineSingular ? [{ hebrew: `היא ${present.feminineSingular}`, english: `She ${base}` }] : []),
    ];
  }
  return `
    <div class="stack">
      ${forms.infinitive ? `<div class="form-box"><span class="label">Infinitive (with ל)</span><div class="value" lang="he" dir="rtl">${esc(forms.infinitive)}</div></div>` : ''}
      ${boxes.length ? `<div class="verb-grid">${boxes.map(([label, value]) => `<div class="form-box"><span class="label">${esc(label)}</span><div class="value" lang="he" dir="rtl">${esc(value)}</div></div>`).join('')}</div>` : ''}
      ${examples.length ? `<div class="example"><div class="small hint" style="margin-bottom:3px">Present tense examples (Hebrew present changes by gender/number, not person)</div>${examples.map((ex) => `<div style="margin:4px 0"><div class="hebrew" lang="he" dir="rtl">${esc(ex.hebrew)}</div><div class="english">${esc(ex.english)}</div></div>`).join('')}</div>` : ''}
    </div>
  `;
}

function renderSession(main) {
  const currentId = D.currentLessonWord(state);
  if (!currentId) {
    ui.session = false;
    render();
    return;
  }
  const lesson = state.lesson;
  const word = getWordForDisplay(currentId);
  if (!word) {
    ui.session = false;
    render();
    return;
  }
  const pct = lessonProgressPct(lesson);
  const remaining = lesson.queue.length;
  const total = lesson.wordIds.length;

  main.innerHTML = `
    <div class="session-head">
      <button class="btn btn-ghost btn-small" type="button" data-action="exit-session">← Overview</button>
      <span class="progress-text">${lesson.completed.length}/${total} done · ${remaining} left</span>
    </div>
    <div class="progress" aria-label="Lesson progress"><span style="width:${pct}%"></span></div>

    <article class="panel flashcard" style="margin-top:12px">
      ${renderMediaBlock(word, { reveal: ui.reveal })}
      <div>
        <div class="card-hebrew" lang="he" dir="rtl">${esc(word.hebrew)}</div>
        <div class="row wrap" style="justify-content:center;margin-top:6px">
          ${categoryPill(word.category)}
          ${word.level ? `<span class="pill">${esc(word.level)}</span>` : ''}
          ${word.custom ? '<span class="pill">custom</span>' : ''}
        </div>
        ${ui.reveal && word.transliteration ? `<div class="card-translit">${esc(word.transliteration)}</div>` : ''}
        <div class="row" style="justify-content:center;margin-top:8px">
          <button class="btn btn-ghost btn-small" type="button" data-action="speak-word" data-text="${esc(word.hebrew)}">🔊 Hear Hebrew</button>
        </div>
      </div>

      ${!ui.reveal ? `
        <button class="btn btn-wide" type="button" data-action="reveal">Show answer</button>
      ` : `
        <div class="card-answer">
          <div class="card-english">${esc(word.english)}</div>
          ${word.exampleHebrew || word.exampleEnglish ? `<div class="example"><div class="hebrew" lang="he" dir="rtl">${esc(word.exampleHebrew)}</div><div class="english">${esc(word.exampleEnglish)}</div></div>` : ''}
          ${renderVerbForms(word)}
          ${word.notes ? `<p class="hint" style="margin:0">${esc(word.notes)}</p>` : ''}
        </div>
        <div class="grade-grid">
          <button class="btn btn-danger" type="button" data-action="grade" data-grade="again">Again</button>
          <button class="btn btn-good" type="button" data-action="grade" data-grade="good">Good</button>
          <button class="btn btn-secondary" type="button" data-action="grade" data-grade="known">Know it</button>
          <button class="btn btn-ghost" type="button" data-action="grade" data-grade="ignored">Ignore</button>
        </div>
      `}
    </article>

    <div class="row between wrap">
      <button class="btn btn-ghost btn-small" type="button" data-action="finish-lesson">Finish lesson early</button>
      <span class="hint small">${lesson.source === 'ai' ? 'AI-picked lesson' : lesson.source === 'review' ? 'Review lesson' : 'Local lesson'}</span>
    </div>
  `;

  // Fallback if a Wikimedia Commons thumbnail fails to load.
  const remoteImg = main.querySelector('img[data-remote-image]');
  if (remoteImg) {
    remoteImg.addEventListener('error', () => {
      const fallback = remoteImg.getAttribute('data-remote-image');
      if (fallback && remoteImg.src !== fallback) {
        remoteImg.src = fallback;
      } else {
        failedRemoteImages.add(word.id);
        render();
      }
    }, { once: true });
  }
}

function renderLessonDone(main) {
  const lesson = state.lesson;
  main.innerHTML = `
    <div class="panel lesson-done">
      <div class="big">🎉</div>
      <h1 style="margin:0 0 6px">Lesson complete</h1>
      <p class="hint">${lesson.wordIds.length} words · ${lesson.completed.length} completed · ${lesson.goodIds.length} learned</p>
      <div class="row wrap" style="justify-content:center;margin-top:12px">
        <button class="btn" type="button" data-action="goto-study">Back to study</button>
        <button class="btn btn-secondary" type="button" data-action="start-review">Review learned / ignored</button>
      </div>
    </div>
  `;
}

// ---------- Words list ----------

function renderWordRow(word) {
  const status = word.status;
  return `
    <article class="word-row" data-word-id="${esc(word.id)}">
      <div class="rank">${esc(formatRank(word))}</div>
      <div class="word-main" data-open-word="${esc(word.id)}" role="button" tabindex="0">
        <div class="word-hebrew" lang="he" dir="rtl">${esc(word.hebrew)}</div>
        <div class="word-english">${esc(word.english)}</div>
        <div class="word-meta">
          ${categoryPill(word.category)}
          ${word.level ? `<span class="pill">${esc(word.level)}</span>` : ''}
          ${statusPill(status)}
          ${word.custom ? '<span class="pill">custom</span>' : ''}
        </div>
      </div>
      <div class="word-actions">
        <button class="btn btn-small btn-secondary" type="button" data-action="mark-known" data-id="${esc(word.id)}" aria-pressed="${status === 'known'}">✓ Known</button>
        <button class="btn btn-small btn-ghost" type="button" data-action="mark-ignore" data-id="${esc(word.id)}" aria-pressed="${status === 'ignored'}">⊘ Ignore</button>
        <button class="btn btn-small btn-ghost" type="button" data-action="mark-new" data-id="${esc(word.id)}" aria-pressed="${status === 'new'}">↺ New</button>
      </div>
    </article>
  `;
}

function renderWords(main) {
  const words = allWords();
  const filtered = D.filterWords(words, ui.words);
  const shown = filtered.slice(0, ui.words.limit);
  const cats = [['all', 'All'], ['noun', 'Nouns'], ['verb', 'Verbs'], ['other', 'Other']];
  const stats = [['all', 'All statuses'], ['new', 'New'], ['learning', 'Learning'], ['learned', 'Learned'], ['known', 'Known'], ['ignored', 'Ignored']];

  main.innerHTML = `
    <div class="hero">
      <h1>1000 most common words</h1>
      <p>Search, mark known in one tap, ignore, or reset words. Tap a word for details, media and editing.</p>
    </div>
    <section class="panel">
      <input id="words-search" class="input search-input" type="search" placeholder="Search Hebrew or English…" value="${esc(ui.words.query)}" autocomplete="off">
      <div class="chips" aria-label="Category filter" style="margin-top:10px">
        ${cats.map(([val, label]) => `<button class="chip ${ui.words.category === val ? 'active' : ''}" type="button" data-action="set-word-category" data-value="${val}">${label}</button>`).join('')}
      </div>
      <div class="chips" aria-label="Status filter">
        ${stats.map(([val, label]) => `<button class="chip ${ui.words.status === val ? 'active' : ''}" type="button" data-action="set-word-status" data-value="${val}">${label}</button>`).join('')}
      </div>
      <p class="hint small" style="margin:0">${filtered.length} matching · showing ${shown.length}</p>
    </section>
    <div class="list">
      ${shown.map(renderWordRow).join('') || '<div class="panel empty">No words match this filter.</div>'}
    </div>
    ${filtered.length > shown.length ? `<button class="btn btn-secondary btn-wide" type="button" data-action="words-more" style="margin-top:10px">Load more (${filtered.length - shown.length} left)</button>` : ''}
  `;

  const search = document.getElementById('words-search');
  search?.addEventListener('input', (e) => {
    ui.words.query = e.target.value;
    ui.words.limit = 80;
    render();
    restoreInputFocus('words-search');
  });
}

// ---------- Library ----------

function renderLibrary(main) {
  const words = allWords();
  const counts = D.countByStatus(words, state);
  const customCount = words.filter((w) => w.custom).length;
  const filter = ui.library.filter;
  let filtered;
  if (filter === 'custom') filtered = words.filter((w) => w.custom);
  else if (filter === 'all') filtered = words.filter((w) => w.status !== 'new');
  else filtered = words.filter((w) => w.status === filter);
  filtered = [...filtered].sort((a, b) => (b.lastReviewed || 0) - (a.lastReviewed || 0) || (a.rank ?? 99999) - (b.rank ?? 99999));
  const shown = filtered.slice(0, ui.library.limit);
  const chips = [['learned', `Learned ${counts.learned}`], ['ignored', `Ignored ${counts.ignored}`], ['learning', `Learning ${counts.learning}`], ['known', `Known ${counts.known}`], ['custom', `Custom ${customCount}`], ['all', 'Touched']];

  main.innerHTML = `
    <div class="hero">
      <h1>Learned &amp; ignored</h1>
      <p>Bring back words you learned or ignored with Revive, or open one to review it right now.</p>
    </div>
    <section class="panel">
      <div class="row between wrap">
        <div>
          <h2 style="margin:0">Review list</h2>
          <p class="hint small" style="margin:0">Revive puts a word back into Learning. Review builds a 25-word lesson from Learning, Learned and Ignored words.</p>
        </div>
        <button class="btn btn-small" type="button" data-action="start-review">Review 25</button>
      </div>
      <div class="chips" style="margin-top:10px">
        ${chips.map(([val, label]) => `<button class="chip ${filter === val ? 'active' : ''}" type="button" data-action="set-library-filter" data-value="${val}">${label}</button>`).join('')}
      </div>
      <p class="hint small" style="margin:0">${filtered.length} words in this list</p>
    </section>
    <div class="list">
      ${shown.map((word) => `
        <article class="word-row" data-word-id="${esc(word.id)}">
          <div class="rank">${esc(formatRank(word))}</div>
          <div class="word-main" data-open-word="${esc(word.id)}" role="button" tabindex="0">
            <div class="word-hebrew" lang="he" dir="rtl">${esc(word.hebrew)}</div>
            <div class="word-english">${esc(word.english)}</div>
            <div class="word-meta">${categoryPill(word.category)} ${statusPill(word.status)} ${word.custom ? '<span class="pill">custom</span>' : ''}</div>
          </div>
          <div class="word-actions">
            <button class="btn btn-small btn-accent" type="button" data-action="revive" data-id="${esc(word.id)}">Revive</button>
            <button class="btn btn-small" type="button" data-action="study-word" data-id="${esc(word.id)}">Study</button>
            <button class="btn btn-small btn-ghost" type="button" data-action="open-word" data-id="${esc(word.id)}">Edit</button>
          </div>
        </article>
      `).join('') || `<div class="panel empty">Nothing here yet. Study a lesson or quickly mark words in the 1000-word list.</div>`}
    </div>
    ${filtered.length > shown.length ? `<button class="btn btn-secondary btn-wide" type="button" data-action="library-more" style="margin-top:10px">Load more (${filtered.length - shown.length} left)</button>` : ''}
  `;
}

function startSingleWordLesson(id) {
  const word = wordMap().get(id);
  if (!word) return;
  if (activeLesson() && !window.confirm('A lesson is in progress. Replace it with this single-word lesson?')) return;
  const words = allWords();
  const selected = [word];
  const details = { [word.id]: curatedDetails(word) };
  D.createLesson(state, words, { selected, details, source: 'review', usedAi: false, priority: 'review', size: 1 });
  save();
  ui.session = true;
  ui.reveal = false;
  ui.view = 'study';
  render();
}

function startReviewLesson() {
  const words = allWords();
  const candidates = D.buildLessonCandidates(words, state, { priority: 'review', size: 25, maxCandidates: 120 });
  if (!candidates.length) {
    showToast('No learned, ignored or learning words to review yet.', 'error');
    return;
  }
  if (activeLesson() && !window.confirm('A lesson is in progress. Replace it with a review lesson?')) return;
  const selected = candidates.slice(0, 25);
  const details = {};
  for (const word of selected) details[word.id] = curatedDetails(word);
  D.createLesson(state, words, { selected, details, source: 'review', usedAi: false, priority: 'review', size: selected.length });
  save();
  ui.session = true;
  ui.reveal = false;
  ui.view = 'study';
  render();
}

// ---------- Add / photo lab ----------

function pickerResults(kind, query) {
  const q = String(query || '').trim().toLowerCase();
  const words = allWords();
  if (!q) {
    return D.sortCandidates(words.filter((w) => w.category === 'noun'), 'nouns-first').slice(0, 8);
  }
  return D.filterWords(words, { query: q }).slice(0, 12);
}

function renderPicker(kind) {
  const add = ui.add;
  const query = kind === 'media' ? add.mediaWordQuery : add.photoWordQuery;
  const selectedId = kind === 'media' ? add.mediaWordId : add.photoWordId;
  const results = pickerResults(kind, query);
  const map = wordMap();
  return `
    <label class="field">Find a word (Hebrew or English)
      <input id="${kind}-word-search" type="search" placeholder="e.g. table or שולחן" value="${esc(query)}" autocomplete="off">
    </label>
    <div class="picker-results">
      ${results.map((w) => `<button class="picker-item ${w.id === selectedId ? 'selected' : ''}" type="button" data-action="pick-word" data-picker="${kind}" data-id="${esc(w.id)}"><span><span class="hebrew" lang="he" dir="rtl">${esc(w.hebrew)}</span> · ${esc(w.english)}</span><span class="pill">${esc(w.category)}</span></button>`).join('') || '<p class="hint">No matching words.</p>'}
    </div>
    ${selectedId && map.get(selectedId) ? `<div class="selected-word" style="margin-top:8px"><span><strong lang="he" dir="rtl">${esc(map.get(selectedId).hebrew)}</strong> · ${esc(map.get(selectedId).english)}</span><button class="btn btn-ghost btn-small" type="button" data-action="clear-picked-word" data-picker="${kind}">Clear</button></div>` : ''}
  `;
}

function renderAdd(main) {
  const add = ui.add;
  const words = allWords();
  const mediaWord = add.mediaWordId ? words.find((w) => w.id === add.mediaWordId) : null;
  const photoWord = add.photoWordId ? words.find((w) => w.id === add.photoWordId) : null;
  const photoMarkers = add.photoHotspots.map((h, i) => {
    const w = words.find((x) => x.id === h.wordId);
    return `<button class="photo-marker" type="button" style="left:${h.x}%;top:${h.y}%" data-action="remove-hotspot" data-index="${i}" title="Remove ${esc(w?.hebrew || '')} marker">${i + 1}</button>`;
  }).join('');
  const hotspotRows = add.photoHotspots.map((h, i) => {
    const w = words.find((x) => x.id === h.wordId);
    return `<div class="hotspot-row"><span><strong>${i + 1}.</strong> <span lang="he" dir="rtl">${esc(w?.hebrew || '')}</span> · ${esc(w?.english || '')}</span><button class="btn btn-ghost btn-small" type="button" data-action="remove-hotspot" data-index="${i}">Remove</button></div>`;
  }).join('');

  main.innerHTML = `
    <div class="hero">
      <h1>Add &amp; photo lab</h1>
      <p>Add your own words, attach photos or short videos from your phone, and label objects around you on a photo.</p>
    </div>

    <section class="panel">
      <h2>Add a word</h2>
      <form id="add-word-form" class="form-grid cols-2">
        <label class="field">Hebrew <input name="hebrew" required lang="he" dir="rtl" placeholder="שולחן" autocomplete="off"></label>
        <label class="field">English <input name="english" required placeholder="table" autocomplete="off"></label>
        <label class="field">Transliteration <input name="transliteration" placeholder="shulchan" autocomplete="off"></label>
        <label class="field">Category
          <select name="category"><option value="noun">Noun</option><option value="verb">Verb</option><option value="other">Other</option></select>
        </label>
        <label class="field">Emoji / visual hint <input name="emoji" placeholder="🍽️" maxlength="24"></label>
        <label class="field">Notes <input name="notes" placeholder="masculine noun"></label>
        <details class="span-2">
          <summary>Verb forms (optional — helpful for lamed verbs)</summary>
          <div class="form-grid cols-2">
            <label class="field">Infinitive <input name="infinitive" lang="he" dir="rtl" placeholder="ללכת"></label>
            <label class="field">Present masc. sg. <input name="presentMasc" lang="he" dir="rtl" placeholder="הולך"></label>
            <label class="field">Present fem. sg. <input name="presentFem" lang="he" dir="rtl" placeholder="הולכת"></label>
            <label class="field">Present masc. pl. <input name="presentMascPlural" lang="he" dir="rtl" placeholder="הולכים"></label>
            <label class="field">Present fem. pl. <input name="presentFemPlural" lang="he" dir="rtl" placeholder="הולכות"></label>
          </div>
        </details>
        <div class="span-2"><button class="btn" type="submit">Add word</button></div>
      </form>
    </section>

    <section class="panel">
      <h2>Add a photo or short video to a word</h2>
      <p class="hint">On a phone, “Take photo” and “Short video” open your camera. Keep videos short (about 5 seconds) to save space on your phone.</p>
      ${renderPicker('media')}
      <div class="row wrap" style="margin-top:12px">
        <label class="btn btn-secondary btn-small file-btn">📷 Take photo<input id="media-photo-input" type="file" accept="image/*" capture="environment"></label>
        <label class="btn btn-secondary btn-small file-btn">🖼️ Photo from gallery<input id="media-gallery-input" type="file" accept="image/*"></label>
        <label class="btn btn-secondary btn-small file-btn">🎥 Short video<input id="media-video-input" type="file" accept="video/*" capture="environment"></label>
        <label class="btn btn-secondary btn-small file-btn">🎞️ Video from gallery<input id="media-video-gallery-input" type="file" accept="video/*"></label>
      </div>
      ${add.mediaUrl ? `
        <div style="margin-top:10px">
          ${add.mediaType === 'video' ? `<video class="media-preview" src="${esc(add.mediaUrl)}" controls playsinline muted></video>` : `<img class="media-preview" src="${esc(add.mediaUrl)}" alt="Selected media preview">`}
        </div>
      ` : ''}
      <label class="field" style="margin-top:10px">Caption (optional)
        <input id="media-caption" value="${esc(add.mediaCaption)}" placeholder="my kitchen table">
      </label>
      <button class="btn btn-wide" type="button" data-action="save-media" style="margin-top:10px" ${(!add.mediaBlob || !mediaWord) ? 'disabled' : ''}>Save media to ${mediaWord ? `“${esc(mediaWord.hebrew)}”` : 'word'}</button>
      ${mediaWord ? `<p class="hint small" style="margin-top:6px">Selected: <strong lang="he" dir="rtl">${esc(mediaWord.hebrew)}</strong> — ${esc(mediaWord.english)}. Existing media files stay on this device.</p>` : '<p class="hint small" style="margin-top:6px">Pick a word above first.</p>'}
    </section>

    <section class="panel">
      <h2>Photo lab — label things around you</h2>
      <p class="hint">Take a photo, choose a Hebrew/English word, then tap the photo to place a marker. You can label several objects on one photo. Saved labels are shown on the card for each word.</p>
      <div class="row wrap" style="margin-bottom:10px">
        <label class="btn btn-secondary btn-small file-btn">📷 Take a photo<input id="photo-input" type="file" accept="image/*" capture="environment"></label>
        <label class="btn btn-secondary btn-small file-btn">🖼️ Choose from gallery<input id="photo-gallery-input" type="file" accept="image/*"></label>
        <button class="btn btn-accent btn-small" type="button" data-action="ai-photo-labels" ${(!add.photoBlob || add.photoAiBusy) ? 'disabled' : ''}>${add.photoAiBusy ? 'Asking AI…' : '✨ AI suggest labels'}</button>
      </div>
      ${add.photoSuggestions.length ? `<div class="ai-suggestions">${add.photoSuggestions.map((s, i) => `<button class="suggestion-btn" type="button" data-action="use-suggestion" data-index="${i}">${esc(s.emoji || '')} <span lang="he" dir="rtl">${esc(s.hebrew)}</span> · ${esc(s.english)}</button>`).join('')}</div>` : ''}
      <div class="photo-layout">
        <div>
          <div class="photo-stage-wrap">
            ${add.photoUrl ? `<div class="photo-canvas" id="photo-canvas"><img id="photo-stage-img" src="${esc(add.photoUrl)}" alt="Photo to label"><!-- markers -->${photoMarkers}</div>` : '<span class="hint">No photo selected yet.</span>'}
          </div>
          <p class="hint small" style="margin-top:6px">${add.photoUrl ? 'Tap the photo to place a marker for the selected word.' : 'Choose a photo to start.'}</p>
        </div>
        <div>
          ${renderPicker('photo')}
          <div class="stack" style="margin-top:10px">
            <div class="hint small">${photoWord ? `Marker will use: <strong lang="he" dir="rtl">${esc(photoWord.hebrew)}</strong> · ${esc(photoWord.english)}` : 'Pick a word above, then tap the photo.'}</div>
            ${add.photoHotspots.length ? `<div class="hotspot-list">${hotspotRows}</div>` : ''}
            <label class="field">Photo caption (optional) <input id="photo-caption" value="${esc(add.photoCaption)}" placeholder="my kitchen"></label>
            <button class="btn btn-wide" type="button" data-action="save-photo" ${(!add.photoBlob || !add.photoHotspots.length) ? 'disabled' : ''}>Save labelled photo (${add.photoHotspots.length})</button>
          </div>
        </div>
      </div>
    </section>
  `;

  bindFileInput('media-photo-input', 'media');
  bindFileInput('media-gallery-input', 'media');
  bindFileInput('media-video-input', 'media');
  bindFileInput('media-video-gallery-input', 'media');
  bindFileInput('photo-input', 'photo');
  bindFileInput('photo-gallery-input', 'photo');

  document.getElementById('media-word-search')?.addEventListener('input', (e) => {
    add.mediaWordQuery = e.target.value;
    render();
    restoreInputFocus('media-word-search');
  });
  document.getElementById('photo-word-search')?.addEventListener('input', (e) => {
    add.photoWordQuery = e.target.value;
    render();
    restoreInputFocus('photo-word-search');
  });
  document.getElementById('media-caption')?.addEventListener('input', (e) => { add.mediaCaption = e.target.value; });
  document.getElementById('photo-caption')?.addEventListener('input', (e) => { add.photoCaption = e.target.value; });

  const canvas = document.getElementById('photo-canvas');
  if (canvas) {
    canvas.addEventListener('click', (e) => {
      if (e.target.closest('.photo-marker')) return;
      const img = document.getElementById('photo-stage-img');
      if (!img || !add.photoWordId) {
        if (!add.photoWordId) showToast('Choose a word first, then tap the photo.', 'error');
        return;
      }
      const rect = img.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const x = ((e.clientX - rect.left) / rect.width) * 100;
      const y = ((e.clientY - rect.top) / rect.height) * 100;
      const point = D.validateHotspot(x, y);
      add.photoHotspots.push({ id: `hotspot-${Date.now().toString(36)}`, wordId: add.photoWordId, x: point.x, y: point.y });
      render();
    });
  }
}

function bindFileInput(id, kind) {
  const input = document.getElementById(id);
  if (!input) return;
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (!file) return;
    const add = ui.add;
    if (kind === 'media') {
      if (file.size > 120 * 1024 * 1024) {
        showToast('That media file is over 120 MB. Choose a shorter clip or smaller photo.', 'error');
        return;
      }
      if (add.mediaUrl) URL.revokeObjectURL(add.mediaUrl);
      add.mediaBlob = file;
      add.mediaUrl = URL.createObjectURL(file);
      add.mediaType = file.type.startsWith('video/') ? 'video' : 'image';
      add.mediaCaption = '';
      render();
    } else if (kind === 'photo') {
      if (file.size > 40 * 1024 * 1024) {
        showToast('That photo is large. Choose a smaller photo or resize it.', 'error');
        return;
      }
      if (add.photoUrl) URL.revokeObjectURL(add.photoUrl);
      add.photoBlob = file;
      add.photoUrl = URL.createObjectURL(file);
      add.photoHotspots = [];
      add.photoSuggestions = [];
      add.photoCaption = '';
      render();
    }
  });
}

async function saveMediaToWord() {
  const add = ui.add;
  const mediaWordId = add.mediaWordId;
  if (!mediaWordId) { showToast('Pick a word first.', 'error'); return; }
  if (!add.mediaBlob) { showToast('Choose a photo or short video first.', 'error'); return; }
  const blobId = `blob-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  try {
    await Store.putMediaBlob(blobId, add.mediaBlob);
    mediaUrls.set(blobId, add.mediaUrl);
    const caption = document.getElementById('media-caption')?.value || add.mediaCaption || '';
    D.addMediaRecord(state, {
      wordId: mediaWordId,
      blobId,
      type: add.mediaType,
      caption,
    });
    state.wordDetails[mediaWordId] = { ...(state.wordDetails[mediaWordId] || {}), mediaPreference: 'custom' };
    save();
    add.mediaBlob = null;
    add.mediaUrl = null;
    add.mediaType = null;
    add.mediaCaption = '';
    render();
    showToast('Media saved to word.', 'success');
  } catch (error) {
    showToast(`Could not save media: ${error?.message || error}`, 'error');
  }
}

async function savePhotoLab() {
  const add = ui.add;
  if (!add.photoBlob) { showToast('Choose a photo first.', 'error'); return; }
  if (!add.photoHotspots.length) { showToast('Place at least one word marker on the photo.', 'error'); return; }
  const blobId = `blob-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  try {
    await Store.putMediaBlob(blobId, add.photoBlob);
    mediaUrls.set(blobId, add.photoUrl);
    const caption = document.getElementById('photo-caption')?.value || add.photoCaption || '';
    const count = add.photoHotspots.length;
    for (const hotspot of add.photoHotspots) {
      D.addMediaRecord(state, {
        wordId: hotspot.wordId,
        blobId,
        type: 'image',
        caption,
        hotspot: { x: hotspot.x, y: hotspot.y },
      });
      state.wordDetails[hotspot.wordId] = { ...(state.wordDetails[hotspot.wordId] || {}), mediaPreference: 'custom' };
    }
    save();
    add.photoBlob = null;
    add.photoUrl = null;
    add.photoHotspots = [];
    add.photoSuggestions = [];
    add.photoCaption = '';
    render();
    showToast(`Photo saved with ${count} word label${count === 1 ? '' : 's'}.`, 'success');
  } catch (error) {
    showToast(`Could not save photo: ${error?.message || error}`, 'error');
  }
}

async function requestPhotoLabels() {
  const add = ui.add;
  if (!add.photoBlob) { showToast('Choose a photo first.', 'error'); return; }
  if (!isAiConfigured()) { showToast('Add an AI endpoint/key in Settings first.', 'error'); return; }
  add.photoAiBusy = true;
  render();
  try {
    const dataUrl = await Media.blobToDataUrl(add.photoBlob);
    const labels = await AI.requestPhotoLabelSuggestions(state.settings, dataUrl);
    add.photoSuggestions = labels;
    showToast(labels.length ? `AI suggested ${labels.length} labels.` : 'AI found no labels.', labels.length ? 'success' : 'error');
  } catch (error) {
    showToast(`AI label suggestion failed: ${error?.message || error}`, 'error');
  } finally {
    add.photoAiBusy = false;
    render();
  }
}

function usePhotoSuggestion(index) {
  const add = ui.add;
  const suggestion = add.photoSuggestions[index];
  if (!suggestion) return;
  const words = allWords();
  const norm = (s) => String(s || '').trim().toLowerCase();
  let match = words.find((w) => w.hebrew === suggestion.hebrew || norm(w.english) === norm(suggestion.english));
  if (!match) {
    try {
      const input = {
        hebrew: suggestion.hebrew,
        english: suggestion.english,
        category: suggestion.category,
        transliteration: suggestion.transliteration,
        emoji: suggestion.emoji,
      };
      match = D.addCustomWord(state, input);
      save();
      showToast(`Added “${suggestion.hebrew}” as a custom word.`, 'success');
    } catch (error) {
      showToast(error?.message || 'Could not add suggested word', 'error');
      return;
    }
  }
  add.photoWordId = match.id;
  add.photoWordQuery = suggestion.hebrew;
  render();
}

// ---------- Change-picture proposals ----------

function defaultPictureQuery(word) {
  return String(word?.mediaQuery || String(word?.english || '').split(';')[0].replace(/^to\s+/i, '')).trim();
}

function closeMediaModal() {
  picturePickerRun++;
  ui.picturePicker.wordId = null;
  const modal = $mediaModal();
  if (modal?.open) modal.close();
}

function openPicturePicker(wordId) {
  const word = getWordForDisplay(wordId);
  if (!word) return;
  closeModal();
  ui.picturePicker = {
    wordId,
    query: defaultPictureQuery(word),
    page: 1,
    images: [],
    allImages: [],
    loading: true,
    hasMore: false,
    error: '',
    message: '',
  };
  renderPictureModal();
  fetchPictureProposals(1);
}

function renderPictureModal() {
  const modal = $mediaModal();
  if (!modal) return;
  const picker = ui.picturePicker;
  const word = picker.wordId ? getWordForDisplay(picker.wordId) : null;
  if (!word) {
    if (modal.open) modal.close();
    return;
  }
  const hasCustom = mediaRecordsForWord(word.id).length > 0;
  const proposals = picker.images.map((image, index) => `
    <button class="picture-proposal" type="button" data-action="choose-remote-image" data-index="${index}" aria-label="Use proposed picture ${index + 1}">
      <img src="${esc(image.url)}" alt="${esc(image.title || word.english)}" loading="lazy">
      <span class="picture-proposal-meta">${esc(image.title || 'Suggested picture')}${image.license ? ` · ${esc(image.license)}` : ''}</span>
    </button>
  `).join('');
  const empty = picker.loading && !picker.images.length
    ? '<div class="panel empty">Searching for pictures…</div>'
    : (proposals || '<div class="panel empty">No proposals yet. Try another search term, or take/choose your own photo or short video.</div>');

  modal.innerHTML = `
    <div class="modal-inner">
      <div class="modal-head">
        <h2>Change picture</h2>
        <button class="btn btn-ghost btn-icon" type="button" data-action="close-media-modal" aria-label="Close">✕</button>
      </div>
      <div class="row wrap" style="margin-bottom:10px">
        <span class="word-hebrew" lang="he" dir="rtl">${esc(word.hebrew)}</span>
        <span class="word-english">${esc(word.english)}</span>
      </div>
      <form id="picture-search-form" class="row" style="margin-bottom:10px">
        <input id="picture-query" class="input grow" type="search" value="${esc(picker.query)}" placeholder="Search pictures (e.g. table, door, kitchen)" autocomplete="off">
        <button class="btn btn-secondary" type="submit">Search</button>
      </form>
      <p class="hint">Tap one of the 4 proposed pictures to use it. Ask for another 4, or take/choose your own photo or short video.</p>
      <div class="picture-grid">${empty}</div>
      ${picker.error ? `<p class="hint" style="color:var(--danger);margin-top:8px">${esc(picker.error)}</p>` : ''}
      ${picker.message ? `<p class="hint" style="margin-top:8px">${esc(picker.message)}</p>` : ''}
      <div class="row wrap" style="margin-top:12px">
        <button class="btn btn-secondary" type="button" data-action="more-picture-proposals" ${picker.loading || !picker.hasMore ? 'disabled' : ''}>${picker.loading ? 'Looking…' : 'Another 4'}</button>
        <label class="btn btn-secondary btn-small file-btn">📷 Take photo<input id="picker-photo-input" type="file" accept="image/*" capture="environment"></label>
        <label class="btn btn-secondary btn-small file-btn">🖼️ Photo from gallery<input id="picker-gallery-input" type="file" accept="image/*"></label>
        <label class="btn btn-secondary btn-small file-btn">🎥 Short video<input id="picker-video-input" type="file" accept="video/*" capture="environment"></label>
        <label class="btn btn-secondary btn-small file-btn">🎞️ Video from gallery<input id="picker-video-gallery-input" type="file" accept="video/*"></label>
        <button class="btn btn-ghost btn-small" type="button" data-action="use-emoji-picture">Use emoji</button>
        ${hasCustom ? '<button class="btn btn-ghost btn-small" type="button" data-action="use-custom-media">Use my media</button>' : ''}
      </div>
      <p class="hint small" style="margin-top:10px">Proposed pictures come from Wikimedia Commons; tap one to use its thumbnail. Photos and videos you take stay on this phone.</p>
      <div class="row wrap" style="margin-top:8px">
        <button class="btn btn-ghost btn-small" type="button" data-action="close-media-modal">Close</button>
      </div>
    </div>
  `;
  if (!modal.open) modal.showModal();
}

async function fetchPictureProposals(page) {
  const picker = ui.picturePicker;
  if (!picker.wordId) return;
  if (!picker.query) {
    picker.loading = false;
    picker.images = [];
    picker.allImages = [];
    picker.hasMore = false;
    picker.error = 'Enter a search term first.';
    renderPictureModal();
    return;
  }
  // "Another 4" reuses the first fetch of up to 12 proposals, avoiding extra API calls.
  if (page > 1) {
    const start = (page - 1) * 4;
    const images = picker.allImages.slice(start, start + 4);
    if (images.length) {
      picker.page = page;
      picker.images = images;
      picker.hasMore = start + 4 < picker.allImages.length;
      picker.message = '';
      renderPictureModal();
    } else {
      picker.hasMore = false;
      picker.message = 'Those are all the proposals for this search. Try another search term or take your own photo/video.';
      renderPictureModal();
    }
    return;
  }
  const run = ++picturePickerRun;
  picker.loading = true;
  picker.error = '';
  picker.message = '';
  picker.allImages = [];
  renderPictureModal();
  try {
    const result = await Media.searchCommonsImages(picker.query, { limit: 12 });
    if (run !== picturePickerRun) return;
    picker.loading = false;
    picker.allImages = result.images;
    picker.page = 1;
    picker.images = result.images.slice(0, 4);
    picker.hasMore = result.images.length > 4;
    if (!result.images.length) {
      picker.message = 'No pictures found. Try another search term or take your own photo/video.';
    } else if (result.images.length < 4) {
      picker.message = 'Those are all the proposals for this search. Try another search term or use your own photo/video.';
    }
  } catch (error) {
    if (run !== picturePickerRun) return;
    picker.loading = false;
    picker.error = error?.message || String(error);
  } finally {
    if (run === picturePickerRun) renderPictureModal();
  }
}

function chooseRemoteImage(index) {
  const picker = ui.picturePicker;
  const image = picker.images[index];
  const wordId = picker.wordId;
  if (!image || !wordId) return;
  state.wordDetails[wordId] = {
    ...(state.wordDetails[wordId] || {}),
    remoteImage: { ...image, query: picker.query, fetchedAt: Date.now() },
    mediaPreference: 'remote',
  };
  save();
  closeMediaModal();
  render();
  showToast('Picture changed.', 'success');
}

function useEmojiPicture() {
  const wordId = ui.picturePicker.wordId;
  if (!wordId) return;
  state.wordDetails[wordId] = { ...(state.wordDetails[wordId] || {}), mediaPreference: 'emoji' };
  save();
  closeMediaModal();
  render();
  showToast('Using emoji hint instead.', 'success');
}

function useCustomMedia() {
  const wordId = ui.picturePicker.wordId;
  if (!wordId) return;
  state.wordDetails[wordId] = { ...(state.wordDetails[wordId] || {}), mediaPreference: 'custom' };
  save();
  closeMediaModal();
  render();
  showToast('Using your own media.', 'success');
}

async function handlePickerMediaFile(file) {
  const wordId = ui.picturePicker.wordId;
  if (!file || !wordId) return;
  if (file.size > 120 * 1024 * 1024) {
    showToast('That media file is over 120 MB. Choose a shorter clip or smaller photo.', 'error');
    return;
  }
  try {
    const blobId = `blob-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    await Store.putMediaBlob(blobId, file);
    const url = URL.createObjectURL(file);
    mediaUrls.set(blobId, url);
    const type = file.type.startsWith('video/') ? 'video' : 'image';
    D.addMediaRecord(state, { wordId, blobId, type, caption: '' });
    state.wordDetails[wordId] = { ...(state.wordDetails[wordId] || {}), mediaPreference: 'custom' };
    save();
    closeMediaModal();
    render();
    showToast(type === 'video' ? 'Video attached.' : 'Photo attached.', 'success');
  } catch (error) {
    showToast(`Could not save media: ${error?.message || error}`, 'error');
  }
}

// ---------- Word detail/edit modal ----------

function applyDetailsToState(id, input) {
  const existing = { ...(state.wordDetails[id] || {}) };
  const keys = ['transliteration', 'emoji', 'notes', 'exampleHebrew', 'exampleEnglish'];
  for (const key of keys) {
    const val = String(input[key] || '').trim();
    if (val) existing[key] = val;
    else delete existing[key];
  }
  const forms = D.normalizeForms(input.forms);
  if (forms) existing.forms = forms;
  else delete existing.forms;
  state.wordDetails[id] = existing;
}

function openWordModal(id) {
  const word = getWordForDisplay(id);
  if (!word) return;
  const media = mediaRecordsForWord(id);
  const mp = wordMap();
  const forms = word.forms || {};
  const present = forms.present || {};
  const customFields = word.custom ? `
    <label class="field">Hebrew <input name="hebrew" required lang="he" dir="rtl" value="${esc(word.hebrew)}"></label>
    <label class="field">English <input name="english" required value="${esc(word.english)}"></label>
    <label class="field">Category
      <select name="category">
        <option value="noun" ${word.category === 'noun' ? 'selected' : ''}>Noun</option>
        <option value="verb" ${word.category === 'verb' ? 'selected' : ''}>Verb</option>
        <option value="other" ${word.category === 'other' ? 'selected' : ''}>Other</option>
      </select>
    </label>
  ` : `
    <div class="span-2">
      <div class="row wrap"><span class="word-hebrew" lang="he" dir="rtl">${esc(word.hebrew)}</span><span class="word-english">${esc(word.english)}</span>${categoryPill(word.category)}${statusPill(word.status)}</div>
    </div>
  `;
  const mediaRows = media.map((m) => {
    const url = mediaUrls.get(m.blobId);
    const preview = url && m.type === 'image' ? `<img src="${esc(url)}" alt="" style="width:52px;height:52px;object-fit:cover;border-radius:8px">` : (m.type === 'video' ? '🎥' : '🖼️');
    return `<div class="media-list-row"><span>${preview} ${esc(m.type)}${m.hotspot ? ` · marker ${m.hotspot.x}%, ${m.hotspot.y}%` : ''} ${m.caption ? `· ${esc(m.caption)}` : ''}</span><button class="btn btn-ghost btn-small" type="button" data-action="delete-media" data-id="${esc(m.id)}" data-word-id="${esc(id)}">Delete</button></div>`;
  }).join('') || '<p class="hint">No photos or videos attached yet. Add one in Add → Add a photo or short video.</p>';

  const modal = $modal();
  modal.innerHTML = `
    <div class="modal-inner">
      <div class="modal-head">
        <h2>Word details</h2>
        <button class="btn btn-ghost btn-icon" type="button" data-action="close-modal" aria-label="Close">✕</button>
      </div>
      <form id="word-edit-form" data-id="${esc(id)}" class="form-grid cols-2">
        ${customFields}
        <label class="field">Transliteration <input name="transliteration" value="${esc(word.transliteration || '')}" placeholder="shulchan"></label>
        <label class="field">Emoji / visual hint <input name="emoji" value="${esc(word.emoji || '')}" maxlength="24"></label>
        <label class="field">Example Hebrew <input name="exampleHebrew" lang="he" dir="rtl" value="${esc(word.exampleHebrew || '')}"></label>
        <label class="field">Example English <input name="exampleEnglish" value="${esc(word.exampleEnglish || '')}"></label>
        <label class="field span-2">Notes <textarea name="notes" placeholder="Remember: present tense changes by gender/number">${esc(word.notes || '')}</textarea></label>
        <details class="span-2" ${(forms.infinitive || forms.present) ? 'open' : ''}>
          <summary>Verb forms (lamed verbs)</summary>
          <div class="form-grid cols-2">
            <label class="field">Infinitive <input name="infinitive" lang="he" dir="rtl" value="${esc(forms.infinitive || '')}" placeholder="ללכת"></label>
            <label class="field">Present masc. sg. <input name="presentMasc" lang="he" dir="rtl" value="${esc(present.masculineSingular || '')}" placeholder="הולך"></label>
            <label class="field">Present fem. sg. <input name="presentFem" lang="he" dir="rtl" value="${esc(present.feminineSingular || '')}" placeholder="הולכת"></label>
            <label class="field">Present masc. pl. <input name="presentMascPlural" lang="he" dir="rtl" value="${esc(present.masculinePlural || '')}" placeholder="הולכים"></label>
            <label class="field">Present fem. pl. <input name="presentFemPlural" lang="he" dir="rtl" value="${esc(present.femininePlural || '')}" placeholder="הולכות"></label>
          </div>
        </details>
        <div class="span-2 row wrap">
          <button class="btn" type="submit">Save details</button>
          <button class="btn btn-secondary" type="button" data-action="study-word" data-id="${esc(id)}">Study now</button>
          <button class="btn btn-secondary" type="button" data-action="open-picture-picker" data-id="${esc(id)}">Change picture</button>
          ${word.custom ? `<button class="btn btn-danger btn-small" type="button" data-action="delete-custom" data-id="${esc(id)}">Delete custom word</button>` : ''}
        </div>
      </form>
      <hr class="divider">
      <h3>Media (${media.length})</h3>
      <div class="media-list">${mediaRows}</div>
      <div class="row wrap" style="margin-top:10px">
        <button class="btn btn-ghost btn-small" type="button" data-action="close-modal">Close</button>
      </div>
    </div>
  `;
  if (!modal.open) modal.showModal();
  // Refresh attached media URLs that may not be loaded yet.
  for (const m of media) ensureMediaUrl(m.blobId);
}

function closeModal() {
  const modal = $modal();
  if (modal?.open) modal.close();
}

function handleWordEditSubmit(form) {
  const id = form.dataset.id;
  const fd = new FormData(form);
  const input = {
    hebrew: fd.get('hebrew'),
    english: fd.get('english'),
    category: fd.get('category'),
    transliteration: fd.get('transliteration'),
    emoji: fd.get('emoji'),
    notes: fd.get('notes'),
    exampleHebrew: fd.get('exampleHebrew'),
    exampleEnglish: fd.get('exampleEnglish'),
    forms: {
      infinitive: fd.get('infinitive'),
      present: {
        masculineSingular: fd.get('presentMasc'),
        feminineSingular: fd.get('presentFem'),
        masculinePlural: fd.get('presentMascPlural'),
        femininePlural: fd.get('presentFemPlural'),
      },
    },
  };
  try {
    const existing = wordMap().get(id);
    if (existing?.custom) {
      D.updateCustomWord(state, id, input);
    } else {
      applyDetailsToState(id, input);
    }
    save();
    closeModal();
    render();
    showToast('Word details saved.', 'success');
  } catch (error) {
    showToast(error?.message || 'Could not save word', 'error');
  }
}

async function deleteMedia(id, wordId) {
  const record = state.media.find((m) => m.id === id);
  if (!record) return;
  if (!window.confirm('Delete this media from the word?')) return;
  D.removeMediaRecord(state, id);
  const stillUsed = state.media.some((m) => m.blobId === record.blobId);
  if (!stillUsed) {
    try { await Store.deleteMediaBlob(record.blobId); } catch {}
    const url = mediaUrls.get(record.blobId);
    if (url) URL.revokeObjectURL(url);
    mediaUrls.delete(record.blobId);
  }
  save();
  render();
  if (wordId) openWordModal(wordId);
  showToast('Media deleted.');
}

async function deleteCustomWord(id) {
  const word = wordMap().get(id);
  if (!word?.custom) return;
  if (!window.confirm(`Delete custom word “${word.hebrew}” and its media?`)) return;
  const records = state.media.filter((m) => m.wordId === id);
  const blobIds = [...new Set(records.map((m) => m.blobId))];
  D.removeCustomWord(state, id);
  for (const blobId of blobIds) {
    if (!state.media.some((m) => m.blobId === blobId)) {
      try { await Store.deleteMediaBlob(blobId); } catch {}
      const url = mediaUrls.get(blobId);
      if (url) URL.revokeObjectURL(url);
      mediaUrls.delete(blobId);
    }
  }
  save();
  closeModal();
  render();
  showToast('Custom word deleted.');
}

// ---------- Settings ----------

function renderSettings(main) {
  const s = state.settings;
  const aiReady = isAiConfigured();
  const effort = s.aiReasoningEffort || 'default';
  const effortOptions = [
    ['low', 'low — recommended, cheap'],
    ['high', 'high'],
    ['max', 'max'],
    ['none', 'none — disable reasoning'],
    ['default', 'default — omit, provider chooses'],
  ];
  const installed = isStandalone();
  main.innerHTML = `
    <div class="hero">
      <h1>Settings</h1>
      <p>Connect a cheap OpenAI-compatible model for lesson planning and optional photo label suggestions. Default is DeepSeek V4.1 Flash 1214 on OpenRouter with low reasoning effort. Everything else works offline on this device.</p>
    </div>
    <section class="panel">
      <h2>AI lesson planner</h2>
      <p class="hint">The AI call receives only the candidate word list (Hebrew + English + category), not your photos, videos or progress. The API key is saved in this browser's local storage.</p>
      <form id="settings-form" class="form-grid cols-2">
        <label class="field span-2">Base URL
          <input name="aiBaseUrl" value="${esc(s.aiBaseUrl || '')}" placeholder="https://openrouter.ai/api/v1" autocomplete="off">
        </label>
        <label class="field">Model
          <input name="aiModel" value="${esc(s.aiModel || '')}" placeholder="deepseek/deepseek-v4.1-flash-1214" autocomplete="off">
        </label>
        <label class="field">Reasoning effort
          <select name="aiReasoningEffort">
            ${effortOptions.map(([value, label]) => `<option value="${value}" ${effort === value ? 'selected' : ''}>${label}</option>`).join('')}
          </select>
        </label>
        <label class="field span-2">API key
          <input name="aiKey" type="password" value="${esc(s.aiKey || '')}" placeholder="sk-or-…" autocomplete="off">
        </label>
        <label class="checkbox-row span-2"><input type="checkbox" name="autoImages" ${s.autoImages ? 'checked' : ''}> Automatically fetch a small picture from Wikimedia Commons when a word has no custom media (needs network)</label>
        <div class="span-2 row wrap">
          <button class="btn" type="submit">Save settings</button>
          <span class="pill ${aiReady ? 'pill-known' : ''}">${aiReady ? 'AI planner ready' : 'Local planner only'}</span>
        </div>
      </form>
      <p class="hint small" style="margin-top:10px">Recommended OpenRouter setup: base URL <code>https://openrouter.ai/api/v1</code>, model <code>deepseek/deepseek-v4.1-flash-1214</code>, reasoning effort <code>low</code>. DeepSeek 1214 accepts image input, so it can also handle Photo lab label suggestions. For a local server (Ollama/LM Studio) use its OpenAI-compatible <code>/v1</code> URL and leave the key empty.</p>
    </section>

    <section class="panel">
      <h2>Your data</h2>
      <p class="hint">Words, progress and settings are stored in localStorage; photos and videos are stored in IndexedDB on this device. Export saves text data only (media stays on this device).</p>
      <div class="row wrap">
        <button class="btn btn-secondary" type="button" data-action="export-data">Export JSON</button>
        <label class="btn btn-secondary file-btn">Import JSON<input id="import-file" type="file" accept="application/json,.json"></label>
        <button class="btn btn-danger btn-small" type="button" data-action="reset-app">Reset all data</button>
      </div>
    </section>

    <section class="panel">
      <h2>Install app</h2>
      <p class="hint">${installed ? 'IvritCards is already running as an installed app.' : 'Install IvritCards on your phone home screen for a full-screen offline app. On iPhone use Safari’s Share menu; on Android use Chrome’s menu.'}</p>
      <div class="row wrap">
        <button class="btn btn-secondary" type="button" data-action="show-install-help">📲 ${installed ? 'Installation info' : 'Install app / show instructions'}</button>
      </div>
    </section>

    <section class="panel">
      <h2>About</h2>
      <p class="hint">IvritCards is an offline-capable PWA. Add it to your phone home screen from your browser menu (“Install app” / “Add to Home Screen”). On phones, service worker installation and camera access require HTTPS (or localhost), so deploy the static files to any HTTPS static host or use an HTTPS tunnel for testing.</p>
      <p class="hint small">Frequency list: top 1000 Hebrew words with English + part of speech. Photos in cards: your own media or optional Wikimedia Commons thumbnails.</p>
    </section>
  `;
}

function saveSettingsForm(form) {
  const fd = new FormData(form);
  state.settings.aiBaseUrl = String(fd.get('aiBaseUrl') || '').trim() || 'https://openrouter.ai/api/v1';
  state.settings.aiModel = String(fd.get('aiModel') || '').trim() || D.DEFAULT_SETTINGS.aiModel;
  const effortRaw = String(fd.get('aiReasoningEffort') || 'low');
  state.settings.aiReasoningEffort = effortRaw === 'default' ? '' : effortRaw;
  state.settings.aiKey = String(fd.get('aiKey') || '').trim();
  state.settings.autoImages = fd.get('autoImages') === 'on';
  save();
  render();
  showToast('Settings saved.', 'success');
}

function exportData() {
  const json = Store.exportStateJson(state);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const stamp = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `ivritcards-backup-${stamp}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Exported JSON backup (media stays on device).', 'success');
}

async function importData(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const next = D.parseImportPayload(text);
    if (!window.confirm('Replace current words, progress and settings with this backup? Media files on this device will be kept, but their metadata comes from the backup.')) return;
    state = next;
    save();
    for (const url of mediaUrls.values()) URL.revokeObjectURL(url);
    mediaUrls.clear();
    await hydrateMediaUrls();
    ui.view = 'study';
    ui.session = false;
    ui.reveal = false;
    render();
    showToast('Backup imported.', 'success');
  } catch (error) {
    showToast(`Import failed: ${error?.message || error}`, 'error');
  }
}

async function resetApp() {
  if (!window.confirm('Delete all words, progress, settings and media on this device? This cannot be undone.')) return;
  try { localStorage.removeItem(Store.STORAGE_KEY); } catch {}
  try { await Store.clearMediaBlobs(); } catch {}
  for (const url of mediaUrls.values()) URL.revokeObjectURL(url);
  mediaUrls.clear();
  state = D.normalizeState(D.defaultState());
  state.createdAt = Date.now();
  save();
  ui.view = 'study';
  ui.session = false;
  ui.reveal = false;
  ui.words = { query: '', category: 'all', status: 'all', limit: 80 };
  ui.library = { filter: 'learned', limit: 80 };
  render();
  showToast('All local data reset.', 'success');
}

// ---------- Shared interactions ----------

function restoreInputFocus(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.focus();
  try { const len = el.value?.length || 0; el.setSelectionRange(len, len); } catch {}
}

function isStandalone() {
  return Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator.standalone === true);
}

function updateInstallButton() {
  const btn = document.getElementById('install-btn');
  if (!btn) return;
  if (isStandalone()) {
    btn.textContent = '✓ Installed';
    btn.disabled = true;
    btn.setAttribute('aria-label', 'IvritCards is installed');
  } else {
    btn.disabled = false;
    btn.textContent = '📲 Install';
    btn.setAttribute('aria-label', 'Install IvritCards app');
  }
}

function detectInstallPlatform() {
  const ua = navigator.userAgent || '';
  const isIOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /android/i.test(ua);
  const isFirefox = /firefox|fxios/i.test(ua);
  return { isIOS, isAndroid, isFirefox };
}

function openInstallModal() {
  const modal = $installModal();
  if (!modal) return;
  const platform = detectInstallPlatform();
  let steps;
  let intro;
  if (isStandalone()) {
    intro = 'IvritCards is already running as an installed app.';
    steps = '<p class="hint">Nothing else to do — your words and media stay on this phone.</p>';
  } else if (platform.isIOS) {
    intro = 'Install on iPhone / iPad:';
    steps = `
      <ol class="install-steps">
        <li>Open this page in <strong>Safari</strong> (or use the Share menu in your current browser).</li>
        <li>Tap the <strong>Share</strong> button (square with an arrow).</li>
        <li>Scroll down and tap <strong>Add to Home Screen</strong>.</li>
        <li>Tap <strong>Add</strong>. IvritCards will appear as an app icon.</li>
      </ol>
      <p class="hint">iOS does not show an automatic install popup; the Share menu is the official way.</p>
    `;
  } else if (platform.isAndroid) {
    intro = 'Install on Android:';
    steps = `
      <ol class="install-steps">
        <li>Open this page in <strong>Chrome</strong> or <strong>Edge</strong>.</li>
        <li>Tap the <strong>⋮</strong> menu in the top-right corner.</li>
        <li>Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>).</li>
        <li>Confirm <strong>Install</strong>.</li>
      </ol>
      <p class="hint">If the install prompt does not appear, reload the page once and check that you are on HTTPS.</p>
    `;
  } else if (platform.isFirefox) {
    intro = 'Install from Firefox:';
    steps = `
      <p class="hint">Firefox mobile does not support full PWA installation. Open this page in Chrome or Safari to install it, or use Firefox’s menu → <strong>Add to Home screen</strong> if your version offers it.</p>
    `;
  } else {
    intro = 'Install on desktop:';
    steps = `
      <ol class="install-steps">
        <li>In <strong>Chrome</strong> or <strong>Edge</strong>, click the install icon in the address bar, or open the <strong>⋮</strong> menu.</li>
        <li>Choose <strong>Install IvritCards</strong> / <strong>Install app</strong>.</li>
        <li>Confirm <strong>Install</strong>.</li>
      </ol>
      <p class="hint">You can also use the browser menu → <strong>Add to Home screen</strong> on mobile browsers.</p>
    `;
  }
  modal.innerHTML = `
    <div class="modal-inner">
      <div class="modal-head">
        <h2>Install IvritCards</h2>
        <button class="btn btn-ghost btn-icon" type="button" data-action="close-install-modal" aria-label="Close">✕</button>
      </div>
      <p>${esc(intro)}</p>
      ${steps}
      <p class="hint small" style="margin-top:10px">Current address: <code>${esc(location.origin + location.pathname)}</code>. Installation and offline mode require HTTPS; the app is available at <code>https://simcha.github.io/langorek/</code>.</p>
      <div class="row wrap" style="margin-top:12px">
        <button class="btn" type="button" data-action="close-install-modal">Got it</button>
      </div>
    </div>
  `;
  if (!modal.open) modal.showModal();
}

function closeInstallModal() {
  const modal = $installModal();
  if (modal?.open) modal.close();
}

async function handleInstallClick() {
  if (deferredInstallPrompt) {
    const prompt = deferredInstallPrompt;
    deferredInstallPrompt = null;
    try {
      prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice?.outcome === 'accepted') showToast('Installing IvritCards…', 'success');
      else showToast('Install cancelled — you can use the browser menu any time.');
    } catch {}
    updateInstallButton();
    return;
  }
  openInstallModal();
}

function bindGlobalEvents() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      ui.view = btn.dataset.nav;
      ui.settingsMessage = '';
      closeModal();
      render();
      window.scrollTo({ top: 0, behavior: 'auto' });
    });
  });

  const main = $main();
  main.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (actionEl) {
      handleAction(actionEl, e);
      return;
    }
    const openEl = e.target.closest('[data-open-word]');
    if (openEl) openWordModal(openEl.dataset.openWord);
  });

  main.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-open-word]')) {
      e.preventDefault();
      openWordModal(e.target.dataset.openWord);
    }
  });

  main.addEventListener('submit', (e) => {
    const form = e.target;
    if (form.id === 'add-word-form') {
      e.preventDefault();
      handleAddWordForm(form);
    } else if (form.id === 'settings-form') {
      e.preventDefault();
      saveSettingsForm(form);
    } else if (form.id === 'word-edit-form') {
      e.preventDefault();
      handleWordEditSubmit(form);
    }
  });

  main.addEventListener('change', (e) => {
    if (e.target.id === 'import-file') importData(e.target.files?.[0]);
  });

  const modal = $modal();
  modal.addEventListener('click', (e) => {
    const actionEl = e.target.closest('[data-action]');
    if (actionEl) handleAction(actionEl, e);
  });
  modal.addEventListener('submit', (e) => {
    if (e.target.id === 'word-edit-form') {
      e.preventDefault();
      handleWordEditSubmit(e.target);
    }
  });
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });

  const mediaModal = $mediaModal();
  if (mediaModal) {
    mediaModal.addEventListener('click', (e) => {
      const actionEl = e.target.closest('[data-action]');
      if (actionEl) handleAction(actionEl, e);
    });
    mediaModal.addEventListener('submit', (e) => {
      if (e.target.id === 'picture-search-form') {
        e.preventDefault();
        const query = document.getElementById('picture-query')?.value.trim() || '';
        ui.picturePicker.query = query;
        ui.picturePicker.images = [];
        ui.picturePicker.page = 1;
        fetchPictureProposals(1);
      }
    });
    mediaModal.addEventListener('change', (e) => {
      if (['picker-photo-input', 'picker-gallery-input', 'picker-video-input', 'picker-video-gallery-input'].includes(e.target.id)) {
        handlePickerMediaFile(e.target.files?.[0]);
      }
    });
    mediaModal.addEventListener('click', (e) => {
      if (e.target === mediaModal) closeMediaModal();
    });
    mediaModal.addEventListener('close', () => {
      if (!mediaModal.open) {
        picturePickerRun++;
        ui.picturePicker.wordId = null;
      }
    });
  }

  const installBtn = document.getElementById('install-btn');
  installBtn?.addEventListener('click', handleInstallClick);
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    updateInstallButton();
  });
  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    updateInstallButton();
    showToast('IvritCards installed.', 'success');
  });
  window.matchMedia?.('(display-mode: standalone)')?.addEventListener?.('change', updateInstallButton);

  const installModal = $installModal();
  if (installModal) {
    installModal.addEventListener('click', (e) => {
      const actionEl = e.target.closest('[data-action]');
      if (actionEl) {
        handleAction(actionEl, e);
        return;
      }
      if (e.target === installModal) closeInstallModal();
    });
  }

  window.addEventListener('online', updateNetworkBadge);
  window.addEventListener('offline', updateNetworkBadge);
}

function handleAddWordForm(form) {
  const fd = new FormData(form);
  try {
    const word = D.addCustomWord(state, {
      hebrew: fd.get('hebrew'),
      english: fd.get('english'),
      transliteration: fd.get('transliteration'),
      category: fd.get('category'),
      emoji: fd.get('emoji'),
      notes: fd.get('notes'),
      forms: {
        infinitive: fd.get('infinitive'),
        present: {
          masculineSingular: fd.get('presentMasc'),
          feminineSingular: fd.get('presentFem'),
          masculinePlural: fd.get('presentMascPlural'),
          femininePlural: fd.get('presentFemPlural'),
        },
      },
    });
    save();
    render();
    showToast(`Added “${word.hebrew}” — ${word.english}.`, 'success');
    document.querySelector('#add-word-form input[name="hebrew"]')?.focus();
  } catch (error) {
    showToast(error?.message || 'Could not add word', 'error');
  }
}

function handleAction(el, event) {
  const action = el.dataset.action;
  const id = el.dataset.id;
  switch (action) {
    case 'goto-words':
      ui.view = 'words';
      render();
      break;
    case 'goto-study':
      ui.view = 'study';
      ui.session = false;
      render();
      break;
    case 'prepare-lesson':
      prepareLesson();
      break;
    case 'continue-lesson':
      if (activeLesson()) {
        ui.session = true;
        ui.reveal = false;
        ui.view = 'study';
        render();
      }
      break;
    case 'exit-session':
      ui.session = false;
      ui.reveal = false;
      render();
      break;
    case 'reveal':
      ui.reveal = true;
      render();
      break;
    case 'grade':
      handleGrade(el.dataset.grade);
      break;
    case 'finish-lesson':
      if (state.lesson && activeLesson()) {
        if (window.confirm('Finish this lesson early? Completed “Good” words will be marked learned.')) {
          D.finishLessonEarly(state);
          save();
          ui.session = false;
          ui.reveal = false;
          render();
          showToast('Lesson finished early.');
        }
      }
      break;
    case 'speak-word':
      speakHebrew(el.dataset.text);
      break;
    case 'set-word-category':
      ui.words.category = el.dataset.value;
      ui.words.limit = 80;
      render();
      break;
    case 'set-word-status':
      ui.words.status = el.dataset.value;
      ui.words.limit = 80;
      render();
      break;
    case 'words-more':
      ui.words.limit += 80;
      render();
      break;
    case 'library-more':
      ui.library.limit += 80;
      render();
      break;
    case 'set-library-filter':
      ui.library.filter = el.dataset.value;
      ui.library.limit = 80;
      render();
      break;
    case 'mark-known':
      D.setWordStatus(state, id, 'known');
      commit();
      showToast('Marked known.');
      break;
    case 'mark-ignore':
      D.setWordStatus(state, id, 'ignored');
      commit();
      showToast('Ignored — revive it any time from Library.');
      break;
    case 'mark-new':
      D.setWordStatus(state, id, 'new');
      commit();
      showToast('Moved back to New.');
      break;
    case 'revive':
      D.reviveWord(state, id);
      save();
      render();
      showToast('Revived into Learning. Use Review 25 to study it.');
      break;
    case 'study-word':
      closeModal();
      startSingleWordLesson(id);
      break;
    case 'open-word':
      openWordModal(id);
      break;
    case 'start-review':
      startReviewLesson();
      break;
    case 'close-modal':
      closeModal();
      break;
    case 'open-picture-picker':
      openPicturePicker(id);
      break;
    case 'close-media-modal':
      closeMediaModal();
      break;
    case 'show-install-help':
      openInstallModal();
      break;
    case 'close-install-modal':
      closeInstallModal();
      break;
    case 'choose-remote-image':
      chooseRemoteImage(Number(el.dataset.index));
      break;
    case 'more-picture-proposals':
      if (!ui.picturePicker.loading && ui.picturePicker.hasMore) fetchPictureProposals(ui.picturePicker.page + 1);
      break;
    case 'use-emoji-picture':
      useEmojiPicture();
      break;
    case 'use-custom-media':
      useCustomMedia();
      break;
    case 'delete-custom':
      deleteCustomWord(id);
      break;
    case 'delete-media':
      deleteMedia(id, el.dataset.wordId);
      break;
    case 'pick-word': {
      const picker = el.dataset.picker;
      if (picker === 'media') {
        ui.add.mediaWordId = id;
        ui.add.mediaWordQuery = '';
      } else {
        ui.add.photoWordId = id;
        ui.add.photoWordQuery = '';
      }
      render();
      break;
    }
    case 'clear-picked-word': {
      const picker = el.dataset.picker;
      if (picker === 'media') ui.add.mediaWordId = null;
      else ui.add.photoWordId = null;
      render();
      break;
    }
    case 'save-media':
      saveMediaToWord();
      break;
    case 'save-photo':
      savePhotoLab();
      break;
    case 'ai-photo-labels':
      requestPhotoLabels();
      break;
    case 'use-suggestion':
      usePhotoSuggestion(Number(el.dataset.index));
      break;
    case 'remove-hotspot':
      ui.add.photoHotspots.splice(Number(el.dataset.index), 1);
      render();
      break;
    case 'export-data':
      exportData();
      break;
    case 'reset-app':
      resetApp();
      break;
    default:
      console.warn('Unknown action', action);
  }
}

function handleGrade(grade) {
  if (!activeLesson()) return;
  const result = D.gradeLessonWord(state, grade);
  save();
  ui.reveal = false;
  if (result.done) {
    ui.session = false;
    ui.view = 'study';
    const lesson = state.lesson;
    const main = $main();
    render();
    if (lesson) renderLessonDone(main);
    showToast('Lesson complete! 🎉', 'success');
  } else {
    render();
  }
}

// ---------- Boot ----------

async function hydrateMediaUrls() {
  const blobIds = [...new Set(state.media.map((m) => m.blobId).filter(Boolean))];
  await Promise.all(blobIds.map(async (blobId) => {
    if (mediaUrls.has(blobId)) return;
    try {
      const blob = await Store.getMediaBlob(blobId);
      if (blob) mediaUrls.set(blobId, URL.createObjectURL(blob));
    } catch {}
  }));
}

function updateNetworkBadge() {
  const badge = document.getElementById('network-badge');
  if (badge) badge.hidden = navigator.onLine !== false;
}

async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('./sw.js', { scope: './' });
  } catch (error) {
    console.warn('Service worker registration failed', error);
  }
}

async function init() {
  bindGlobalEvents();
  updateNetworkBadge();
  updateInstallButton();
  await hydrateMediaUrls();
  render();
  registerServiceWorker();
}

init();
