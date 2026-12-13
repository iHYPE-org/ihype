import { type NextRequest, NextResponse } from 'next/server';
import { getAdminSessionCookieName } from '@/lib/auth-cookie';
import { endSession } from '@/lib/end-session';

export async function POST(request: NextRequest) {
  if (request.headers.get('origin') !== new URL(request.url).origin) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  return endSession(request, getAdminSessionCookieName(), '/admin/login', 303);
}
