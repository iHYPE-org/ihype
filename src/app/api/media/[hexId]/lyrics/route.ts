import { auth } from '@/lib/auth';
import { db, withDbRetry } from '@/lib/db';
import { releasedMediaWhere } from '@/lib/media-release';

export async function GET(_request: Request, { params }: { params: Promise<{ hexId: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return Response.json({ error: 'Unauthorized.' }, { status: 401 });

  const { hexId } = await params;
  const track = await withDbRetry(() => db.artistMediaAsset.findFirst({
    where: {
      hexId,
      OR: [
        { profile: { ownerId: session.user.id } },
        { ...releasedMediaWhere(), profile: { discoverable: true } },
      ],
    },
    select: { lyrics: true },
  }));
  if (!track) return Response.json({ error: 'Media not found.' }, { status: 404 });
  return Response.json(track, { headers: { 'Cache-Control': 'private, no-store' } });
}
