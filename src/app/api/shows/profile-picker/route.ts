import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { isAdminSession } from '@/lib/permissions';
import { consumeRateLimit, rateLimitHeaders, rateLimitKey } from '@/lib/rate-limit';
import { readClientAddress } from '@/lib/request-meta';
import { demoUserEmails, shouldHideDemoContent, isDemoUser } from '@/lib/runtime-flags';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };

/** Event preparation is not public discovery. A legitimate creator can
 * select discoverable pending artist/venue profiles for a private booking
 * draft, but this endpoint exposes no contacts or private profiles. Existing
 * event creation/consent/authorization gates remain authoritative. */
export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Login required.' }, { status: 401, headers });
  try {
    const limiter = await consumeRateLimit(rateLimitKey('event-profile-picker', session.user.id, readClientAddress(request)), { limit: 60, windowMs: 60_000 });
    if (!limiter.allowed) return NextResponse.json({ error: 'Too many requests.' }, { status: 429, headers: { ...headers, ...rateLimitHeaders(limiter) } });
    if (!isAdminSession(session) && !await db.profile.findFirst({
      where: { ownerId: session.user.id, type: { in: ['ARTIST', 'VENUE'] } }, select: { id: true },
    })) return NextResponse.json({ error: 'Artist or venue profile required.' }, { status: 403, headers });
    const { searchParams } = new URL(request.url);
    const type = searchParams.get('type');
    const q = searchParams.get('q')?.trim() ?? '';
    if ((type !== 'ARTIST' && type !== 'VENUE') || q.length > 100) return NextResponse.json({ error: 'Invalid search.' }, { status: 400, headers });
    if (q.length < 2) return NextResponse.json({ results: [] }, { headers });
    const needle = q.replace(/[\\%_]/g, '\\$&');
    const results = await db.profile.findMany({
      where: { type, discoverable: true, ...(shouldHideDemoContent() ? { OR: [{ owner: { email: null } }, { owner: { email: { notIn: demoUserEmails } } }] } : {}), name: { contains: needle, mode: 'insensitive' } },
      select: { id: true, name: true, slug: true, type: true, owner: { select: { email: true, username: true } } }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 6,
    });
    return NextResponse.json({ results: results.filter(row => !shouldHideDemoContent() || !isDemoUser(row.owner)).map(({ id, name, slug, type }) => ({ id, name, slug, type })) }, { headers });
  } catch {
    return NextResponse.json({ error: 'Profile search unavailable.' }, { status: 503, headers });
  }
}
