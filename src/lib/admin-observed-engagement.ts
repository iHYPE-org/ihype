import { Prisma } from '@prisma/client/edge';
import { db } from '@/lib/db';

export type ObservedEngagement = {
  active: number;
  hypes: number;
  rsvps: number;
  tracks: number;
  shows: number;
};

/** A DB-side, date-bounded aggregate only. No member identities leave SQL.
 * Latest completion replaces prior completion for the same member/track or
 * show; only surviving records are observable, not all attempts or plays. */
export async function getObservedEngagement(since: Date, until: Date, excludeIds: string[]): Promise<ObservedEngagement> {
  const excludes = excludeIds.length ? Prisma.sql`AND "userId" NOT IN (${Prisma.join(excludeIds)})` : Prisma.empty;
  const rows = await db.$queryRaw<Array<Record<keyof ObservedEngagement, bigint>>>(Prisma.sql`
    WITH evidence AS (
      SELECT "userId", 'hype' AS kind FROM "HypeEvent"
        WHERE "createdAt" >= ${since} AND "createdAt" < ${until} ${excludes}
      UNION ALL
      SELECT "userId", 'rsvp' AS kind FROM "ShowRsvp"
        WHERE "createdAt" >= ${since} AND "createdAt" < ${until} ${excludes}
      UNION ALL
      SELECT "userId", 'track' AS kind FROM "MediaListen"
        WHERE "completedAt" >= ${since} AND "completedAt" < ${until} ${excludes}
      UNION ALL
      SELECT "userId", 'show' AS kind FROM "ShowListen"
        WHERE "completedAt" >= ${since} AND "completedAt" < ${until} ${excludes}
    )
    SELECT COUNT(DISTINCT "userId")::bigint AS active,
      COUNT(*) FILTER (WHERE kind = 'hype')::bigint AS hypes,
      COUNT(*) FILTER (WHERE kind = 'rsvp')::bigint AS rsvps,
      COUNT(*) FILTER (WHERE kind = 'track')::bigint AS tracks,
      COUNT(*) FILTER (WHERE kind = 'show')::bigint AS shows
    FROM evidence
  `);
  const row = rows[0];
  if (!row) throw new Error('Engagement aggregate missing');
  return { active: Number(row.active), hypes: Number(row.hypes), rsvps: Number(row.rsvps), tracks: Number(row.tracks), shows: Number(row.shows) };
}
