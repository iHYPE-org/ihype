import { formatNumber } from '@/lib/format-locale';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { getDemoCreatorExclusion } from '@/lib/runtime-flags';
import { resolveAffiliatePromoter } from '@/lib/referral-attribution';
import { MmmMissing } from '@/components/mmm/MmmMissing';
import { getServerI18n } from '@/lib/i18n/server';
import { formatCurrencyFromCents } from '@/lib/ticketing';
import { formatShowTime } from '@/lib/utils';
import { isPaymentProcessingConfigured } from '@/lib/payments';
import { isAdminSession } from '@/lib/permissions';
import { canViewShow, canPublicShareShow, formatShowWhere, isTicketingOpen } from '@/lib/show-detail';
import { readAgreementReadiness } from '@/lib/split-agreement-data';
import { TicketSaleCard } from '@/components/TicketSaleCard';
import { HypeButton } from '@/components/HypeButton';
import { NightOutSave } from '@/components/mmm/NightOut';
import { canSavePublicListenShow } from '@/lib/public-listen';
import { PublicShareButton } from '@/components/PublicShareButton';

export const dynamic = 'force-dynamic';

/**
 * Buying a ticket, inside the shell.
 *
 * Until now the only way to buy was `/shows/<slug>` in the legacy shell, so
 * every purchase left MMM — a different header, a different player, and no
 * route back for the rest of the session. This is that path brought in.
 *
 * ## What it deliberately does NOT do
 *
 * It is not a copy of the 964-line legacy show page. That page also carries
 * comments, setlist voting, a recap form, engagement and the sequence player,
 * and duplicating them here would create two implementations of each — the
 * exact failure the LISTEN deck was retired for. This pane carries the show's
 * identity and the transaction; everything else is one link away, and the link
 * says so rather than pretending the extras do not exist.
 *
 * ## Why TicketSaleCard is reused rather than rebuilt
 *
 * It is the transaction: quantity, the per-show cap, Turnstile (whose tokens
 * are single-use and must be reset between attempts), the
 * unverified-email path, stored payment tokens, and the capacity read. Every
 * one of those is a rule someone learned the hard way. CLAUDE.md's first rule
 * is that a design sync updates the UI layer and never replaces the wiring, so
 * the card is mounted as-is and the pane around it is the new design. Restyling
 * the card's own internals is a follow-up with the same guarantee.
 */
export default async function MmmShowPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ ref?: string; affiliate?: string; from?: string }>;
}) {
  const { slug } = await params;
  const query = searchParams ? await searchParams : {};
  /* Read once, beside the session, so both branches below agree — the whole
     defect was two surfaces disagreeing about one condition. */
  const paymentsReady = isPaymentProcessingConfigured();
  const session = await auth();
  // The layout gates this too; every destination keeps its own check.
  if (!session?.user?.id) redirect(`/login?callbackUrl=/app/shows/${slug}`);

  /**
   * Who gets the 10% promoter credit for a ticket bought here.
   *
   * This pane shipped passing null, which silently dropped promoter
   * attribution for every purchase made in the new shell — the pool exists to
   * pay people for exactly the journey that ends on this page. It now resolves
   * the same three ways the legacy page does, plus the HYPE-link cookie, so a
   * friend's link still pays them after a signup and a week of browsing.
   */
  const [show, currentFan, affiliatePromoter] = await Promise.all([
    db.show.findUnique({
      where: { slug, ...getDemoCreatorExclusion() },
      select: {
        id: true,
        title: true,
        slug: true,
        status: true,
        // Needed by `canViewShow`: a DRAFT is previewable by the account that
        // created it. Without this column that rule cannot be applied here,
        // which is exactly why it was not.
        creatorId: true,
        moderationStatus: true,
        startsAt: true,
        timeZone: true,
        isTicketed: true,
        ticketPriceCents: true,
        ticketCapacity: true,
        ticketsSoldCount: true,
        ticketingOpensAt: true,
        /* S9's stat strip and hype control. Additive selects, same as the S6
           pane's storageUrl: the reference demanded data the query already
           owned the row for. */
        hypeCount: true,
        headlinerProfile: { select: { name: true, slug: true } },
        promoterProfile: { select: { name: true } },
        venueProfile: {
          select: { ownerId: true, name: true, city: true, stateRegion: true, postalCode: true, country: true, ticketTaxRatePpm: true, stripeConnectOnboarded: true },
        },
      },
    }),
    db.user
      .findUnique({
        where: { id: session.user.id },
        select: {
          name: true,
          email: true,
          role: true,
          storedPaymentTokenRef: true,
          storedPaymentTokenBrand: true,
          storedPaymentTokenLast4: true,
        },
      })
      .catch(() => null),
    resolveAffiliatePromoter({ affiliateId: query.affiliate, refHexId: query.ref }),
  ]);

  // Returned, not thrown. `notFound()` here renders the shell twice, because
  // this route's layout is async and has already flushed by the time the throw
  // happens — see `MmmMissing` for the full account.
  if (!show) return <MmmMissing />;

  /**
   * Draft visibility, ticketing and the split are `@/lib/show-detail`'s, shared
   * with the public page at `/shows/[slug]`.
   *
   * They were this file's own until 2026-08-14, and one of them had already
   * drifted: a DRAFT was hidden from EVERYONE here, including the organiser who
   * created it, while the public page has always let its creator and an admin
   * preview one. So the same person, on the same show, was told it did not
   * exist in the shell and shown it on the other URL.
   *
   * A hidden draft still returns the same surface as a missing show, which is
   * the part that must not change: "this show exists but is not public yet" is
   * not something a stranger should be able to learn from the difference
   * between two errors.
   */
  if (!canViewShow(show, { userId: session.user.id, isAdmin: isAdminSession(session) })) {
    return <MmmMissing />;
  }

  /* Whether the viewer has hyped THIS show inside the window — the same
     lookup the legacy page runs, so the button opens in its true state
     instead of resetting on every navigation. Independently caught: a failed
     read costs the button's initial state, never the page. */
  const userShowHype = await db.hypeEvent
    .findUnique({
      where: { userId_showId: { userId: session.user.id, showId: show.id } },
      select: { createdAt: true },
    })
    .catch(() => null);

  const venue = show.venueProfile;
  const where = formatShowWhere(venue);
  /* Sales open only once every act has signed the split agreement and the
     venue is not paused for an unresolved payment report (row 528); the
     purchase route refuses otherwise, so the card must not offer a form. */
  const agreementReady = show.isTicketed
    ? await readAgreementReadiness(show.id).then((r) => r.ready).catch(() => false)
    : true;
  const ticketingOpen = isTicketingOpen(show) && agreementReady;

  /* ── S9 · Show detail ──────────────────────────────────────────────────
     Translated from design/handoff-console/reference/s9-show-detail.html.
     What the reference adds over the old pane: the three-cell stat strip
     (HYPES · SOLD · GA), a LINEUP block, the locked-split ledger row, and the
     hype control — mounted as the real HypeButton, exactly as the legacy
     page mounts it, never redrawn. What it does not replace: TicketSaleCard
     is still the entire transaction (see the docstring above), so the
     reference's single "Get ticket" CTA is the card, not a new button. The
     LINEUP block lists the acts this query already holds — the headliner;
     multi-act slots (ShowLineupSlot) render on /shows/[slug]/lineup and are
     one link away, per this pane's own scope rule. */
  const { locale, t } = await getServerI18n();

  return (
    <div className="mmm-show">
      <Link className="mmm-show-back" href="/app/map">← {t('mmmNav.tab.map', 'Map')}</Link>

      <div className="mmm-show-eyebrow" style={{ color: 'var(--accent-text)' }}>{formatShowTime(show.startsAt, locale, show.timeZone)}</div>
      <h1 className="mmm-show-title">{show.title}</h1>
      {where && <div className="mmm-show-where">{where}</div>}

      {/* The reference's stat strip: three cells between hairlines. SOLD only
          renders with a capacity to be sold against, GA only with a price —
          an empty cell is dropped rather than faked. */}
      <div style={{ display: 'flex', borderTop: '1px solid var(--line)', borderBottom: '1px solid var(--line)', margin: '14px 0' }}>
        {[
          { value: formatNumber(locale, show.hypeCount), label: 'HYPES' },
          show.ticketCapacity
            ? { value: `${show.ticketsSoldCount} / ${show.ticketCapacity}`, label: 'SOLD' }
            : null,
          show.isTicketed && show.ticketPriceCents > 0
            ? { value: formatCurrencyFromCents(show.ticketPriceCents, locale), label: 'GA' }
            : null,
        ].filter((cell): cell is { value: string; label: string } => cell !== null).map((cell, index) => (
          <div key={cell.label} style={{ flex: 1, padding: '13px 0', textAlign: 'center', borderLeft: index === 0 ? 'none' : '1px solid var(--line)' }}>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '1.0625rem', fontWeight: 600 }}>{cell.value}</div>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', letterSpacing: '0.14em', color: 'var(--ink-3)' }}>{cell.label}</div>
          </div>
        ))}
      </div>

      {show.headlinerProfile && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16 }}>
          <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', letterSpacing: '0.2em', color: 'var(--ink-3)' }}>LINEUP</div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            {/* minHeight 44: MOBILE.md's floor on every control — grow the hit
                area, never the type. The responsive gate measures this. */}
            <Link href={`/app/artists/${show.headlinerProfile.slug}`} style={{ display: 'inline-flex', alignItems: 'center', minHeight: 44, fontSize: '1rem', fontWeight: 600, color: 'var(--ink-1)' }}>
              {show.headlinerProfile.name}
            </Link>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', letterSpacing: '0.14em', color: 'var(--ink-3)' }}>HEADLINER</span>
          </div>
        </div>
      )}

      {/* How the money moves, stated on the surface where it changes hands.
          Since 2026-09-27 (DESIGN_SYNC row 528) there is no fixed split: the
          venue sells every ticket through its own Stripe account and keeps the
          charge, and pays each act directly under the Show Revenue Split
          Agreement that act signed. Percentages are per offer, so this pane
          names none and nothing below gates on one: the ticket card renders
          for every ticketed show (2026-09-29, DESIGN_SYNC row 533 — the
          resolved-split gate went with the fixed split). */}
      {show.isTicketed && show.status !== 'CANCELED' && venue?.ownerId === session.user.id && (
        <Link className="mmm-btn-ghost" style={{ minHeight: 48, display: 'inline-flex', alignItems: 'center' }} href={`/app/me/shows/${encodeURIComponent(show.slug)}/scan`}>
          {t('venuesSlugDashboardPage.doorCheckInScanner', 'Door check-in scanner')}
        </Link>
      )}
      {show.isTicketed && (
        <>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, padding: '13px 0', borderTop: '1px solid var(--line)', borderBottom: '1px solid var(--line)' }}>
            <span style={{ fontSize: '0.9375rem', color: 'var(--ink-2)' }}>{t('mmmShowPane.splitAgreementLabel', 'Acts paid under signed split agreements')}</span>
            <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', letterSpacing: '0.14em' }}>
              iHYPE $0
            </span>
          </div>
          <div className="mmm-show-fee">
            {show.ticketPriceCents > 0
              ? t('mmmShowPane.faceValueVenueSells', '{face} face value · sold by the venue').replace('{face}', formatCurrencyFromCents(show.ticketPriceCents, locale))
              : t('mmmShowPane.free', 'Free')}
          </div>
          <div className="mmm-show-fee">
            {t('mmmShowPane.feeNoteNet', '$0 iHYPE fee · you pay the ticket price and its tax, nothing more')}
          </div>
        </>
      )}

      {/* The real hype control — cooldown, optimistic count, the same endpoint
          and window as everywhere else. The reference's caption ("one hype per
          show") is the button's own behaviour, so the component says it. */}
      {show.status !== 'DRAFT' && (
        <div style={{ margin: '14px 0 4px' }}>
          <HypeButton
            entityLabel="show"
            initialCount={show.hypeCount}
            lastHypedAt={userShowHype?.createdAt.toISOString() ?? null}
            targetId={show.id}
            targetType="show"
          />
          {canPublicShareShow(show) && <PublicShareButton path={`/shows/${show.slug}`} title={show.title} />}
          {query?.from === 'listen' && await canSavePublicListenShow(show.id).catch(() => false) && <div id="save-show"><NightOutSave showId={show.id} /></div>}
        </div>
      )}

      {/* THE SAME PAYMENT GATE THE PUBLIC COPY HAS, and it was missing here.
          `/shows/[slug]` renders an honest "Paid tickets · Coming soon" notice
          when `isPaymentProcessingConfigured()` is false; this copy rendered
          the whole purchase form regardless. The purchase route refuses that
          state with 503 `TICKET_PAYMENTS_DISABLED`, so a member picked a
          quantity, pressed Buy and got an error — and this is the SIGNED-IN
          shell, so it was every real member seeing the broken half while only
          logged-out visitors saw the honest one. Same shape as the
          `ticketingOpensAt` bug of 2026-09-03, and the same disagreement
          `show-detail.ts` exists to prevent. `wiring-guards.test.ts` now
          asserts both pages consult this. */}
      {show.isTicketed && venue && show.headlinerProfile && !paymentsReady ? (
        <div className="mmm-empty">
          <strong style={{ display: 'block', marginBottom: 6 }}>{t('mmmShowPane.paidComingSoon', 'Paid tickets · Coming soon')}</strong>
          {t('mmmShowPane.paidComingSoonBodyNet', 'Ticket sales have not opened on iHYPE yet. When they do, you pay the face value and its tax, nothing more.')}
        </div>
      ) : null}

      {show.isTicketed && venue && show.headlinerProfile && paymentsReady ? (
        <div className="mmm-show-sale">
          <TicketSaleCard
            heading="Tickets"
            affiliatePromoterProfileId={affiliatePromoter?.id ?? null}
            artistName={show.headlinerProfile.name}
            currentFan={
              currentFan?.role === 'FAN'
                ? {
                    name: currentFan.name,
                    email: currentFan.email ?? '',
                    hasStoredPaymentToken: Boolean(currentFan.storedPaymentTokenRef),
                    storedPaymentTokenBrand: currentFan.storedPaymentTokenBrand,
                    storedPaymentTokenLast4: currentFan.storedPaymentTokenLast4,
                  }
                : null
            }
            showId={show.id}
            showSlug={show.slug}
            ticketCapacity={show.ticketCapacity}
            ticketPriceCents={show.ticketPriceCents}
            ticketingOpen={ticketingOpen}
            venuePaymentReady={Boolean(venue.stripeConnectOnboarded)}
            ticketingOpensAtLabel={agreementReady && show.ticketingOpensAt ? formatShowTime(show.ticketingOpensAt, locale, show.timeZone) : null}
            ticketsSoldCount={show.ticketsSoldCount}
            title={show.title}
            venueLocation={{
              postalCode: venue.postalCode,
              stateRegion: venue.stateRegion,
              country: venue.country,
            }}
            venueTaxRatePpm={venue.ticketTaxRatePpm}
            venueName={venue.name}
          />
        </div>
      ) : (
        <p className="mmm-me-note">
          This show is not selling tickets on iHYPE.
        </p>
      )}

    </div>
  );
}
