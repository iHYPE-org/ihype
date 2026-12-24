import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db, withDbRetry } from '@/lib/db';
import { buildGuide, orderedGuides, type GuideSummary, type NamedGuide } from '@/lib/getting-started';
import { readUnavailableResponse } from '@/lib/read-unavailable';

export const dynamic = 'force-dynamic';

const profileSelect = {
  id: true, slug: true, name: true, type: true, createdAt: true,
  avatarImage: true, logoImage: true, bio: true,
  addressLine1: true, city: true, capacity: true,
  stripeConnectOnboarded: true, stripeConnectAccountId: true, onboardedAt: true,
  payoutMethodKind: true, payoutMethodDetails: true, verificationStatus: true,
} as const;

/**
 * Signed-in, owner-scoped quick-start facts. Fetch only when the popup opens.
 * One profile per creator type keeps the original first-created default;
 * an advertiser account is a separate owned capability, not a session role.
 * All three ownership reads must succeed before identifying a member's available guides.
 */
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Login required.' }, { status: 401 });
  const userId = session.user.id;

  try {
    const [artist, venue, advertiser] = await withDbRetry(() => Promise.all([
      db.profile.findFirst({
        where: { ownerId: userId, type: 'ARTIST' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: profileSelect,
      }),
      db.profile.findFirst({
        where: { ownerId: userId, type: 'VENUE' },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: profileSelect,
      }),
      db.advertiserAccount.findUnique({
        where: { userId },
        select: { companyName: true },
      }),
    ]));

    const creators = await Promise.all([artist, venue].filter((p): p is NonNullable<typeof p> => p !== null).map(async (profile) => {
      const isVenue = profile.type === 'VENUE';
      const profileId = profile.id;
      // An unavailable count is unknown, not an assertion that no work was done.
      // A venue draft is not a published event.
      const [trackCount, showCount] = await Promise.all([
        isVenue ? Promise.resolve(0) : db.artistMediaAsset.count({ where: { profileId, mimeType: { startsWith: 'audio/' } } }).catch(() => null),
        db.show.count({
          where: isVenue
            ? { venueProfileId: profileId, status: { in: ['SCHEDULED', 'LIVE', 'ENDED'] }, moderationStatus: 'APPROVED' }
            : { headlinerProfileId: profileId, status: { not: 'CANCELED' } },
        }).catch(() => null),
      ]);

      const summary: GuideSummary = {
        role: isVenue ? 'VENUE' : 'ARTIST',
        profile: { id: profile.id, slug: profile.slug, name: profile.name },
        hasPhoto: Boolean(profile.avatarImage || profile.logoImage),
        hasBio: Boolean(profile.bio?.trim()),
        trackCount,
        verificationStatus: profile.verificationStatus,
        hasVenueDetails: Boolean(profile.addressLine1?.trim() && profile.city?.trim() && profile.capacity),
        payoutsReady: Boolean(profile.stripeConnectOnboarded && profile.stripeConnectAccountId),
        payoutMethodSet: Boolean(profile.payoutMethodKind && profile.payoutMethodDetails?.trim()),
        showCount,
        onboarded: Boolean(profile.onboardedAt),
      };

      return { createdAt: profile.createdAt, entry: { guide: buildGuide(summary), name: profile.name } };
    }));

    const nonCreator = (role: 'FAN' | 'ADVERTISER', name: string | null): NamedGuide => ({
      name,
      guide: buildGuide({
        role, profile: null, hasPhoto: false, hasBio: false, trackCount: 0,
        verificationStatus: null, hasVenueDetails: false, payoutsReady: false,
        payoutMethodSet: false, showCount: 0, onboarded: true,
      }),
    });
    const guides = orderedGuides(creators, advertiser ? nonCreator('ADVERTISER', advertiser.companyName) : null, nonCreator('FAN', null));

    // Preserve the existing default response for callers; new clients switch
    // between the other owned guides locally without another request.
    return NextResponse.json({ ...guides[0], guides }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch {
    return readUnavailableResponse('Your getting-started guide');
  }
}
