import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { getDemoOwnerExclusion } from '@/lib/runtime-flags';

const headers = { 'Cache-Control': 'private, no-store' };

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: 'Unauthorized.' }, { status: 401, headers });
  const follows = await db.follow.findMany({
    where: { followerId: session.user.id, followeeProfile: { type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED', ...getDemoOwnerExclusion() } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: 100,
    select: { followeeProfile: { select: { id: true, slug: true, name: true, city: true } } },
  });
  return Response.json({ artists: follows.map(row => row.followeeProfile) }, { headers });
}
