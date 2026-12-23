// Small, network-light media helpers. User photos and videos are stored locally
// in IndexedDB by the app; Openverse images are only a remote fallback hint.

export function openverseSearchUrl(query, opts = {}) {
  const page = Math.max(1, Number(opts.page) || 1);
  const pageSize = Math.max(1, Math.min(20, Number(opts.pageSize) || 5));
  const url = new URL('https://api.openverse.org/v1/images/');
  url.searchParams.set('q', String(query || '').trim());
  url.searchParams.set('page_size', String(pageSize));
  url.searchParams.set('page', String(page));
  url.searchParams.set('mature', 'false');
  return url.toString();
}

function normalizeOpenverseItem(item) {
  return {
    id: item.id || '',
    url: item.thumbnail || item.url,
    fallbackUrl: item.url,
    title: item.title || '',
    creator: item.creator || '',
    license: item.license || '',
    source: item.foreign_landing_url || item.url,
  };
}

export function pickOpenverseImage(data) {
  const results = Array.isArray(data?.results) ? data.results : [];
  const usable = results.filter((item) => item && (item.thumbnail || item.url) && item.url);
  if (!usable.length) return null;
  // Prefer a smaller thumbnail and a landscape-ish image, but accept any usable image.
  const sorted = [...usable].sort((a, b) => {
    const ratioA = Math.abs((a.width || 1) / (a.height || 1) - 1.4);
    const ratioB = Math.abs((b.width || 1) / (b.height || 1) - 1.4);
    return ratioA - ratioB;
  });
  const item = sorted[0];
  return {
    url: item.thumbnail || item.url,
    fallbackUrl: item.url,
    title: item.title || '',
    creator: item.creator || '',
    license: item.license || '',
    source: item.foreign_landing_url || item.url,
  };
}

export function pickOpenverseImages(data, limit = 4) {
  const results = Array.isArray(data?.results) ? data.results : [];
  const out = [];
  const seen = new Set();
  for (const item of results) {
    if (!item || !(item.thumbnail || item.url)) continue;
    const key = item.id || item.thumbnail || item.url;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(normalizeOpenverseItem(item));
    if (out.length >= limit) break;
  }
  return out;
}

export async function searchOpenverseImages(query, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const q = String(query || '').trim();
  const limit = Math.max(1, Math.min(12, Number(opts.limit) || 4));
  const page = Math.max(1, Number(opts.page) || 1);
  if (!q) return { images: [], page, hasMore: false };
  const response = await fetchImpl(openverseSearchUrl(q, { page, pageSize: limit }), {
    headers: { Accept: 'application/json' },
    signal: opts.signal,
  });
  if (!response.ok) throw new Error(`Image search failed (HTTP ${response.status})`);
  const images = pickOpenverseImages(await response.json(), limit);
  return { images, page, hasMore: images.length >= limit };
}

export async function searchOpenverseImage(query, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const q = String(query || '').trim();
  if (!q) return null;
  const response = await fetchImpl(openverseSearchUrl(q), {
    headers: { Accept: 'application/json' },
    signal: opts.signal,
  });
  if (!response.ok) throw new Error(`Image search failed (HTTP ${response.status})`);
  return pickOpenverseImage(await response.json());
}

export async function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('Could not read file'));
    reader.readAsDataURL(blob);
  });
}
