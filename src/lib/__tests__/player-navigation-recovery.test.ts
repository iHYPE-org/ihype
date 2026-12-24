import { describe, expect, it } from 'vitest';
import { matchesPlayerNavigationRecovery, recoverySeek } from '@/lib/player-navigation-recovery';

describe('navigation rescue seek', () => {
  const marker = { memberId: 'member', trackId: 'track', path: '/app/me', at: 10_000, seconds: 12 };
  it('requires the same member, track, destination and short lived marker', () => {
    expect(matchesPlayerNavigationRecovery(marker, 'member', 'track', '/app/me', 11_000)).toBe(true);
    expect(matchesPlayerNavigationRecovery(marker, 'other', 'track', '/app/me', 11_000)).toBe(false);
    expect(matchesPlayerNavigationRecovery(marker, 'member', 'other', '/app/me', 11_000)).toBe(false);
    expect(matchesPlayerNavigationRecovery(marker, 'member', 'track', '/app/map', 11_000)).toBe(false);
    expect(matchesPlayerNavigationRecovery(marker, 'member', 'track', '/app/me', 26_000)).toBe(false);
    expect(matchesPlayerNavigationRecovery(marker, 'member', 'track', '/app/me', 9_999)).toBe(false);
  });
  it('clamps to a real finite duration and refuses invalid metadata', () => {
    expect(recoverySeek(12, 30)).toBe(12);
    expect(recoverySeek(200, 30)).toBe(29.95);
    expect(recoverySeek(12, Infinity)).toBeNull();
    expect(recoverySeek(-1, 30)).toBeNull();
  });
});
