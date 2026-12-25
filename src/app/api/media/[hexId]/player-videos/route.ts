import { auth } from '@/lib/auth';
import { db, withDbRetry } from '@/lib/db';
import { releasedMediaWhere } from '@/lib/media-release';
import { isPublicSiteEligible, readProfileSiteConfig } from '@/lib/profile-site';
import { isDemoUser, shouldHideDemoContent } from '@/lib/runtime-flags';

const headers = { 'Cache-Control': 'private, no-store' };

/** Not a track/video relationship. Only the artist's already-public hosted
 * videos, under the same eligibility and section gate as /site/[slug]. */
export async function GET(_request: Request, { params }: { params: Promise<{ hexId: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: 'Unauthorized.' }, { status: 401, headers });
  const { hexId } = await params;
  if (!/^0x[0-9a-f]{1,64}$/i.test(hexId)) return Response.json({ videos: [] }, { headers });
  const track = await withDbRetry(() => db.artistMediaAsset.findFirst({
    where: { hexId, ...releasedMediaWhere(), profile: { type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED' } },
    select: { profile: { select: {
      id: true, type: true, discoverable: true, verificationStatus: true, siteConfig: true,
      owner: { select: { email: true, username: true } },
    } } },
  }));
  const profile = track?.profile;
  if (!profile || !isPublicSiteEligible(profile) || (shouldHideDemoContent() && isDemoUser(profile.owner))) return Response.json({ videos: [] }, { headers });
  const site = readProfileSiteConfig(profile.siteConfig);
  if (!site.published || !site.sections.videos) return Response.json({ videos: [] }, { headers });
  const videos = await withDbRetry(() => db.profileVideo.findMany({
    where: { profileId: profile.id, status: 'READY', isPublished: true, muxPlaybackId: { not: null } },
    orderBy: { createdAt: 'desc' },
    take: 6,
    select: { id: true, title: true, muxPlaybackId: true },
  }));
  return Response.json({ videos: videos.filter(v => v.muxPlaybackId !== null && /^[A-Za-z0-9_-]{1,128}$/.test(v.muxPlaybackId)) }, { headers });
}
