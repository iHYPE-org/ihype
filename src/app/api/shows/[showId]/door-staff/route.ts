import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { DOOR_SHOW_SELECT } from '@/lib/door-access';
import { canManageDoorStaff } from '@/lib/door-staff';
import { consumeRateLimit, rateLimitKey } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ showId: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  if (request.headers.get('origin') !== new URL(request.url).origin) return NextResponse.json({ error: 'Forbidden.' }, { status: 403 });
  const { showId } = await params;
  const show = await db.show.findUnique({ where: { id: showId }, select: DOOR_SHOW_SELECT });
  if (!show || !canManageDoorStaff(session, show)) return NextResponse.json({ error: 'Forbidden.' }, { status: 403 });
  const rate = await consumeRateLimit(rateLimitKey('door-staff', session.user.id, null), { limit: 40, windowMs: 3600000 });
  if (!rate.allowed) return NextResponse.json({ error: 'Too many requests.' }, { status: 429 });
  const body = await request.json().catch(() => null) as { action?: unknown; username?: unknown; grantId?: unknown } | null;
  const venueProfileId = show.venueProfileId!;
  const venueOwnerId = session.user.id;
  if (body?.action === 'grant' && typeof body.username === 'string' && body.username.trim().length <= 80 && body.username.trim()) {
    const member = await db.user.findUnique({ where: { username: body.username.trim() }, select: { id: true, emailVerified: true } });
    if (!member?.emailVerified || member.id === venueOwnerId) return NextResponse.json({ error: 'Choose an existing staff username other than your own.' }, { status: 400 });
    const granted = await db.$transaction(async tx => {
      const live = await tx.show.findUnique({ where: { id: showId }, select: DOOR_SHOW_SELECT });
      if (!live || live.venueProfileId !== venueProfileId || !canManageDoorStaff(session, live)) return false;
      await tx.doorScannerGrant.upsert({
        where: { showId_userId: { showId, userId: member.id } },
        create: { showId, userId: member.id, venueProfileId, venueOwnerId },
        update: { venueProfileId, venueOwnerId },
      });
      await tx.auditLog.create({ data: { actorUserId: venueOwnerId, action: 'door_staff.granted', entityType: 'Show', entityId: showId, metadata: { staffUserId: member.id } } });
      return true;
    }, { isolationLevel: 'Serializable' });
    return NextResponse.json({ ok: granted }, { status: granted ? 200 : 403 });
  }
  if (body?.action === 'revoke' && typeof body.grantId === 'string' && body.grantId.length <= 100) {
    const removed = await db.$transaction(async tx => {
      const live = await tx.show.findUnique({ where: { id: showId }, select: DOOR_SHOW_SELECT });
      if (!live || live.venueProfileId !== venueProfileId || !canManageDoorStaff(session, live)) return false;
      const grant = await tx.doorScannerGrant.findFirst({ where: { id: body.grantId as string, showId, venueProfileId, venueOwnerId }, select: { id: true, userId: true } });
      if (!grant) return false;
      await tx.doorScannerGrant.deleteMany({ where: { id: grant.id, showId, venueProfileId, venueOwnerId } });
      await tx.auditLog.create({ data: { actorUserId: venueOwnerId, action: 'door_staff.revoked', entityType: 'Show', entityId: showId, metadata: { staffUserId: grant.userId } } });
      return true;
    }, { isolationLevel: 'Serializable' });
    return NextResponse.json({ ok: removed }, { status: removed ? 200 : 404 });
  }
  return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
}
