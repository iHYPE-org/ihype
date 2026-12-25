import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { DOOR_SHOW_SELECT } from '@/lib/door-access';
import { doorAccess } from '@/lib/door-staff';
import { DOOR_MANIFEST_VERSION, DOOR_DOWNLOAD_TTL_MS, hashTicketCode, type DoorManifest } from '@/lib/door-manifest';
import { consumeRateLimit, rateLimitKey } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * The guest list a door phone downloads before it loses signal.
 *
 * Each eligible ticket is represented only by a fingerprint of its code,
 * whether VALID or already SCANNED. No holder names or other PII. Never
 * a `serializedId`: that is the credential, and this response lands on a
 * phone that gets handed around a doorway. See `src/lib/door-manifest.ts` for
 * the two rules.
 *
 * Gated to organizers and event-scoped delegated staff (`doorAccess`), answered
 * `private, no-store` because it is one show's whole attendance, and rate
 * limited because it reads every ticket row: a door refreshes its list a few
 * times a night, not a few times a second.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ showId: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  }

  const expectedViewer = request.headers.get('x-ihype-door-viewer');
  if (expectedViewer !== session.user.id) {
    return NextResponse.json({ error: 'Reopen the event scanner while signed in with your current account.', identityMismatch: true }, { status: 403 });
  }
  const { showId } = await params;
  const show = await db.show.findFirst({
    where: { OR: [{ id: showId }, { slug: showId }] },
    select: DOOR_SHOW_SELECT,
  });
  if (!show) {
    return NextResponse.json({ error: 'Show not found.' }, { status: 404 });
  }
  const access = await doorAccess(session, show);
  if (!access) {
    return NextResponse.json({ error: 'Scanner access is required for this show.' }, { status: 403 });
  }

  const rate = await consumeRateLimit(rateLimitKey('door-manifest', session.user.id, null), {
    limit: 60,
    windowMs: 60 * 60 * 1000,
  });
  if (!rate.allowed) {
    return NextResponse.json({ error: 'Too many downloads. Try again in a few minutes.' }, { status: 429 });
  }

  const tickets = await db.ticket.findMany({
    where: { showId: show.id, status: { in: ['VALID', 'SCANNED'] } },
    select: { serializedId: true, status: true },
    orderBy: { createdAt: 'asc' },
  });

  const valid: DoorManifest['valid'] = [];
  const scanned: string[] = [];
  for (const ticket of tickets) {
    const h = await hashTicketCode(show.id, ticket.serializedId);
    if (ticket.status === 'VALID') valid.push({ h });
    else scanned.push(h);
  }

  const now = Date.now();
  const manifest: DoorManifest = {
    v: DOOR_MANIFEST_VERSION,
    showId: show.id,
    showSlug: show.slug,
    title: show.title,
    startsAt: show.startsAt.toISOString(),
    fetchedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + DOOR_DOWNLOAD_TTL_MS).toISOString(),
    valid,
    scanned,
  };

  return NextResponse.json(manifest, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
