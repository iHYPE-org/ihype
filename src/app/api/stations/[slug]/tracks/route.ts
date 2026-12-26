import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { log } from '@/lib/logger';
import { findStation, stationTitle, stationWhere, type StationContext } from '@/lib/stations';
import { isRadioEnabledRuntime } from '@/lib/runtime-flags';
import { getServerT } from '@/lib/i18n/server';
import { resolveLocalSceneArea, sceneProfileWhere, localSceneSubtitle, localSceneTitle, type SceneT } from '@/lib/local-scene';
import { loadRequestSignals } from '@/lib/request-signals';
import { withAdBreaks, type StationTrack } from '@/lib/station-ad-breaks';
export type { StationTrack } from '@/lib/station-ad-breaks';

export const dynamic = 'force-dynamic';

const MAX_LIMIT = 50;

/**
 * The explanation a listener is owed for a recommendation (owner, 2026-08-25:
 * "Recommended needs reason why rec was made").
 *
 * Derived rather than stored, and derived from the SAME context the station's
 * `where` was built from — so it cannot disagree with why the row is actually
 * in the list. The follow and hype checks come first because they are the
 * specific answer; the station's kind is the fallback for a row that qualified
 * some other way.
 */
function reasonFor(
  profileId: string,
  city: string | null,
  station: { kind: string; genre: string | null },
  context: StationContext,
  t: SceneT,
): string {
  if (context.followedProfileIds.includes(profileId)) return 'From an artist you follow';
  if (context.hypedProfileIds.includes(profileId)) return 'From an artist you hyped';
  if (context.requestedProfileIds.includes(profileId)) return 'You asked a venue to book them';
  const wanted = context.wantedAtVenue.find((entry) => entry.profileId === profileId);
  if (wanted) return wanted.venueName ? `Fans want them at ${wanted.venueName}` : 'Fans want them at a venue you follow';
  switch (station.kind) {
    case 'local': return city ? t('localScene.artistBased', 'Artist based in {city}').replace('{city}', city) : t('localScene.inStation', 'In this local station');
    case 'new': return 'Uploaded this week';
    case 'genre': return station.genre ? `${station.genre} station` : 'Genre station';
    case 'for_you': return 'Matches what you replay';
    case 'friends': return 'Shared by someone you follow';
    default: return station.kind === 'friends' ? 'Shared by someone you follow' : 'In this station';
  }
}

/**
 * `GET /api/stations/:slug/tracks?limit&cursor` — one station resolved to a
 * playable list (§5's `GET /v1/stations/:slug/tracks`).
 *
 * Cursor pagination on `id` rather than an offset: a station is recomputed on
 * every request, so an offset would skip or repeat rows as the underlying set
 * shifts under the reader.
 */
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  try {
    if (!(await isRadioEnabledRuntime())) {
      return NextResponse.json(
        { error: 'Radio is temporarily paused.', code: 'RADIO_PAUSED' },
        { status: 503, headers: { 'Retry-After': '300' } },
      );
    }
    const { slug } = await params;
    const station = findStation(slug);
    if (!station) return NextResponse.json({ error: 'Unknown station.' }, { status: 404 });

    const { searchParams } = new URL(request.url);
    const requestedLimit = Number(searchParams.get('limit'));
    const limit = Number.isFinite(requestedLimit) && requestedLimit > 0
      ? Math.min(Math.trunc(requestedLimit), MAX_LIMIT)
      : 20;
    const cursor = searchParams.get('cursor');

    const session = await auth().catch(() => null);
    const userId = session?.user?.id ?? null;
    const [hypes, follows, area, t] = await Promise.all([
      userId ? db.profileHypeEvent.findMany({ where: { userId }, select: { profileId: true }, take: 200 }) : Promise.resolve([]),
      userId ? db.follow.findMany({ where: { followerId: userId }, select: { followeeProfileId: true }, take: 200 }) : Promise.resolve([]),
      resolveLocalSceneArea(station.kind === 'local' ? userId : null),
      station.kind === 'local' ? getServerT() : Promise.resolve((_key: string, fallback: string) => fallback),
    ]);

    const followedProfileIds = follows.map((follow) => follow.followeeProfileId);
    /* Fan requests as a station signal — see `fan-demand.ts`. Read after the
       follows because the venues the viewer follows are one of its inputs. */
    const requests = userId
      ? await loadRequestSignals(userId, followedProfileIds)
      : { requestedArtistIds: [], requestedVenueIds: [], wantedAt: [] };

    const context: StationContext = {
      hypedProfileIds: hypes.map((hype) => hype.profileId),
      followedProfileIds,
      requestedProfileIds: requests.requestedArtistIds,
      wantedAtVenue: requests.wantedAt.map((entry) => ({ profileId: entry.artistProfileId, venueName: entry.venueName })),
      viewerCity: area.label,
      localProfileWhere: sceneProfileWhere(area, 'ARTIST'),
      now: new Date(),
    };

    const rows = await db.artistMediaAsset.findMany({
      where: stationWhere(station, context),
      // `new` is the one station whose whole premise is recency; the rest lead
      // with the artist's hype so a station opens on its strongest track.
      orderBy: station.kind === 'new'
        ? [{ createdAt: 'desc' }, { id: 'asc' }]
        : [{ profile: { hypeCount: 'desc' } }, { id: 'asc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true, hexId: true, title: true, storageUrl: true, artworkUrl: true, durationSecs: true, loudnessLufs: true, truePeakDbtp: true,
        profileId: true,
        album: { select: { artworkUrl: true } },
        profile: { select: { name: true, slug: true, city: true } },
      },
    });

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const musicOnly: StationTrack[] = page.map((row) => ({
      id: row.id,
      hexId: row.hexId,
      title: row.title,
      artistName: row.profile.name,
      artistSlug: row.profile.slug,
      // Per track, else the album's — the artist's choice of which to give.
      artworkUrl: row.artworkUrl ?? row.album?.artworkUrl ?? null,
      mediaUrl: row.storageUrl,
      loudnessLufs: row.loudnessLufs,
      truePeakDbtp: row.truePeakDbtp,
      durationSecs: row.durationSecs,
      reason: reasonFor(row.profileId, row.profile.city, station, context, t),
    }));

    /* The cursor is the last MUSIC row, resolved before any ad is mixed in:
       an ad slot is not a database row and must never become a page cursor. */
    const nextCursor = hasMore ? page[page.length - 1]?.id ?? null : null;

    const tracks = await withAdBreaks(musicOnly, userId);

    return NextResponse.json(
      {
        station: { slug: station.slug, kind: station.kind, title: station.kind === 'local' ? localSceneTitle(area, t) : stationTitle(station, area.label), subtitle: station.kind === 'local' ? localSceneSubtitle(area, t) : station.subtitle },
        tracks: tracks.map(track => ({ ...track, radioSource: { kind: 'station', slug: station.slug, nextCursor } })),
        nextCursor,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    log.error('[api/stations/tracks]', error instanceof Error ? error : { error: String(error) }, 'error');
    return NextResponse.json({ error: 'Station tracks are temporarily unavailable.' }, { status: 500 });
  }
}
