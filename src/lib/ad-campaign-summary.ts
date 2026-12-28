import { sponsorshipRefundableCents, STRIPE_MINIMUM_CHARGE_CENTS } from '@/lib/ad-settlement-plan';

export type CampaignReportRow = {
  pricingModel: string;
  status: string;
  budgetCents: number;
  spentCents: number;
  impressions: number;
  authorizedAt: Date | null;
  settledAt: Date | null;
  refundedCents: number | null;
  runDays: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
  audioUrl: string | null;
};

export function projectedCancellationRefund(c: CampaignReportRow, now: Date): number | null {
  // An unpaid quote is not money to refund. Unknown legacy dates are not zero.
  if (!c.authorizedAt || c.settledAt || !['APPROVED', 'PAUSED'].includes(c.status)) return null;
  // Legacy margin is the unused quote, not a promise of a cash refund;
  // the owner action displays unknown until actual settlement.
  if (c.pricingModel === 'METERED') return Math.max(0, c.budgetCents - Math.min(c.spentCents, c.budgetCents));
  if (c.pricingModel !== 'SPONSORSHIP' || !c.runDays || c.runDays < 1 || !c.endsAt) return null;
  const refund = sponsorshipRefundableCents({ paidCents: c.budgetCents, runDays: c.runDays, endsAt: c.endsAt, now });
  return refund < STRIPE_MINIMUM_CHARGE_CENTS ? 0 : refund;
}

// Matches the serving eligibility in ad-clip-selection, not a prediction that
// an eligible campaign actually reached a listener.
export function campaignEligibleForRotation(c: CampaignReportRow, now: Date): boolean {
  return c.status === 'APPROVED' && Boolean(c.audioUrl)
    && (!c.startsAt || c.startsAt <= now) && (!c.endsAt || c.endsAt >= now)
    && (c.pricingModel !== 'METERED' || c.budgetCents === 0 || c.spentCents < c.budgetCents);
}

export function summarizeAdCampaigns(campaigns: CampaignReportRow[], now: Date) {
  const sponsorships = campaigns.filter(c => c.pricingModel === 'SPONSORSHIP');
  const metered = campaigns.filter(c => c.pricingModel === 'METERED');
  const settled = campaigns.filter(c => c.settledAt !== null);
  const meteredSpend = metered.reduce((n, c) => n + Math.max(0, Math.min(c.spentCents, c.budgetCents)), 0);
  const meteredImpressions = metered.reduce((n, c) => n + c.impressions, 0);
  const paidRunning = (rows: CampaignReportRow[]) => rows.filter(c => c.authorizedAt && !c.settledAt && ['APPROVED', 'PAUSED'].includes(c.status));
  const totalProjected = (rows: CampaignReportRow[]) => {
    const projections = paidRunning(rows).map(c => projectedCancellationRefund(c, now));
    return projections.some(n => n === null) ? null : projections.reduce<number>((n, val) => n + (val ?? 0), 0);
  };
  return {
    sponsorshipCount: sponsorships.length,
    meteredCount: metered.length,
    sponsorshipPaidCents: sponsorships.reduce((n, c) => n + (c.authorizedAt ? c.budgetCents : 0), 0),
    meteredSpendCents: meteredSpend,
    meteredCpmCents: meteredImpressions > 0 ? (meteredSpend / meteredImpressions) * 1000 : null,
    reportedImpressions: campaigns.reduce((n, c) => n + c.impressions, 0),
    eligibleCount: campaigns.filter(c => campaignEligibleForRotation(c, now)).length,
    reviewCount: campaigns.filter(c => c.status === 'PENDING').length,
    awaitingPaymentCount: campaigns.filter(c => c.status === 'AWAITING_PAYMENT').length,
    meteredRunningCount: paidRunning(metered).length,
    sponsorshipRunningCount: paidRunning(sponsorships).length,
    meteredRefundableCents: totalProjected(metered),
    sponsorshipRefundableCents: totalProjected(sponsorships),
    settledCount: settled.length,
    // Any older settled row that lacks a refund amount makes the total unknown.
    refundedCents: settled.some(c => c.refundedCents === null) ? null : settled.reduce((n, c) => n + (c.refundedCents ?? 0), 0),
  };
}
