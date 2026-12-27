import Link from 'next/link';
import { db } from '@/lib/db';
import { getObservedEngagement } from '@/lib/admin-observed-engagement';
import { parseOperatingCost } from '@/lib/admin-operating-cost';
import { readRuntimeEnv } from '@/lib/runtime-env';
import { demoUserEmails } from '@/lib/runtime-flags';
import { readLiveness } from '@/lib/admin-routine-data';
import { readValue } from '@/lib/read-list';
import { type getHealthSnapshot } from '@/lib/health';
import { forecastTrackBytes60d, prioritizeReviewQueues, queueAgeHours, queueStatus, type ReviewQueue } from '@/lib/admin-oversight';

function count(value: number | null) {
  return value === null ? 'Unverified' : value.toLocaleString('en-US');
}
function gb(value: number | null) {
  return value === null ? 'Unverified' : `${(value / 1e9).toFixed(2)} GB`;
}
function usd(value: number | null) {
  return value === null ? 'Unverified' : `$${(value / 100).toFixed(2)}`;
}

export async function AdminOversight({ health }: { health: Awaited<ReturnType<typeof getHealthSnapshot>> }) {
  const now = new Date();
  const since30 = new Date(now.getTime() - 30 * 86400000);
  const since7 = new Date(now.getTime() - 7 * 86400000);
  const [demos, nightly, restore, verifications, reports, ads, support, privacy] = await Promise.all([
    readValue(db.user.findMany({ where: { email: { in: demoUserEmails } }, select: { id: true } })),
    readLiveness('nightly-walk'),
    readLiveness('restore-drill'),
    readValue(db.profile.aggregate({
      where: { verificationStatus: 'PENDING', verificationRequested: true },
      _count: { _all: true }, _min: { verificationSubmittedAt: true },
    })),
    readValue(db.contentReport.aggregate({ where: { status: 'OPEN' }, _count: { _all: true }, _min: { createdAt: true } })),
    readValue(db.ad.aggregate({ where: { status: 'PENDING' }, _count: { _all: true }, _min: { createdAt: true } })),
    readValue(db.supportRequest.aggregate({
      where: { status: 'OPEN', NOT: { type: { startsWith: 'PRIVACY_' } } },
      _count: { _all: true }, _min: { createdAt: true },
    })),
    readValue(db.supportRequest.aggregate({
      where: { status: 'OPEN', type: { startsWith: 'PRIVACY_' } },
      _count: { _all: true }, _min: { createdAt: true },
    })),
  ]);

  const exclude = demos?.map(demo => demo.id);
  const content = exclude === undefined ? null : await Promise.all([
    readValue(db.user.count({ where: { id: { notIn: exclude } } })),
    readValue(db.user.count({ where: { id: { notIn: exclude }, createdAt: { gte: since7 } } })),
    readValue(getObservedEngagement(since7, now, exclude)),
    readValue(db.profile.count({ where: { type: 'ARTIST', verificationStatus: 'VERIFIED', ownerId: { notIn: exclude } } })),
    readValue(db.profile.count({ where: { type: 'VENUE', verificationStatus: 'VERIFIED', ownerId: { notIn: exclude } } })),
    readValue(db.advertiserAccount.count({ where: { userId: { notIn: exclude } } })),
    readValue(db.artistMediaAsset.count({ where: { isPublished: true, OR: [{ publishAt: null }, { publishAt: { lte: now } }], profile: { ownerId: { notIn: exclude } } } })),
    readValue(db.profileVideo.count({ where: { isPublished: true, status: 'READY', profile: { ownerId: { notIn: exclude } } } })),
    readValue(db.artistMediaAsset.aggregate({ where: { profile: { ownerId: { notIn: exclude } } }, _sum: { fileSizeBytes: true } })),
    readValue(db.artistMediaAsset.aggregate({ where: { createdAt: { gte: since30 }, profile: { ownerId: { notIn: exclude } } }, _sum: { fileSizeBytes: true } })),
    readValue(db.ad.aggregate({
      where: { advertiserId: { notIn: exclude }, settledAt: { gte: since30 }, settledChargedCents: { not: null } },
      _sum: { settledChargedCents: true }, _count: { _all: true },
    })),
    readValue(db.ad.count({ where: { advertiserId: { notIn: exclude }, status: 'APPROVED', startsAt: { lte: now }, endsAt: { gt: now } } })),
    readValue(db.ad.count({ where: { advertiserId: { notIn: exclude }, settledAt: { gte: since30 }, settledChargedCents: null } })),
  ]);
  const [totalUsers, signups7d, engagement, artists, venues, advertisers, tracks, videos, bytes, bytes30, revenue, activeAds, unknownRevenue] = content ?? [null, null, null, null, null, null, null, null, null, null, null, null, null] as const;
  const verifiedCost = parseOperatingCost(readRuntimeEnv('IHYPE_VERIFIED_OPERATING_COST'), now);
  const payloadBytes = bytes === null ? null : bytes._sum.fileSizeBytes ?? 0;
  const recentBytes = bytes30 === null ? null : bytes30._sum.fileSizeBytes ?? 0;

  const queues: ReviewQueue[] = [
    { label: 'Privacy requests', owner: 'Privacy / support', href: '/admin/tickets/support?status=OPEN&queue=privacy', priority: 0, count: privacy?._count._all ?? null, oldest: privacy?._min.createdAt ?? null, targetHours: 168 },
    { label: 'Content reports', owner: 'Trust & safety', href: '/admin/moderation', priority: 1, count: reports?._count._all ?? null, oldest: reports?._min.createdAt ?? null, targetHours: 72 },
    { label: 'Identity verifications', owner: 'Creator support', href: '/admin/review?tab=verifications', priority: 2, count: verifications?._count._all ?? null, oldest: verifications?._min.verificationSubmittedAt ?? null, targetHours: 48 },
    { label: 'Advertising review', owner: 'Advertising', href: '/admin/ads?status=PENDING', priority: 3, count: ads?._count._all ?? null, oldest: ads?._min.createdAt ?? null, targetHours: 48 },
    { label: 'Other support requests', owner: 'Support', href: '/admin/tickets/support?status=OPEN&queue=other', priority: 4, count: support?._count._all ?? null, oldest: support?._min.createdAt ?? null, targetHours: 168 },
  ];
  const liveness = (value: Awaited<ReturnType<typeof readLiveness>>) =>
    value.kind === 'ran' ? new Date(value.at).toISOString() : value.kind === 'stale' ? 'Missing recent evidence' : 'Unverified';
  const ops = health.status === 'ok' ? health.operationalReadiness : null;

  return (
    <section className="panel admin-console-panel admin-oversight" data-testid="admin-oversight" aria-labelledby="ops-heading">
      <h2 id="ops-heading">Operations command center</h2>
      <p className="meta">Read-only snapshot at <time dateTime={now.toISOString()}>{now.toISOString()}</time>. Owners are responsibility areas, not individual assignments.</p>
      <div className="admin-list">
        <div className="admin-list-row"><Link href="/admin?tab=system">Production readiness</Link><strong>{ops ? ops.ready ? 'Ready' : 'Needs attention' : 'Unverified'}</strong><small>Operations · checked {health.checkedAt}</small></div>
        {ops?.blockers.map((blocker) => <p key={blocker} className="meta">{blocker}</p>)}
        <div className="admin-list-row"><Link href="https://github.com/iHYPE-org/ihype/actions/workflows/nightly.yml">Nightly acceptance</Link><strong>{liveness(nightly)}</strong><small>Automation · last recorded run; inspect workflow for result</small></div>
        <div className="admin-list-row"><Link href="https://github.com/iHYPE-org/ihype/actions/workflows/restore-drill.yml">Restore drill</Link><strong>{liveness(restore)}</strong><small>Operations · last automated evidence</small></div>
      </div>
      <h3>Review queue</h3>
      <p className="meta">Unverified and late queues first, then by review priority and age. Targets are internal review targets, not legal deadlines.</p>
      <ul className="admin-list" aria-label="Prioritized review queues">
      {prioritizeReviewQueues(queues, now).map((q) => {
        const age = queueAgeHours(q, now);
        const status = queueStatus(q, now);
        return (
          <li className="admin-list-row" key={q.label}>
            <Link href={q.href}>{q.label}</Link>
            <strong>{count(q.count)} · {status}</strong>
            <small>{q.owner} · {age === null ? 'No measured oldest age' : `Oldest ${Math.floor(age)}h`} · review target {q.targetHours}h</small>
          </li>
        );
      })}
      </ul>
      <h3>Growth and capacity</h3>
      <div className="admin-list">
        {[
          ['Registered member records', count(totalUsers)],
          ['Signups in 7 days', count(signups7d)],
          ['Observed active members (7 days)', count(engagement?.active ?? null)],
          ['HYPE records / RSVPs (7 days)', `${count(engagement?.hypes ?? null)} / ${count(engagement?.rsvps ?? null)}`],
          ['Qualified member-track / member-show records (7 days)', `${count(engagement?.tracks ?? null)} / ${count(engagement?.shows ?? null)}`],
          ['Playback success', 'Unknown — no attempt/start/failure totals'],
          ['Verified artist profiles', count(artists)], ['Verified venue profiles', count(venues)],
          ['Advertiser accounts', count(advertisers)], ['Published tracks', count(tracks)],
          ['Published ready videos', count(videos)], ['Recorded active ad terms', count(activeAds)],
          ['Settled ad charges (30 days; excl. unknown records)', usd(revenue === null ? null : revenue._sum.settledChargedCents ?? 0)],
          ['Ad settlements with unknown charge (30 days)', count(unknownRevenue)],
          ['Stored track payload (recorded bytes)', gb(payloadBytes)],
          ['New track payload (30 days)', gb(recentBytes)],
          ['Projected additional track payload (60 days)', gb(forecastTrackBytes60d(recentBytes))],
        ].map(([label, value]) => <div className="admin-list-row" key={label}><span>{label}</span><strong>{value}</strong></div>)}
      </div>
      <p className="meta">Counts exclude configured demo accounts. Active members are distinct members with a HYPE, RSVP or latest qualifying track/show record in the window. Returning listeners count using latest completion. Surviving records may undercount activity; they are not play counts, all visitors, or exact historical MAU. The track forecast projects the last 30 days of surviving uploads at a constant pace; it is not a vendor quota or bill. Ads use recorded settlements, not quoted budgets, ticket proceeds or a bank balance.</p>
      <h3>Operating costs</h3>
      <div className="admin-list">
        <div className="admin-list-row"><span>Verified prior-month actual operating cost</span><strong>{usd(verifiedCost?.amountCents ?? null)}</strong></div>
        <div className="admin-list-row"><span>Verified same-month active member aggregate</span><strong>{count(verifiedCost?.activeMembers ?? null)}</strong></div>
        <div className="admin-list-row"><span>Operating cost per verified active member</span><strong>{usd(verifiedCost?.costPerActiveCents ?? null)}</strong></div>
      </div>
      <p className="meta">{verifiedCost ? `Staff-verified actual USD costs and contemporaneous activity: ${verifiedCost.month}, verified ${verifiedCost.verifiedAt}. This is not the cost of all individual users or unauthenticated visitors.` : 'Unknown until verified closed-month actual costs and corresponding contemporaneous active aggregate are configured. No estimates.'}</p>
      <p role="status" className="meta"><strong>{verifiedCost ? 'Vendor-by-vendor spending, quota headroom and 60-day funding risk: unverified.' : 'Vendor spending, quota headroom and 60-day funding risk: unverified.'}</strong> Billing by vendor, streaming minutes, egress, database usage and provider limits are not measured by these app records. Check the authorized nightly cost report before making a grant or upgrade decision.</p>
      <nav aria-label="Operations detail links" className="admin-export-row">
        <Link className="button small secondary" href="/admin/growth">Growth detail</Link>
        <Link className="button small secondary" href="/admin/finance">Finance detail</Link>
        <Link className="button small secondary" href="/admin/ads">Advertising detail</Link>
      </nav>
    </section>
  );
}
