import { buildAiLessonMessages, parseAiLessonJson, REASONING_EFFORTS } from './domain.js';

export class AiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'AiError';
    this.status = status;
  }
}

export function chatCompletionsUrl(baseUrl) {
  const base = String(baseUrl || 'https://openrouter.ai/api/v1').trim().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

export function extractMessageContent(data) {
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('');
  }
  if (typeof data?.choices?.[0]?.text === 'string') return data.choices[0].text;
  throw new AiError('The AI response did not include message content');
}

export async function callChatCompletion(settings, messages, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const baseUrl = settings.aiBaseUrl || 'https://openrouter.ai/api/v1';
  const model = settings.aiModel || 'openai/gpt-4o-mini';
  const headers = { 'Content-Type': 'application/json' };
  if (settings.aiKey) headers.Authorization = `Bearer ${settings.aiKey}`;
  if (String(baseUrl).includes('openrouter.ai')) {
    headers['HTTP-Referer'] = 'https://ivritcards.local';
    headers['X-Title'] = 'IvritCards';
  }
  const response = await fetchImpl(chatCompletionsUrl(baseUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model,
      messages,
      temperature: opts.temperature ?? 0.3,
      max_tokens: opts.maxTokens ?? 2600,
      ...(REASONING_EFFORTS.includes(settings.aiReasoningEffort)
        ? { reasoning: { effort: settings.aiReasoningEffort } }
        : {}),
    }),
    signal: opts.signal,
  });
  let data;
  try {
    data = await response.json();
  } catch {
    throw new AiError(`AI endpoint returned non-JSON (HTTP ${response.status})`, response.status);
  }
  if (!response.ok) {
    const msg = data?.error?.message || data?.message || `AI request failed with HTTP ${response.status}`;
    throw new AiError(msg, response.status);
  }
  return data;
}

export async function requestAiLessonItems(settings, candidates, opts = {}) {
  if (!settings.aiBaseUrl || !settings.aiModel) throw new AiError('Set the AI endpoint and model in Settings first');
  const size = opts.size || 25;
  const messages = buildAiLessonMessages(candidates, size);
  const data = await callChatCompletion(settings, messages, opts);
  return parseAiLessonJson(extractMessageContent(data));
}

export async function requestAiLesson(settings, candidates, opts = {}) {
  const items = await requestAiLessonItems(settings, candidates, opts);
  return items;
}

export async function requestPhotoLabelSuggestions(settings, imageDataUrl, opts = {}) {
  if (!settings.aiBaseUrl || !settings.aiModel) throw new AiError('Set the AI endpoint and model in Settings first');
  const messages = [
    {
      role: 'system',
      content: 'You are a Hebrew vocabulary helper. Look at the photo and identify up to 8 everyday objects or actions that a beginner learning Hebrew would want to label. Return only JSON: {"labels":[{"hebrew":"...","english":"...","transliteration":"...","category":"noun|verb|other","emoji":"..."}]}. Use natural Modern Hebrew. Prefer concrete, visible objects.',
    },
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Suggest Hebrew labels for the main objects in this photo.' },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ],
    },
  ];
  const data = await callChatCompletion(settings, messages, { ...opts, maxTokens: 1200 });
  return parsePhotoLabelsJson(extractMessageContent(data));
}

export function parsePhotoLabelsJson(text) {
  let source = String(text || '').trim();
  source = source.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  let parsed;
  try {
    parsed = JSON.parse(source);
  } catch {
    const start = source.indexOf('{');
    const end = source.lastIndexOf('}');
    if (start === -1 || end === -1 || end <= start) throw new AiError('AI label response was not valid JSON');
    parsed = JSON.parse(source.slice(start, end + 1));
  }
  const labels = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.labels) ? parsed.labels : null;
  if (!labels) throw new AiError('AI label response did not contain a labels array');
  return labels
    .filter((item) => item && typeof item === 'object' && String(item.hebrew || '').trim() && String(item.english || '').trim())
    .slice(0, 8)
    .map((item) => ({
      hebrew: String(item.hebrew).trim().slice(0, 80),
      english: String(item.english).trim().slice(0, 120),
      transliteration: item.transliteration ? String(item.transliteration).trim().slice(0, 120) : '',
      category: ['noun', 'verb', 'other'].includes(item.category) ? item.category : 'other',
      emoji: item.emoji ? String(item.emoji).trim().slice(0, 24) : '',
    }));
}
