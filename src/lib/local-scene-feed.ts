import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { getDemoCreatorExclusion } from '@/lib/runtime-flags';
import { canReadPublicArtistMedia, publicArtistMediaProfileSelect, publicArtistMediaProfileWhere, publicPlayableMediaWhere } from '@/lib/public-media-access';
import { resolveLocalSceneArea, sceneProfileWhere } from '@/lib/local-scene';
import { log } from '@/lib/logger';
import type { PlayableRow } from '@/lib/mmm-play';

export type SceneCard = { id: string; title: string; detail: string; href: string; image: string | null; targetType: 'show' | 'profile'; targetId: string; hypeCount: number; startsAt?: string; timeZone?: string | null; play?: PlayableRow; followed?: boolean };
export type SceneFeed = { viewerId: string; label: string | null; radius: boolean; localAvailable: boolean; groups: { shows: SceneCard[]; releases: SceneCard[]; followed: SceneCard[]; artists: SceneCard[]; venues: SceneCard[] } };
export async function readLocalScene(): Promise<SceneFeed | null> {
  try {
    const session = await auth();
    const viewerId = session?.user?.id;
    if (!viewerId) return null;
    const profileSelect = { id: true, name: true, slug: true, city: true, avatarImage: true, heroImage: true, hypeCount: true, ...publicArtistMediaProfileSelect } as const;
    const eligibility = publicArtistMediaProfileWhere();
    // Only this member's explicit follows. A bounded join avoids fetching the
    // full library, and no follow graph, identity or coordinates are exposed.
    const [area, followRows] = await Promise.all([
      resolveLocalSceneArea(viewerId),
      db.follow.findMany({ where: { followerId: viewerId, followeeProfile: { is: eligibility } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 6, select: { followeeProfile: { select: profileSelect } } }),
    ]);
    const followed = followRows.map(row => row.followeeProfile).filter(canReadPublicArtistMedia).slice(0, 3);
    const hasArea = Boolean(area.label && (area.radius || area.cityClauses.length));
    const localArtists = sceneProfileWhere(area, 'ARTIST');
    const venues = { ...sceneProfileWhere(area, 'VENUE'), verificationStatus: 'VERIFIED' as const };
    const followedArtist = { followers: { some: { followerId: viewerId } } };
    const now = new Date();
    const cutoff = new Date(now.getTime() - 7 * 86400000);
    const mediaGate = publicPlayableMediaWhere(now);
    const [showRows, releases, artistRows, venueRows] = await Promise.all([
      hasArea ? db.show.findMany({ where: { status: 'SCHEDULED', moderationStatus: 'APPROVED', canceledAt: null, startsAt: { gte: now }, venueProfile: { is: venues }, ...getDemoCreatorExclusion() }, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: 3,
        select: { id: true, title: true, slug: true, posterImage: true, startsAt: true, timeZone: true, hypeCount: true, venueProfile: { select: { name: true, city: true } } } }) : Promise.resolve([]),
      // An actual recent release, not a held upload. Use the standalone
      // public media eligibility gate; this does not require a microsite.
      hasArea || followRows.length ? db.artistMediaAsset.findMany({ where: { ...mediaGate, profile: { is: { AND: [eligibility, { OR: [...(hasArea ? [localArtists] : []), followedArtist] }] } },
        AND: [...(Array.isArray(mediaGate.AND) ? mediaGate.AND : []), { OR: [{ publishAt: null, createdAt: { gte: cutoff } }, { publishAt: { gte: cutoff, lte: now } }] }] },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 6,
        select: { id: true, hexId: true, title: true, artworkUrl: true, loudnessLufs: true, truePeakDbtp: true, album: { select: { artworkUrl: true } }, profile: { select: { ...profileSelect, followers: { where: { followerId: viewerId }, take: 1, select: { id: true } } } } } }) : Promise.resolve([]),
      hasArea ? db.profile.findMany({ where: { AND: [localArtists, eligibility] }, orderBy: [{ hypeCount: 'desc' }, { id: 'asc' }], take: 6, select: profileSelect }) : Promise.resolve([]),
      hasArea ? db.profile.findMany({ where: venues, orderBy: [{ hypeCount: 'desc' }, { id: 'asc' }], take: 3, select: profileSelect }) : Promise.resolve([]),
    ]);
    const cards = (rows: typeof artistRows, kind: 'artists' | 'venues'): SceneCard[] => rows.map(row => ({
      id: row.id, title: row.name, detail: row.city ?? '', href: `/app/${kind}/${row.slug}`, image: row.avatarImage ?? row.heroImage,
      targetType: 'profile', targetId: row.id, hypeCount: row.hypeCount,
    }));
    const eligibleReleases = releases.filter(track => /^0x[a-f0-9]{1,128}$/i.test(track.hexId) && canReadPublicArtistMedia(track.profile));
    const eligibleLocalArtists = artistRows.filter(canReadPublicArtistMedia);
    const localAvailable = Boolean(showRows.length || eligibleLocalArtists.length || venueRows.length || eligibleReleases.some(track => !track.profile.followers.length));
    return { viewerId, label: hasArea ? area.label : null, radius: hasArea && area.radius, localAvailable, groups: {
      shows: showRows.map(show => ({ id: show.id, title: show.title, detail: [show.venueProfile?.name, show.venueProfile?.city].filter(Boolean).join(' · '),
        href: `/app/shows/${show.slug}`, image: show.posterImage, targetType: 'show', targetId: show.id, hypeCount: show.hypeCount, startsAt: show.startsAt.toISOString(), timeZone: show.timeZone })),
      releases: eligibleReleases.slice(0, 3).map(track => {
        const artworkUrl = track.artworkUrl ?? track.album?.artworkUrl ?? track.profile.avatarImage;
        return { id: track.id, title: track.title, detail: track.profile.name, href: `/app/tracks/${track.hexId}`, image: artworkUrl,
          targetType: 'profile', targetId: track.profile.id, hypeCount: track.profile.hypeCount, followed: track.profile.followers.length > 0,
          play: { hexId: track.hexId, title: track.title, artistName: track.profile.name, artistSlug: track.profile.slug, artworkUrl,
            mediaUrl: `/api/public-media/${encodeURIComponent(track.hexId)}`, loudnessLufs: track.loudnessLufs, truePeakDbtp: track.truePeakDbtp } };
      }),
      followed: cards(followed, 'artists'), artists: cards(eligibleLocalArtists.filter(row => !followed.some(item => item.id === row.id)).slice(0, 3), 'artists'), venues: cards(venueRows, 'venues'),
    } };
  } catch {
    // No viewer location or private profile fields in logs.
    log.warn('[local-scene] feed could not be read');
    return null;
  }
}
