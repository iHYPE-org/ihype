import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { consumeRateLimit } from '@/lib/rate-limit';
import { isPublicVenueCoordinate } from '@/lib/public-location';
import { showCalendar } from '@/lib/show-calendar';
import { getDemoCreatorExclusion, getDemoOwnerExclusion, isDemoUser, shouldHideDemoContent } from '@/lib/runtime-flags';
import { z } from 'zod';

export const dynamic = 'force-dynamic';
const noStore = { 'Cache-Control': 'private, no-store' };
const maxSaved = 100;
const mutation = z.object({ showId: z.string().min(1).max(100), saved: z.boolean() }).strict();
const publicShow = () => ({
  status: 'SCHEDULED' as const, moderationStatus: 'APPROVED' as const, canceledAt: null, ...getDemoCreatorExclusion(), startsAt: { gte: new Date() },
  venueProfile: { is: { type: 'VENUE' as const, discoverable: true, ...getDemoOwnerExclusion(), latitude: { not: null }, longitude: { not: null } } },
});
const select = {
  id: true, slug: true, title: true, startsAt: true, endsAt: true, timeZone: true,
  creator: { select: { email: true, username: true } },
  venueProfile: { select: { type: true, discoverable: true, ...getDemoOwnerExclusion(), latitude: true, longitude: true, name: true, city: true, owner: { select: { email: true, username: true } } } },
} as const;
function visibleShow(show: { creator: { email: string | null; username: string | null }; venueProfile: ({ type: string; discoverable: boolean; latitude: number | null; longitude: number | null; owner: { email: string | null; username: string | null } }) | null }) {
  return !!show.venueProfile && isPublicVenueCoordinate(show.venueProfile) &&
    (!shouldHideDemoContent() || (!isDemoUser(show.creator) && !isDemoUser(show.venueProfile.owner)));
}
function memberShow(show: { id: string; slug: string; title: string; startsAt: Date; endsAt: Date | null; timeZone: string | null; venueProfile: { name: string; city: string | null } | null }) {
  return { id: show.id, slug: show.slug, title: show.title, startsAt: show.startsAt, endsAt: show.endsAt,
    timeZone: show.timeZone, venueName: show.venueProfile?.name ?? null, venueCity: show.venueProfile?.city ?? null };
}
function response(body: object, status = 200) { return NextResponse.json(body, { status, headers: noStore }); }

export async function GET(request: Request) {
  try {
  const session = await auth();
  if (!session?.user?.id) return response({ error: 'Login required' }, 401);
  const userId = session.user.id;
  if (request.headers.get('x-ihype-saved-viewer') !== userId) return response({ error: 'Account changed' }, 403);
  const params = new URL(request.url).searchParams;
  const calendar = params.get('calendar');
  const showId = params.get('showId') ?? calendar;
  if (showId !== null && (!showId || showId.length > 100)) return response({ error: 'Invalid show' }, 400);
  if (showId) {
    const row = await db.savedShow.findFirst({ where: { userId, showId, show: publicShow() }, select: { show: { select } } });
    const show = row?.show;
    const visible = Boolean(show && visibleShow(show));
    if (calendar) {
      if (!show || !visible) return response({ error: 'Show unavailable' }, 404);
      return new Response(showCalendar(memberShow(show)), { headers: { ...noStore, 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'attachment; filename="ihype-show.ics"' } });
    }
    return response({ saved: visible });
  }
  const rows = await db.savedShow.findMany({
    where: { userId, show: publicShow() }, select: { show: { select } },
    orderBy: [{ show: { startsAt: 'asc' } }, { showId: 'asc' }], take: maxSaved,
  });
  return response({ shows: rows.filter(({ show }) => visibleShow(show)).map(({ show }) => memberShow(show)) });
  } catch { return response({ error: 'Could not read saved shows' }, 500); }
}
export async function PUT(request: Request) {
  try {
  const session = await auth();
  if (!session?.user?.id) return response({ error: 'Login required' }, 401);
  if (request.headers.get('origin') !== new URL(request.url).origin || request.headers.get('x-ihype-saved-viewer') !== session.user.id) return response({ error: 'Forbidden' }, 403);
  const data = mutation.safeParse(await request.json().catch(() => null));
  if (!data.success) return response({ error: 'Invalid request' }, 400);
  const userId = session.user.id, { showId, saved } = data.data;
  const rate = await consumeRateLimit('saved-shows:' + userId, { limit: 60, windowMs: 60 * 60 * 1000 });
  if (!rate.allowed) return response({ error: 'Too many requests' }, 429);
  if (!saved) {
    await db.savedShow.deleteMany({ where: { userId, showId } });
    return response({ saved: false });
  }
  let result = 503;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      result = await db.$transaction(async tx => {
    const show = await tx.show.findFirst({ where: { id: showId, ...publicShow() }, select: { creator: select.creator, venueProfile: select.venueProfile } });
    if (!show || !visibleShow(show)) return 404;
    const prior = await tx.savedShow.findUnique({ where: { userId_showId: { userId, showId } }, select: { showId: true } });
    if (prior) return 200;
    // Drop obsolete private bookmarks so cancellation/expiry cannot exhaust the quota.
    await tx.savedShow.deleteMany({ where: { userId, NOT: { show: publicShow() } } });
    if (await tx.savedShow.count({ where: { userId } }) >= maxSaved) return 409;
    await tx.savedShow.create({ data: { userId, showId } });
    return 200;
      }, { isolationLevel: 'Serializable' });
      break;
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      if (code !== 'P2034' && code !== 'P2002') throw error;
    }
  }
  return result === 200 ? response({ saved: true }) : response({ error: result === 404 ? 'Show unavailable' : result === 409 ? 'Saved show limit reached' : 'Could not save; try again' }, result);
  } catch { return response({ error: 'Could not update saved shows' }, 500); }
}
