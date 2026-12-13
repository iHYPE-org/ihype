import { redirect } from 'next/navigation';
import { adminAuth as auth } from '@/lib/auth';
import { isAdminSession } from '@/lib/permissions';
import { WORKBENCH_PATH } from '@/lib/auth-redirects';
import { db } from '@/lib/db';
import Link from 'next/link';
import { getServerT } from '@/lib/i18n/server';
import { readList, readValue } from '@/lib/read-list';
import { readPlatformPayoutBankStatus } from '@/lib/platform-payout-bank';

export const metadata = {
  title: 'Finance | Admin | iHYPE',
  robots: { index: false, follow: false },
};

const PAGE_SIZE = 50;

export default async function AdminFinancePage({
  searchParams,
}: {
  searchParams?: Promise<{ tab?: string; from?: string; to?: string; payoutStatus?: string; ticketStatus?: string; page?: string }>;
}) {
  const t = await getServerT();
  const session = await auth();
  if (!session?.user?.id) redirect('/admin/login');
  if (!isAdminSession(session)) redirect(WORKBENCH_PATH);

  const sp = searchParams ? await searchParams : {};
  const activeTab = sp.tab ?? 'revenue';
  const page = Math.max(1, parseInt(sp.page ?? '1', 10));

  // Custom date range — default to last 12 months
  const defaultFrom = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
  const fromDate = sp.from ? new Date(sp.from) : defaultFrom;
  const toDate = sp.to ? new Date(sp.to) : new Date();

  const payoutStatus = sp.payoutStatus ?? '';
  const ticketStatus = sp.ticketStatus ?? '';

  const payoutWhere: Record<string, unknown> = {};
  if (payoutStatus) payoutWhere.status = payoutStatus;

  const ticketWhere: Record<string, unknown> = {};
  if (ticketStatus) ticketWhere.status = ticketStatus;

  const [monthlyOrders, payoutEntries, payoutTotal, payoutTotals, revenueAgg, ticketOrders, ticketOrderTotal, payoutBank] = await Promise.all([
    readList(db.ticketOrder.findMany({
      where: { status: 'CAPTURED', chargedAt: { gte: fromDate, lte: toDate } },
      select: { chargedAt: true, totalChargeCents: true },
    })),
    readList(db.accountsPayableEntry.findMany({
      where: payoutWhere,
      orderBy: { createdAt: 'desc' },
      take: PAGE_SIZE,
      skip: (page - 1) * PAGE_SIZE,
      include: { profile: { select: { name: true, slug: true } } },
    })),
    readValue(db.accountsPayableEntry.count({ where: payoutWhere })),
    /* THE TILES COUNT THE WHOLE FILTERED SET; THE LIST BELOW SHOWS ONE PAGE.
       `payoutEntries` is `take: PAGE_SIZE` — the tiles used to reduce over it,
       so past 50 payables they understated the total and on page 2 they
       reported page 2 alone. A figure derived from a capped page is a claim
       about the whole set (DESIGN_SYNC row 459). `/admin`'s own Revenue block
       has always grouped; this is that read, narrowed to the same filter the
       list is showing so the tiles and the rows answer one question. */
    readList(db.accountsPayableEntry.groupBy({
      by: ['status'],
      where: payoutWhere,
      _sum: { amountCents: true },
    })),
    readValue(db.ticketOrder.aggregate({
      where: { status: 'CAPTURED', chargedAt: { gte: fromDate, lte: toDate } },
      _sum: { totalChargeCents: true },
    })),
    readList(db.ticketOrder.findMany({
      where: ticketWhere,
      orderBy: { createdAt: 'desc' },
      take: PAGE_SIZE,
      skip: (page - 1) * PAGE_SIZE,
      select: {
        id: true, confirmationCode: true, buyerName: true, buyerEmail: true, quantity: true,
        status: true, totalChargeCents: true, createdAt: true, chargedAt: true,
        show: { select: { title: true, slug: true } },
      },
    })),
    readValue(db.ticketOrder.count({ where: ticketWhere })),
    readPlatformPayoutBankStatus(),
  ]);

  const monthlyMap: Record<string, number> = {};
  for (const order of monthlyOrders ?? []) {
    if (!order.chargedAt) continue;
    const key = `${order.chargedAt.getFullYear()}-${String(order.chargedAt.getMonth() + 1).padStart(2, '0')}`;
    monthlyMap[key] = (monthlyMap[key] ?? 0) + order.totalChargeCents;
  }
  const monthlyRows = Object.entries(monthlyMap).sort((a, b) => b[0].localeCompare(a[0]));

  /* `null` is a FAILED read (`readValue()`/`readList()`), kept as null through
     every derived figure: a dash, never "$0.00" or "(0)" over a query that did
     not land — DESIGN_SYNC row 449, the rule the growth and users pages
     already follow. */
  const unreadable = t('adminFinancePage.unreadable', 'Could not be read just now — the database query failed, so this is not an empty list or a zero. Reload to try again.');
  const money = (cents: number | null) => (cents === null ? '—' : `$${(cents / 100).toFixed(2)}`);
  const revenueCents = revenueAgg === null ? null : (revenueAgg._sum.totalChargeCents ?? 0);
  /* THERE IS NO iHYPE PLATFORM FEE. A "Platform fee est. (10%)" tile used to
     sit here on `Math.round(revenueCents * 0.1)` — a figure the charter sets
     at 0% and `TransparencyPanel` publishes as 0% to the public, so the
     console was telling its own operators a number the product's own report
     contradicts. The 10% that exists is the PROMOTER POOL, which is somebody
     else's money; and the arithmetic was wrong even for a fee that existed,
     since `totalChargeCents` carries taxes and the reserve above face value.
     Do not reintroduce it — `audit:retired-claims` refuses the phrase. */
  const payoutPaid = payoutTotals === null ? null : (payoutTotals.find(p => p.status === 'RELEASED')?._sum.amountCents ?? 0);
  const payoutPending = payoutTotals === null ? null : (payoutTotals.find(p => p.status === 'PENDING')?._sum.amountCents ?? 0);

  const payoutPages = payoutTotal === null ? 0 : Math.ceil(payoutTotal / PAGE_SIZE);
  const ticketPages = ticketOrderTotal === null ? 0 : Math.ceil(ticketOrderTotal / PAGE_SIZE);

  const tabHref = (t: string) => `/admin/finance?tab=${t}`;
  const pageHref = (p: number) => {
    const params = new URLSearchParams({ tab: activeTab, ...(sp.from ? { from: sp.from } : {}), ...(sp.to ? { to: sp.to } : {}), ...(payoutStatus ? { payoutStatus } : {}), ...(ticketStatus ? { ticketStatus } : {}), page: String(p) });
    return `/admin/finance?${params}`;
  };

  const TABS = [
    { key: 'revenue', label: t('adminFinancePage.tabRevenue', 'Revenue') },
    { key: 'payouts', label: t('adminFinancePage.tabPayouts', 'Payouts') },
    { key: 'tickets', label: t('adminFinancePage.tabTickets', 'Tickets') },
  ];

  return (
    <div className="container section admin-console">
      <section className="panel admin-console-panel">
        <h1 style={{ fontSize: '1.25rem', marginBottom: 16 }}>{t('adminFinancePage.title', 'Finance')}</h1>
        <div className="admin-export-row" style={{ marginBottom: 20 }}>
          {TABS.map(t => (
            <Link key={t.key} href={tabHref(t.key)} className={`button small ${activeTab === t.key ? '' : 'secondary'}`}>{t.label}</Link>
          ))}
        </div>

        {/* Date range filter — shown on revenue tab */}
        {activeTab === 'revenue' && (
          <>
            <form method="get" style={{ display: 'flex', gap: 8, marginBottom: 20, flexWrap: 'wrap', alignItems: 'flex-end' }}>
              <input type="hidden" name="tab" value="revenue" />
              <label style={{ display: 'grid', gap: 4 }}>
                <span className="meta">{t('adminFinancePage.fromLabel', 'From')}</span>
                <input className="input" type="date" name="from" defaultValue={sp.from ?? defaultFrom.toISOString().slice(0, 10)} />
              </label>
              <label style={{ display: 'grid', gap: 4 }}>
                <span className="meta">{t('adminFinancePage.toLabel', 'To')}</span>
                <input className="input" type="date" name="to" defaultValue={sp.to ?? new Date().toISOString().slice(0, 10)} />
              </label>
              <button className="button small" type="submit" style={{ alignSelf: 'flex-end' }}>{t('adminFinancePage.apply', 'Apply')}</button>
            </form>
            <div className="admin-metric-grid" style={{ marginBottom: 20 }}>
              {[
                [t('adminFinancePage.metricTotalRevenue', 'Total revenue (CAPTURED)'), money(revenueCents)],
                [t('adminFinancePage.metricPayoutsPaid', 'Payouts paid'), money(payoutPaid)],
                [t('adminFinancePage.metricPayoutsPending', 'Payouts pending'), money(payoutPending)],
              ].map(([label, value]) => (
                <article className="card admin-metric-card" key={label}><span>{label}</span><strong>{value}</strong></article>
              ))}
            </div>
            <article className="card" style={{ marginBottom: 20 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline', flexWrap: 'wrap' }}>
                <h3 style={{ fontSize: '0.9375rem', margin: 0 }}>{t('adminFinancePage.crowdedBankHeading', 'Crowded payout connection')}</h3>
                <span className="meta">
                  {payoutBank.state === 'connected'
                    ? (payoutBank.payoutsEnabled
                      ? t('adminFinancePage.payoutsEnabled', 'Connected · payouts enabled')
                      : t('adminFinancePage.payoutsPaused', 'Connected · payouts paused'))
                    : payoutBank.state === 'not_connected'
                      ? t('adminFinancePage.bankNotConnected', 'No payout bank found')
                      : t('adminFinancePage.bankUnavailable', 'Status unavailable')}
                </span>
              </div>
              {payoutBank.state === 'connected' ? (
                <>
                  <strong style={{ display: 'block', marginTop: 12 }}>
                    {payoutBank.bankName ?? t('adminFinancePage.bankAccount', 'Bank account')} ···· {payoutBank.last4}
                  </strong>
                  <span className="meta" style={{ display: 'block', marginTop: 4 }}>
                    {payoutBank.defaultForCurrency
                      ? t('adminFinancePage.defaultPayoutAccount', 'Default {currency} payout account').replace('{currency}', payoutBank.currency)
                      : t('adminFinancePage.payoutAccount', '{currency} payout account').replace('{currency}', payoutBank.currency)}
                    {payoutBank.payoutInterval ? ` · ${payoutBank.payoutInterval}` : ''}
                    {payoutBank.payoutDelayDays !== null ? ` · ${payoutBank.payoutDelayDays} ${t('adminFinancePage.dayDelay', 'day delay')}` : ''}
                  </span>
                </>
              ) : (
                <strong style={{ display: 'block', marginTop: 12 }}>
                  {payoutBank.state === 'not_connected'
                    ? t('adminFinancePage.connectBankInStripe', 'Connect a bank account in Stripe before accepting paid transactions.')
                    : t('adminFinancePage.retryBankStatus', 'Stripe is not configured or could not be reached. No routing changes were made.')}
                </strong>
              )}
              <p className="meta" style={{ margin: '12px 0 0' }}>
                {t('adminFinancePage.bankVisibilityNote', 'Read-only payout routing from Stripe. Crowded balances and transactions will appear after Crowded API access is approved.')}
              </p>
            </article>
            <h3 style={{ fontSize: '0.9375rem', marginBottom: 8 }}>{t('adminFinancePage.monthlyRevenueHeading', 'Monthly revenue')} ({monthlyRows.length} {t('adminFinancePage.monthsInRange', 'months in range')})</h3>
            {monthlyOrders === null ? (
              <div className="empty" role="status">{unreadable}</div>
            ) : monthlyRows.length === 0 ? (
              <div className="empty">{t('adminFinancePage.noCapturedOrders', 'No captured orders in this range.')}</div>
            ) : (
              <div className="admin-list">
                {monthlyRows.map(([month, cents]) => (
                  <div className="admin-list-row" key={month}>
                    <span>{month}</span>
                    <strong>${(cents / 100).toFixed(2)}</strong>
                  </div>
                ))}
              </div>
            )}
          </>
        )}

        {activeTab === 'payouts' && (
          <>
            <form method="get" style={{ display: 'flex', gap: 8, marginBottom: 16, alignItems: 'flex-end' }}>
              <input type="hidden" name="tab" value="payouts" />
              <select name="payoutStatus" defaultValue={payoutStatus} className="input" style={{ width: 140 }}>
                <option value="">{t('adminFinancePage.allStatuses', 'All statuses')}</option>
                <option value="PENDING">{t('adminFinancePage.statusPending', 'Pending')}</option>
                <option value="RELEASED">{t('adminFinancePage.statusReleased', 'Released')}</option>
              </select>
              <input type="hidden" name="page" value="1" />
              <button className="button small" type="submit">{t('adminFinancePage.filter', 'Filter')}</button>
            </form>
            <h3 style={{ fontSize: '0.9375rem', marginBottom: 8 }}>{t('adminFinancePage.accountsPayableHeading', 'Accounts Payable')} ({payoutTotal ?? '—'})</h3>
            {payoutEntries === null ? <div className="empty" role="status">{unreadable}</div> : payoutEntries.length === 0 ? <div className="empty">{t('adminFinancePage.noPayoutEntries', 'No payout entries.')}</div> : (
              <div className="admin-list">
                {payoutEntries.map(e => (
                  <div className="admin-list-row" key={e.id}>
                    <span>{e.profile?.name ?? e.profileId ?? t('adminFinancePage.unknown', 'unknown')}</span>
                    <strong>{e.status}</strong>
                    <small>${(e.amountCents / 100).toFixed(2)}</small>
                    <small>{e.createdAt.toISOString().slice(0, 10)}</small>
                  </div>
                ))}
              </div>
            )}
            {payoutPages > 1 && (
              <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center' }}>
                {page > 1 && <Link className="button small secondary" href={pageHref(page - 1)}>{t('adminFinancePage.prev', '← Prev')}</Link>}
                <span className="meta">{t('adminFinancePage.pageOf', 'Page')} {page} {t('adminFinancePage.of', 'of')} {payoutPages}</span>
                {page < payoutPages && <Link className="button small secondary" href={pageHref(page + 1)}>{t('adminFinancePage.next', 'Next →')}</Link>}
              </div>
            )}
          </>
        )}

        {activeTab === 'tickets' && (
          <>
            <form method="get" style={{ display: 'flex', gap: 8, marginBottom: 16, alignItems: 'flex-end' }}>
              <input type="hidden" name="tab" value="tickets" />
              <select name="ticketStatus" defaultValue={ticketStatus} className="input" style={{ width: 160 }}>
                <option value="">{t('adminFinancePage.allStatuses', 'All statuses')}</option>
                <option value="RESERVED">{t('adminFinancePage.ticketStatusReserved', 'Reserved (unpaid)')}</option>
                <option value="CAPTURED">{t('adminFinancePage.ticketStatusCaptured', 'Captured')}</option>
                <option value="VOID">{t('adminFinancePage.ticketStatusVoid', 'Void')}</option>
              </select>
              <input type="hidden" name="page" value="1" />
              <button className="button small" type="submit">{t('adminFinancePage.filter', 'Filter')}</button>
            </form>
            <h3 style={{ fontSize: '0.9375rem', marginBottom: 8 }}>{t('adminFinancePage.ticketOrdersHeading', 'Ticket Orders')} ({ticketOrderTotal ?? '—'})</h3>
            {ticketOrders === null ? <div className="empty" role="status">{unreadable}</div> : ticketOrders.length === 0 ? <div className="empty">{t('adminFinancePage.noTicketOrders', 'No ticket orders match this filter.')}</div> : (
              <div className="admin-list">
                {ticketOrders.map(o => (
                  <div className="admin-list-row" key={o.id}>
                    <span>{o.show.title}</span>
                    <small>{o.buyerName} · {o.buyerEmail}</small>
                    <strong>{o.status}</strong>
                    <small>{o.quantity} {o.quantity === 1 ? t('adminFinancePage.ticketSingular', 'ticket') : t('adminFinancePage.ticketPlural', 'tickets')} · ${(o.totalChargeCents / 100).toFixed(2)}</small>
                    <small>{o.createdAt.toISOString().slice(0, 10)}</small>
                    <Link className="button small secondary" href={`/shows/${o.show.slug}`}>{t('adminFinancePage.viewShow', 'View show')}</Link>
                  </div>
                ))}
              </div>
            )}
            {ticketPages > 1 && (
              <div style={{ display: 'flex', gap: 8, marginTop: 12, alignItems: 'center' }}>
                {page > 1 && <Link className="button small secondary" href={pageHref(page - 1)}>{t('adminFinancePage.prev', '← Prev')}</Link>}
                <span className="meta">{t('adminFinancePage.pageOf', 'Page')} {page} {t('adminFinancePage.of', 'of')} {ticketPages}</span>
                {page < ticketPages && <Link className="button small secondary" href={pageHref(page + 1)}>{t('adminFinancePage.next', 'Next →')}</Link>}
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
