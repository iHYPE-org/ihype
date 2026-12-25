import { db } from '@/lib/db';
import { releasedMediaWhere } from '@/lib/media-release';
import { activeSiteFeatures, isPublicSiteEligible, readProfileSiteConfig } from '@/lib/profile-site';
import { readProfileSiteContent } from '@/lib/profile-site-content';
import { shouldHideDemoContent, isDemoUser } from '@/lib/runtime-flags';
import { canUsePublicSharePath, publicTrackAnchor } from '@/lib/public-share';

type ShareProfile = {
  id: string; slug: string; type: string; verificationStatus: string;
  discoverable: boolean; siteConfig: unknown;
  owner: { email?: string | null; username?: string | null };
};

/** Match the existing public microsite's actual visibility, not the
 * signed-in artist/venue aliases (which require login). */
export function publicSiteSharePath(profile: ShareProfile): string | null {
  if (!isPublicSiteEligible(profile) || (shouldHideDemoContent() && isDemoUser(profile.owner))) return null;
  if (!readProfileSiteConfig(profile.siteConfig).published) return null;
  const path = '/site/' + profile.slug;
  return canUsePublicSharePath(path) ? path : null;
}

/** Resolve only the bounded set the published page really renders. Older,
 * hidden, scheduled, unavailable or owner-only releases have no public share
 * action. Never invent a public track-detail URL or share a raw media URL. */
export async function publicTrackSharePaths(profile: ShareProfile): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  const sitePath = publicSiteSharePath(profile);
  if (!sitePath || profile.type !== 'ARTIST') return paths;
  const site = readProfileSiteConfig(profile.siteConfig);
  if (!site.sections.music && !site.sections.release) return paths;
  try {
    const { tracks, release } = await readProfileSiteContent(profile, {
      shows: false, videos: false, music: site.sections.music, release: site.sections.release,
    }, activeSiteFeatures(site));
    const candidates = [...new Set([...tracks.map(track => track.hexId), ...(release ? [release.hexId] : [])])];
    if (!candidates.length) return paths;
    // Test for a stored source without reading any audio bytes into the pane.
    const stored = await db.artistMediaAsset.findMany({
      where: {
        profileId: profile.id, hexId: { in: candidates },
        AND: [releasedMediaWhere(), { OR: [
          { AND: [{ storageUrl: { not: null } }, { storageUrl: { not: '' } }] },
          { AND: [{ fileDataBase64: { not: null } }, { fileDataBase64: { not: '' } }] },
        ] }],
      },
      select: { hexId: true },
    });
    const playable = new Set(stored.map(track => track.hexId));
    for (const track of tracks) {
      const anchor = publicTrackAnchor(track.hexId);
      if (anchor && playable.has(track.hexId)) paths.set(track.hexId, sitePath + '#' + anchor);
    }
    if (release && playable.has(release.hexId) && !paths.has(release.hexId)) paths.set(release.hexId, sitePath + '#release');
  } catch {
    // Uncertain visibility/availability => no share action, not a dead link.
  }
  return paths;
}
