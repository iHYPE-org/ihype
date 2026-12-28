export type ReadinessTrack = { isPublished: boolean; publishAt: string | null; storageUrl: string | null };

/** A media row is not a playable release: honor held uploads, embargoes and
 * storage availability, using the same release predicate as the player.
 * This is an advisory check, not a new moderation or publishing gate. */
export function hasPlayableRelease(tracks: ReadinessTrack[], now = Date.now()): boolean {
  return tracks.some(track => track.isPublished && Boolean(track.storageUrl?.trim()) &&
    (!track.publishAt || new Date(track.publishAt).getTime() <= now));
}
