import { describe, expect, it } from 'vitest';
import { campaignEligibleForRotation, projectedCancellationRefund, summarizeAdCampaigns, type CampaignReportRow } from '@/lib/ad-campaign-summary';

const now = new Date('2026-12-24T12:00:00Z');
const paid = new Date('2026-12-09T12:00:00Z');
const ends = new Date('2027-01-08T12:00:00Z');
function row(overrides: Partial<CampaignReportRow> = {}): CampaignReportRow {
  return {
    pricingModel: 'SPONSORSHIP', status: 'APPROVED', budgetCents: 2500, spentCents: 0, impressions: 7,
    authorizedAt: paid, settledAt: null, refundedCents: null, runDays: 30, startsAt: paid, endsAt: ends,
    audioUrl: '/cdn/ads/fixture.wav', ...overrides,
  };
}

describe('advertiser readiness reporting', () => {
  it('separates paid fixed sponsorships, unpaid quotes, measured legacy spend and delivery', () => {
    const summary = summarizeAdCampaigns([
      row(),
      row({ status: 'AWAITING_PAYMENT', budgetCents: 6000, authorizedAt: null, impressions: 0, startsAt: null, endsAt: null }),
      row({ pricingModel: 'METERED', budgetCents: 1000, spentCents: 18, impressions: 2 }),
      row({ status: 'PENDING', authorizedAt: null, impressions: 0, startsAt: null, endsAt: null }),
    ], now);
    expect(summary).toMatchObject({
      sponsorshipPaidCents: 2500, sponsorshipCount: 3, meteredCount: 1, meteredSpendCents: 18,
      meteredCpmCents: 9000, reportedImpressions: 9,
      eligibleCount: 2, reviewCount: 1, awaitingPaymentCount: 1,
      sponsorshipRefundableCents: 1250, meteredRefundableCents: 982,
    });
  });

  it('never interprets an unpaid quote, unknown term or historical missing refund as zero', () => {
    expect(projectedCancellationRefund(row({ authorizedAt: null, status: 'AWAITING_PAYMENT' }), now)).toBeNull();
    expect(projectedCancellationRefund(row({ runDays: null }), now)).toBeNull();
    expect(projectedCancellationRefund(row({ endsAt: null }), now)).toBeNull();
    const summary = summarizeAdCampaigns([
      row({ runDays: null }),
      row({ status: 'CANCELLED', settledAt: now, refundedCents: null }),
      row({ status: 'CANCELLED', settledAt: now, refundedCents: 700 }),
    ], now);
    expect(summary.sponsorshipRefundableCents).toBeNull();
    expect(summary.refundedCents).toBeNull();
    expect(summary.settledCount).toBe(2);
    expect(summarizeAdCampaigns([row({ status: 'CANCELLED', settledAt: now, refundedCents: 0 })], now).refundedCents).toBe(0);
  });

  it('counts eligibility, not guaranteed playback, and applies the metered cap only to legacy ads', () => {
    expect(campaignEligibleForRotation(row({ audioUrl: null }), now)).toBe(false);
    expect(campaignEligibleForRotation(row({ status: 'PAUSED' }), now)).toBe(false);
    expect(campaignEligibleForRotation(row({ endsAt: paid }), now)).toBe(false);
    expect(campaignEligibleForRotation(row({ pricingModel: 'METERED', spentCents: 2500 }), now)).toBe(false);
    expect(campaignEligibleForRotation(row({ spentCents: 2500 }), now)).toBe(true);
    expect(summarizeAdCampaigns([row({ pricingModel: 'METERED', impressions: 0 })], now).meteredCpmCents).toBeNull();
  });
});
