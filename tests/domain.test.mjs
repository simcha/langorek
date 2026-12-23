import test from 'node:test';
import assert from 'node:assert/strict';
import * as D from '../js/domain.js';
import { FREQUENCY_WORDS } from '../js/frequency-data.js';
import { curatedVerbForms, emojiForWord } from '../js/visuals.js';
import * as Store from '../js/store.js';
import * as AI from '../js/ai.js';
import * as Media from '../js/media.js';

test('bundled frequency list has 1000 unique, ranked words including table/sink/door', () => {
  assert.equal(FREQUENCY_WORDS.length, 1000);
  assert.equal(new Set(FREQUENCY_WORDS.map((w) => w.id)).size, 1000);
  assert.equal(new Set(FREQUENCY_WORDS.map((w) => w.hebrew)).size, 1000);
  assert.deepEqual([...FREQUENCY_WORDS.map((w) => w.rank)].sort((a, b) => a - b), Array.from({ length: 1000 }, (_, i) => i + 1));
  const words = new Set(FREQUENCY_WORDS.map((w) => w.hebrew));
  for (const hebrew of ['שולחן', 'כיור', 'דלת']) assert.ok(words.has(hebrew), `missing ${hebrew}`);
  const door = FREQUENCY_WORDS.find((w) => w.hebrew === 'דלת');
  assert.equal(door.english, 'door');
  assert.equal(door.category, 'noun');
  for (const w of FREQUENCY_WORDS) {
    assert.ok(w.id && w.hebrew && w.english && w.category && w.pos && w.level);
    assert.ok(['noun', 'verb', 'other'].includes(w.category));
  }
  assert.ok(FREQUENCY_WORDS.filter((w) => w.category === 'noun').length > 400);
  assert.ok(FREQUENCY_WORDS.filter((w) => w.category === 'verb').length > 150);
});

test('category mapping and filters work', () => {
  assert.equal(D.categoryFromPos('noun'), 'noun');
  assert.equal(D.categoryFromPos('verb'), 'verb');
  assert.equal(D.categoryFromPos('adverb'), 'other');
  const state = D.defaultState();
  const words = D.getAllWords(FREQUENCY_WORDS, state);
  assert.equal(words.length, 1000);
  assert.equal(D.filterWords(words, { category: 'noun' }).length, FREQUENCY_WORDS.filter((w) => w.category === 'noun').length);
  const table = words.find((w) => w.hebrew === 'שולחן');
  assert.equal(D.filterWords(words, { query: 'table' })[0].hebrew, 'שולחן');
  assert.ok(D.filterWords(words, { query: 'שולחן' }).some((w) => w.id === table.id));
});

test('local lesson picks 25 highest-priority new words and excludes known/ignored', () => {
  const state = D.defaultState();
  const words = D.getAllWords(FREQUENCY_WORDS, state);
  const lesson = D.buildLocalLesson(words, state, { size: 25, priority: 'nouns-first' });
  assert.equal(lesson.length, 25);
  assert.ok(lesson.every((w) => w.category === 'noun'));
  const ranks = lesson.map((w) => w.rank);
  assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));

  // Mark every noun in the first 10 known and every noun in the next 5 ignored.
  const nouns = D.sortCandidates(words.filter((w) => w.category === 'noun'), 'nouns-first');
  for (const w of nouns.slice(0, 10)) D.setWordStatus(state, w.id, 'known');
  for (const w of nouns.slice(10, 15)) D.setWordStatus(state, w.id, 'ignored');
  const next = D.buildLocalLesson(words, state, { size: 5, priority: 'nouns-first' });
  assert.equal(next.length, 5);
  assert.equal(next[0].id, nouns[15].id);

  const verbsFirst = D.buildLocalLesson(words, state, { size: 5, priority: 'verbs-first' });
  assert.ok(verbsFirst.every((w) => w.category === 'verb'));
  const mixed = D.buildLocalLesson(words, state, { size: 25, priority: 'mixed' });
  assert.equal(mixed.length, 25);
  const levels = mixed.map((w) => D.LEVEL_ORDER[w.level]);
  assert.deepEqual(levels, [...levels].sort((a, b) => a - b));

  // Custom words are prioritized within their category.
  D.addCustomWord(state, { hebrew: 'בדיקה', english: 'custom test', category: 'noun' });
  const withCustom = D.buildLocalLesson(D.getAllWords(FREQUENCY_WORDS, state), state, { size: 25, priority: 'nouns-first' });
  assert.equal(withCustom[0].custom, true);

  // The AI candidate pool boosts concrete starter words even when their frequency rank is low.
  const pool = D.buildLessonCandidates(D.getAllWords(FREQUENCY_WORDS, D.defaultState()), D.defaultState(), { maxCandidates: 120, priority: 'nouns-first' });
  for (const hebrew of ['שולחן', 'כיור', 'דלת']) {
    assert.ok(pool.some((w) => w.hebrew === hebrew), `AI candidate pool should include ${hebrew}`);
  }
});

test('lesson creation, grades, again, known, ignored and completion statuses', () => {
  const state = D.defaultState();
  const words = D.getAllWords(FREQUENCY_WORDS, state);
  const selected = D.buildLocalLesson(words, state, { size: 3, priority: 'nouns-first' });
  const lesson = D.createLesson(state, words, { selected, details: { [selected[0].id]: { emoji: '🪑' } }, source: 'local', priority: 'nouns-first' });
  assert.equal(lesson.wordIds.length, 3);
  assert.deepEqual(lesson.queue, selected.map((w) => w.id));
  assert.ok(selected.every((w) => D.getWordStatus(state, w.id) === 'learning'));
  assert.equal(D.currentLessonWord(state), selected[0].id);

  const first = D.currentLessonWord(state);
  const again = D.gradeLessonWord(state, 'again');
  assert.equal(again.done, false);
  assert.equal(again.nextWordId, selected[1].id);
  assert.equal(state.lesson.queue[0], selected[1].id);
  assert.equal(state.lesson.queue[state.lesson.queue.length - 1], first);

  const good1 = D.gradeLessonWord(state, 'good');
  assert.equal(good1.done, false);
  D.gradeLessonWord(state, 'known');
  const last = D.gradeLessonWord(state, 'good');
  assert.equal(last.done, true);
  assert.equal(last.finished, true);
  assert.ok(state.lesson.finishedAt);
  assert.ok(state.lesson.completed.includes(selected[0].id));
  assert.equal(D.getWordStatus(state, selected[0].id), 'learned');
  assert.equal(D.getWordStatus(state, selected[2].id), 'known');
  assert.equal(D.getWordStatus(state, selected[1].id), 'learned');

  // Early finish marks good words learned.
  const state2 = D.defaultState();
  const w2 = D.getAllWords(FREQUENCY_WORDS, state2);
  const sel2 = D.buildLocalLesson(w2, state2, { size: 2, priority: 'nouns-first' });
  D.createLesson(state2, w2, { selected: sel2 });
  D.gradeLessonWord(state2, 'good');
  D.finishLessonEarly(state2);
  assert.equal(D.getWordStatus(state2, sel2[0].id), 'learned');
  assert.equal(D.getWordStatus(state2, sel2[1].id), 'learning');
});

test('custom words can be added, updated, enriched and removed', () => {
  const state = D.defaultState();
  const word = D.addCustomWord(state, {
    hebrew: 'ללכת', english: 'to go', category: 'verb', transliteration: 'lalechet', emoji: '🚶',
    forms: { infinitive: 'ללכת', present: { masculineSingular: 'הולך', feminineSingular: 'הולכת', masculinePlural: 'הולכים', femininePlural: 'הולכות' } },
  });
  assert.ok(word.id.startsWith('custom-'));
  const merged = D.getAllWords(FREQUENCY_WORDS, state).find((w) => w.id === word.id);
  assert.equal(merged.forms.infinitive, 'ללכת');
  assert.equal(merged.forms.present.feminineSingular, 'הולכת');
  assert.equal(merged.status, 'new');

  D.updateCustomWord(state, word.id, { english: 'to walk', notes: 'lamed verb' });
  const updated = D.getAllWords(FREQUENCY_WORDS, state).find((w) => w.id === word.id);
  assert.equal(updated.english, 'to walk');
  assert.equal(updated.notes, 'lamed verb');

  D.setWordStatus(state, word.id, 'known');
  D.reviveWord(state, word.id);
  assert.equal(D.getWordStatus(state, word.id), 'learning');
  D.removeCustomWord(state, word.id);
  assert.equal(state.customWords.length, 0);
  assert.equal(state.wordState[word.id], undefined);
  assert.throws(() => D.addCustomWord(state, { english: 'missing hebrew' }), /Hebrew/);
});

test('AI prompt, JSON parsing and enrichment are robust', () => {
  const state = D.defaultState();
  const words = D.getAllWords(FREQUENCY_WORDS, state);
  const candidates = D.buildLessonCandidates(words, state, { size: 25, maxCandidates: 30, priority: 'nouns-first' });
  const messages = D.buildAiLessonMessages(candidates, 25);
  assert.equal(messages.length, 2);
  assert.ok(messages[1].content.includes(candidates[0].id));
  assert.match(messages[1].content, /json/i);
  assert.ok(messages[1].content.includes('lamed'));

  const parsed = D.parseAiLessonJson('```json\n{"words":[{"id":"freq-1","emoji":"🍽️","transliteration":"shulchan","mediaType":"image","mediaQuery":"dining table","infinitive":"ללכת","presentMasculine":"הולך","presentFeminine":"הולכת"}]}\n```');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'freq-1');
  assert.equal(D.parseAiLessonJson('[{"id":"x"}]')[0].id, 'x');
  assert.throws(() => D.parseAiLessonJson('not json at all'), /JSON/);
  assert.throws(() => D.parseAiLessonJson('{"nope":[]}'), /words/);

  const selectedCandidates = candidates.slice(0, 3);
  const applied = D.applyAiLesson(
    [
      { id: selectedCandidates[2].id, emoji: '🍽️', transliteration: 'x', mediaQuery: 'photo query', mediaType: 'image' },
      { id: selectedCandidates[2].id, emoji: 'duplicate ignore' },
      { id: 'not-a-real-id', emoji: '🤖' },
      { id: selectedCandidates[0].id, infinitive: 'ללכת', presentMasculine: 'הולך', presentFeminine: 'הולכת' },
    ],
    selectedCandidates,
    3,
  );
  assert.equal(applied.selected.length, 3);
  assert.equal(applied.selected[0].id, selectedCandidates[2].id);
  assert.equal(applied.details[selectedCandidates[2].id].emoji, '🍽️');
  assert.equal(applied.details[selectedCandidates[2].id].mediaType, 'image');
  assert.equal(applied.details[selectedCandidates[0].id].forms.infinitive, 'ללכת');
  assert.equal(applied.details[selectedCandidates[0].id].forms.present.masculineSingular, 'הולך');
  assert.ok(applied.aiPicked);

  // Fallback fills fewer than requested.
  const fewer = D.applyAiLesson([{ id: selectedCandidates[0].id }], selectedCandidates, 5);
  assert.equal(fewer.selected.length, 3);
  assert.equal(new Set(fewer.selected.map((w) => w.id)).size, 3);
});

test('curated visual hints and lamed verb forms', () => {
  const walk = curatedVerbForms({ hebrew: 'הלך', english: 'to go; to walk; went' });
  assert.equal(walk.infinitive, 'ללכת');
  assert.equal(walk.present.masculineSingular, 'הולך');
  assert.equal(walk.present.feminineSingular, 'הולכת');
  assert.ok(walk.examples.some((e) => e.hebrew === 'אני הולך'));
  assert.ok(walk.examples.some((e) => e.hebrew === 'היא הולכת'));
  const jump = curatedVerbForms({ hebrew: 'קפץ', english: 'to jump; jumped' });
  assert.equal(jump.infinitive, 'לקפוץ');
  assert.equal(jump.present.feminineSingular, 'קופצת');
  assert.equal(emojiForWord({ hebrew: 'שולחן', english: 'table', category: 'noun' }), '🍽️');
  assert.equal(emojiForWord({ hebrew: 'כיור', english: 'sink', category: 'noun' }), '🚰');
  assert.equal(emojiForWord({ hebrew: 'דלת', english: 'door', category: 'noun' }), '🚪');
  assert.equal(emojiForWord({ hebrew: 'unknown', english: 'zzz', category: 'verb' }), '🏃');
});

test('media records, hotspots and status counts', () => {
  const state = D.defaultState();
  const record = D.addMediaRecord(state, { wordId: 'freq-150', blobId: 'blob-1', type: 'image', caption: 'door', hotspot: { x: 120, y: -4 } });
  assert.deepEqual(record.hotspot, { x: 100, y: 0 });
  assert.equal(state.media.length, 1);
  assert.throws(() => D.addMediaRecord(state, { blobId: 'x' }), /word/);
  assert.throws(() => D.validateHotspot('nope', 0), /coordinates/);
  D.removeMediaRecord(state, record.id);
  assert.equal(state.media.length, 0);

  const words = D.getAllWords(FREQUENCY_WORDS, state);
  D.setWordStatus(state, 'freq-1', 'known');
  D.setWordStatus(state, 'freq-2', 'ignored');
  D.setWordStatus(state, 'freq-3', 'learning');
  const counts = D.countByStatus(words, state);
  assert.equal(counts.known, 1);
  assert.equal(counts.ignored, 1);
  assert.equal(counts.learning, 1);
  assert.equal(counts.new, 997);
  assert.equal(counts.total, 1000);
});

test('state normalization, import parsing and local storage helpers', () => {
  const normalized = D.normalizeState({ wordState: { a: { status: 'known' } }, settings: { aiModel: 'x' }, customWords: [null, { id: 'c1' }] });
  assert.equal(normalized.wordState.a.status, 'known');
  assert.equal(normalized.settings.aiModel, 'x');
  assert.equal(normalized.settings.aiBaseUrl, D.DEFAULT_SETTINGS.aiBaseUrl);
  assert.equal(normalized.settings.aiReasoningEffort, 'low');
  assert.equal(normalized.customWords.length, 1);

  // Defaults and migration from the old GPT-4o-mini default.
  assert.equal(D.DEFAULT_SETTINGS.aiModel, 'deepseek/deepseek-v4.1-flash-1214');
  assert.equal(D.DEFAULT_SETTINGS.aiReasoningEffort, 'low');
  const migrated = D.normalizeState({ version: 1, settings: { aiModel: 'openai/gpt-4o-mini', aiKey: 'k' } });
  assert.equal(migrated.version, 2);
  assert.equal(migrated.settings.aiModel, 'deepseek/deepseek-v4.1-flash-1214');
  assert.equal(migrated.settings.aiReasoningEffort, 'low');
  assert.equal(migrated.settings.aiKey, 'k');
  const explicitV2 = D.normalizeState({ version: 2, settings: { aiModel: 'openai/gpt-4o-mini' } });
  assert.equal(explicitV2.settings.aiModel, 'openai/gpt-4o-mini');
  const explicitEffort = D.normalizeState({ version: 1, settings: { aiModel: 'openai/gpt-4o-mini', aiReasoningEffort: 'high' } });
  assert.equal(explicitEffort.settings.aiModel, 'openai/gpt-4o-mini');
  assert.equal(explicitEffort.settings.aiReasoningEffort, 'high');
  assert.equal(D.normalizeState({ version: 2, settings: { aiReasoningEffort: 'default' } }).settings.aiReasoningEffort, '');
  assert.throws(() => D.parseImportPayload('[]'), /object/);
  const parsed = D.parseImportPayload(JSON.stringify({ state: { settings: { aiKey: 'k' } } }));
  assert.equal(parsed.settings.aiKey, 'k');

  const memory = new Map();
  const fakeStorage = { getItem: (k) => memory.get(k) ?? null, setItem: (k, v) => memory.set(k, v) };
  const state = D.defaultState();
  state.settings.aiModel = 'unit-test-model';
  Store.saveState(state, fakeStorage);
  const loaded = Store.loadState(fakeStorage);
  assert.equal(loaded.settings.aiModel, 'unit-test-model');
  const exported = JSON.parse(Store.exportStateJson(state));
  assert.equal(exported.app, 'IvritCards');
  assert.equal(exported.state.settings.aiModel, 'unit-test-model');
});

test('AI and media network helpers normalize endpoints and responses', async () => {
  assert.equal(AI.chatCompletionsUrl('https://openrouter.ai/api/v1/'), 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(AI.chatCompletionsUrl('https://x.test/chat/completions'), 'https://x.test/chat/completions');
  assert.equal(AI.extractMessageContent({ choices: [{ message: { content: 'hello' } }] }), 'hello');
  assert.equal(AI.extractMessageContent({ choices: [{ message: { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] } }] }), 'ab');
  assert.deepEqual(
    AI.parsePhotoLabelsJson('{"labels":[{"hebrew":"דלת","english":"door","category":"noun","emoji":"🚪"},{"hebrew":"","english":"bad"}]}')[0],
    { hebrew: 'דלת', english: 'door', transliteration: '', category: 'noun', emoji: '🚪' },
  );

  let captured;
  const mockFetch = async (url, init) => {
    captured = { url, init };
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: JSON.stringify({ words: [{ id: 'freq-1', emoji: '🪑' }] }) } }] }),
    };
  };
  const items = await AI.requestAiLessonItems({ aiBaseUrl: 'https://mock.test/v1', aiModel: 'deepseek/deepseek-v4.1-flash-1214', aiKey: 'secret', aiReasoningEffort: 'low' }, [{ id: 'freq-1', hebrew: 'של', english: 'of', pos: 'preposition', category: 'other', rank: 1 }], { fetchImpl: mockFetch });
  assert.equal(items[0].id, 'freq-1');
  assert.equal(captured.url, 'https://mock.test/v1/chat/completions');
  assert.equal(captured.init.headers.Authorization, 'Bearer secret');
  const body = JSON.parse(captured.init.body);
  assert.equal(body.model, 'deepseek/deepseek-v4.1-flash-1214');
  assert.equal(body.reasoning.effort, 'low');
  assert.equal(captured.init.headers['X-Title'], undefined);

  await AI.requestAiLessonItems({ aiBaseUrl: 'https://mock.test/v1', aiModel: 'cheap-model', aiKey: 'secret', aiReasoningEffort: '' }, [{ id: 'freq-1', hebrew: 'של', english: 'of', pos: 'preposition', category: 'other', rank: 1 }], { fetchImpl: mockFetch });
  assert.equal('reasoning' in JSON.parse(captured.init.body), false, 'default effort should omit reasoning');
  await AI.requestAiLessonItems({ aiBaseUrl: 'https://mock.test/v1', aiModel: 'cheap-model', aiKey: 'secret' }, [{ id: 'freq-1', hebrew: 'של', english: 'of', pos: 'preposition', category: 'other', rank: 1 }], { fetchImpl: mockFetch });
  assert.equal('reasoning' in JSON.parse(captured.init.body), false, 'missing effort should omit reasoning');

  const url = new URL(Media.commonsSearchUrl('table', { limit: 12 }));
  assert.equal(url.hostname, 'api.wikimedia.org');
  assert.ok(url.pathname.includes('/core/v1/commons/search/page'));
  assert.equal(url.searchParams.get('q'), 'table');
  assert.equal(url.searchParams.get('limit'), '12');
  assert.equal(Media.upgradeCommonsThumbUrl('//thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/60px-Foo.jpg'), 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/250px-Foo.jpg');
  assert.equal(Media.upgradeCommonsThumbUrl('https://thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/250px-Foo.jpg'), 'https://thumb.wikimedia.org/wikipedia/commons/thumb/a/aa/250px-Foo.jpg');
  assert.equal(Media.upgradeCommonsThumbUrl(''), '');

  const picked = Media.pickCommonsImages({ pages: [
    { id: 1, title: 'Table', description: 'piece of furniture', thumbnail: { mimetype: 'image/jpeg', url: 'https://thumb.example/thumb/a/60px-A.jpg' } },
    { id: 2, title: 'No thumb' },
    { id: 3, title: 'Audio', thumbnail: { mimetype: 'audio/ogg', url: 'https://thumb.example/thumb/a/60px-audio.ogg' } },
    { id: 4, title: 'Door', thumbnail: { mimetype: 'image/png', url: '//thumb.example/thumb/b/60px-B.png' } },
    { id: 5, title: 'Dup', thumbnail: { mimetype: 'image/png', url: '//thumb.example/thumb/b/60px-B.png' } },
  ] }, 4);
  assert.equal(picked.length, 2);
  assert.equal(picked[0].title, 'Table');
  assert.equal(picked[0].url, 'https://thumb.example/thumb/a/250px-A.jpg');
  assert.equal(picked[0].source, 'https://commons.wikimedia.org/wiki/Table');
  assert.equal(picked[1].url, 'https://thumb.example/thumb/b/250px-B.png');
  assert.equal(Media.pickCommonsImages({ pages: [] }, 4).length, 0);

  let requestedUrl = '';
  const mockPages = Array.from({ length: 12 }, (_, i) => ({
    id: i + 1,
    title: `File:Picture ${i + 1}.jpg`,
    thumbnail: { mimetype: 'image/jpeg', url: `https://thumb.example/thumb/a/60px-P${i + 1}.jpg` },
  }));
  const multi = await Media.searchCommonsImages('door', {
    limit: 12,
    fetchImpl: async (requested) => {
      requestedUrl = requested;
      return { ok: true, status: 200, json: async () => ({ pages: mockPages }) };
    },
  });
  assert.equal(multi.images.length, 12);
  assert.equal(multi.images[0].title, 'File:Picture 1.jpg');
  assert.equal(multi.images[0].url, 'https://thumb.example/thumb/a/250px-P1.jpg');
  assert.ok(requestedUrl.includes('q=door'));
  assert.ok(requestedUrl.includes('limit=12'));

  const one = await Media.searchCommonsImage('table', {
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ pages: [{ id: 1, title: 'Table', thumbnail: { mimetype: 'image/jpeg', url: '//thumb.example/thumb/a/60px-x.jpg' } }] }) }),
  });
  assert.equal(one.url, 'https://thumb.example/thumb/a/250px-x.jpg');
  const empty = await Media.searchCommonsImages('nothing', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ pages: [] }) }) });
  assert.deepEqual(empty.images, []);
  await assert.rejects(() => Media.searchCommonsImages('x', { fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }) }), /rate-limited/);
});
