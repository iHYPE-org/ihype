import { WebsiteEngagementStats } from '@/components/WebsiteEngagementStats';
import { getSiteEngagement } from '@/lib/site-engagement';
import { formatDoorTime, formatNumber } from '@/lib/format-locale';
import type { Metadata } from 'next';
import { FanMailButton } from '@/components/FanMailButton';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { canManageOwnedResource } from '@/lib/permissions';
import { getVenueDashboardData } from '@/lib/venue-dashboard';
import { formatCurrencyFromCents } from '@/lib/ticketing';
import { getServerI18n } from '@/lib/i18n/server';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const profile = await db.profile.findUnique({ where: { slug }, select: { name: true } });
  return {
    title: profile ? `${profile.name} · Dashboard` : 'Venue Dashboard',
    robots: { index: false, follow: false },
  };
}

export default async function VenueDashboardPage({ params }: { params: Promise<{ slug: string }> }) {
  const { locale, t } = await getServerI18n();
  const { slug } = await params;
  const session = await auth();
  if (!session?.user?.id) {
    redirect(`/login?callbackUrl=/app/me/venues/${slug}/dashboard`);
  }

  const profile = await db.profile.findUnique({
    where: { slug },
    select: { id: true, slug: true, name: true, type: true, ownerId: true, owner: { select: { email: true, emailVerified: true } } },
  });
  if (!profile || profile.type !== 'VENUE') return notFound();

  const isOwner = canManageOwnedResource(session, profile.ownerId);
  if (!isOwner) return notFound();

  const [data, engagement] = await Promise.all([
    getVenueDashboardData(profile.id, locale),
    getSiteEngagement(profile.id, 'VENUE').catch(() => null),
  ]);

  return (
    <div className="vdash">
      <header className="vdash-head">
        <div>
          <div className="vdash-eyebrow">{t('venuesSlugDashboardPage.welcomeBack', 'Welcome back')}</div>
          <h1>{profile.name}</h1>
        </div>
        <div className="vdash-head-actions">
          <Link className="vdash-btn vdash-btn-outline" href={`/app/me/venues/${profile.slug}/booking-inbox`}>{t('venuesSlugDashboardPage.bookingInbox', 'Booking Inbox')}</Link>
          <Link className="vdash-btn vdash-btn-solid" href={`/app/me/events/new?venue=${encodeURIComponent(profile.id)}`}>{t('venuesSlugDashboardPage.createEvent', '+ Create Event')}</Link>
        </div>
      </header>

      <div className="vdash-stats">
        <div className="vdash-card">
          <div className="vdash-card-label">{t('venuesSlugDashboardPage.thisMonth', 'This Month')}</div>
          <div className="vdash-card-val">{formatCurrencyFromCents(data.thisMonthEarningsCents, locale)}</div>
          <div className="vdash-card-sub">{t('venuesSlugDashboardPage.thisMonthEarnedSub', 'Earned from this month’s sales · $0 iHYPE fee')}</div>
        </div>
        <div className="vdash-card">
          <div className="vdash-card-label">{t('venuesSlugDashboardPage.showsBooked', 'Shows Booked')}</div>
          <div className="vdash-card-val">{data.showsBookedCount}</div>
          <div className="vdash-card-sub vdash-card-sub-accent">{data.upcomingShowsCount} {t('venuesSlugDashboardPage.upcomingSuffix', 'upcoming')}</div>
        </div>
        <div className="vdash-card">
          <div className="vdash-card-label">{t('venuesSlugDashboardPage.pendingRequests', 'Pending Requests')}</div>
          <div className="vdash-card-val">{data.pendingBookingRequestCount}</div>
          <div className="vdash-card-sub vdash-card-sub-accent">
            {data.pendingBookingRequestCount > 0 ? t('venuesSlugDashboardPage.needsReview', 'Needs review') : t('venuesSlugDashboardPage.allCaughtUp', 'All caught up')}
          </div>
        </div>
        {/* What the venue OWES under the split agreement, not what it is paid:
            since row 528 no money reaches a venue through iHYPE. The legacy
            "Next Payout" card below draws only for a payable the cron still
            holds from an order sold under the older modes, and only while
            nothing is owed to an act (2026-09-29, DESIGN_SYNC row 533). */}
        {data.nextSettlement || !data.nextPayout ? (
        <div className="vdash-card">
          <div className="vdash-card-label">{t('venuesSlugDashboardPage.payActsBy', 'Pay your acts by')}</div>
          <div className="vdash-card-val">{data.nextSettlement ? data.nextSettlement.dateLabel : '—'}</div>
          <div className="vdash-card-sub">
            {data.nextSettlement
              ? t('venuesSlugDashboardPage.owedToActs', '{amount} owed under signed splits · before deductions').replace('{amount}', formatCurrencyFromCents(data.nextSettlement.owedCents, locale))
              : t('venuesSlugDashboardPage.noActsDue', 'Nothing owed to acts right now')}
          </div>
        </div>
        ) : (
        <div className="vdash-card">
          <div className="vdash-card-label">{t('venuesSlugDashboardPage.nextPayout', 'Next Payout')}</div>
          <div className="vdash-card-val">
            {data.nextPayout
              ? data.nextPayout.estimated
                ? t('venuesSlugDashboardPage.afterShowEnds', 'After {date} show ends').replace('{date}', data.nextPayout.dateLabel)
                : data.nextPayout.dateLabel
              : '—'}
          </div>
          <div className="vdash-card-sub">
            {data.nextPayout?.amountCents != null
              ? `${formatCurrencyFromCents(data.nextPayout.amountCents, locale)} ${t('venuesSlugDashboardPage.pendingRelease', 'pending release')}`
              : data.nextPayout?.estimated
                ? t('venuesSlugDashboardPage.estimatedNote', 'Estimated — depends on ticket sales before then')
                : t('venuesSlugDashboardPage.noPendingPayouts', 'No pending payouts right now')}
          </div>
        </div>
        )}
      </div>

      <WebsiteEngagementStats stats={engagement} />

      <div className="vdash-grid">
        <div>
          <div className="vdash-section-head">
            <span className="vdash-eyebrow-sm">{t('venuesSlugDashboardPage.upcomingShows', 'Upcoming Shows')}</span>
            <Link className="vdash-link-sm" href={`/app/me/venues/${profile.slug}/calendar`}>{t('venuesSlugDashboardPage.fullCalendar', 'Full calendar →')}</Link>
          </div>
          {data.upcomingShows.length === 0 ? (
            <div className="vdash-empty">{t('venuesSlugDashboardPage.noUpcomingShows', 'No upcoming shows — accept a booking to get started.')}</div>
          ) : (
            <div className="vdash-shows">
              {data.upcomingShows.map((show) => {
                const date = formatDoorTime(locale, show.startsAt, show.timeZone, { weekday: 'short', month: 'short', day: 'numeric' });
                const soldLabel = show.ticketCapacity
                  ? `${formatNumber(locale, show.ticketsSoldCount)} / ${formatNumber(locale, show.ticketCapacity)} ${t('venuesSlugDashboardPage.sold', 'sold')}`
                  : `${formatNumber(locale, show.ticketsSoldCount)} ${t('venuesSlugDashboardPage.sold', 'sold')}`;
                return (
                  <div key={show.id}><Link className="vdash-show-row" href={show.status === 'DRAFT' ? `/app/me/shows/${show.slug}/lineup` : `/app/shows/${show.slug}`}>
                    <div>
                      <div className="vdash-show-title">{show.title}</div>
                      <div className="vdash-show-meta">
                        {date} · {show.status === 'DRAFT' ? t('venuesSlugDashboardPage.draftManageLineup', 'Draft — manage lineup') : soldLabel}
                      </div>
                    </div>
                    <span className="vdash-pill">{show.status === 'LIVE' ? t('venuesSlugDashboardPage.statusLive', 'Live') : show.status === 'DRAFT' ? t('venuesSlugDashboardPage.statusDraft', 'Draft') : t('venuesSlugDashboardPage.statusOnSale', 'On sale')}</span>
                  </Link>
                  {show.isTicketed && show.status !== 'DRAFT' && <Link className="vdash-action" href={`/app/me/shows/${encodeURIComponent(show.slug)}/scan`}>{t('venuesSlugDashboardPage.doorCheckInScanner', 'Door check-in scanner')}</Link>}
                  </div>
                );
              })}
            </div>
          )}

          <div className="vdash-section-head" style={{ marginTop: 28 }}>
            <span className="vdash-eyebrow-sm">{t('venuesSlugDashboardPage.activity', 'Activity')}</span>
          </div>
          {data.activity.length === 0 ? (
            <div className="vdash-empty">{t('venuesSlugDashboardPage.noActivityYet', 'No activity yet.')}</div>
          ) : (
            <div className="vdash-activity">
              {data.activity.map((item) => (
                <div className="vdash-activity-row" key={item.id}>
                  <span className="vdash-activity-dot" style={{ background: item.color }} />
                  <span>{item.text}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <div className="vdash-eyebrow-sm">{t('venuesSlugDashboardPage.quickActions', 'Quick Actions')}</div>
          <div className="vdash-actions">
            <Link className="vdash-action" href={`/app/me/venues/${profile.slug}/booking-inbox`}>{t('venuesSlugDashboardPage.reviewBookingRequests', 'Review booking requests')}</Link>
            <Link className="vdash-action" href={`/app/me/venues/${profile.slug}/calendar`}>{t('venuesSlugDashboardPage.viewCalendar', 'View calendar')}</Link>
            {data.nextScannableShowSlug && (
              <Link className="vdash-action" href={`/app/me/shows/${data.nextScannableShowSlug}/scan`}>{t('venuesSlugDashboardPage.doorCheckInScanner', 'Door check-in scanner')}</Link>
            )}
            <Link className="vdash-action" href={`/app/me/venues/${profile.slug}/analytics`}>{t('venuesSlugDashboardPage.viewAnalytics', 'View analytics')}</Link>
            <Link className="vdash-action" href={`/app/me/profiles?profile=${encodeURIComponent(profile.id)}&workspace=dashboard`}>{t('venuesSlugDashboardPage.editMyPage', 'Edit my page')}</Link>
            {/* Same control, same reasoning as the artist dashboard: a venue's
                followers asked to hear about its nights, and nothing in the
                product could write to them. */}
            <FanMailButton
              label={t('venuesSlugDashboardPage.sendFanMail', 'Email my followers')}
              profileId={profile.id}
              senderName={profile.name}
              replyEmail={profile.owner.emailVerified ? profile.owner.email : null}
              triggerClassName="vdash-action"
            />
          </div>
        </div>
      </div>

      <style>{`
        .vdash { max-width: 1000px; margin: 0 auto; padding: 32px 24px 80px; }
        .vdash-head { display: flex; justify-content: space-between; align-items: flex-end; flex-wrap: wrap; gap: 16px; margin-bottom: 28px; }
        .vdash-eyebrow { font-family: var(--font-mono); font-size: 0.6875rem; letter-spacing: .14em; text-transform: uppercase; color: var(--ink-a65); margin-bottom: 6px; }
        .vdash-head h1 { font-family: var(--font-display); font-size: 1.75rem; font-weight: 800; letter-spacing: -.02em; margin: 0; color: var(--ink); }
        .vdash-head-actions { display: flex; gap: 10px; }
        .vdash-btn { display: inline-flex; align-items: center; padding: 10px 18px; border-radius: var(--radius-pill); font-size: 0.9375rem; font-weight: 700; text-decoration: none; min-height: 44px; }
        .vdash-btn-outline { background: transparent; color: var(--ink); border: 1px solid var(--line-2); }
        .vdash-btn-outline:hover { background: var(--hair-40); }
        .vdash-btn-solid { background: var(--role-venue); color: var(--bg); border: 1px solid var(--role-venue); }
        .vdash-btn-solid:hover { opacity: .9; }
        .vdash-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 16px; margin-bottom: 32px; }
        .vdash-card { border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--bg2); padding: 18px 20px; }
        .vdash-card-label { font-family: var(--font-mono); font-size: 0.6875rem; text-transform: uppercase; letter-spacing: .14em; color: var(--ink-a65); margin-bottom: 6px; }
        .vdash-card-val { font-family: var(--font-display); font-weight: 800; font-size: 1.5rem; color: var(--role-venue); }
        .vdash-card-sub { font-size: 0.9375rem; color: var(--ink-a65); margin-top: 2px; }
        .vdash-card-sub-accent { color: var(--role-venue); }
        /* minmax(0, …), not 1fr: a bare 1fr floors at MIN-CONTENT, so one long
           unbreakable token — a venue name, a URL — pushes this column past its
           share and scrolls the page sideways above the breakpoint below. */
        .vdash-grid { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 20px; }
        .vdash-section-head { display: flex; justify-content: space-between; align-items: baseline; }
        .vdash-eyebrow-sm { font-family: var(--font-mono); font-size: 0.9375rem; text-transform: uppercase; letter-spacing: .1em; color: var(--ink-a65); }
        .vdash-link-sm { font-family: var(--font-mono); font-size: 0.9375rem; letter-spacing: .06em; color: var(--ink-a65); text-decoration: none; }
        .vdash-link-sm:hover { color: var(--ink); }
        .vdash-empty { text-align: center; padding: 36px 20px; color: var(--ink-a65); border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--bg2); margin-top: 12px; margin-bottom: 12px; font-size: 0.9375rem; }
        .vdash-shows { border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--bg2); margin-top: 12px; margin-bottom: 12px; overflow: hidden; }
        .vdash-show-row { display: flex; justify-content: space-between; align-items: center; padding: 16px 20px; border-bottom: 1px solid var(--line); text-decoration: none; color: inherit; }
        .vdash-show-row:last-child { border-bottom: none; }
        .vdash-show-row:hover { background: var(--bg3); }
        .vdash-show-title { font-family: var(--font-display); font-weight: 800; font-size: 0.9375rem; color: var(--ink); }
        .vdash-show-meta { font-size: 0.9375rem; color: var(--ink-a65); margin-top: 2px; }
        .vdash-pill { font-family: var(--font-mono); font-size: 0.9375rem; text-transform: uppercase; letter-spacing: .08em; color: var(--role-venue); background: rgba(var(--role-venue-rgb),.12); border-radius: var(--radius-pill); padding: 5px 10px; flex-shrink: 0; }
        .vdash-activity { display: flex; flex-direction: column; gap: 2px; margin-top: 12px; }
        .vdash-activity-row { display: flex; gap: 12px; align-items: flex-start; padding: 12px 0; border-bottom: 1px solid var(--line); font-size: 0.9375rem; color: var(--ink-a85); }
        .vdash-activity-row:last-child { border-bottom: none; }
        .vdash-activity-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; margin-top: 6px; }
        .vdash-actions { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
        .vdash-action { display: flex; align-items: center; justify-content: center; text-align: center; padding: 10px 16px; min-height: 44px; border-radius: var(--radius-md); border: 1px solid var(--line-2); color: var(--ink); text-decoration: none; font-size: 0.9375rem; font-weight: 700; }
        .vdash-action:hover { background: var(--hair-40); }

        @media (max-width: 720px) {
          .vdash-grid { grid-template-columns: 1fr; }
        }
      `}</style>
    </div>
  );
}
