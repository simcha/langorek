// Pure domain logic for IvritCards. No DOM or browser APIs live here.

export const STATUSES = ['new', 'learning', 'learned', 'known', 'ignored'];
export const CATEGORY_PRIORITY = ['noun', 'verb', 'other'];
export const LEVEL_ORDER = { A1: 0, A2: 1, B1: 2, B2: 3, C1: 4, C2: 5 };

// Concrete nouns and action verbs that are especially easy to depict with an
// emoji, a photo or a short video. The AI candidate pool puts these in front
// (within the requested category priority) so low-rank household words like
// שולחן / כיור can appear before the whole 1000-word list has been worked through.
export const STARTER_VISUAL_HEBREW = new Set([
  'דלת', 'שולחן', 'כיור', 'חלון', 'מיטה', 'מטבח', 'מקרר', 'שירותים', 'מפתח', 'טלפון',
  'מים', 'לחם', 'קפה', 'חלב', 'אוכל', 'ארוחה', 'ספר', 'מכונית', 'בית', 'שמש', 'ירח',
  'כלב', 'חתול', 'עץ', 'פרח', 'יד', 'עין', 'ראש', 'רגל', 'אוזן', 'שן', 'ילד', 'תינוק',
  'אמא', 'אבא', 'אח', 'אחות', 'משפחה', 'חבר', 'מורה', 'תלמיד', 'ים', 'הר', 'גשם', 'שלג',
  'אש', 'ציפור', 'דג', 'סוס', 'פרה', 'עבודה', 'משחק', 'תמונה', 'שעון', 'מחשב', 'אישה',
  'איש', 'אדם', 'בעל', 'מלך', 'צבא', 'מלחמה', 'כסף', 'שוק', 'חנות', 'מחיר', 'מטרה',
  'הלך', 'קפץ', 'אכל', 'שתה', 'ישן', 'ישב', 'עמד', 'רץ', 'קרא', 'כתב', 'דיבר', 'שמע',
  'ראה', 'אהב', 'שיחק', 'עבד', 'בישל', 'קנה', 'מכר', 'פתח', 'סגר', 'נסע', 'בא', 'נתן',
  'לקח', 'צחק', 'בכה', 'צייר', 'רקד', 'שר', 'שחה', 'טס', 'זרק', 'תפס', 'הרים', 'עזר',
]);
export const OLD_DEFAULT_AI_MODEL = 'openai/gpt-4o-mini';
export const REASONING_EFFORTS = ['max', 'xhigh', 'high', 'medium', 'low', 'minimal', 'none'];
export const DEFAULT_SETTINGS = {
  aiBaseUrl: 'https://openrouter.ai/api/v1',
  aiModel: 'deepseek/deepseek-v4.1-flash-1214',
  aiReasoningEffort: 'low',
  aiKey: '',
  autoImages: true,
  lessonSize: 25,
  priority: 'nouns-first',
};

export function categoryFromPos(pos) {
  const p = String(pos || '').toLowerCase();
  if (p === 'noun') return 'noun';
  if (p === 'verb') return 'verb';
  return 'other';
}

export function defaultState() {
  return {
    version: 2,
    wordState: {},
    wordDetails: {},
    customWords: [],
    media: [],
    lesson: null,
    settings: { ...DEFAULT_SETTINGS },
    createdAt: null,
    updatedAt: null,
  };
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

export function normalizeState(raw) {
  const base = defaultState();
  if (!isObject(raw)) return base;
  const rawVersion = Number(raw.version) || 1;
  const rawSettings = isObject(raw.settings) ? raw.settings : {};
  const settings = { ...DEFAULT_SETTINGS, ...rawSettings };
  // Migrate states saved before the AI planner defaults switched to DeepSeek 1214 low.
  if (rawVersion < 2 && rawSettings.aiModel === OLD_DEFAULT_AI_MODEL && !('aiReasoningEffort' in rawSettings)) {
    settings.aiModel = DEFAULT_SETTINGS.aiModel;
    settings.aiReasoningEffort = DEFAULT_SETTINGS.aiReasoningEffort;
  }
  if (settings.aiReasoningEffort === 'default' || settings.aiReasoningEffort === '') {
    settings.aiReasoningEffort = '';
  } else if (!REASONING_EFFORTS.includes(settings.aiReasoningEffort)) {
    settings.aiReasoningEffort = DEFAULT_SETTINGS.aiReasoningEffort;
  }
  return {
    ...base,
    ...raw,
    wordState: isObject(raw.wordState) ? raw.wordState : {},
    wordDetails: isObject(raw.wordDetails) ? raw.wordDetails : {},
    customWords: Array.isArray(raw.customWords) ? raw.customWords.filter(isObject) : [],
    media: Array.isArray(raw.media) ? raw.media.filter(isObject) : [],
    lesson: isObject(raw.lesson) && Array.isArray(raw.lesson.queue) && Array.isArray(raw.lesson.wordIds)
      ? { ...raw.lesson, completed: Array.isArray(raw.lesson.completed) ? raw.lesson.completed : [], goodIds: Array.isArray(raw.lesson.goodIds) ? raw.lesson.goodIds : [] }
      : null,
    settings,
    version: 2,
  };
}

export function getWordState(state, id) {
  return state.wordState[id] || { status: 'new', correct: 0, wrong: 0, reviews: 0, lastReviewed: null };
}

export function getWordStatus(state, id) {
  return getWordState(state, id).status || 'new';
}

export function setWordStatus(state, id, status, now = Date.now()) {
  if (!STATUSES.includes(status)) throw new Error(`Unknown status: ${status}`);
  const current = getWordState(state, id);
  state.wordState[id] = { ...current, status, lastReviewed: now };
  state.updatedAt = now;
  return state;
}

export function mergeWord(base, state) {
  const ws = getWordState(state, base.id);
  const details = state.wordDetails[base.id] || {};
  return {
    ...base,
    ...details,
    status: ws.status || 'new',
    correct: ws.correct || 0,
    wrong: ws.wrong || 0,
    reviews: ws.reviews || 0,
    lastReviewed: ws.lastReviewed || null,
  };
}

export function getAllWords(frequency, state) {
  const freq = frequency.map((w) => mergeWord(w, state));
  const custom = state.customWords.map((w) => mergeWord({ ...w, custom: true }, state));
  return [...freq, ...custom];
}

export function addCustomWord(state, input, now = Date.now()) {
  const hebrew = String(input.hebrew || '').trim();
  const english = String(input.english || '').trim();
  if (!hebrew) throw new Error('Hebrew word is required');
  if (!english) throw new Error('English meaning is required');
  const category = ['noun', 'verb', 'other'].includes(input.category) ? input.category : 'other';
  const id = input.id || `custom-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const word = {
    id,
    rank: null,
    hebrew,
    english,
    pos: category === 'other' ? 'other' : category,
    category,
    level: input.level || 'custom',
    custom: true,
    createdAt: now,
  };
  state.customWords.push(word);
  const details = {};
  for (const key of ['transliteration', 'notes', 'emoji', 'mediaQuery', 'mediaType', 'exampleHebrew', 'exampleEnglish']) {
    if (input[key] != null && String(input[key]).trim() !== '') details[key] = String(input[key]).trim();
  }
  if (isObject(input.forms)) {
    const forms = normalizeForms(input.forms);
    if (forms) details.forms = forms;
  }
  if (Object.keys(details).length) state.wordDetails[id] = { ...(state.wordDetails[id] || {}), ...details };
  state.wordState[id] = { status: 'new', correct: 0, wrong: 0, reviews: 0, lastReviewed: null };
  state.updatedAt = now;
  return word;
}

export function updateCustomWord(state, id, input, now = Date.now()) {
  const word = state.customWords.find((w) => w.id === id);
  if (!word) throw new Error('Custom word not found');
  if (input.hebrew != null) {
    const val = String(input.hebrew).trim();
    if (!val) throw new Error('Hebrew word is required');
    word.hebrew = val;
  }
  if (input.english != null) {
    const val = String(input.english).trim();
    if (!val) throw new Error('English meaning is required');
    word.english = val;
  }
  if (input.category && ['noun', 'verb', 'other'].includes(input.category)) {
    word.category = input.category;
    word.pos = input.category === 'other' ? 'other' : input.category;
  }
  const details = { ...(state.wordDetails[id] || {}) };
  for (const key of ['transliteration', 'notes', 'emoji', 'mediaQuery', 'mediaType', 'exampleHebrew', 'exampleEnglish']) {
    if (input[key] !== undefined) {
      const val = String(input[key]).trim();
      if (val) details[key] = val;
      else delete details[key];
    }
  }
  if (input.forms !== undefined) {
    const forms = input.forms ? normalizeForms(input.forms) : null;
    if (forms) details.forms = forms;
    else delete details.forms;
  }
  state.wordDetails[id] = details;
  state.updatedAt = now;
  return word;
}

export function removeCustomWord(state, id) {
  state.customWords = state.customWords.filter((w) => w.id !== id);
  delete state.wordState[id];
  delete state.wordDetails[id];
  state.media = state.media.filter((m) => m.wordId !== id);
  return state;
}

function rankKey(word) {
  if (word.custom) return -1;
  return Number.isFinite(word.rank) ? word.rank : 99999;
}

function levelKey(word) {
  return LEVEL_ORDER[word.level] ?? 99;
}

export function sortCandidates(words, priority = 'nouns-first') {
  const copy = [...words];
  const categoryOrder = (category) => {
    if (priority === 'verbs-first') return { verb: 0, noun: 1, other: 2 }[category] ?? 3;
    return { noun: 0, verb: 1, other: 2 }[category] ?? 3;
  };
  if (priority === 'mixed') {
    copy.sort((a, b) => levelKey(a) - levelKey(b) || rankKey(a) - rankKey(b) || a.hebrew.localeCompare(b.hebrew, 'he'));
  } else if (priority === 'review') {
    copy.sort((a, b) => (b.reviews || 0) - (a.reviews || 0) || (a.lastReviewed || 0) - (b.lastReviewed || 0) || rankKey(a) - rankKey(b));
  } else {
    copy.sort((a, b) => categoryOrder(a.category) - categoryOrder(b.category) || rankKey(a) - rankKey(b) || levelKey(a) - levelKey(b));
  }
  return copy;
}

export function buildLocalLesson(words, state, opts = {}) {
  const size = Math.max(1, Math.min(100, Number(opts.size) || 25));
  const priority = opts.priority || state.settings?.priority || 'nouns-first';
  const includeStatuses = opts.includeStatuses || (priority === 'review' ? ['learning', 'learned', 'ignored'] : ['new']);
  const candidates = words.filter((w) => includeStatuses.includes(getWordStatus(state, w.id)));
  return sortCandidates(candidates, priority).slice(0, size);
}

export function buildLessonCandidates(words, state, opts = {}) {
  const priority = opts.priority || state.settings?.priority || 'nouns-first';
  const includeStatuses = opts.includeStatuses || (priority === 'review' ? ['learning', 'learned', 'ignored'] : ['new']);
  const maxCandidates = Number(opts.maxCandidates) || 120;
  const sorted = sortCandidates(words.filter((w) => includeStatuses.includes(getWordStatus(state, w.id))), priority);
  if (priority === 'review') return sorted.slice(0, maxCandidates);
  const front = [];
  const rest = [];
  for (const word of sorted) {
    const matchesCategory = priority === 'mixed'
      || (priority === 'verbs-first' ? word.category === 'verb' : word.category === 'noun');
    const isStarter = matchesCategory && STARTER_VISUAL_HEBREW.has(word.hebrew);
    (isStarter ? front : rest).push(word);
  }
  return [...front, ...rest].slice(0, maxCandidates);
}

export function normalizeForms(raw) {
  if (!isObject(raw)) return null;
  const presentRaw = isObject(raw.present) ? raw.present : raw;
  const present = {
    masculineSingular: stringField(presentRaw.masculineSingular ?? presentRaw.masculine ?? presentRaw.mascSing),
    feminineSingular: stringField(presentRaw.feminineSingular ?? presentRaw.feminine ?? presentRaw.femSing),
    masculinePlural: stringField(presentRaw.masculinePlural ?? presentRaw.mascPlural),
    femininePlural: stringField(presentRaw.femininePlural ?? presentRaw.femPlural),
  };
  const cleanedPresent = Object.fromEntries(Object.entries(present).filter(([, v]) => v));
  const examples = Array.isArray(raw.examples)
    ? raw.examples
      .filter(isObject)
      .map((e) => ({ hebrew: stringField(e.hebrew), english: stringField(e.english) }))
      .filter((e) => e.hebrew || e.english)
      .slice(0, 6)
    : [];
  const forms = {};
  const infinitive = stringField(raw.infinitive);
  if (infinitive) forms.infinitive = infinitive;
  if (Object.keys(cleanedPresent).length) forms.present = cleanedPresent;
  if (examples.length) forms.examples = examples;
  return Object.keys(forms).length ? forms : null;
}

function stringField(value, max = 240) {
  if (value == null) return '';
  return String(value).trim().slice(0, max);
}

export function extractEnrichment(raw) {
  if (!isObject(raw)) return {};
  const out = {};
  const transliteration = stringField(raw.transliteration, 120);
  const emoji = stringField(raw.emoji, 24);
  const mediaQuery = stringField(raw.mediaQuery, 120);
  const mediaType = raw.mediaType === 'video' ? 'video' : raw.mediaType === 'image' ? 'image' : '';
  const exampleHebrew = stringField(raw.exampleHebrew, 240);
  const exampleEnglish = stringField(raw.exampleEnglish, 240);
  const notes = stringField(raw.notes, 320);
  if (transliteration) out.transliteration = transliteration;
  if (emoji) out.emoji = emoji;
  if (mediaQuery) out.mediaQuery = mediaQuery;
  if (mediaType) out.mediaType = mediaType;
  if (exampleHebrew) out.exampleHebrew = exampleHebrew;
  if (exampleEnglish) out.exampleEnglish = exampleEnglish;
  if (notes) out.notes = notes;
  const forms = normalizeForms(raw.forms || {
    infinitive: raw.infinitive,
    present: {
      masculineSingular: raw.presentMasculine ?? raw.presentMascSing,
      feminineSingular: raw.presentFeminine ?? raw.presentFemSing,
      masculinePlural: raw.presentMasculinePlural ?? raw.presentMascPlural,
      femininePlural: raw.presentFemininePlural ?? raw.presentFemPlural,
    },
    examples: raw.examples,
  });
  if (forms) out.forms = forms;
  return out;
}

export function parseAiLessonJson(text) {
  let source = String(text || '').trim();
  source = source.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    const start = source.indexOf('{');
    const end = source.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) throw new Error('AI response was not valid JSON');
    parsed = JSON.parse(source.slice(start, end + 1));
  }
  const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.words) ? parsed.words : null;
  if (!items) throw new Error('AI response did not contain a words array');
  return items;
}

export function buildAiLessonMessages(candidates, size = 25) {
  const slim = candidates.map((w) => ({
    id: w.id,
    hebrew: w.hebrew,
    english: w.english,
    pos: w.pos,
    category: w.category,
    rank: w.rank,
  }));
  return [
    {
      role: 'system',
      content: 'You are a Hebrew beginner-vocabulary lesson designer. Return only JSON. Choose words that are easy to depict with an emoji, a small photo or a very short video. Respect the requested priority order. Never invent word ids; only use ids from the candidate list.',
    },
    {
      role: 'user',
      content: `Pick up to ${size} words from these candidates for a 25-word Hebrew lesson. Prefer concrete nouns first, then common action verbs, then other useful words. For every chosen word return:\n` +
        `{"words":[{"id":"<candidate id>","transliteration":"...","emoji":"🪑","mediaType":"image","mediaQuery":"short concrete English photo or video search query","exampleHebrew":"...","exampleEnglish":"...","infinitive":"ל...","presentMasculine":"...","presentFeminine":"...","presentMasculinePlural":"...","presentFemininePlural":"..."}]}\n` +
        `For verbs, include the Hebrew infinitive with lamed ל and present-tense forms. For nouns, give a simple emoji and a very short media query. Keep the JSON compact and valid.\n\nCandidates:\n${JSON.stringify(slim)}`,
    },
  ];
}

export function applyAiLesson(aiItems, candidates, size = 25) {
  const byId = new Map(candidates.map((w) => [w.id, w]));
  const selected = [];
  const details = {};
  const seen = new Set();
  for (const item of Array.isArray(aiItems) ? aiItems : []) {
    const id = item && typeof item === 'object' ? String(item.id ?? item.wordId ?? '') : '';
    if (!id || !byId.has(id) || seen.has(id)) continue;
    seen.add(id);
    selected.push(byId.get(id));
    const enrichment = extractEnrichment(item);
    if (Object.keys(enrichment).length) details[id] = enrichment;
    if (selected.length >= size) break;
  }
  for (const word of candidates) {
    if (selected.length >= size) break;
    if (seen.has(word.id)) continue;
    seen.add(word.id);
    selected.push(word);
  }
  return { selected, details, aiPicked: Object.keys(details).length > 0 };
}

export function createLesson(state, words, opts = {}, now = Date.now()) {
  const size = Math.max(1, Math.min(100, Number(opts.size) || state.settings?.lessonSize || 25));
  const selected = Array.isArray(opts.selected) ? opts.selected.slice(0, size) : [];
  if (!selected.length) throw new Error('No words available for a lesson');
  const wordIds = selected.map((w) => w.id);
  const lesson = {
    id: `lesson-${now.toString(36)}`,
    wordIds,
    queue: [...wordIds],
    completed: [],
    goodIds: [],
    source: opts.source || 'local',
    usedAi: Boolean(opts.usedAi),
    priority: opts.priority || state.settings?.priority || 'nouns-first',
    createdAt: now,
    finishedAt: null,
  };
  state.lesson = lesson;
  for (const id of wordIds) {
    const ws = getWordState(state, id);
    state.wordState[id] = { ...ws, status: 'learning' };
  }
  // Persist enrichment returned by AI or by local fallback.
  if (isObject(opts.details)) {
    for (const [id, detail] of Object.entries(opts.details)) {
      if (wordIds.includes(id) && isObject(detail)) {
        state.wordDetails[id] = { ...(state.wordDetails[id] || {}), ...detail };
      }
    }
  }
  state.updatedAt = now;
  return lesson;
}

export function currentLessonWord(state) {
  const lesson = state.lesson;
  if (!lesson || !Array.isArray(lesson.queue) || lesson.queue.length === 0) return null;
  return lesson.queue[0];
}

export function gradeLessonWord(state, grade, now = Date.now()) {
  const lesson = state.lesson;
  if (!lesson || !Array.isArray(lesson.queue) || lesson.queue.length === 0) return { done: true };
  const id = lesson.queue[0];
  const ws = getWordState(state, id);
  const nextState = { ...ws, reviews: (ws.reviews || 0) + 1, lastReviewed: now };
  let finished = false;
  if (grade === 'again') {
    nextState.wrong = (ws.wrong || 0) + 1;
    nextState.status = 'learning';
    lesson.queue = [...lesson.queue.slice(1), id];
  } else {
    lesson.queue = lesson.queue.slice(1);
    if (!lesson.completed.includes(id)) lesson.completed.push(id);
    if (grade === 'good') {
      nextState.correct = (ws.correct || 0) + 1;
      nextState.status = 'learning';
      if (!lesson.goodIds.includes(id)) lesson.goodIds.push(id);
    } else if (grade === 'known') {
      nextState.status = 'known';
    } else if (grade === 'ignored') {
      nextState.status = 'ignored';
    } else {
      throw new Error(`Unknown grade: ${grade}`);
    }
  }
  state.wordState[id] = nextState;
  if (lesson.queue.length === 0 && !lesson.finishedAt) {
    lesson.finishedAt = now;
    for (const goodId of lesson.goodIds) {
      const goodState = getWordState(state, goodId);
      state.wordState[goodId] = { ...goodState, status: 'learned' };
    }
    finished = true;
  }
  state.updatedAt = now;
  return { done: lesson.queue.length === 0, finished, wordId: id, nextWordId: lesson.queue[0] || null };
}

export function finishLessonEarly(state, now = Date.now()) {
  const lesson = state.lesson;
  if (!lesson) return;
  for (const id of lesson.goodIds || []) {
    const ws = getWordState(state, id);
    state.wordState[id] = { ...ws, status: 'learned' };
  }
  lesson.finishedAt = now;
  state.updatedAt = now;
}

export function reviveWord(state, id, now = Date.now()) {
  setWordStatus(state, id, 'learning', now);
  return state;
}

export function countByStatus(words, state) {
  const counts = { new: 0, learning: 0, learned: 0, known: 0, ignored: 0, total: words.length };
  for (const word of words) {
    const status = getWordStatus(state, word.id);
    if (status in counts) counts[status] += 1;
  }
  return counts;
}

export function filterWords(words, { query = '', category = 'all', status = 'all' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  return words.filter((word) => {
    if (category !== 'all' && word.category !== category) return false;
    if (status !== 'all' && word.status !== status) return false;
    if (!q) return true;
    if (String(word.hebrew || '').toLowerCase().includes(q)) return true;
    if (String(word.transliteration || '').toLowerCase().includes(q)) return true;
    if (String(word.notes || '').toLowerCase().includes(q)) return true;
    const english = String(word.english || '').toLowerCase();
    if (!english.includes(q)) return false;
    // For English, match whole words so "table" does not match "vegetable".
    if (/^[a-z]/.test(q)) {
      const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(^|[^a-z])${escaped}([^a-z]|$)`).test(english);
    }
    return true;
  });
}

export function parseImportPayload(text) {
  const data = JSON.parse(String(text || ''));
  if (!isObject(data)) throw new Error('Import must be a JSON object');
  const normalized = normalizeState(data.state || data);
  return normalized;
}

export function validateHotspot(x, y) {
  const nx = Number(x);
  const ny = Number(y);
  if (!Number.isFinite(nx) || !Number.isFinite(ny)) throw new Error('Invalid hotspot coordinates');
  return {
    x: Math.round(Math.max(0, Math.min(100, nx)) * 10) / 10,
    y: Math.round(Math.max(0, Math.min(100, ny)) * 10) / 10,
  };
}

export function addMediaRecord(state, input, now = Date.now()) {
  if (!isObject(input)) throw new Error('Invalid media record');
  if (!input.wordId) throw new Error('Media needs a word');
  if (!input.blobId) throw new Error('Media needs a blob');
  const record = {
    id: input.id || `media-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    wordId: String(input.wordId),
    blobId: String(input.blobId),
    type: input.type === 'video' ? 'video' : 'image',
    caption: stringField(input.caption, 200),
    hotspot: input.hotspot ? validateHotspot(input.hotspot.x, input.hotspot.y) : null,
    createdAt: now,
  };
  state.media.push(record);
  state.updatedAt = now;
  return record;
}

export function removeMediaRecord(state, id) {
  state.media = state.media.filter((m) => m.id !== id);
  return state;
}
