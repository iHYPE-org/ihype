import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { requireAdminApi } from '@/lib/admin-api';
import { db } from '@/lib/db';
import { communityQuarter } from '@/lib/community-quarter';

const schema = z.object({
  sourceIds: z.array(z.string().cuid()).min(1).max(100),
  title: z.string().trim().min(4).max(140),
  description: z.string().trim().min(12).max(2000),
});

export async function POST(request: NextRequest) {
  const { session, response } = await requireAdminApi(request);
  if (!session) return response;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid ballot summary.' }, { status: 400 });
  const { sourceIds, title, description } = parsed.data;
  const ids = [...new Set(sourceIds)];
  const now = new Date();
  const quarter = communityQuarter(now);
  // Only completed quarters enter the current ballot; concurrent curation
  // must never consume a source twice. Roll back if the batch is stale.
  try {
    const proposal = await db.$transaction(async tx => {
      const sources = await tx.featureRequest.findMany({
        where: { id: { in: ids }, status: 'pending_review', createdAt: { lt: quarter.start } },
        select: { id: true, userId: true },
      });
      if (sources.length !== ids.length) throw new Error('stale-suggestions');
      const updated = await tx.featureRequest.updateMany({
        where: { id: { in: ids }, status: 'pending_review', createdAt: { lt: quarter.start } },
        data: { status: 'aggregated' },
      });
      if (updated.count !== ids.length) throw new Error('stale-suggestions');
      const ballot = await tx.featureRequest.create({
        data: { title, description, status: 'open', votingOpensAt: now, votingClosesAt: quarter.end, quorumRequired: 1 },
        select: { id: true },
      });
      await tx.auditLog.create({ data: { actorUserId: session.user.id, action: 'community_suggestions_aggregated', entityType: 'FeatureRequest', entityId: ballot.id, metadata: { quarter: quarter.label, sourceIds: ids } } });
      const authors = [...new Set(sources.map(source => source.userId).filter((id): id is string => Boolean(id)))];
      if (authors.length) {
        // Check accounts still exist; a former member's suggestion can remain
        // in the aggregation without recreating their deleted account.
        const recipients = await tx.user.findMany({ where: { id: { in: authors } }, select: { id: true } });
        await tx.notification.createMany({
          data: recipients.map(({ id }) => ({
            id: 'community-ballot:' + ballot.id + ':' + id,
            userId: id, type: 'COMMUNITY_VOTE',
            body: 'A quarterly community ballot includes a summary of your suggestion.',
            link: '/app/me/info/community',
          })),
          skipDuplicates: true,
        });
      }
      return ballot;
    });
    return NextResponse.json({ ok: true, id: proposal.id }, { status: 201 });
  } catch (error) {
    if (error instanceof Error && error.message === 'stale-suggestions') {
      return NextResponse.json({ error: 'Review the pending suggestions again.' }, { status: 409 });
    }
    throw error;
  }
}
