import { db } from '@/lib/db';
import type { Prisma } from '@prisma/client';
import { releasedMediaWhere } from '@/lib/media-release';
import { firstFeatured, type SiteConfig } from '@/lib/profile-site';

export async function readProfileSiteContent(
  profile: { id: string; type: string },
  sections: Pick<SiteConfig['sections'], 'shows' | 'music' | 'videos' | 'release'>,
  options: { featuredShowId?: string; featuredReleaseId?: string; editor?: boolean } = {},
) {
  const now = new Date();
  const showWhere: Prisma.ShowWhereInput = {
    OR: profile.type === 'VENUE'
      ? [{ venueProfileId: profile.id }]
      : [{ headlinerProfileId: profile.id }, { lineupSlots: { some: { profileId: profile.id, status: 'ACCEPTED' } } }],
    status: { in: ['SCHEDULED', 'LIVE'] },
    moderationStatus: 'APPROVED',
    startsAt: { gte: now },
    AND: [{ OR: [{ endsAt: null }, { endsAt: { gt: now } }] }],
    canceledAt: null,
  };
  // A published metadata row without either storage form cannot be played.
  // Compare only availability; do not load media bytes into the page query.
  const playable = { OR: [{ storageUrl: { not: null }, NOT: { storageUrl: '' } }, { fileDataBase64: { not: null }, NOT: { fileDataBase64: '' } }] };
  const trackWhere: Prisma.ArtistMediaAssetWhereInput = { profileId: profile.id, ...releasedMediaWhere(now), AND: [playable] };
  const showSelect = {
    id: true, slug: true, title: true, startsAt: true, timeZone: true, isTicketed: true,
    venueProfile: { select: { name: true, city: true, stateRegion: true } },
  } as const;
  const trackSelect = { hexId: true, title: true, artworkUrl: true, createdAt: true, publishAt: true } as const;
  const artist = profile.type === 'ARTIST';
  const showLimit = options.editor ? 100 : 8;
  const [shows, tracks, videos, tourDates, scheduledRelease, immediateRelease, pinnedShow, pinnedRelease] = await Promise.all([
    sections.shows ? db.show.findMany({
      where: showWhere, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: showLimit, select: showSelect,
    }) : Promise.resolve([]),
    sections.music && artist ? db.artistMediaAsset.findMany({
      where: trackWhere,
      orderBy: [{ createdAt: 'desc' }, { hexId: 'asc' }],
      take: options.editor ? 100 : 6,
      select: trackSelect,
    }) : Promise.resolve([]),
    sections.videos ? db.profileVideo.findMany({
      where: { profileId: profile.id, status: 'READY', isPublished: true, muxPlaybackId: { not: null } },
      orderBy: { createdAt: 'desc' },
      take: 6,
      select: { id: true, title: true, muxPlaybackId: true },
    }) : Promise.resolve([]),
    sections.shows && profile.type === 'ARTIST' ? db.availabilityDate.findMany({
      where: {
        profileId: profile.id, kind: 'TOUR',
        date: { gte: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())) },
      },
      orderBy: { date: 'asc' },
      take: 12,
      select: { id: true, date: true, note: true },
    }) : Promise.resolve([]),
    sections.release && artist ? db.artistMediaAsset.findFirst({
      where: { ...trackWhere, publishAt: { lte: now } },
      orderBy: [{ publishAt: 'desc' }, { createdAt: 'desc' }],
      select: trackSelect,
    }) : Promise.resolve(null),
    sections.release && artist ? db.artistMediaAsset.findFirst({
      where: { ...trackWhere, publishAt: null },
      orderBy: { createdAt: 'desc' },
      select: trackSelect,
    }) : Promise.resolve(null),
    sections.shows && options.featuredShowId ? db.show.findFirst({
      where: { ...showWhere, id: options.featuredShowId }, select: showSelect,
    }) : Promise.resolve(null),
    sections.release && artist && options.featuredReleaseId ? db.artistMediaAsset.findFirst({
      where: { ...trackWhere, hexId: options.featuredReleaseId }, select: trackSelect,
    }) : Promise.resolve(null),
  ]);
  const latestRelease = scheduledRelease && (!immediateRelease || (scheduledRelease.publishAt ?? scheduledRelease.createdAt) >= immediateRelease.createdAt)
    ? scheduledRelease : immediateRelease;
  const release = pinnedRelease ?? latestRelease;
  const featuredShowId = pinnedShow?.id ?? shows[0]?.id ?? null;
  const showRows = pinnedShow && !shows.some(show => show.id === pinnedShow.id)
    ? [pinnedShow, ...shows].slice(0, showLimit) : shows;
  const events = [
    ...showRows.map(show => ({ ...show, kind: 'show' as const })),
    ...tourDates.map(date => ({ id: date.id, date: date.date, title: date.note, kind: 'tour' as const })),
  ];
  const instant = (event: typeof events[number]) => (event.kind === 'show' ? event.startsAt : event.date).getTime();
  events.sort((left, right) => instant(left) - instant(right));
  return { events: firstFeatured(events, event => event.kind === 'show' && event.id === featuredShowId),
    tracks, videos, release, latestRelease, featuredShowId };
}
