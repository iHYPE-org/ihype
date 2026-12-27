import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { publicArtistMediaProfileWhere, publicPlayableMediaWhere } from '@/lib/public-media-access';
import { isPublicSiteEligible, readProfileSiteConfig } from '@/lib/profile-site';
import { getDemoCreatorExclusion, getDemoOwnerExclusion, isDemoUser, shouldHideDemoContent } from '@/lib/runtime-flags';
import { isPublicVenueCoordinate } from '@/lib/public-location';
import { publicTrackAnchor } from '@/lib/public-share';
import { getBaseUrl } from '@/lib/utils';

type PublicSite = {
  type: string; verificationStatus: string; discoverable: boolean; siteConfig: unknown;
  owner: { email: string | null; username: string | null };
};
const profileSelect = {
  type: true, verificationStatus: true, discoverable: true, siteConfig: true,
  owner: { select: { email: true, username: true } },
} as const;
function publicSection(profile: PublicSite, section: 'music' | 'shows') {
  if (!isPublicSiteEligible(profile) || (shouldHideDemoContent() && isDemoUser(profile.owner))) return false;
  const site = readProfileSiteConfig(profile.siteConfig);
  return site.published && site.sections[section];
}
const siteWhere = (type: 'ARTIST' | 'VENUE', section: 'music' | 'shows'): Prisma.ProfileWhereInput => ({
  type, discoverable: true, verificationStatus: 'VERIFIED', ...getDemoOwnerExclusion(),
  AND: [{ siteConfig: { path: ['published'], equals: true } }, { siteConfig: { path: ['sections', section], equals: true } }],
});
export const publicListenTrackWhere = (now = new Date()): Prisma.ArtistMediaAssetWhereInput => ({
  ...publicPlayableMediaWhere(now),
  profile: { is: {
    ...publicArtistMediaProfileWhere(),
    AND: [{ siteConfig: { path: ['published'], equals: true } }, { siteConfig: { path: ['sections', 'music'], equals: true } }],
  } },
});
export const publicListenShowWhere = (now = new Date()): Prisma.ShowWhereInput => ({
  status: 'SCHEDULED', moderationStatus: 'APPROVED', startsAt: { gte: now }, canceledAt: null,
  ...getDemoCreatorExclusion(),
  venueProfile: { is: siteWhere('VENUE', 'shows') },
});
const showVenueSelect = { ...profileSelect, name: true, city: true, latitude: true, longitude: true } as const;
const showCreatorSelect = { email: true, username: true } as const;
function visibleShow(show: { creator: { email: string | null; username: string | null } | null; venueProfile: ({ name: string; city: string | null; latitude: number | null; longitude: number | null } & PublicSite) | null }) {
  return !!show.venueProfile && publicSection(show.venueProfile, 'shows') && (!shouldHideDemoContent() || !show.creator || !isDemoUser(show.creator));
}
/** The visitor feed contains only metadata; never select audio bytes, profile
 * contacts or coordinates into its client DTO, or request a visitor location. */
export async function readPublicListen(trackHex?: string) {
  const now = new Date();
  const trackSelect = { hexId: true, title: true, artworkUrl: true, profile: { select: { ...profileSelect, name: true, slug: true } } } as const;
  const [tracks, shows, selected] = await Promise.all([
    db.artistMediaAsset.findMany({ where: publicListenTrackWhere(now),
      orderBy: [{ createdAt: 'desc' }, { hexId: 'asc' }], take: 18,
      select: trackSelect,
    }),
    db.show.findMany({ where: publicListenShowWhere(now),
      orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: 18,
      select: { slug: true, title: true, startsAt: true, timeZone: true, creator: { select: showCreatorSelect }, venueProfile: { select: showVenueSelect } },
    }),
    trackHex && /^0x[a-f0-9]{1,128}$/i.test(trackHex) ? db.artistMediaAsset.findFirst({ where: { hexId: trackHex, ...publicListenTrackWhere(now) }, select: trackSelect }) : Promise.resolve(null),
  ]);
  const orderedTracks = selected ? [selected, ...tracks.filter(track => track.hexId !== selected.hexId)] : tracks;
  return {
    selectedUnavailable: !!trackHex && !(selected && publicSection(selected.profile, 'music')),
    tracks: orderedTracks.filter(row => publicTrackAnchor(row.hexId) && publicSection(row.profile, 'music')).slice(0, 6).map(row => ({
      hexId: row.hexId, title: row.title, artwork: sameOriginArtwork(row.artworkUrl), artist: row.profile.name, artistSlug: row.profile.slug,
    })),
    shows: shows.filter(visibleShow).slice(0, 6).map(show => ({
      slug: show.slug, title: show.title, startsAt: show.startsAt, timeZone: show.timeZone,
      venueName: show.venueProfile!.name, city: show.venueProfile!.city,
      canSave: isPublicVenueCoordinate(show.venueProfile!),
    })),
  };
}
function sameOriginArtwork(raw: string | null) {
  if (!raw) return null;
  try {
    const base = getBaseUrl();
    const url = new URL(raw, base);
    if (url.origin !== new URL(base).origin || !url.pathname.startsWith('/cdn/') || url.username || url.password) return null;
    return url.pathname;
  } catch { return null; }
}
/** Recheck the exact approved state on every deliberate media request, before
 * reading a byte or forwarding a range; existing public microsite playback
 * is unchanged. Only the matched asset is read. */
/** A share candidate uses exactly the same public visitor predicate, returning
 * only a canonical path, never media source, owner identity or bytes. */
export async function readPublicListenSharePath(hexId: string) {
  if (!/^0x[a-f0-9]{1,128}$/i.test(hexId)) return null;
  const row = await db.artistMediaAsset.findFirst({
    where: { hexId, ...publicListenTrackWhere() },
    select: { hexId: true, profile: { select: profileSelect } },
  });
  return row && publicSection(row.profile, 'music') ? `/listen-first?track=${row.hexId}` : null;
}

export async function readPublicListenMedia(hexId: string) {
  if (!/^0x[a-f0-9]{1,128}$/i.test(hexId)) return null;
  const asset = await db.artistMediaAsset.findFirst({
    where: { hexId, ...publicListenTrackWhere() },
    select: { originalFileName: true, mimeType: true, fileDataBase64: true, storageUrl: true, profile: { select: profileSelect } },
  });
  if (!asset || !publicSection(asset.profile, 'music')) return null;
  return { originalFileName: asset.originalFileName, mimeType: asset.mimeType, fileDataBase64: asset.fileDataBase64, storageUrl: asset.storageUrl };
}
export async function canSavePublicListenShow(id: string) {
  const row = await db.show.findFirst({ where: { id, ...publicListenShowWhere() }, select: { creator: { select: showCreatorSelect }, venueProfile: { select: showVenueSelect } } });
  return Boolean(row && visibleShow(row) && row.venueProfile && isPublicVenueCoordinate(row.venueProfile));
}
