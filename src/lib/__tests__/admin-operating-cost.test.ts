import { describe, expect, it } from 'vitest';
import { parseOperatingCost } from '../admin-operating-cost';

const now = new Date('2027-01-15T00:00:00.000Z');
const valid = { basis: 'verified-actual', month: '2026-12', currency: 'USD', amountCents: 1250, activeMembers: 5, verifiedAt: '2027-01-03T12:00:00.000Z' };
const parse = (overrides: Record<string, unknown> = {}) => parseOperatingCost(JSON.stringify({ ...valid, ...overrides }), now);
describe('verified monthly operating cost', () => {
  it('uses a closed-month contemporaneous aggregate and never a live estimate', () => {
    expect(parse()).toMatchObject({ month: '2026-12', costPerActiveCents: 250 });
    expect(parse({ amountCents: 0 })).toMatchObject({ costPerActiveCents: 0 });
    expect(parse({ activeMembers: 0 })).toMatchObject({ costPerActiveCents: null });
    expect(parseOperatingCost(undefined, now)).toBeNull();
    expect(parseOperatingCost('{', now)).toBeNull();
  });
  it.each([
    { basis: 'estimate' }, { month: '2027-01' }, { month: '2026-11' }, { currency: 'EUR' },
    { amountCents: -1 }, { amountCents: 1.25 }, { amountCents: null }, { amountCents: '100' },
    { activeMembers: undefined }, { activeMembers: -1 }, { activeMembers: 0.5 }, { activeMembers: 1e20 },
    { verifiedAt: '2026-12-31T23:59:59.000Z' }, { verifiedAt: '2027-01-16T00:00:00.000Z' }, { verifiedAt: '2027-01-03' },
  ])('rejects stale, incomplete, mismatched or unverified snapshot: %j', (invalid) => {
    expect(parse(invalid)).toBeNull();
  });
});
