import { NextRequest, NextResponse } from 'next/server';
import { requireAdminApi } from '@/lib/admin-api';
import { db } from '@/lib/db';
import { log } from '@/lib/logger';

const ALLOWED_STATUSES = ['open', 'planned', 'shipped', 'declined'] as const;

export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { session, response } = await requireAdminApi(request);
    if (!session) return response;
    const { id } = await params;
    const { status } = await request.json() as { status?: string };
    if (!status || !ALLOWED_STATUSES.includes(status as (typeof ALLOWED_STATUSES)[number])) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 });
    }
    await db.$transaction(async (tx) => {
      const proposal = await tx.featureRequest.findUnique({ where: { id }, select: { status: true, title: true, userId: true } });
      if (!proposal || proposal.status === status || ['pending_review', 'aggregated'].includes(proposal.status)) return;
      const result = await tx.featureRequest.updateMany({ where: { id, status: proposal.status }, data: { status } });
      if (!result.count) return;
      const body = `Community proposal “${proposal.title}” changed to ${status}.`;
      // One notification per affected member. UNION deduplicates authors who
      // also voted; the primary-key IDs keep retries and replays harmless.
      await tx.$executeRaw`
        INSERT INTO "Notification" ("id", "userId", "type", "body", "read", "link", "createdAt")
        SELECT 'community-status:' || ${id} || ':' || ${status} || ':' || u.id,
               u.id, 'COMMUNITY_VOTE', ${body}, false, '/app/me/info/community', NOW()
        FROM "User" u
        JOIN (
          SELECT "userId" FROM "FeatureVote" WHERE "featureRequestId" = ${id}
          UNION SELECT ${proposal.userId}::text
        ) affected ON affected."userId" = u.id
        ON CONFLICT ("id") DO NOTHING
      `;
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    log.error('[api/admin/feedback]', err instanceof Error ? err : { error: String(err) }, 'error');
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
