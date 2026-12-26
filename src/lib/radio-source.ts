import type { MediaTrack } from '@/components/GlobalMediaPlayer';

/** Origin of an explicitly chosen radio rotation. Never infer this from the
 * current artist/URL: ordinary release/playlist playback is not radio mode. */
export type RadioSource = { kind: 'artist'; slug: string } | { kind: 'station'; slug: string; nextCursor: string | null };
export function readRadioSource(value: unknown): RadioSource | undefined {
  if (!value || typeof value !== 'object' || !('slug' in value) || typeof value.slug !== 'string' || !value.slug || value.slug.length > 150 || !('kind' in value)) return undefined;
  if (value.kind === 'artist') return { kind: 'artist', slug: value.slug };
  if (value.kind === 'station' && 'nextCursor' in value && (value.nextCursor === null || (typeof value.nextCursor === 'string' && value.nextCursor.length > 0 && value.nextCursor.length <= 150))) {
    return { kind: 'station', slug: value.slug, nextCursor: value.nextCursor };
  }
  return undefined;
}

/** Bound the accumulated queue and never silently widen explicit radio. */
export function continuationUrl(source: RadioSource | undefined, excludeIds: readonly string[]): string | null {
  if (excludeIds.length >= 400) return null;
  const params = new URLSearchParams({ exclude: excludeIds.join(',') });
  if (source?.kind === 'artist') {
    params.set('artist', source.slug);
    return `/api/radio/artist?${params}`;
  }
  if (source?.kind === 'station') {
    if (!source.nextCursor) return null;
    return `/api/stations/${encodeURIComponent(source.slug)}/tracks?${new URLSearchParams({ cursor: source.nextCursor })}`;
  }
  return `/api/radio?${params}`;
}

/** Deduplicate music without throwing away repeated legitimate ad slots.
 * Preserve only interior ad breaks between actual accepted new music rows. */
export function appendRadioPage(existing: readonly MediaTrack[], page: readonly MediaTrack[]): MediaTrack[] {
  const known = new Set(existing.map(track => track.id));
  const out: MediaTrack[] = [];
  let pendingAds: MediaTrack[] = [];
  for (const track of page) {
    if (track.adClipId) {
      if (out.length && !known.has(track.id)) pendingAds.push(track);
      continue;
    }
    if (known.has(track.id)) { pendingAds = []; continue; }
    for (const spot of pendingAds) known.add(spot.id);
    out.push(...pendingAds, track);
    pendingAds = [];
    known.add(track.id);
  }
  return out;
}
