import { db } from '@/lib/db';
import type { SiteConfig } from '@/lib/profile-site';

export async function readProfileSiteContent(
  profile: { id: string; type: string },
  sections: Pick<SiteConfig['sections'], 'shows' | 'music' | 'videos' | 'release'>,
) {
  const now = new Date();
  const [shows, tracks, videos, tourDates, scheduledRelease, immediateRelease] = await Promise.all([
    sections.shows ? db.show.findMany({
      where: {
        OR: profile.type === 'VENUE'
          ? [{ venueProfileId: profile.id }]
          : [{ headlinerProfileId: profile.id }, { lineupSlots: { some: { profileId: profile.id, status: 'ACCEPTED' } } }],
        status: { in: ['SCHEDULED', 'LIVE'] },
        moderationStatus: 'APPROVED',
        startsAt: { gte: now },
        canceledAt: null,
      },
      orderBy: { startsAt: 'asc' },
      take: 8,
      select: { id: true, slug: true, title: true, startsAt: true, timeZone: true },
    }) : Promise.resolve([]),
    sections.music && profile.type === 'ARTIST' ? db.artistMediaAsset.findMany({
      where: { profileId: profile.id, isPublished: true, OR: [{ publishAt: null }, { publishAt: { lte: now } }] },
      orderBy: { createdAt: 'desc' },
      take: 6,
      select: { hexId: true, title: true, artworkUrl: true, createdAt: true, publishAt: true },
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
    sections.release && profile.type === 'ARTIST' ? db.artistMediaAsset.findFirst({
      where: { profileId: profile.id, isPublished: true, publishAt: { lte: now } },
      orderBy: [{ publishAt: 'desc' }, { createdAt: 'desc' }],
      select: { hexId: true, title: true, artworkUrl: true, createdAt: true, publishAt: true },
    }) : Promise.resolve(null),
    sections.release && profile.type === 'ARTIST' ? db.artistMediaAsset.findFirst({
      where: { profileId: profile.id, isPublished: true, publishAt: null },
      orderBy: { createdAt: 'desc' },
      select: { hexId: true, title: true, artworkUrl: true, createdAt: true, publishAt: true },
    }) : Promise.resolve(null),
  ]);
  const release = scheduledRelease && (!immediateRelease || (scheduledRelease.publishAt ?? scheduledRelease.createdAt) >= immediateRelease.createdAt)
    ? scheduledRelease : immediateRelease;
  const events = [
    ...shows.map(show => ({ ...show, kind: 'show' as const })),
    ...tourDates.map(date => ({ id: date.id, date: date.date, title: date.note, kind: 'tour' as const })),
  ];
  const instant = (event: typeof events[number]) => (event.kind === 'show' ? event.startsAt : event.date).getTime();
  events.sort((left, right) => instant(left) - instant(right));
  return { events, tracks, videos, release };
}
