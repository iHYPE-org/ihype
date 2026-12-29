import { db } from '@/lib/db';
import { payoutHoldEndsAt, stalledPayoutWhere } from '@/lib/payout-release';

/**
 * Everything on the platform that is waiting on a human.
 *
 * The problem this solves: the work an admin owes the platform was scattered
 * across six pages with no single place that said "here is what is overdue".
 * Verifications sat in /admin/review?tab=verifications, moderation in
 * /admin/moderation, ad approvals in /admin/ads, support in a section halfway
 * down /admin, feature requests in /admin/feedback, and stalled payouts
 * nowhere at all. Finding out whether anything needed doing meant visiting all
 * of them.
 *
 * Each queue carries the promise the product makes about it, so "overdue"
 * means something specific rather than "looks like a lot". The verification
 * SLA is not invented here — all three onboarding wizards tell applicants
 * "Reviewed within 48 hours".
 */

export type WorkbenchQueue = {
  id: string;
  label: string;
  /** What a human does with these, in a few words. */
  detail: string;
  count: number;
  href: string;
  /** Age of the oldest waiting item, in hours. Null when the queue is empty. */
  oldestHours: number | null;
  /** Hours after which an item in this queue is late. Null = no stated SLA. */
  slaHours: number | null;
  /** True when the oldest item has been waiting past slaHours. */
  overdue: boolean;
};

function hoursSince(date: Date | null | undefined): number | null {
  if (!date) return null;
  return Math.max(0, (Date.now() - date.getTime()) / 36e5);
}

function build(
  id: string,
  label: string,
  detail: string,
  href: string,
  count: number,
  oldest: Date | null | undefined,
  slaHours: number | null,
): WorkbenchQueue {
  const oldestHours = count > 0 ? hoursSince(oldest) : null;
  return {
    id,
    label,
    detail,
    count,
    href,
    oldestHours,
    slaHours,
    overdue: Boolean(slaHours && oldestHours !== null && oldestHours > slaHours),
  };
}

export async function getWorkbenchQueues(): Promise<WorkbenchQueue[]> {
  /* One clock for every queue in this board, so two rows cannot straddle a
     boundary and disagree about the same instant. */
  const now = new Date();
  // Every query is independently guarded. A workbench that renders nothing
  // because one count threw would be worse than one that renders a zero: the
  // admin would conclude there was no work rather than that the page broke.
  const [
    verifications,
    oldestVerification,
    reports,
    oldestReport,
    heldTracks,
    oldestHeldTrack,
    support,
    oldestSupport,
    ads,
    oldestAd,
    feedback,
    oldestFeedback,
    stalledPayouts,
    oldestPayout,
  ] = await Promise.all([
    // Only real submissions. verificationRequested is false on the profiles
    // that registration used to auto-stamp PENDING at signup, which had no
    // evidence attached and nothing for a reviewer to act on.
    db.profile.count({ where: { verificationStatus: 'PENDING', verificationRequested: true } }).catch(() => 0),
    db.profile.findFirst({
      where: { verificationStatus: 'PENDING', verificationRequested: true },
      orderBy: { verificationSubmittedAt: 'asc' },
      select: { verificationSubmittedAt: true },
    }).catch(() => null),

    db.contentReport.count({ where: { status: 'OPEN' } }).catch(() => 0),
    db.contentReport.findFirst({
      where: { status: 'OPEN' },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }).catch(() => null),

    // A subset of the above, surfaced separately because it is the only
    // queue where a delay withholds something from its own owner: a flagged
    // track is stored but unpublished until someone clears it. It needs its
    // own oldest-item query — reusing the all-reports one would date this
    // queue by an unrelated report and could show it overdue when no track
    // has been waiting at all.
    db.contentReport.count({ where: { status: 'OPEN', targetType: 'track' } }).catch(() => 0),
    db.contentReport.findFirst({
      where: { status: 'OPEN', targetType: 'track' },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }).catch(() => null),

    db.supportRequest.count({ where: { status: 'OPEN' } }).catch(() => 0),
    db.supportRequest.findFirst({
      where: { status: 'OPEN' },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }).catch(() => null),

    db.ad.count({ where: { status: 'PENDING' } }).catch(() => 0),
    db.ad.findFirst({
      where: { status: 'PENDING' },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }).catch(() => null),

    db.featureRequest.count({ where: { status: { in: ['open', 'pending_review'] } } }).catch(() => 0),
    db.featureRequest.findFirst({
      where: { status: { in: ['open', 'pending_review'] } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true },
    }).catch(() => null),

    /* MONEY THAT SHOULD ALREADY HAVE MOVED — AND THIS QUEUE USED TO BE
       OVERDUE BY CONSTRUCTION (2026-09-15).
       It counted every PENDING entry on an ENDED show against a 24-hour
       promise, while `triggerShowPayouts()` deliberately holds a payable
       PAYOUT_HOLD_DAYS past the show's START (2026-08-27, so a card dispute
       has something left to reverse). So every payable was "overdue" from the
       moment its show ended, for at least ten days, by design — on the board
       the workbench sorts WORST FIRST, which put a queue that cries wolf
       permanently at the top of the operator's screen.
       It also aged from `createdAt`, the moment the ticket was BOUGHT, so a
       ticket sold three months ahead read ninety days overdue on the day the
       show ended.
       Now: only entries the cron would actually pay on its next run — past
       the hold, and a category a Stripe transfer can carry (a TAX_* entry is
       manual remittance by design and is never stalled) — aged from when the
       hold lifted rather than from the sale. 24 hours is the right promise
       against that window, because the payout cron runs daily. */
    db.accountsPayableEntry.count({
      where: stalledPayoutWhere(now),
    }).catch(() => 0),
    db.accountsPayableEntry.findFirst({
      where: stalledPayoutWhere(now),
      orderBy: { show: { startsAt: 'asc' } },
      select: { show: { select: { startsAt: true } } },
    }).catch(() => null),

  ]);

  return [
    build(
      'verifications',
      'Identity verifications',
      'Applicants who submitted proof and are waiting to be approved or rejected',
      '/admin/review?tab=verifications',
      verifications,
      oldestVerification?.verificationSubmittedAt,
      // The number all three onboarding wizards promise applicants.
      48,
    ),
    build(
      'held-tracks',
      'Held tracks',
      'Uploads our scan flagged — they stay off the artist’s page until cleared',
      '/admin/moderation?type=track',
      heldTracks,
      oldestHeldTrack?.createdAt,
      48,
    ),
    build(
      'moderation',
      'Moderation reports',
      'Reported content and auto-flags across tracks, profiles, comments and shows',
      '/admin/moderation',
      reports,
      oldestReport?.createdAt,
      72,
    ),
    build(
      'ads',
      'Ad campaigns',
      'Spots vetting could not clear on its own — approving one authorises the budget',
      '/admin/ads',
      ads,
      oldestAd?.createdAt,
      48,
    ),
    build(
      'support',
      'Support & privacy requests',
      'Includes GDPR/CCPA requests, which carry a 30-day statutory deadline',
      '/admin#support-requests',
      support,
      oldestSupport?.createdAt,
      // Not the statutory 30 days: a request that has sat a week is already a
      // problem, and a deadline you only notice on day 29 is not a deadline.
      168,
    ),
    build(
      'payouts',
      'Stalled payouts',
      'Payable entries the payout run should have cleared — past the dispute hold and still unpaid',
      '/admin/finance',
      stalledPayouts,
      // Age from when the hold lifted, not from when the ticket was sold.
      oldestPayout?.show ? payoutHoldEndsAt(oldestPayout.show.startsAt) : undefined,
      24,
    ),
    build(
      'feedback',
      'Feature requests',
      'Community submissions awaiting a response or a roadmap decision',
      '/admin/feedback',
      feedback,
      oldestFeedback?.createdAt,
      null,
    ),
  ];
}

/**
 * Urgency order: overdue first, then anything with work in it, then clear
 * queues — and within each band, longest-waiting first. Clear queues are kept
 * in the list rather than filtered out, because a missing row and a row
 * reading zero look identical to someone scanning the page, and only one of
 * them means "nothing to do".
 */
export function orderByUrgency(queues: WorkbenchQueue[]): WorkbenchQueue[] {
  return [...queues].sort((a, b) => {
    if (a.overdue !== b.overdue) return a.overdue ? -1 : 1;
    if ((a.count > 0) !== (b.count > 0)) return a.count > 0 ? -1 : 1;
    return (b.oldestHours ?? 0) - (a.oldestHours ?? 0);
  });
}

/** Formats an age for display: "3h", "2d", "just now". */
export function formatAge(hours: number | null): string {
  if (hours === null) return '';
  if (hours < 1) return 'just now';
  if (hours < 24) return `${Math.floor(hours)}h`;
  return `${Math.floor(hours / 24)}d`;
}
