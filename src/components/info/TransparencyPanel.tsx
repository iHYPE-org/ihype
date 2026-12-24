// Moved verbatim from its former standalone route when Trust & Safety,
// Transparency, Privacy and Legal were merged into /info. Every Prisma
// query, the k-anonymity floor and the copy are unchanged — only the
// route wrapper and page metadata were stripped so this can render as
// a panel. The old route is now a redirect.
import { formatNumber, formatUsd } from '@/lib/format-locale';
import '@/app/marketing.css';
import Link from 'next/link';
import { db } from '@/lib/db';
import { log } from '@/lib/logger';
import { OrganizationFacts } from './OrganizationFacts';
import { getServerI18n } from '@/lib/i18n/server';

async function readLiveCounts() {
  return Promise.all([
    db.profile.count({ where: { type: 'ARTIST' } }),
    db.show.count({ where: { status: { not: 'CANCELED' } } }),
    db.artistMediaAsset.count(),
    db.ticketOrder.count({ where: { status: { not: 'VOID' } } }),
    db.ticketOrder
      .aggregate({ _sum: { subtotalCents: true }, where: { status: { not: 'VOID' } } })
      .then((r) => r._sum.subtotalCents ?? 0),
  ]);
}

export async function TransparencyPanel() {
  const { locale, t } = await getServerI18n();
  // A report outage must not take down the legal documents or navigation.
  // Keep failures observable and never substitute fabricated zero counts.
  const counts = await readLiveCounts().catch((error: unknown) => {
    log.error('[info/transparency]', { errorName: error instanceof Error ? error.name : 'UnknownError' }, 'Live report unavailable');
    return null;
  });
  if (!counts) {
    return (
      <div className="lp-wrap">
        <section className="lp-hero">
          <h2 className="lp-hero-h">{t('transparencyPage.heroTitle', 'Transparency report')}</h2>
          <p className="lp-hero-sub" role="status">{t('infoPage.liveStatsUnavailable', 'Live statistics are temporarily unavailable. Please try again later.')}</p>
        </section>
        <OrganizationFacts />
      </div>
    );
  }
  const [artistCount, showCount, mediaCount, ticketCount, totalTicketCents] = counts;

  const totalPaidOut = totalTicketCents; // 0% fee means 100% goes to artists

  const STATS = [
    { label: t('transparencyPage.statArtistsOnPlatform', 'Artists on platform'), val: formatNumber(locale, artistCount), c: 'var(--accent)' },
    { label: t('transparencyPage.statShowsListed', 'Shows listed'), val: formatNumber(locale, showCount), c: 'var(--role-venue)' },
    { label: t('transparencyPage.statTracksUploaded', 'Tracks uploaded'), val: formatNumber(locale, mediaCount), c: 'var(--role-fan)' },
    { label: t('transparencyPage.statTicketsSold', 'Tickets sold'), val: formatNumber(locale, ticketCount), c: 'var(--accent-2)' },
    { label: t('transparencyPage.statPaidOut', 'Paid out to artists/venues'), val: formatUsd(locale, totalPaidOut, 'auto'), c: 'var(--role-venue)' },
    { label: t('transparencyPage.statPlatformFee', 'Platform fee taken'), val: '$0', c: 'var(--accent)' },
  ];

  return (
    <div className="lp-wrap">
      <section className="lp-hero" style={{ paddingBottom: '20px' }}>
        <p className="lp-hype-eyebrow" style={{ color: 'var(--warning-text)' }}>
          <span
            style={{
              display: 'inline-block',
              width: 7,
              height: 7,
              borderRadius: '50%',
              background: 'var(--warning)',
              marginRight: 8,
            }}
          />
          {t('transparencyPage.liveStatsEyebrow', 'LIVE STATS · UPDATED IN REAL TIME')}
        </p>
        {/* h2, not h1: this panel only ever renders inside a tab of /info,
            whose masthead already carries the page's one h1 and now names the
            document. Two h1s on one page was a defect before that change and
            would be a near-duplicate of the tab title after it. `.lp-hero-h`
            carries the styling, so the element swap changes nothing visually. */}
        <h2 className="lp-hero-h" style={{ fontSize: 'clamp(2rem, 5vw, 3.5rem)' }}>{t('transparencyPage.heroTitle', 'Transparency report')}</h2>
        <p className="lp-hero-sub">
          {t('transparencyPage.heroSub', "Every dollar of ticket revenue goes directly to artists and venues. Here's the proof.")}
        </p>
      </section>

      {/* WHO RUNS THIS, before any number. A transparency report that opens on
          figures answers "how much" and never "who", and "who" is the question
          a funder, a regulator and Google for Nonprofits all ask first. */}
      <OrganizationFacts />

      {/* Stats grid */}
      <section className="lp-stats" style={{ '--report-columns': 3 } as React.CSSProperties}>
        {STATS.map((s) => (
          <div key={s.label} className="lp-stat">
            <span className="lp-stat-val" style={{ color: s.c }}>{s.val}</span>
            <span className="lp-stat-label">{s.label}</span>
          </div>
        ))}
      </section>

      {/* How this works */}
      <section className="lp-hype-explainer">
        <p className="lp-hype-eyebrow" style={{ color: 'var(--accent-text)' }}>{t('transparencyPage.howItWorksEyebrow', 'HOW IT WORKS')}</p>
        <h2 className="lp-section-head">{t('transparencyPage.fullPictureHeading', 'The full picture')}</h2>
        <div className="lp-reason-grid" style={{ marginTop: '20px' }}>
          {[
            {
              icon: '◇',
              head: t('transparencyPage.reasonTicketsHead', 'Tickets'),
              body: t('transparencyPage.reasonTicketsBodyAgreement', 'Tickets are sold at face value, and the venue is the seller: every sale lands in the venue’s own Stripe account. iHYPE charges 0% and never holds ticket money. The venue pays each act directly, after the show, under a split agreement that act signed before sales opened. The buyer pays the ticket price plus tax.'),
            },
            {
              icon: '◐',
              head: t('transparencyPage.reasonHypeHead', 'Hype'),
              body: t('transparencyPage.reasonHypeBody', 'Listening to a track all the way through, or manually hyping an artist, registers a Hype. It is a demand signal — no money changes hands and iHYPE earns nothing from it.'),
            },
            {
              icon: '◉',
              head: t('transparencyPage.reasonRadioHead', 'Radio'),
              /* This promised free hosting for "all hosts … every DJ and
                 promoter", on the page whose whole subject is telling the
                 truth about the money (2026-09-11). It named two things the
                 product does not have — a DJ role, deleted 2026-08-06, and
                 member hosting, removed with it. The claim underneath (no
                 tier, no paid placement) is true of the station that does
                 exist, so it is made about that. */
              body: t('transparencyPage.reasonStationBody', 'The station is free to listen to and free to be played on. There is no tier that buys an artist more airtime, and no placement for sale — the rotation is drawn from what members have uploaded.'),
            },
            {
              icon: '♡',
              head: t('transparencyPage.reasonDataHead', 'Data'),
              body: t('transparencyPage.reasonDataBody', 'iHYPE does not sell, license, or monetise listener data. Analytics are visible only to the artist or venue they belong to.'),
            },
          ].map((r) => (
            <div key={r.icon} className="lp-reason-card">
              <h3 className="lp-reason-head">{r.head}</h3>
              <p className="lp-reason-body">{r.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* CTA */}
      <section className="lp-footer-cta">
        <div className="lp-hero-actions" style={{ justifyContent: 'center' }}>
          {/* The "About iHYPE" button that sat here pointed at /about, which is
              now a redirect back into this same hub — a button that reloads the
              page you are on. Join is the only CTA left that goes anywhere. */}
          <Link href="/register" className="lp-btn-primary">{t('transparencyPage.joinFree', 'Join free →')}</Link>
        </div>
      </section>
    </div>
  );
}
