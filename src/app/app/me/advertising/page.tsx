import { formatDate, formatNumber } from '@/lib/format-locale';
import { auth } from '@/lib/auth';
import { redirect } from 'next/navigation';
import { db } from '@/lib/db';
import Link from 'next/link';
import { CampaignCancelButton } from '@/components/CampaignCancelButton';
import { NewCampaignAction } from '@/components/advertise/NewCampaignAction';
import { SponsorshipPricing } from '@/components/advertise/SponsorshipPricing';
import { isNativeAppRequest } from '@/lib/native-app-server';
import { getServerI18n } from '@/lib/i18n/server';
import { REFUND_WINDOW_BUSINESS_DAYS } from '@/lib/ad-settlement-plan';
import { projectedCancellationRefund, summarizeAdCampaigns } from '@/lib/ad-campaign-summary';

export const dynamic = 'force-dynamic';

export default async function AdvertiserDashboard() {
  const { locale, t } = await getServerI18n();
  const nativeApp = await isNativeAppRequest();
  const session = await auth();
  if (!session?.user?.id) redirect('/login?callbackUrl=/app/me/advertising');

  // Show the user's own campaigns using the new Ad model
  const [campaigns, advertiserAccount] = await Promise.all([
    db.ad.findMany({
      where: { advertiserId: session.user.id },
      include: { slot: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
    }),
    db.advertiserAccount.findUnique({
      where: { userId: session.user.id },
      /* `pitch` is what the advertiser wrote about themselves at signup and
         nothing has ever rendered it. The artist and venue panes lead with the
         owner's own words for the same reason (row 337); this is the only
         sentence this account type has. */
      select: { companyName: true, website: true, pitch: true },
    }),
  ]);

  const now = new Date();
  const summary = summarizeAdCampaigns(campaigns, now);
  const refundableNow = (c: typeof campaigns[number]) => projectedCancellationRefund(c, now);
  const hasMetered = summary.meteredCount > 0;
  const hasSponsorship = summary.sponsorshipCount > 0;
  // Older metered authorizations may be holds, not completed charges.
  const upfrontCutover = new Date('2026-09-02T00:00:00Z');
  const hasUpfrontMetered = campaigns.some(c => c.pricingModel === 'METERED' && c.authorizedAt && c.authorizedAt >= upfrontCutover);
  const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
  const day = (d: Date) => formatDate(locale, d, { year: 'numeric', month: 'numeric', day: 'numeric' });

  // Aggregate only the current owner's recorded impressions in the database;
  // never pull every individual report or expose listener identities.
  const DAYS = 14;
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const since = new Date(dayStart.getTime() - (DAYS - 1) * 24 * 60 * 60 * 1000);
  const dailyImpressions = campaigns.length ? await db.$queryRaw<{ day: string; count: bigint }[]>`
    SELECT to_char(date_trunc('day', i."createdAt"), 'YYYY-MM-DD') AS day, COUNT(*)::bigint AS count
    FROM "AdImpression" i JOIN "Ad" a ON a.id = i."adId"
    WHERE a."advertiserId" = ${session.user.id} AND i."createdAt" >= ${since} AND i."createdAt" <= ${now}
    GROUP BY 1 ORDER BY 1
  ` : [];
  const dayBuckets = new Map<string, number>();
  for (let i = 0; i < DAYS; i++) {
    dayBuckets.set(new Date(since.getTime() + i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10), 0);
  }
  for (const row of dailyImpressions) if (dayBuckets.has(row.day)) dayBuckets.set(row.day, Number(row.count));
  const dailyRows = Array.from(dayBuckets.entries());
  const maxDaily = Math.max(1, ...dailyRows.map(([, n]) => n));

  return (
    /* `mmm-advertiser` is the scope every rule under it keys on — including
       `.mmm-advertiser .ad-dash-stats`. The `ad-dash` class beside it was
       answered by nothing and scoped nothing. */
    <div className="mmm-advertiser">
      <Link className="mmm-charter-back" href="/app/me?section=profiles">‹ {t('mmmStrip.profiles', 'Profiles')}</Link>

      {/* THE THIRD PROFILE TYPE WEARS THE SAME CARD AS THE OTHER TWO (2026-09-13).
          Artist and venue are one console card — band, art, badge, name, lede,
          actions, counters (row 337) — and the advertiser was a bare `<h1>`
          with the company name set as grey `.meta` underneath it, so the one
          account type that PAYS iHYPE was the one with no identity on screen.
          Nothing here is invented: the classes are `.mmm-profile-*`, the hue is
          `--role-advertiser` (a token that existed and coloured nothing), and
          every figure was already computed a few lines above.

          The counters are deliberately COUNTS and never money. Money on this
          page is gated on `pricingModel` in the stat cards below, because
          `spentCents` never moves for a sponsorship (row 394) — a third place
          quoting a figure derived from it is exactly how that defect spread the
          first time. */}
      <div className="mmm-profile-card">
        <div className="mmm-profile-band">
          <span aria-hidden="true" className="mmm-profile-band-glare" />
        </div>

        <div className="mmm-profile-body">
          <div className="mmm-profile-head">
            <div className="mmm-profile-art">
              <span>{(advertiserAccount?.companyName ?? 'A').charAt(0)}</span>
            </div>
            <div className="mmm-profile-head-label">
              <span className="mmm-show-eyebrow">{t('advertiseDashboardPage.roleBadge', 'Advertiser')}</span>
            </div>
          </div>

          <div>
            <h1 className="mmm-show-title">
              {advertiserAccount?.companyName ?? t('advertiseDashboardPage.title', 'My Ad Campaigns')}
            </h1>
            {advertiserAccount?.website && (
              <div className="mmm-profile-sub">
                <a className="mmm-standalone-link" href={advertiserAccount.website} rel="noreferrer noopener" target="_blank">{advertiserAccount.website}</a>
              </div>
            )}
          </div>

          {advertiserAccount?.pitch && <p className="mmm-profile-lede">{advertiserAccount.pitch}</p>}

          <div className="mmm-profile-actions">
            {/* A link in a browser; a trip to the web in the iOS and Android
                apps, which may not build or sell a campaign (row 514). */}
            <NewCampaignAction initialNative={nativeApp} />
          </div>

          {/* NO COUNTERS HERE, and that is the difference between this card and
              the artist's. The other two panes carry counters because nothing
              else on them reports a figure; this page already has five stat
              cards with sub-lines and the `pricingModel` gating row 394 put
              there. A second, poorer copy of "Impressions" and "Active
              Campaigns" an inch above the real ones is the same defect as two
              primary keys. */}
        </div>
      </div>

      {campaigns.length > 0 && (
        <>
          <nav className="ad-readiness-context" aria-label={t('adReadiness.campaignOverview', 'Campaign overview')}>
            <a href="#campaign-list">{summary.reviewCount} {t('adminAdsClient.statusPending', 'Pending review')}</a>
            <a href="#campaign-list">{summary.awaitingPaymentCount} {t('advertiseDashboardPage.awaitingPayment', 'AWAITING PAYMENT')}</a>
            <a href="#campaign-delivery-report">{t('adReadiness.deliveryReport', 'Delivery report')}</a>
          </nav>
          <div className="ad-dash-stats">
            {hasSponsorship && <div className="ad-dash-stat-card">
              <div className="ad-dash-stat-label">{t('advertiseDashboardPage.paidTotal', 'Paid')} · {t('adReadiness.fixedSponsorship', 'Fixed sponsorship')}</div>
              <div className="ad-dash-stat-val accent">{dollars(summary.sponsorshipPaidCents)}</div>
              <div className="ad-dash-stat-sub">{t('advertiseDashboardPage.acrossCampaigns', 'Across')} {summary.sponsorshipCount} {summary.sponsorshipCount === 1 ? t('advertiseDashboardPage.campaignSingular', 'campaign') : t('advertiseDashboardPage.campaignPlural', 'campaigns')}</div>
            </div>}
            {hasMetered && <div className="ad-dash-stat-card">
              <div className="ad-dash-stat-label">{t('advertiseDashboardPage.spend', 'Spend')} · {t('adReadiness.legacyMetered', 'Legacy metered')}</div>
              <div className="ad-dash-stat-val">{dollars(summary.meteredSpendCents)}</div>
              {/* retired-claim-exempt: historical metered delivery only, never a sponsorship estimate. */}
              <div className="ad-dash-stat-sub">{t('advertiseDashboardPage.effectiveCpm', 'Effective CPM')}: {summary.meteredCpmCents === null ? '—' : dollars(summary.meteredCpmCents)} · {t('advertiseDashboardPage.effectiveCpmSub', 'Real spend ÷ impressions')}</div>
            </div>}
            <div className="ad-dash-stat-card">
              <div className="ad-dash-stat-label">{t('advertiseDashboardPage.impressions', 'Impressions')}</div>
              <div className="ad-dash-stat-val">{formatNumber(locale, summary.reportedImpressions)}</div>
              <div className="ad-dash-stat-sub">{t('advertiseDashboardPage.lifetime', 'Lifetime')} · {t('adReadiness.reportNote', 'Recorded delivery, not unique listeners or a bill.')}</div>
            </div>
            <div className="ad-dash-stat-card">
              <div className="ad-dash-stat-label">{t('advertiseDashboardPage.activeCampaigns', 'Active Campaigns')}</div>
              <div className="ad-dash-stat-val">{summary.eligibleCount}</div>
              <div className="ad-dash-stat-sub">{t('adReadiness.rotationEligible', 'Eligible for rotation; delivery is not guaranteed.')}</div>
              {summary.meteredRunningCount > 0 && <div className="ad-dash-stat-sub">{t('adReadiness.legacyMetered', 'Legacy metered')}: {summary.meteredRefundableCents === null ? t('adReadiness.unknown', 'Unknown') : dollars(summary.meteredRefundableCents)} {t('advertiseDashboardPage.budgetRemaining', 'budget remaining')}</div>}
              {summary.sponsorshipRunningCount > 0 && <div className="ad-dash-stat-sub">{t('adReadiness.fixedSponsorship', 'Fixed sponsorship')}: {summary.sponsorshipRefundableCents === null ? t('adReadiness.unknown', 'Unknown') : dollars(summary.sponsorshipRefundableCents)} {t('advertiseDashboardPage.refundableNow', 'refunded if you cancel now')}</div>}
            </div>
            {summary.settledCount > 0 && <div className="ad-dash-stat-card">
              <div className="ad-dash-stat-label">{t('advertiseDashboardPage.refunded', 'Refunded')}</div>
              <div className="ad-dash-stat-val">{summary.refundedCents === null ? t('adReadiness.unknown', 'Unknown') : dollars(summary.refundedCents)}</div>
              <div className="ad-dash-stat-sub">{t('advertiseDashboardPage.refundedSubAny', 'Sent back to the card you paid with')}</div>
            </div>}
          </div>
        </>
      )}

      {/* The standing billing paragraph was metered too: "whatever was not
          spent is refunded" is not how a sponsorship settles, and a sponsor
          reading it would expect their whole $300 back on the last day of the
          term, since nothing is ever spent. A new key, not a reworded one —
          eleven dictionaries hold the metered sentence. */}
      {campaigns.length > 0 && (
        <details className="meta ad-dash-refund-policy">
          <summary>{t('advertisePage.screeningAndBilling', 'Screening, eligibility and billing')}</summary>
          {hasMetered && <p>{t('adReadiness.legacySettlementNote', 'Legacy authorizations may be holds, not charges. The settlement record confirms retained and refunded amounts.')}</p>}
          {hasUpfrontMetered && t(
                'advertiseDashboardPage.refundPolicy',
                `How billing works: a campaign is charged in full when you pay at checkout. When its run ends, or you cancel it, whatever was not spent is refunded to the card you paid with — usually on your statement within ${REFUND_WINDOW_BUSINESS_DAYS} business days — and the amount and Stripe refund reference appear on the campaign below. iHYPE absorbs the card-processing fee; nothing is deducted from the refund.`,
              )}{hasUpfrontMetered && hasSponsorship && <br />}{hasSponsorship && t(
                'advertiseDashboardPage.refundPolicySponsorship',
                `How billing works: a sponsorship is charged in full when you pay at checkout, and it buys a term rather than a number of plays — it never goes dark part-way for running out. Cancel early and the days you have not used are refunded to the card you paid with, usually on your statement within ${REFUND_WINDOW_BUSINESS_DAYS} business days, with the amount and Stripe refund reference shown on the campaign below. iHYPE absorbs the card-processing fee; nothing is deducted from the refund.`,
              )}
        </details>
      )}

      {campaigns.length === 0 && (
        <div className="mmm-empty-state">
          <strong>{t('advertiseDashboardPage.noCampaigns', 'No campaigns yet.')}</strong>
          <p>{t('advertiseDashboardPage.noCampaignsLede', 'Choose an audience, upload a radio-style spot and see the full price before checkout.')}</p>
          {/* NO SECOND PRIMARY KEY HERE. "+ New Campaign" now sits in the card
              above, where the other two profile types put their actions, and it
              is on screen at both widths in this same state — so the plate's own
              key was two identical red buttons a hundred pixels apart, both
              going to the same place. One control, one promise. */}
          {/* The price list, so a new advertiser can see what a campaign costs
              before building one — in the apps too, where the builder is on the
              web (row 514). */}
          <SponsorshipPricing />
        </div>
      )}

      {campaigns.length > 0 && (
        <div className="panel ad-dash-chart" id="campaign-delivery-report">
          <div className="ad-dash-chart-caption">{t('advertiseDashboardPage.impressionsLastDays', 'Impressions, last')} {DAYS} {t('advertiseDashboardPage.days', 'days')}</div>
          <div className="ad-dash-bars" aria-hidden="true">
            {dailyRows.map(([day, count]) => (
              <div key={day} className="ad-dash-bar-col" title={`${day}: ${count} impressions`}>
                {/* The one live value on this page: a bar's height is computed per
                    render, so it stays inline. Everything static around it is
                    `.ad-dash-bar` in the stylesheet. */}
                <div className="ad-dash-bar" style={{ height: `${Math.max(2, (count / maxDaily) * 64)}px` }} />
              </div>
            ))}
          </div>
          <div className="ad-dash-axis">
            <span className="meta">{dailyRows[0]?.[0]}</span>
            <span className="meta">{dailyRows[dailyRows.length - 1]?.[0]}</span>
          </div>
          <details className="ad-readiness-report-data">
            <summary>{t('adReadiness.deliveryReport', 'Delivery report')}</summary>
            <p className="meta">{t('adReadiness.reportNote', 'Recorded delivery, not unique listeners or a bill.')}</p>
            <dl>{dailyRows.map(([date, count]) => <div key={date}><dt>{date}</dt><dd>{formatNumber(locale, count)}</dd></div>)}</dl>
          </details>
        </div>
      )}

      <div className="ad-dash-list" id="campaign-list">
        {campaigns.map(campaign => (
          <div key={campaign.id} className="panel ad-dash-campaign">
            <div className="ad-dash-campaign-top">
              <div>
                <div className="ad-dash-campaign-name">{campaign.title}</div>
                <div className="meta">{campaign.slot?.name ?? t('advertiseDashboardPage.unknownSlot', 'Unknown slot')}{campaign.city ? ` · ${campaign.city}` : ''} · {t('advertiseDashboardPage.submitted', 'Submitted')} {formatDate(locale, new Date(campaign.createdAt), { year: 'numeric', month: 'numeric', day: 'numeric' })}</div>
                {campaign.clickUrl && (
                  <div className="meta ad-dash-campaign-link">
                    <a className="mmm-standalone-link" href={campaign.clickUrl} target="_blank" rel="noreferrer noopener">{campaign.clickUrl}</a>
                  </div>
                )}
              </div>
              <span className={`badge ${campaign.status === 'APPROVED' ? 'success' : campaign.status === 'PENDING' || campaign.status === 'PAUSED' || campaign.status === 'AWAITING_PAYMENT' ? 'warning' : campaign.status === 'REJECTED' ? 'error' : ''}`}>
                {campaign.status === 'AWAITING_PAYMENT' ? t('advertiseDashboardPage.awaitingPayment', 'AWAITING PAYMENT') : campaign.status}
              </span>
            </div>
            <div className="ad-dash-figures">
              <div><div className="ad-dash-figure-val">{formatNumber(locale, campaign.impressions)}</div><div className="meta">{t('advertiseDashboardPage.impressions', 'Impressions')}</div></div>
              <div>
                <div className="ad-dash-figure-val">{dollars(campaign.budgetCents)}</div>
                <div className="meta">{campaign.pricingModel === 'METERED' ? t('adReadiness.quoteCap', 'Maximum quoted charge') : campaign.authorizedAt ? t('advertiseDashboardPage.paid', 'Paid') : t('advertiseDashboardPage.quoted', 'Quoted')}</div>
              </div>
              {/* "Spent" and "Budget remaining" are METERED words. A
                  sponsorship has no meter — spentCents stays 0 — so those two
                  tiles would read $0.00 spent and the whole budget remaining
                  on a term that had run to its last day, and the cancel
                  confirm beside them would promise a full refund. What a
                  sponsor is owed is the unused part of the TERM. */}
              {campaign.pricingModel === 'METERED' && (
                <div>
                  <div className="ad-dash-figure-val">{dollars(Math.min(campaign.spentCents, campaign.budgetCents))}</div>
                  <div className="meta">{t('advertiseDashboardPage.spent', 'Spent')}</div>
                </div>
              )}
              {campaign.settledAt ? (
                <div>
                  <div className="ad-dash-figure-val">{campaign.refundedCents === null ? t('adReadiness.unknown', 'Unknown') : dollars(campaign.refundedCents)}</div>
                  <div className="meta">{t('advertiseDashboardPage.refunded', 'Refunded')}</div>
                </div>
              ) : campaign.authorizedAt && ['APPROVED', 'PAUSED'].includes(campaign.status) ? (
                <div>
                  <div className="ad-dash-figure-val">{refundableNow(campaign) === null ? t('adReadiness.unknown', 'Unknown') : dollars(refundableNow(campaign)!)}</div>
                  <div className="meta">{campaign.pricingModel === 'METERED' ? t('advertiseDashboardPage.budgetRemainingLabel', 'Budget remaining') : t('advertiseDashboardPage.refundIfCancelled', 'Refund if cancelled')}</div>
                </div>
              ) : null}
            </div>
            {/* The money line: what was charged, what came back, and when. A
                settled campaign reads from the settlement record; a live one
                states the promise; one not yet paid says nothing was charged. */}
            <div className="meta ad-dash-money">
              {campaign.settledAt ? (
                campaign.refundedCents === null ? (
                  <>{t('advertiseDashboardPage.settledOn', 'Settled')} {day(campaign.settledAt)} · {t('advertiseDashboardPage.refunded', 'Refunded')}: {t('adReadiness.unknown', 'Unknown')} · {t('adReadiness.settledRetained', 'Settled amount retained')}: {campaign.settledChargedCents === null ? t('adReadiness.unknown', 'Unknown') : dollars(campaign.settledChargedCents)}</>
                ) : campaign.refundedCents > 0 ? (
                  <>
                    {t('advertiseDashboardPage.settledOn', 'Settled')} {day(campaign.settledAt)} · {dollars(campaign.refundedCents)} {t('advertiseDashboardPage.refundedToCard', 'refunded to the card you paid with, usually on your statement within')} {REFUND_WINDOW_BUSINESS_DAYS} {t('advertiseDashboardPage.businessDays', 'business days')}
                    <> · {t('adReadiness.settledRetained', 'Settled amount retained')}: {campaign.settledChargedCents === null ? t('adReadiness.unknown', 'Unknown') : dollars(campaign.settledChargedCents)} {campaign.pricingModel === 'METERED' && campaign.settledChargedCents !== null ? t('advertiseDashboardPage.keptForDelivery', 'kept for delivered spend') : ''}</>
                    {campaign.stripeRefundId && <> · {t('advertiseDashboardPage.refundRef', 'Stripe refund ref')} <code>{campaign.stripeRefundId}</code></>}
                  </>
                ) : (
                  <>{t('advertiseDashboardPage.settledOn', 'Settled')} {day(campaign.settledAt)} · {t('adReadiness.settledRetained', 'Settled amount retained')}: {campaign.settledChargedCents === null ? t('adReadiness.unknown', 'Unknown') : dollars(campaign.settledChargedCents)}{campaign.pricingModel === 'METERED' && campaign.settledChargedCents === campaign.budgetCents && <> · {t('advertiseDashboardPage.nothingToRefund', 'the full budget was delivered, so there was nothing to refund')}</>}</>
                )
              ) : campaign.authorizedAt ? (
                <>
                  {campaign.pricingModel === 'METERED' ? t('adReadiness.quoteCap', 'Maximum quoted charge') : t('advertiseDashboardPage.chargedOn', 'Charged')} {dollars(campaign.budgetCents)} {t('advertiseDashboardPage.on', 'on')} {day(campaign.authorizedAt)} · {campaign.pricingModel === 'METERED' ? (campaign.authorizedAt >= upfrontCutover ? t('advertiseDashboardPage.unspentPromise', 'unspent budget is refunded to that card when the run ends or if you cancel') : t('adReadiness.legacySettlementNote', 'Legacy authorizations may be holds, not charges. The settlement record confirms retained and refunded amounts.')) : t('advertiseDashboardPage.unusedPromise', 'cancel part-way and the days you have not used are refunded to that card')}
                </>
              ) : campaign.status === 'AWAITING_PAYMENT' ? (
                <>{t('advertiseDashboardPage.notChargedYetTerm', 'Nothing charged yet — paying starts the term, and cancelling part-way refunds the days you have not used.')}</>
              ) : (
                <>{t('advertiseDashboardPage.notCharged', 'Nothing has been charged for this campaign.')}</>
              )}
            </div>
            {(campaign.startsAt || campaign.endsAt) && (
              <div className="meta ad-dash-dates">
                {campaign.startsAt && `${t('advertiseDashboardPage.starts', 'Starts')}: ${formatDate(locale, new Date(campaign.startsAt), { year: 'numeric', month: 'numeric', day: 'numeric' })}`}
                {campaign.startsAt && campaign.endsAt && ' · '}
                {campaign.endsAt && `${t('advertiseDashboardPage.ends', 'Ends')}: ${formatDate(locale, new Date(campaign.endsAt), { year: 'numeric', month: 'numeric', day: 'numeric' })}`}
              </div>
            )}
            {(campaign.status === 'APPROVED' || campaign.status === 'PENDING' || campaign.status === 'PAUSED' || campaign.status === 'AWAITING_PAYMENT') && (
              <div className="ad-dash-actions">
                <CampaignCancelButton
                  campaignId={campaign.id}
                  status={campaign.status}
                  charged={Boolean(campaign.authorizedAt) && !campaign.settledAt}
                  refundableCents={campaign.pricingModel === 'METERED' ? null : refundableNow(campaign)}
                  pricingModel={campaign.pricingModel}
                  nativeApp={nativeApp}
                />
              </div>
            )}
          </div>
        ))}
      </div>

      <style>{`
        .ad-dash-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(160px, 100%), 1fr)); gap: 16px; margin-bottom: 24px; }
        .ad-dash-stat-card { border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--bg2); padding: 16px 18px; }
        .ad-dash-stat-label { font-family: var(--font-mono); font-size: 0.6875rem; text-transform: uppercase; letter-spacing: .14em; color: var(--ink-a65); margin-bottom: 6px; }
        .ad-dash-stat-val { font-family: var(--font-display); font-weight: 800; font-size: 1.375rem; color: var(--ink); }
        .ad-dash-stat-sub { font-size: 0.9375rem; color: var(--ink-a65); margin-top: 2px; }
        .ad-dash-refund-policy { margin: -8px 0 24px; max-width: 72ch; }
        .ad-dash-refund-policy summary { min-height: 48px; padding-block: 12px; cursor: pointer; }
        .ad-dash-money { margin-top: 8px; overflow-wrap: anywhere; }
        .ad-readiness-context { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
        .ad-readiness-context a { flex: 1 1 120px; min-height: 48px; display: flex; align-items: center; padding: 8px 12px; border: 1px solid var(--line-2); border-radius: var(--radius-md); overflow-wrap: anywhere; }
        .ad-dash-campaign-top { flex-wrap: wrap; gap: 8px; }
        .ad-dash-campaign-top > div, .ad-dash-stat-card, .ad-dash-figures > div, .ad-dash-campaign .badge, .mmm-advertiser .mmm-profile-sub { min-width: 0; overflow-wrap: anywhere; }
        .ad-dash-axis { flex-wrap: wrap; gap: 4px; }
        .mmm-advertiser h1, .mmm-advertiser .mmm-profile-lede, .ad-dash-figure-val { overflow-wrap:anywhere; }
        .ad-campaign-actions { flex-wrap: wrap; }
        .ad-readiness-report-data summary { min-height: 48px; padding-block: 12px; cursor: pointer; }
        .ad-readiness-report-data dl > div { display:flex; justify-content:space-between; gap:8px; }
        .ad-campaign-actions button { min-height: 48px; }
        .ad-dash-money code { font-family: var(--font-mono); }
      `}</style>
    </div>
  );
}
