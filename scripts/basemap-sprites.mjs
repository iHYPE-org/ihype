/** Match MapLibre load_sprite.ts: format and extension belong to pathname,
 * not after a provider's (possibly signed) query string. Both densities are
 * required to cover normal desktop and high-DPI phone requests. */
export function spriteRequests(sprite) {
  const entries = typeof sprite === 'string' ? [{ id: 'default', url: sprite }] : sprite;
  if (!Array.isArray(entries)) throw new Error('Invalid sprite specification');
  return entries.flatMap((entry, index) => {
    if (!entry || typeof entry.id !== 'string' || typeof entry.url !== 'string') {
      throw new Error('Invalid sprite specification');
    }
    return ['', '@2x'].flatMap((format) => ['.json', '.png'].map((extension) => {
      let url;
      try { url = new URL(entry.url); }
      catch { throw new Error('Invalid sprite URL: expected an absolute URL'); }
      url.pathname += `${format}${extension}`;
      return { role: `sprite:${index + 1}${format}${extension}`, url: url.toString() };
    }));
  });
}

/** Diagnostics must not expose a provider query, including in --json output. */
export function diagnosticUrl(value) {
  try {
    const url = new URL(value);
    url.search = '';
    url.hash = '';
    url.username = '';
    url.password = '';
    return url.toString();
  } catch { return '<invalid URL>'; }
}
