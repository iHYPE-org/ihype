import { formatDate } from '@/lib/format-locale';
import { payoutHoldEndsAt } from '@/lib/payout-release';
import { nextActSettlement } from '@/lib/venue-settlement-due';
import type { Locale } from '@/lib/i18n/locales';
import { db } from '@/lib/db';
import { getProfileInsights } from '@/lib/profile-insights';

export type VenueDashboardActivity = {
  id: string;
  text: string;
  at: Date;
  color: string;
};

export type VenueDashboardShow = {
  id: string;
  slug: string;
  title: string;
  startsAt: Date;
  /** The venue's clock — see `formatDoorTime()`. */
  timeZone: string | null;
  ticketsSoldCount: number;
  ticketCapacity: number | null;
  isTicketed: boolean;
  status: string;
};

export type VenueDashboardData = {
  showsBookedCount: number;
  upcomingShowsCount: number;
  pendingBookingRequestCount: number;
  ticketsSoldAllTime: number;
  /**
   * The venue's share of every CAPTURED order this calendar month — money
   * EARNED, not money received. It is deliberately NOT the artist dashboard's
   * quantity, which sums RELEASED payables; see the comment at the sum.
   */
  thisMonthEarningsCents: number;
  /** `dateLabel` is the formatted date alone; the page writes the sentence around it ("After … show ends"), so the words come from the dictionary. */
  nextPayout: { dateLabel: string; amountCents?: number; estimated: boolean } | null;
  /**
   * What the venue OWES its acts under their signed split agreements, and the
   * soonest settlement date it is due by (`venue-settlement-due.ts`). This is
   * the card since 2026-09-29; `nextPayout` above is the legacy payables the
   * cron issues for orders sold under the older modes, drawn only when one
   * exists and nothing is owed.
   */
  nextSettlement: { dateLabel: string; owedCents: number; shows: number } | null;
  upcomingShows: VenueDashboardShow[];
  activity: VenueDashboardActivity[];
  nextScannableShowSlug: string | null;
};

const ACTIVITY_LIMIT = 6;
const UPCOMING_LIMIT = 5;
const PROMOTER_WINDOW_DAYS = 7;
// Matches the "0 13 * * *" show-payouts cron entry in wrangler.cron.toml —
// the real, only schedule that ever releases a PENDING AccountsPayableEntry.
const PAYOUT_CRON_HOUR_UTC = 13;

function nextCronRun(from: Date): Date {
  const next = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), PAYOUT_CRON_HOUR_UTC, 0, 0));
  if (next <= from) next.setUTCDate(next.getUTCDate() + 1);
  return next;
}

/**
 * Owner-only aggregate data for the Venue Dashboard hub. Every number here is
 * a real Prisma query result — no projections, no placeholders. "This
 * month's earnings" is summed directly from TicketOrder.venuePayoutCents
 * (the venue's stored share for each captured order — the WHOLE face value
 * under VENUE_KEEPS_ALL since 2026-09-27, before it pays its acts; a fixed
 * percentage of the net under the older modes), not
 * derived from getProfileInsights' ticketRevenueCents — that field is gross
 * ticket-order revenue across all three payout parties, so treating it as
 * "the venue's share" would misrepresent the number. getProfileInsights is
 * still reused here for pendingBookingRequestCount and all-time ticketsSold.
 */
export async function getVenueDashboardData(profileId: string, locale: Locale): Promise<VenueDashboardData> {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const promoterWindowStart = new Date(now.getTime() - PROMOTER_WINDOW_DAYS * 24 * 60 * 60 * 1000);

  const [insights, shows, pendingPayoutEntries, recentBookingRequests, promoterOrders] = await Promise.all([
    getProfileInsights(profileId, 'VENUE'),
    db.show.findMany({
      where: { venueProfileId: profileId },
      select: {
        id: true,
        slug: true,
        title: true,
        startsAt: true,
        timeZone: true,
        status: true,
        isTicketed: true,
        ticketsSoldCount: true,
        ticketCapacity: true,
        headlinerProfile: { select: { name: true } },
        ticketOrders: {
          where: { status: 'CAPTURED' },
          select: { venuePayoutCents: true, createdAt: true, subtotalCents: true, settlementMode: true, artistPayoutCents: true },
        },
        splitAgreements: {
          where: { supersededAt: null },
          select: { splitPercent: true, payment: { select: { paidMarkedAt: true, artistConfirmedAt: true } } },
        },
      },
      orderBy: { startsAt: 'asc' },
    }),
    db.accountsPayableEntry.findMany({
      where: { profileId, category: 'VENUE_PAYOUT', status: 'PENDING' },
      select: { amountCents: true, show: { select: { status: true, startsAt: true, endsAt: true } } },
    }),
    db.bookingRequest.findMany({
      where: { toProfileId: profileId },
      orderBy: { updatedAt: 'desc' },
      take: ACTIVITY_LIMIT * 2,
      select: {
        id: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        fromUser: { select: { name: true, username: true } },
      },
    }),
    db.ticketOrder.findMany({
      where: {
        show: { venueProfileId: profileId },
        affiliatePromoterProfileId: { not: null },
        status: 'CAPTURED',
        createdAt: { gte: promoterWindowStart },
      },
      select: { quantity: true },
    }),
  ]);

  const upcomingShows = shows.filter((s) => s.status === 'LIVE' || s.startsAt >= now);

  /* EARNED, NOT RECEIVED — AND THE ARTIST DASHBOARD'S "This Month" IS THE
     OPPOSITE QUANTITY UNDER THE SAME LABEL.

     `getArtistDashboardStats` sums RELEASED `AccountsPayableEntry` rows paid
     this month; this sums the venue's split of every CAPTURED order placed
     this month. So one sold-out Saturday reads banked here and $0.00 to the
     act, for ten days, with both cards labelled "This Month" and both
     sub-lines reading "Your … share · $0 iHYPE fee". Two owners of one event
     compare notes and neither card says why they disagree.

     THE ARITHMETIC IS NOT THE THING TO NORMALISE, and that is the trap worth
     recording: a venue on `VENUE_DIRECT` is the merchant on its own shows, so
     its share never becomes a payable at all (`buildPayableEntries`'s
     `venueIsMerchant`). Summing RELEASED rows here would read $0.00 for a
     venue holding the money in its own Stripe balance. The asymmetry is what
     the settlement modes actually do; what was wrong is that neither card
     said which quantity it was showing. Both sub-lines name it now, under
     RENAMED keys, because changing the English under a live key leaves eleven
     dictionaries translating the retired sentence. */
  let thisMonthEarningsCents = 0;
  for (const s of shows) {
    for (const order of s.ticketOrders) {
      if (order.createdAt >= monthStart) thisMonthEarningsCents += order.venuePayoutCents;
    }
  }

  /* THE COMMENT THIS REPLACES SAID A PENDING ENTRY FOR AN ENDED SHOW IS
     "released on the next daily payout cron run", AND PROMISED THAT DATE WITH
     `estimated: false`. `triggerShowPayouts()` also requires the show to have
     started at least PAYOUT_HOLD_DAYS ago (2026-08-27, so a card dispute
     arriving the next morning has something left to reverse), so a venue whose
     show closed last night read a payout date nine days early, flagged as not
     an estimate. The hold is the arithmetic; `payout-release.ts` owns it and
     the cron reads the same constant. Still an estimate in the honest sense —
     the cron also skips a payee with no Connect account — which is why the
     ENDED branch no longer claims otherwise. */
  const endedPending = pendingPayoutEntries.filter((e) => e.show.status === 'ENDED');
  const futurePending = pendingPayoutEntries.filter((e) => e.show.status !== 'ENDED');

  let nextPayout: VenueDashboardData['nextPayout'] = null;
  if (endedPending.length > 0) {
    const amountCents = endedPending.reduce((sum, e) => sum + e.amountCents, 0);
    // The soonest entry whose hold has lifted decides; one still inside it
    // cannot be paid by the next run however recently the show ended.
    const releaseAt = endedPending.reduce<Date | null>((min, e) => {
      const d = payoutHoldEndsAt(e.show.startsAt);
      return !min || d < min ? d : min;
    }, null);
    const dueAt = releaseAt && releaseAt > now ? releaseAt : nextCronRun(now);
    nextPayout = {
      dateLabel: formatDate(locale, dueAt, { month: 'short', day: 'numeric' }),
      amountCents,
      estimated: true,
    };
  } else if (futurePending.length > 0) {
    const soonest = futurePending.reduce<Date | null>((min, e) => {
      const d = payoutHoldEndsAt(e.show.startsAt);
      return !min || d < min ? d : min;
    }, null);
    if (soonest) {
      nextPayout = {
        dateLabel: formatDate(locale, soonest, { month: 'short', day: 'numeric' }),
        estimated: true,
      };
    }
  }

  const due = nextActSettlement(shows.map((s) => ({ startsAt: s.startsAt, agreements: s.splitAgreements, orders: s.ticketOrders })));
  const nextSettlement = due
    ? { dateLabel: formatDate(locale, due.dueAt, { month: 'short', day: 'numeric' }), owedCents: due.owedCents, shows: due.shows }
    : null;

  const activity: VenueDashboardActivity[] = [];
  for (const r of recentBookingRequests) {
    const name = r.fromUser.name ?? r.fromUser.username ?? 'A fan';
    if (r.status === 'accepted') {
      activity.push({ id: r.id, text: `${name}'s booking request was accepted`, at: r.updatedAt, /* No fallback: `--role-venue` is defined, and `#22e5d4` is its
         pre-console value — a fallback nobody reaches is a retired colour
         waiting for the day the token is renamed. */
        color: 'var(--role-venue)' });
    } else if (r.status === 'declined') {
      activity.push({ id: r.id, text: `Booking request from ${name} was declined`, at: r.updatedAt, color: 'var(--ink-a50)' });
    } else {
      activity.push({ id: r.id, text: `New booking request from ${name}`, at: r.createdAt, color: 'var(--accent)' });
    }
  }

  const promoterTicketsSold = promoterOrders.reduce((sum, o) => sum + o.quantity, 0);
  if (promoterTicketsSold > 0) {
    activity.push({
      id: 'promoter-sales',
      text: `${promoterTicketsSold} ticket${promoterTicketsSold === 1 ? '' : 's'} sold via promoter HYPE Links this week`,
      at: now,
      /* `--role-fan`, not `#b983ff`: that hex is the DS8 violet the console
         conversion replaced, so this dot has been painting a retired palette's
         colour on a cream ground. A stale literal keeps the old value forever
         and looks correct beside the tokens around it. */
      color: 'var(--role-fan)',
    });
  }

  activity.sort((a, b) => b.at.getTime() - a.at.getTime());

  const nextScannable = upcomingShows.find((s) => s.isTicketed);

  return {
    showsBookedCount: shows.length,
    upcomingShowsCount: upcomingShows.length,
    pendingBookingRequestCount: insights.bookingRequests.pending,
    ticketsSoldAllTime: insights.ticketsSold ?? 0,
    thisMonthEarningsCents,
    nextPayout,
    nextSettlement,
    upcomingShows: upcomingShows.slice(0, UPCOMING_LIMIT).map((s) => ({
      id: s.id,
      slug: s.slug,
      title: s.headlinerProfile?.name ?? s.title,
      startsAt: s.startsAt,
      timeZone: s.timeZone,
      ticketsSoldCount: s.ticketsSoldCount,
      ticketCapacity: s.ticketCapacity,
      isTicketed: s.isTicketed,
      status: s.status,
    })),
    activity: activity.slice(0, ACTIVITY_LIMIT),
    nextScannableShowSlug: nextScannable?.slug ?? null,
  };
}
