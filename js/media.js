// Small, network-light media helpers. User photos and videos are stored locally
// in IndexedDB by the app; Wikimedia Commons thumbnails are a remote fallback hint.
// (Openverse anonymous search is now limited to ~10 searches/day per IP, so it is
// not suitable as the default keyless picture source.)

export function commonsSearchUrl(query, opts = {}) {
  const limit = Math.max(1, Math.min(20, Number(opts.limit) || 12));
  const url = new URL('https://api.wikimedia.org/core/v1/commons/search/page');
  url.searchParams.set('q', String(query || '').trim());
  url.searchParams.set('limit', String(limit));
  return url.toString();
}

export function upgradeCommonsThumbUrl(url) {
  if (!url) return '';
  let value = String(url);
  if (value.startsWith('//')) value = `https:${value}`;
  // The core REST search returns 60px thumbs; 250px is an allowed Commons thumb size.
  if (value.includes('/thumb/')) value = value.replace(/\/\d+px-/, '/250px-');
  return value;
}

export function pickCommonsImages(data, limit = 4) {
  const pages = Array.isArray(data?.pages) ? data.pages : [];
  const out = [];
  const seen = new Set();
  for (const page of pages) {
    const thumb = page?.thumbnail;
    if (!thumb?.url) continue;
    if (thumb.mimetype && !String(thumb.mimetype).startsWith('image/')) continue;
    const url = upgradeCommonsThumbUrl(thumb.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const title = String(page.title || '').trim();
    const sourceTitle = title.replace(/ /g, '_');
    out.push({
      id: `commons-${page.id ?? out.length}`,
      url,
      fallbackUrl: url,
      title,
      description: String(page.description || '').trim(),
      creator: '',
      license: 'Wikimedia Commons',
      source: `https://commons.wikimedia.org/wiki/${encodeURIComponent(sourceTitle)}`,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export async function searchCommonsImages(query, opts = {}) {
  const fetchImpl = opts.fetchImpl || fetch;
  const q = String(query || '').trim();
  const limit = Math.max(1, Math.min(20, Number(opts.limit) || 4));
  if (!q) return { images: [], hasMore: false };
  const response = await fetchImpl(commonsSearchUrl(q, { limit }), {
    headers: { Accept: 'application/json' },
    signal: opts.signal,
  });
  if (response.status === 429) {
    throw new Error('Picture search is rate-limited right now. Try again shortly, or use your own photo/video.');
  }
  if (!response.ok) throw new Error(`Picture search is unavailable right now (HTTP ${response.status}). Try again or use your own photo/video.`);
  const images = pickCommonsImages(await response.json(), limit);
  return { images, hasMore: false };
}

export async function searchCommonsImage(query, opts = {}) {
  const result = await searchCommonsImages(query, { ...opts, limit: opts.limit || 1 });
  return result.images[0] || null;
}

export async function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('Could not read file'));
    reader.readAsDataURL(blob);
  });
}
