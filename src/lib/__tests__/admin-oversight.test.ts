import { describe, expect, it } from 'vitest';
import { forecastTrackBytes60d, prioritizeReviewQueues, queueAgeHours, queueStatus, type ReviewQueue } from '@/lib/admin-oversight';

const now = new Date('2026-12-24T12:00:00Z');
const queue = (label: string, count: number | null, age: number | null, priority = 1): ReviewQueue => ({
  label, count, owner: 'Ops', href: '/admin', priority, oldest: age === null ? null : new Date(now.getTime() - age * 3600000), targetHours: 48,
});

describe('admin oversight evidence', () => {
  it('keeps unread values distinct from clear queues and sorts overdue before waiting', () => {
    const rows = [queue('clear', 0, null), queue('waiting', 1, 12), queue('overdue', 1, 72), queue('unknown', null, null)];
    expect(prioritizeReviewQueues(rows, now).map(row => row.label)).toEqual(['unknown', 'overdue', 'waiting', 'clear']);
    expect(queueStatus(rows[0], now)).toBe('Clear');
    expect(queueStatus(rows[3], now)).toBe('Unverified');
    expect(queueStatus(queue('no-age', 1, null), now)).toBe('Waiting · age unknown');
    expect(queueAgeHours(rows[2], now)).toBe(72);
  });

  it('handles zero and missing usage without pretending the forecast is billing', () => {
    expect(forecastTrackBytes60d(null)).toBeNull();
    expect(forecastTrackBytes60d(-1)).toBeNull();
    expect(forecastTrackBytes60d(0)).toBe(0);
    expect(forecastTrackBytes60d(123)).toBe(246);
  });
});
