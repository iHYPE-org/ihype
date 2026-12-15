import { db } from '@/lib/db';
import { sitePrimaryDestinations } from '@/lib/profile-site';

export async function getSiteEngagement(profileId: string, type: 'ARTIST' | 'VENUE') {
  const now = new Date();
  function startOfRange(days: number) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + 1));
  }

  const recommendationWhere = {
    fromWebsite: true,
    ...(type === 'ARTIST' ? { artistProfileId: profileId } : { venueProfileId: profileId }),
  };
  const weekStart = startOfRange(7);
  const monthStart = startOfRange(30);
  const [traffic, recommendations, days, weekRecommendations, monthRecommendations] = await Promise.all([
    db.profileWebsiteEngagement.findUnique({ where: { profileId } }),
    db.venueConnectionRequest.count({ where: recommendationWhere }),
    db.profileWebsiteEngagementDay.findMany({ where: { profileId, day: { gte: monthStart } } }),
    db.venueConnectionRequest.count({ where: { ...recommendationWhere, createdAt: { gte: weekStart } } }),
    db.venueConnectionRequest.count({ where: { ...recommendationWhere, createdAt: { gte: monthStart } } }),
  ]);
  const range = (start: Date, totalRecommendations: number) => {
    const rows = days.filter(row => row.day >= start);
    const total = (field: 'pageViews' | 'shareCardClicks' | 'primaryButtonClicks' | `${typeof sitePrimaryDestinations[number]}Clicks`) =>
      rows.reduce((sum, row) => sum + row[field], 0);
    return {
      pageViews: total('pageViews'),
      shareCardClicks: total('shareCardClicks'),
      primaryButtonClicks: total('primaryButtonClicks'),
      recommendations: totalRecommendations,
      breakdown: sitePrimaryDestinations.map(destination => ({ destination, clicks: total(`${destination}Clicks`) })),
    };
  };
  return {
    pageViews: traffic?.pageViews ?? 0,
    shareCardClicks: traffic?.shareCardClicks ?? 0,
    primaryButtonClicks: traffic?.primaryButtonClicks ?? 0,
    recommendations,
    week: range(weekStart, weekRecommendations),
    month: range(monthStart, monthRecommendations),
  };
}
