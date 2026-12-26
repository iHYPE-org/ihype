import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { getDemoCreatorExclusion } from '@/lib/runtime-flags';
import { releasedMediaWhere } from '@/lib/media-release';
import { resolveLocalSceneArea, sceneProfileWhere } from '@/lib/local-scene';
import { log } from '@/lib/logger';

export type SceneCard = { id: string; title: string; detail: string; href: string; image: string | null; targetType: 'show' | 'profile'; targetId: string; hypeCount: number; startsAt?: string; timeZone?: string | null };
export type SceneFeed = { label: string | null; radius: boolean; groups: { shows: SceneCard[]; releases: SceneCard[]; artists: SceneCard[]; venues: SceneCard[] } };
export async function readLocalScene(): Promise<SceneFeed | null> {
  try {
    const session = await auth();
    const area = await resolveLocalSceneArea(session?.user?.id ?? null);
    // A partial/blank city fallback can have a display label but no usable
    // city predicate. That is unknown location, not an empty known scene.
    const hasArea = Boolean(area.label && (area.radius || area.cityClauses.length));
    const blank = { label: hasArea ? area.label : null, radius: hasArea && area.radius, groups: { shows: [], releases: [], artists: [], venues: [] } };
    if (!hasArea) return blank;
    const artists = sceneProfileWhere(area, 'ARTIST');
    const venues = sceneProfileWhere(area, 'VENUE');
    const profileSelect = { id: true, name: true, slug: true, city: true, avatarImage: true, heroImage: true, hypeCount: true } as const;
    const now = new Date();
    const [showRows, releases, artistRows, venueRows] = await Promise.all([
      db.show.findMany({ where: { status: 'SCHEDULED', moderationStatus: 'APPROVED', canceledAt: null, startsAt: { gte: now }, venueProfile: { is: venues }, ...getDemoCreatorExclusion() }, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: 3,
        select: { id: true, title: true, slug: true, posterImage: true, startsAt: true, timeZone: true, hypeCount: true, venueProfile: { select: { name: true, city: true } } } }),
      db.artistMediaAsset.findMany({ where: { ...releasedMediaWhere(now), storageUrl: { not: null, notIn: [''] }, profile: artists,
        createdAt: { gte: new Date(now.getTime() - 7 * 86400000) } }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 3,
        select: { id: true, hexId: true, title: true, artworkUrl: true, album: { select: { artworkUrl: true } }, profile: { select: profileSelect } } }),
      db.profile.findMany({ where: artists, orderBy: [{ hypeCount: 'desc' }, { id: 'asc' }], take: 3, select: profileSelect }),
      db.profile.findMany({ where: venues, orderBy: [{ hypeCount: 'desc' }, { id: 'asc' }], take: 3, select: profileSelect }),
    ]);
    const cards = (rows: typeof artistRows, kind: 'artists' | 'venues'): SceneCard[] => rows.map(row => ({
      id: row.id, title: row.name, detail: row.city ?? '', href: `/app/${kind}/${row.slug}`, image: row.avatarImage ?? row.heroImage,
      targetType: 'profile', targetId: row.id, hypeCount: row.hypeCount,
    }));
    return { label: area.label, radius: area.radius, groups: {
      shows: showRows.map(show => ({ id: show.id, title: show.title, detail: [show.venueProfile?.name, show.venueProfile?.city].filter(Boolean).join(' · '),
        href: `/app/shows/${show.slug}`, image: show.posterImage, targetType: 'show', targetId: show.id, hypeCount: show.hypeCount, startsAt: show.startsAt.toISOString(), timeZone: show.timeZone })),
      releases: releases.map(track => ({ id: track.id, title: track.title, detail: track.profile.name, href: `/app/tracks/${track.hexId}`, image: track.artworkUrl ?? track.album?.artworkUrl ?? track.profile.avatarImage,
        targetType: 'profile', targetId: track.profile.id, hypeCount: track.profile.hypeCount })),
      artists: cards(artistRows, 'artists'), venues: cards(venueRows, 'venues'),
    }};
  } catch {
    // No viewer location or private profile fields in logs.
    log.warn('[local-scene] feed could not be read');
    return null;
  }
}
