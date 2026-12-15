import { z } from 'zod';
import { db } from '@/lib/db';
import { log } from '@/lib/logger';
import { isPublicSiteEligible, readProfileSiteConfig, sitePrimaryDestinations } from '@/lib/profile-site';
import { consumeRateLimit, rateLimitKey } from '@/lib/rate-limit';
import { readClientAddress } from '@/lib/request-meta';
import { isDemoUser, shouldHideDemoContent } from '@/lib/runtime-flags';

const engagementSchema = z.object({
  profileId: z.string().cuid(),
  event: z.enum(['view', 'share-visit', 'primary-click']),
  destination: z.enum(sitePrimaryDestinations).optional(),
}).strict();

export async function POST(request: Request) {
  if (request.headers.get('sec-fetch-site') === 'cross-site' ||
      request.headers.get('origin') !== new URL(request.url).origin) {
    return new Response(null, { status: 403 });
  }
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return new Response(null, { status: 415 });
  }

  const limit = await consumeRateLimit(rateLimitKey('site-engagement', undefined, readClientAddress(request)), {
    limit: 120, windowMs: 60_000, atomic: false,
  });
  if (!limit.allowed) return new Response(null, { status: 429 });

  const parsed = engagementSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  const { profileId, event, destination } = parsed.data;

  try {
    const profile = await db.profile.findUnique({
      where: { id: profileId },
      select: {
        type: true, discoverable: true, verificationStatus: true, siteConfig: true,
        owner: { select: { email: true, username: true } },
      },
    });
    if (!profile || !isPublicSiteEligible(profile) ||
        (shouldHideDemoContent() && isDemoUser(profile.owner))) {
      return new Response(null, { status: 404 });
    }
    const site = readProfileSiteConfig(profile.siteConfig);
    if (!site.published || (event === 'primary-click' && site.primaryAction === 'none')) {
      return new Response(null, { status: 404 });
    }

    const increments = {
      pageViews: event === 'primary-click' ? 0 : 1,
      shareCardClicks: event === 'share-visit' ? 1 : 0,
      primaryButtonClicks: event === 'primary-click' ? 1 : 0,
    };
    const update = {
      pageViews: { increment: increments.pageViews },
      shareCardClicks: { increment: increments.shareCardClicks },
      primaryButtonClicks: { increment: increments.primaryButtonClicks },
    };
    const day = new Date();
    day.setUTCHours(0, 0, 0, 0);
    // Older clients still contribute to the primary-button total.
    const clickField = event === 'primary-click' && destination ? `${destination}Clicks` as const : undefined;
    await db.$transaction([
      db.profileWebsiteEngagement.upsert({
        where: { profileId },
        create: { profileId, ...increments },
        update,
      }),
      db.profileWebsiteEngagementDay.upsert({
        where: { profileId_day: { profileId, day } },
        create: { profileId, day, ...increments, ...(clickField ? { [clickField]: 1 } : {}) },
        update: { ...update, ...(clickField ? { [clickField]: { increment: 1 } } : {}) },
      }),
    ]);
    return new Response(null, { status: 204 });
  } catch (error) {
    log.warn('[api/site-engagement]', { error: error instanceof Error ? error.message : 'Unknown error' }, 'Could not record website engagement');
    return new Response(null, { status: 503 });
  }
}
