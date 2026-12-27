/**
 * Turning a list of rows into something the player can actually play.
 *
 * ## Why this is a module rather than four inline maps
 *
 * Every MUSIC surface holds rows that are nearly playable — a station's tracks,
 * the recommended list, the national chart — and each one was mapping them to
 * the player's shape inline, or not at all. `RadioTab` had the only correct
 * version, including the filter that matters: a row with no stored audio cannot
 * be played, and leaving it in the queue stalls the player on a dead entry.
 * `ChartsTab` dropped `mediaUrl` in its own row type, so the chart could not be
 * played at all despite the endpoint returning it.
 *
 * One conversion, one filter, one place to fix. Pure and dependency-free so it
 * can be tested without a DOM or a network.
 */
import type { MediaTrack } from '@/components/GlobalMediaPlayer';
import { readRadioSource } from '@/lib/radio-source';

/** The common shape of a playable row across the MUSIC endpoints. */
export type PlayableRow = {
  id?: string | null;
  hexId?: string | null;
  /* `FanPlaylistItem` and `FanFavoriteMedia` name the TRACK here and carry
     their own row id in `id`; without reading it the player addressed the
     playlist ROW, and every completion from a shared playlist was a listen
     against nothing (row 436). */
  mediaId?: string | null;
  title?: string | null;
  artistName?: string | null;
  artistSlug?: string | null;
  /* The audio, under either of the two names the app's own columns use:
     `ArtistMediaAsset.storageUrl` surfaces as `mediaUrl` through the station and
     chart endpoints, while `FanPlaylistItem` stores it as `url`. One concept,
     two column names, so this accepts both rather than making four callers
     rename a field on the way in. */
  mediaUrl?: string | null;
  url?: string | null;
  artworkUrl?: string | null;
  /* An advertising break mixed into a station rotation carries this; a music
     row never does. It has to survive the conversion or the player cannot tell
     a paid spot from a song, which is both an unbilled impression and a
     MediaListen written against an artist who did not perform it. */
  adClipId?: string | null;
  /* The server's receipt that this spot was served to this listener. Without
     it the impression is refused, so it has to survive the conversion for the
     same reason `adClipId` does. */
  adPlayToken?: string | null;
  /* Programme loudness, when the uploader's browser measured it. Carried so a
     mastered single and a bedroom bounce play back at the same level; absent
     on an older track, which plays at unity. */
  loudnessLufs?: number | null;
  /** True peak, which is what bounds a boost. Absent means never boost. */
  truePeakDbtp?: number | null;
  radioSource?: unknown;
};

/**
 * Rows to a queue, dropping anything unplayable.
 *
 * The filter is the load-bearing part and it is not defensive coding: these
 * endpoints return rows whose `storageUrl` is null — a track uploaded but never
 * stored, or held by moderation — and the player advances through its queue by
 * index. One dead entry is a stall, not a skip.
 *
 * `id` prefers `hexId` because that is what the rest of the app addresses a
 * track by (`/app/tracks/[hexId]`, the embed route), so a queue entry and a link
 * agree. `mediaId` carries the same value: the impression and listen endpoints
 * key on it.
 */
function nonblank(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** The stored row can start a queue; this never probes or invents audio. */
export function hasPlayableRow(row: PlayableRow): boolean {
  return Boolean((nonblank(row.mediaUrl) || nonblank(row.url)) && (nonblank(row.hexId) || nonblank(row.mediaId) || nonblank(row.id)));
}

/** Prefer the first list that actually contains a playable row, not the first nonempty list. */
export function firstPlayableRows(lists: readonly (readonly PlayableRow[])[]): readonly PlayableRow[] {
  return lists.find((rows) => rows.some(hasPlayableRow)) ?? [];
}

// Legacy catalog storage URLs were cacheable for a year. New member queues
// and restored persisted queues must use the revocable canonical endpoint.
// Other URLs (approved ad spots, public media proxies, static fixtures) retain
// their existing transport; only stored artist audio paths are rewritten.
export function canonicalArtistAudioUrl(url: string, mediaId: string): string {
  try {
    const parsed = new URL(url, 'https://ihype.org');
    const raw = parsed.pathname.startsWith('/cdn/artist-media/') ||
      (/^[a-z0-9-]+\.r2\.(?:dev|cloudflarestorage\.com)$/i.test(parsed.hostname) && parsed.pathname.startsWith('/artist-media/'));
    return raw && mediaId ? `/api/media/${encodeURIComponent(mediaId)}` : url;
  } catch { return url; }
}

export function toQueue(rows: readonly PlayableRow[]): MediaTrack[] {
  const queue: MediaTrack[] = [];
  for (const row of rows) {
    const url = nonblank(row.mediaUrl) || nonblank(row.url);
    if (!url) continue;
    const id = nonblank(row.hexId) || nonblank(row.mediaId) || nonblank(row.id);
    if (!id) continue;
    const adClipId = row.adClipId ?? null;
    queue.push({
      id,
      radioSource: readRadioSource(row.radioSource),
      /* An ad is not media anyone listened to, so it carries no `mediaId` —
         that field is what gates the listen write in the player. */
      mediaId: adClipId ? null : id,
      adClipId,
      adPlayToken: adClipId ? row.adPlayToken ?? null : null,
      title: row.title || 'Untitled',
      artistName: row.artistName || 'Unknown artist',
      url: adClipId ? url : canonicalArtistAudioUrl(url, id),
      artistProfileSlug: row.artistSlug || null,
      artworkUrl: row.artworkUrl ?? null,
      /* An ad is levelled by whoever cut it, and attenuating a paid spot
         against a music target would quietly under-deliver what an
         advertiser bought. */
      loudnessLufs: adClipId ? null : row.loudnessLufs ?? null,
      truePeakDbtp: adClipId ? null : row.truePeakDbtp ?? null,
    });
  }
  return queue;
}

export type StationChoice = { slug?: string | null; trackCount?: number | null };

/** Retain catalog order, prefer real positive counts; unknown is not positive. */
function stationChoices(stations: readonly StationChoice[]): { confirmed: string[]; unknown: string[] } {
  const confirmed: string[] = [];
  const unknown: string[] = [];
  const used = new Set<string>();
  const positive = (station: StationChoice) =>
    typeof station.trackCount === 'number' && Number.isInteger(station.trackCount) && station.trackCount > 0;
  for (const station of stations) {
    const slug = nonblank(station.slug);
    if (!slug || used.has(slug) || !positive(station)) continue;
    used.add(slug);
    confirmed.push(slug);
  }
  for (const station of stations) {
    const slug = nonblank(station.slug);
    if (!slug || used.has(slug) || station.trackCount != null) continue;
    used.add(slug);
    unknown.push(slug);
  }
  return { confirmed, unknown };
}

/** The deterministic first station with a real positive count, never an empty or unknown one. */
export function defaultStationSlug(stations: readonly StationChoice[]): string | null {
  return stationChoices(stations).confirmed[0] ?? null;
}

/** For an explicit FILTER intent only, an unreadable count may be tried once. */
export function firstFilterStationSlug(stations: readonly StationChoice[]): string | null {
  const { confirmed, unknown } = stationChoices(stations);
  return confirmed[0] ?? unknown[0] ?? null;
}

export const DEFAULT_STATION_ATTEMPTS = 3;
export type DefaultStationResult =
  | { status: 'ready'; slug: string; queue: MediaTrack[] }
  | { status: 'empty' }
  | { status: 'unavailable' };

/**
 * Last-resort "start available radio", not an explicit station request.
 * Positive counts are tried first in catalog order; a count may have changed
 * by the time we resolve the tracks. Probe at most one unknown count and three
 * total stations, sequentially, only on this deliberate action. A failed read
 * or untried possibility is unavailable, never "no music". Keep the server's
 * queue order and ad receipt intact; an ad alone isn't a station to start.
 */
export async function resolveDefaultStation(
  stations: readonly StationChoice[],
  read: (slug: string) => Promise<readonly PlayableRow[]>,
): Promise<DefaultStationResult> {
  const { confirmed, unknown } = stationChoices(stations);
  const candidates = [...confirmed, ...unknown.slice(0, 1)].slice(0, DEFAULT_STATION_ATTEMPTS);
  let unreadable = candidates.length < confirmed.length + unknown.length || stations.some(station =>
    station.trackCount != null && (!Number.isInteger(station.trackCount) || station.trackCount < 0));
  for (const slug of candidates) {
    try {
      const queue = toQueue(await read(slug));
      if (queue.length > 0 && !queue[0].adClipId) return { status: 'ready', slug, queue };
      if (queue.length > 0) unreadable = true;
    } catch {
      unreadable = true;
    }
  }
  return { status: unreadable ? 'unavailable' : 'empty' };
}

/** Validate the actual station response. A paid break must never be first. */
export function localStationQueue(payload: unknown): MediaTrack[] {
  if (!payload || typeof payload !== 'object' || !('tracks' in payload) || !Array.isArray(payload.tracks)) {
    throw new Error('Invalid local station response');
  }
  for (const row of payload.tracks) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid local station row');
    for (const field of ['id', 'hexId', 'mediaId', 'title', 'artistName', 'artistSlug', 'mediaUrl', 'url', 'artworkUrl', 'adClipId', 'adPlayToken']) {
      if (row[field] != null && typeof row[field] !== 'string') throw new Error('Invalid local station row');
    }
    for (const field of ['loudnessLufs', 'truePeakDbtp']) {
      if (row[field] != null && (typeof row[field] !== 'number' || !Number.isFinite(row[field]))) throw new Error('Invalid local station row');
    }
  }
  const queue = toQueue(payload.tracks);
  if (queue[0]?.adClipId) throw new Error('Invalid leading station break');
  return queue;
}
