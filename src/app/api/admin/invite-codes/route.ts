import { NextRequest, NextResponse } from 'next/server';
import { requireAdminApi } from '@/lib/admin-api';
import { db } from '@/lib/db';
export async function GET(request: NextRequest) {
  const { session, response } = await requireAdminApi(request);
  if (!session) return response;

  const codes = await db.inviteCode.findMany({
    orderBy: { createdAt: 'desc' },
    take: 100,
  });

  return NextResponse.json({ codes });
}

export async function POST(request: NextRequest) {
  const { session, response } = await requireAdminApi(request);
  if (!session) return response;
  return NextResponse.json({ error: 'Registration is public; admission codes are retired.' }, { status: 410 });
}
