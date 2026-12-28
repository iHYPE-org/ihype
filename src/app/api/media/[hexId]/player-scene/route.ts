import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { releasedMediaWhere } from '@/lib/media-release';
import { getDemoOwnerExclusion, getDemoCreatorExclusion } from '@/lib/runtime-flags';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET(_request: Request, { params }: { params: Promise<{ hexId: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: 'Unauthorized.' }, { status: 401, headers });
  const { hexId } = await params;
  if (!/^0x[0-9a-f]{1,64}$/i.test(hexId)) return Response.json({ artist: null, shows: [] }, { headers });
  const track = await db.artistMediaAsset.findFirst({
    where: { hexId, ...releasedMediaWhere(), profile: { type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED', ...getDemoOwnerExclusion() } },
    select: { profile: { select: { id: true, name: true, ownerId: true } } },
  });
  if (!track) return Response.json({ artist: null, shows: [] }, { headers });
  const { profile } = track;
  const now = new Date();
  const shows = await db.show.findMany({
    where: {
      OR: [{ headlinerProfileId: profile.id }, { lineupSlots: { some: { profileId: profile.id, status: 'ACCEPTED' } } }],
      ...getDemoCreatorExclusion(), status: { in: ['SCHEDULED', 'LIVE'] }, moderationStatus: 'APPROVED', startsAt: { gte: now }, canceledAt: null,
      AND: [{ OR: [{ endsAt: null }, { endsAt: { gt: now } }] }],
      venueProfile: { is: { type: 'VENUE', discoverable: true, verificationStatus: 'VERIFIED', ...getDemoOwnerExclusion() } },
    },
    orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: 3,
    select: { slug: true, title: true, startsAt: true, timeZone: true, venueProfile: { select: { name: true } } },
  });
  return Response.json({ artist: { id: profile.id, name: profile.name, canFollow: profile.ownerId !== session.user.id }, shows }, { headers });
}
