import { redirect } from 'next/navigation';
import { adminAuth as auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { isAdminSession } from '@/lib/permissions';
import { AdminAdsClient } from '@/components/AdminAdsClient';
import { getServerT } from '@/lib/i18n/server';

const PAGE_SIZE = 20;

// Reviews real, purchased self-serve radio ad campaigns (the Ad/AdSlot
// Coverage Builder pipeline — src/app/api/advertise/campaigns). This used to
// review the separate AdSubmission "Supporter" pipeline (text/image banner
// ads), which was retired — iHYPE only ever runs radio-style audio spots.
export default async function AdminAdsPage({
  searchParams,
}: {
  searchParams?: Promise<{ status?: string; q?: string; page?: string }>;
}) {
  const session = await auth();
  if (!isAdminSession(session)) redirect('/');
  const t = await getServerT();

  const sp = searchParams ? await searchParams : {};
  const status = sp.status ?? '';
  const q = (sp.q ?? '').trim();
  const page = Math.max(1, parseInt(sp.page ?? '1', 10));

  const where: Record<string, unknown> = {};
  if (status) where.status = status;
  if (q) where.OR = [
    { title: { contains: q, mode: 'insensitive' } },
    { clickUrl: { contains: q, mode: 'insensitive' } },
  ];

  const [ads, total, statuses] = await Promise.all([
    db.ad.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: PAGE_SIZE,
      skip: (page - 1) * PAGE_SIZE,
      select: {
        id: true, title: true, scope: true, city: true, audioUrl: true, audioDurationSecs: true, clickUrl: true,
        status: true, impressions: true, budgetCents: true, spentCents: true, pricingModel: true, authorizedAt: true,
        settledAt: true, settledChargedCents: true, refundedCents: true, createdAt: true,
        advertiser: { select: { name: true, email: true } }, slot: { select: { name: true } },
      },
    }),
    db.ad.count({ where }),
    db.ad.groupBy({ by: ['status'], _count: { _all: true } }),
  ]);

  const counts = Object.fromEntries(statuses.map(row => [row.status, row._count._all]));
  return (
    <div className="container section">
      <h1 className="title">{t('adminAdsPage.title', 'Radio Ad Campaigns')} <span className="meta">({total})</span></h1>
      <AdminAdsClient key={JSON.stringify([status, q, page])} ads={ads} status={status} q={q} page={page} total={total} pageSize={PAGE_SIZE} statusCounts={counts} />
    </div>
  );
}
