import { describe, expect, it } from 'vitest';
import { communityQuarter, canAggregateSuggestion } from '../community-quarter';

describe('quarterly community suggestions', () => {
  it('uses UTC calendar boundaries and rolls Q4 into Q1', () => {
    const q = communityQuarter(new Date('2026-12-31T23:59:59Z'));
    expect(q.label).toBe('2026-Q4');
    expect(q.end.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(communityQuarter(q.end).label).toBe('2027-Q1');
  });
  it('keeps current-quarter suggestions private until the next cycle', () => {
    const now = new Date('2027-04-01T00:00:00Z');
    expect(canAggregateSuggestion(new Date('2027-03-31T23:59:59Z'), now)).toBe(true);
    expect(canAggregateSuggestion(now, now)).toBe(false);
  });
});
