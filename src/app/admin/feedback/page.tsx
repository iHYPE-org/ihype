import Link from 'next/link';
import { redirect } from 'next/navigation';
import { adminAuth as auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { isAdminSession } from '@/lib/permissions';
import { FeedbackStatusSelect } from '@/components/admin/FeedbackStatusSelect';
import { QuarterlyFeedbackReview } from '@/components/admin/QuarterlyFeedbackReview';
import { getServerT } from '@/lib/i18n/server';

export const dynamic = 'force-dynamic';

const PAGE_SIZE = 50;

function page(value: string | string[] | undefined) {
  const n = Number(typeof value === 'string' ? value : 1);
  return Number.isSafeInteger(n) && n > 0 ? Math.min(n, 10000) : 1;
}

export default async function AdminFeedbackPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const t = await getServerT();
  const session = await auth();
  if (!isAdminSession(session)) redirect('/');
  const query = await searchParams;
  const pendingWhere = { status: 'pending_review' };
  const publicWhere = { status: { notIn: ['pending_review', 'aggregated'] } };
  const [pendingTotal, publicTotal] = await Promise.all([
    db.featureRequest.count({ where: pendingWhere }),
    db.featureRequest.count({ where: publicWhere }),
  ]);
  const pendingPage = Math.min(page(query.pendingPage), Math.max(1, Math.ceil(pendingTotal / PAGE_SIZE)));
  const publicPage = Math.min(page(query.publicPage), Math.max(1, Math.ceil(publicTotal / PAGE_SIZE)));
  const [pending, publicRequests] = await Promise.all([
    db.featureRequest.findMany({ where: pendingWhere, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: (pendingPage - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    db.featureRequest.findMany({ where: publicWhere, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], skip: (publicPage - 1) * PAGE_SIZE, take: PAGE_SIZE }),
  ]);
  const href = (pending: number, historical: number) => '/admin/feedback?pendingPage=' + pending + '&publicPage=' + historical;
  return (
    <div className="container section">
      <h1 className="title">{t('adminFeedbackPage.title', 'Feature Requests')}</h1>
      <p>{t('quarterlyReview.pendingCount', 'Private suggestions awaiting review: {count}').replace('{count}', String(pendingTotal))}</p>
      <QuarterlyFeedbackReview key={pendingPage} suggestions={pending.map(({ id, title, description, createdAt }) => ({ id, title, description, createdAt: createdAt.toISOString() }))} />
      <nav style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
        {pendingPage > 1 && <Link className="button" href={href(pendingPage - 1, publicPage)}>{t('quarterlyReview.previousPage', 'Previous page')}</Link>}
        {pendingPage * PAGE_SIZE < pendingTotal && <Link className="button" href={href(pendingPage + 1, publicPage)}>{t('quarterlyReview.nextPage', 'Next page')}</Link>}
      </nav>
      <p>{t('quarterlyReview.publicCount', 'Reviewed proposals and decisions: {count}').replace('{count}', String(publicTotal))}</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {publicRequests.map(fr => (
          <div className="panel" key={fr.id} style={{ display: 'flex', gap: 16, alignItems: 'flex-start' }}>
            <strong style={{ minWidth: 40 }}>▲ {fr.votes}</strong>
            <div style={{ flex: 1 }}>
              <strong>{fr.title}</strong>
              <p className="meta" style={{ margin: '4px 0 0' }}>{fr.description}</p>
              <p className="meta">{new Date(fr.createdAt).toLocaleString()}</p>
            </div>
            <FeedbackStatusSelect id={fr.id} status={fr.status} />
          </div>
        ))}
      </div>
      <nav style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 16 }}>
        {publicPage > 1 && <Link className="button" href={href(pendingPage, publicPage - 1)}>{t('quarterlyReview.previousPage', 'Previous page')}</Link>}
        {publicPage * PAGE_SIZE < publicTotal && <Link className="button" href={href(pendingPage, publicPage + 1)}>{t('quarterlyReview.nextPage', 'Next page')}</Link>}
      </nav>
    </div>
  );
}
