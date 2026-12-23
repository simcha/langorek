// Small, network-light media helpers. User photos and videos are stored locally
// in IndexedDB by the app; Openverse images are only a remote fallback hint.

export function openverseSearchUrl(query) {
  const url = new URL('https://api.openverse.org/v1/images/');
  url.searchParams.set('q', String(query || '').trim());
  url.searchParams.set('page_size', '5');
  url.searchParams.set('mature', 'false');
  return url.toString();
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
