import { describe, expect, it } from 'vitest';
import { buildGuide, guideHiddenKey, guideSeenKey, guideProgress, orderedGuides, type GuideSummary } from '@/lib/getting-started';

const base: GuideSummary = {
  role: 'ARTIST',
  profile: { id: 'p1', slug: 'the-band', name: 'The Band' },
  hasPhoto: false,
  hasBio: false,
  trackCount: 0,
  verificationStatus: 'UNVERIFIED',
  hasVenueDetails: false,
  payoutsReady: false,
  payoutMethodSet: false,
  showCount: 0,
  onboarded: false,
};

describe('buildGuide', () => {
  it('gives a fan seven tips with no ticks, and no wizard', () => {
    const guide = buildGuide({ ...base, role: 'FAN', profile: null });
    expect(guide.role).toBe('FAN');
    expect(guide.wizardHref).toBeNull();
    expect(guide.steps.map((s) => s.id)).toEqual(['fan-listen', 'fan-map', 'fan-hype', 'fan-share', 'fan-tickets', 'fan-quiz', 'fan-experience']);
    expect(guide.steps.every((s) => s.done === null)).toBe(true);
    expect(guideProgress(guide)).toEqual({ done: 0, total: 0 });
  });

  it('links an artist straight into the editor section for each step', () => {
    const guide = buildGuide(base);
    expect(guide.steps.map((s) => [s.id, s.href])).toEqual([
      ['artist-about', '/app/me/profiles?profile=p1&editor=about'],
      ['creator-verification', '/verify?profileId=p1'],
      ['artist-track', '/app/me/profiles?profile=p1&editor=media'],
      ['artist-payouts', '/app/me/payouts?tab=settings'],
      ['artist-show', '/app/me/events/new?artist=p1'],
      ['artist-workspace', '/app/me/profiles?profile=p1&workspace=dashboard'],
    ]);
    expect(guide.wizardHref).toBe('/app/me/artists/the-band/onboarding');
  });

  it('ticks steps off from the facts, and needs BOTH photo and bio for the first', () => {
    const half = buildGuide({ ...base, hasPhoto: true });
    expect(half.steps[0].done).toBe(false);
    const guide = buildGuide({ ...base, hasPhoto: true, hasBio: true, trackCount: 2, verificationStatus: 'VERIFIED', payoutMethodSet: true, showCount: 1, onboarded: true });
    expect(guide.steps.filter((s) => s.done !== null).every((s) => s.done)).toBe(true);
    expect(guide.steps.at(-1)?.done).toBeNull();
    expect(guideProgress(guide)).toEqual({ done: 5, total: 5 });
    expect(guide.wizardHref).toBeNull();
  });

  it('ticks an artist’s payout step on where it gets paid, never on Stripe', () => {
    expect(buildGuide({ ...base, payoutsReady: true }).steps[3].done).toBe(false);
    expect(buildGuide({ ...base, payoutMethodSet: true }).steps[3].done).toBe(true);
  });

  it('keeps the venue payout step on Stripe', () => {
    const venue = { ...base, role: 'VENUE' as const };
    expect(buildGuide({ ...venue, payoutMethodSet: true }).steps[3].done).toBe(false);
    expect(buildGuide({ ...venue, payoutsReady: true }).steps[3].done).toBe(true);
  });

  it('gives a venue its own seven steps, the demand radar unmeasured', () => {
    const guide = buildGuide({ ...base, role: 'VENUE', hasVenueDetails: true });
    expect(guide.steps.map((s) => s.id)).toEqual(['venue-about', 'creator-verification', 'venue-details', 'venue-payouts', 'venue-event', 'venue-demand', 'venue-workspace']);
    expect(guide.steps[2]).toMatchObject({ href: '/app/me/profiles?profile=p1&editor=eventinfo', done: true });
    expect(guide.steps[5].done).toBeNull();
    expect(guide.steps[4].href).toBe('/app/me/events/new?venue=p1');
    expect(guide.steps[6]).toMatchObject({ href: '/app/me/profiles?profile=p1&workspace=dashboard', done: null });
    expect(guideProgress(guide)).toEqual({ done: 1, total: 5 });
    expect(guide.wizardHref).toBe('/app/me/venues/the-band/onboarding');
  });

  it('keys the hide flag by account so a shared device does not hide it for the next member', () => {
    expect(guideHiddenKey('u1')).not.toBe(guideHiddenKey('u2'));
    expect(guideSeenKey('u1')).not.toBe(guideSeenKey('u2'));
  });
  it('never treats pending or rejected verification as complete', () => {
    for (const verificationStatus of ['UNVERIFIED', 'PENDING', 'REJECTED'] as const) {
      const guide = buildGuide({ ...base, verificationStatus });
      expect(guide.steps[1]).toMatchObject({ id: 'creator-verification', done: false, reviewStatus: verificationStatus });
    }
    expect(buildGuide({ ...base, verificationStatus: 'VERIFIED' }).steps[1].done).toBe(true);
  });

  it('does not report unknown track/show counts as an unfinished task', () => {
    const guide = buildGuide({ ...base, trackCount: null, showCount: null });
    expect(guide.steps.find((s) => s.id === 'artist-track')?.done).toBeNull();
    expect(guide.steps.find((s) => s.id === 'artist-show')?.done).toBeNull();
    expect(guideProgress(guide)).toEqual({ done: 0, total: 3 });
  });

  it('gives an advertiser neutral real links, no forced campaign or wizard', () => {
    const guide = buildGuide({ ...base, role: 'ADVERTISER', profile: null });
    expect(guide).toEqual({
      role: 'ADVERTISER', wizardHref: null,
      steps: [
        { id: 'advertiser-dashboard', href: '/app/me/advertising', done: null },
        { id: 'advertiser-terms', href: '/info?tab=terms', done: null },
      ],
    });
    expect(guideProgress(guide)).toEqual({ done: 0, total: 0 });
  });

  it('defaults to the first-created creator, or advertiser before fan if no creator', () => {
    const fan = { guide: buildGuide({ ...base, role: 'FAN', profile: null }), name: null };
    const advertiser = { guide: buildGuide({ ...base, role: 'ADVERTISER', profile: null }), name: 'Sponsor' };
    const artist = { guide: buildGuide(base), name: 'Artist' };
    const venue = { guide: buildGuide({ ...base, role: 'VENUE' }), name: 'Venue' };
    expect(orderedGuides([
      { entry: artist, createdAt: new Date(2) }, { entry: venue, createdAt: new Date(1) },
    ], advertiser, fan).map(({ guide }) => guide.role)).toEqual(['VENUE', 'ARTIST', 'ADVERTISER', 'FAN']);
    expect(orderedGuides([], advertiser, fan).map(({ guide }) => guide.role)).toEqual(['ADVERTISER', 'FAN']);
    expect(orderedGuides([], null, fan).map(({ guide }) => guide.role)).toEqual(['FAN']);
  });
});
