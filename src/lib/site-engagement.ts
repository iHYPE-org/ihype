import { db } from '@/lib/db';

export async function getSiteEngagement(profileId: string, type: 'ARTIST' | 'VENUE') {
  const [traffic, recommendations] = await Promise.all([
    db.profileWebsiteEngagement.findUnique({ where: { profileId } }),
    db.venueConnectionRequest.count({
      where: {
        fromWebsite: true,
        ...(type === 'ARTIST' ? { artistProfileId: profileId } : { venueProfileId: profileId }),
      },
    }),
  ]);
  return {
    pageViews: traffic?.pageViews ?? 0,
    shareCardClicks: traffic?.shareCardClicks ?? 0,
    primaryButtonClicks: traffic?.primaryButtonClicks ?? 0,
    recommendations,
  };
}
