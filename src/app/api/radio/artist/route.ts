import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { getDemoOwnerExclusion, isRadioEnabledRuntime } from '@/lib/runtime-flags';
import { releasedMediaWhere } from '@/lib/media-release';
import { cityClause } from '@/lib/local-scene-geometry';
import { withAdBreaks, type StationTrack } from '@/lib/station-ad-breaks';
import { log } from '@/lib/logger';
import type { Prisma } from '@prisma/client';

export const dynamic = 'force-dynamic';
const LIMIT = 20;
const MAX_EXCLUDES = 400;
const noStore = { 'Cache-Control': 'private, no-store' };

/** A deliberately selected artist, then related verified artists in the
 * artist's exact authored city/region/country with shared genres. No profile
 * location of the listener, GPS, external recommendation model or wider fallback. */
export async function GET(request: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) return NextResponse.json({ error: 'Sign in required' }, { status: 401, headers: noStore });
    if (!(await isRadioEnabledRuntime())) return NextResponse.json({ error: 'Radio paused' }, { status: 503, headers: noStore });
    const params = new URL(request.url).searchParams;
    const artist = params.get('artist')?.trim() ?? '';
    const seedTrack = params.get('track')?.trim() ?? '';
    const excluded = [...new Set((params.get('exclude') ?? '').split(',').filter(Boolean))];
    if (!artist || artist.length > 150 || seedTrack.length > 100 || excluded.length > MAX_EXCLUDES || excluded.some(id => id.length > 100) || (seedTrack && excluded.length)) {
      return NextResponse.json({ error: 'Invalid artist radio request' }, { status: 400, headers: noStore });
    }
    const eligibleProfile: Prisma.ProfileWhereInput = { type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED', ...getDemoOwnerExclusion() };
    const origin = await db.profile.findFirst({ where: { ...eligibleProfile, slug: artist }, select: { id: true, city: true, stateRegion: true, country: true, genre: true, genres: true } });
    if (!origin) return NextResponse.json({ error: 'Artist radio unavailable' }, { status: 404, headers: noStore });
    const eligibleTrack: Prisma.ArtistMediaAssetWhereInput = {
      ...releasedMediaWhere(), storageUrl: { not: null, notIn: [''] },
      profile: eligibleProfile,
    };
    const select = { id: true, hexId: true, title: true, storageUrl: true, artworkUrl: true, durationSecs: true, loudnessLufs: true, truePeakDbtp: true,
      album: { select: { artworkUrl: true } }, profile: { select: { name: true, slug: true } } } as const;
    const exact = seedTrack ? await db.artistMediaAsset.findFirst({ where: { ...eligibleTrack, profileId: origin.id, hexId: seedTrack }, select }) : null;
    if (seedTrack && !exact) return NextResponse.json({ error: 'Track unavailable' }, { status: 404, headers: noStore });
    const exclude = [...excluded, ...(exact ? [exact.hexId] : [])];
    const genres = [...new Set([...origin.genres, ...(origin.genre ? [origin.genre] : [])].filter(Boolean))];
    const place = cityClause(origin);
    const [own, related] = await Promise.all([
      db.artistMediaAsset.findMany({ where: { ...eligibleTrack, profileId: origin.id, hexId: { notIn: exclude } }, select, take: LIMIT, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }] }),
      place && genres.length ? db.artistMediaAsset.findMany({ where: { ...eligibleTrack, profileId: { not: origin.id }, hexId: { notIn: exclude },
        profile: { AND: [eligibleProfile, place, { OR: [{ genres: { hasSome: genres } }, { genre: { in: genres } }] }] } }, select, take: LIMIT,
        orderBy: [{ profile: { hypeCount: 'desc' } }, { id: 'asc' }] }) : Promise.resolve([]),
    ]);
    // Cold artist radio starts on the deliberately chosen artist, not a
    // related artist. During extension, either source may have been exhausted.
    if (!excluded.length && !exact && !own.length) return NextResponse.json({ tracks: [] }, { headers: noStore });
    const music = exact ? [exact] : own.length ? [own.shift()!] : [];
    while (music.length < LIMIT && (own.length || related.length)) {
      if (related.length) music.push(related.shift()!);
      if (own.length && music.length < LIMIT) music.push(own.shift()!);
    }
    const tracks: StationTrack[] = music.map(row => ({ id: row.id, hexId: row.hexId, title: row.title, artistName: row.profile.name, artistSlug: row.profile.slug,
      artworkUrl: row.artworkUrl ?? row.album?.artworkUrl ?? null, mediaUrl: row.storageUrl, durationSecs: row.durationSecs,
      loudnessLufs: row.loudnessLufs, truePeakDbtp: row.truePeakDbtp, reason: row.profile.slug === artist ? 'Selected artist' : 'Same city and shared genre' }));
    return NextResponse.json({ tracks: (await withAdBreaks(tracks, session.user.id)).map(track => ({ ...track, radioSource: { kind: 'artist', slug: artist } })) }, { headers: noStore });
  } catch (error) {
    log.error('[api/radio/artist]', error instanceof Error ? error : { error: String(error) }, 'error');
    return NextResponse.json({ error: 'Artist radio unavailable' }, { status: 500, headers: noStore });
  }
}
