import { resolveWeightedAdBreakClips } from '@/lib/ad-clip-selection';
import { interleaveStationAds, type StationItemLike } from '@/lib/station-breaks';
import { createAdPlayToken, marketplaceAdIdFromClipId } from '@/lib/ad-play-token';

export type StationTrack = {
  id: string;
  hexId: string;
  title: string;
  artistName: string;
  artistSlug: string;
  artworkUrl: string | null;
  mediaUrl: string | null;
  /* Programme loudness measured at upload, so the station can play a mastered
     single and a bedroom bounce at the same level. Null on an older track,
     which plays at unity — see src/lib/track-gain.ts. */
  loudnessLufs: number | null;
  truePeakDbtp: number | null;
  durationSecs: number | null;
  /**
   * Set only on an AD slot, and only for a real purchased spot (`mkt_<Ad.id>`).
   * The player bills the advertiser off this: see `GlobalMediaPlayer`.
   *
   * This is what makes a paid campaign audible. Until 2026-09-03 the ad
   * interleaving lived only behind `getStationState()` → `GET /api/radio/station`,
   * and NOTHING called that route — `src/app/radio` was deleted with the show
   * creator, and the Music shell has always read THIS endpoint, which returned
   * tracks and nothing else. So an advertiser could pass vetting, pay, and have
   * their spot played by nobody. Measured by the acceptance walk: an APPROVED
   * campaign, a station serving 0 breaks.
   */
  adClipId?: string;
  /**
   * The server's receipt that it served this spot to this listener. The
   * impression route reads the campaign out of THIS, never off the request
   * body — see `src/lib/ad-play-token.ts`. Absent when the signing secret is
   * unreadable, and the impression is then refused rather than charged.
   */
  adPlayToken?: string;
  /** Why this track is in this station, for the viewer. Derived from the
   *  context the station was already resolved with, so it costs no extra
   *  query — see `reasonFor` below. */
  reason: string;
};

/**
 * Mixes real ad breaks into one page of a station, using the SAME placement
 * rules the always-on station has always used (`interleaveStationAds`: never
 * first, never last, and never zero breaks on a rotation long enough to hold
 * one). Sharing that helper is the point — two placement policies would drift.
 *
 * **Real spots only.** `resolveWeightedAdBreakClips()` falls back to the
 * built-in placeholder catalogue (`0x…` clip ids) when no campaign has
 * inventory, which is the right fail-soft for a fixture and the wrong one for
 * a listener: a member would hear "Local spot A" and no advertiser would be
 * billed. No inventory therefore means no break.
 *
 * Failure is silent by design: an ad lookup that throws must not take the
 * station down. A station with no ads still plays.
 */
export async function withAdBreaks(tracks: StationTrack[], listenerId: string | null): Promise<StationTrack[]> {
  if (tracks.length < 2) return tracks;
  const clips = (await resolveWeightedAdBreakClips().catch(() => []))
    .filter((clip) => clip.clipId.startsWith('mkt_'));
  if (!clips.length) return tracks;

  /* stationWhere has already excluded null/empty storage URLs before
     pagination. Keep the defensive duration mapping for the nullable schema;
     placement and the paid-ad receipt contract are unchanged. */
  const items: StationItemLike[] = tracks.map((track) => ({
    hexId: track.hexId,
    title: track.title,
    url: track.mediaUrl ?? '',
    artistName: track.artistName,
    artistSlug: track.artistSlug,
    artworkUrl: track.artworkUrl,
    durationSecs: track.mediaUrl ? track.durationSecs ?? 0 : 0,
  }));

  const byHexId = new Map(tracks.map((track) => [track.hexId, track]));
  let previousMusicId = tracks[0].hexId;
  return interleaveStationAds(items, clips).map((item, index) => {
    if (!item.adClipId) { previousMusicId = item.hexId; return byHexId.get(item.hexId) ?? null; }
    return {
      id: `${item.adClipId}:${previousMusicId}:${index}`,
      hexId: `${item.adClipId}:${previousMusicId}:${index}`,
      title: item.title,
      artistName: item.artistName,
      artistSlug: '',
      artworkUrl: null,
      mediaUrl: item.url,
      /* An ad is levelled by whoever cut it; attenuating a paid spot against a
         music target would under-deliver what the advertiser bought. */
      loudnessLufs: null,
      truePeakDbtp: null,
      durationSecs: item.durationSecs,
      adClipId: item.adClipId,
      /* Minted here, where the spot is actually chosen for this listener, and
         bound to them because this response is `private, no-store`. */
      adPlayToken: createAdPlayToken(marketplaceAdIdFromClipId(item.adClipId) ?? '', listenerId) ?? undefined,
      reason: 'Advertisement',
    } satisfies StationTrack;
  }).filter((track): track is StationTrack => track !== null);
}

