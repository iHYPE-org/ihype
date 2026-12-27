import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

// GET /api/me/notifications — the signed-in user's notification feed.
// Fills DESIGN_SYNC gap row 29/#173: cron jobs (post-show recaps, nearby-show
// alerts, RSVP reminders) have been writing Notification rows with no
// user-facing way to read them.
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const url = new URL(request.url);
  if (url.searchParams.get('summary') === '1') {
    // One indexed existence lookup, not a count or a feed request.
    const unread = await db.notification.findFirst({
      where: { userId: session.user.id, read: false }, select: { id: true },
    });
    return NextResponse.json({ userId: session.user.id, hasUnread: Boolean(unread) },
      { headers: { 'Cache-Control': 'private, no-store' } });
  }
  const unreadOnly = url.searchParams.get('unread') === '1';
  const rawTake = Number(url.searchParams.get('take'));
  const take = Math.min(Math.max(Number.isFinite(rawTake) && rawTake > 0 ? Math.floor(rawTake) : 50, 1), 100);
  const cursor = url.searchParams.get('cursor');
  if (cursor && !(await db.notification.findFirst({ where: { id: cursor, userId: session.user.id }, select: { id: true } }))) {
    return NextResponse.json({ error: 'Invalid cursor.' }, { status: 404 });
  }

  const [notifications, unreadCount, totalCount] = await Promise.all([
    db.notification.findMany({
      where: { userId: session.user.id, ...(unreadOnly ? { read: false } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      take,
      select: { id: true, type: true, body: true, read: true, link: true, createdAt: true }
    }),
    db.notification.count({ where: { userId: session.user.id, read: false } }),
    db.notification.count({ where: { userId: session.user.id } }),
  ]);

  return NextResponse.json({ userId: session.user.id, notifications, unreadCount, totalCount }, { headers: { 'Cache-Control': 'private, no-store' } });
}

// POST /api/me/notifications — mark notifications read.
// Body: { ids: string[] } for specific rows, or { all: true } for everything.
export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  let body: { ids?: unknown; all?: unknown; expectedUserId?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
  }

  if (!body || (body.expectedUserId !== undefined && body.expectedUserId !== session.user.id)) {
    return NextResponse.json({ error: 'Session changed.' }, { status: 409 });
  }

  if (body.all === true) {
    const result = await db.notification.updateMany({
      where: { userId: session.user.id, read: false },
      data: { read: true }
    });
    const unreadCount = await db.notification.count({ where: { userId: session.user.id, read: false } }).catch(() => null);
    return NextResponse.json({ ok: true, updated: result.count, unreadCount });
  }

  const ids = Array.isArray(body.ids)
    ? body.ids.filter((id): id is string => typeof id === 'string').slice(0, 100)
    : [];
  if (!ids.length) {
    return NextResponse.json({ error: 'Provide ids: string[] or all: true.' }, { status: 400 });
  }

  // Scoped to the session user so nobody can mark someone else's rows.
  const result = await db.notification.updateMany({
    where: { id: { in: ids }, userId: session.user.id, read: false },
    data: { read: true }
  });

  const unreadCount = await db.notification.count({ where: { userId: session.user.id, read: false } }).catch(() => null);
  return NextResponse.json({ ok: true, updated: result.count, unreadCount });
}
