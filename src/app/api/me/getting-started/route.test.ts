import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({ auth: vi.fn() }));
const profileFindFirst = vi.fn();
const advertiserFindUnique = vi.fn();
const mediaCount = vi.fn();
const showCount = vi.fn();
vi.mock('@/lib/db', () => ({
  db: {
    profile: { findFirst: (...a: unknown[]) => profileFindFirst(...a) },
    advertiserAccount: { findUnique: (...a: unknown[]) => advertiserFindUnique(...a) },
    artistMediaAsset: { count: (...a: unknown[]) => mediaCount(...a) },
    show: { count: (...a: unknown[]) => showCount(...a) },
  },
  withDbRetry: (fn: () => unknown) => fn(),
}));

import { auth } from '@/lib/auth';
import { GET } from './route';

const authMock = auth as unknown as ReturnType<typeof vi.fn>;

const artist = {
  id: 'p1', slug: 'the-band', name: 'The Band', type: 'ARTIST',
  createdAt: new Date(100),
  avatarImage: '/cdn/profile/a.png', logoImage: null, bio: 'Loud.',
  addressLine1: null, city: null, capacity: null,
  stripeConnectOnboarded: false, stripeConnectAccountId: null, onboardedAt: null,
  payoutMethodKind: null, payoutMethodDetails: null,
  verificationStatus: 'UNVERIFIED',
};
const venue = {
  ...artist, id: 'p2', slug: 'the-room', name: 'The Room', type: 'VENUE',
  createdAt: new Date(200),
  verificationStatus: 'PENDING',
};

beforeEach(() => {
  vi.clearAllMocks();
  authMock.mockResolvedValue({ user: { id: 'u1' } });
  profileFindFirst.mockImplementation(async ({ where }: { where: { type: string } }) =>
    where.type === 'ARTIST' ? artist : null);
  advertiserFindUnique.mockResolvedValue(null);
  mediaCount.mockResolvedValue(3);
  showCount.mockResolvedValue(0);
});

describe('GET /api/me/getting-started', () => {
  it('refuses a signed-out caller before reading any owned records', async () => {
    authMock.mockResolvedValue(null);
    expect((await GET()).status).toBe(401);
    expect(profileFindFirst).not.toHaveBeenCalled();
    expect(advertiserFindUnique).not.toHaveBeenCalled();
  });

  it('reads only the caller’s own first creator profile of each type and their ad account', async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(profileFindFirst.mock.calls.map(([arg]) => arg.where)).toEqual([
      { ownerId: 'u1', type: 'ARTIST' }, { ownerId: 'u1', type: 'VENUE' },
    ]);
    expect(advertiserFindUnique).toHaveBeenCalledWith({ where: { userId: 'u1' }, select: { companyName: true } });
    const body = await res.json();
    expect(body.guide.role).toBe('ARTIST');
    expect(body.guide.steps.map((s: { done: boolean | null }) => s.done)).toEqual([true, false, true, false, false, null]);
    expect(body.guide.steps.at(-1)).toMatchObject({ id: 'artist-workspace', href: '/app/me/profiles?profile=p1&workspace=dashboard', done: null });
    expect(body.guide.steps[1]).toMatchObject({ id: 'creator-verification', href: '/verify?profileId=p1', done: false, reviewStatus: 'UNVERIFIED' });
  });

  it('ticks the artist payout step once where it gets paid is recorded, with no Stripe account', async () => {
    profileFindFirst.mockImplementation(async ({ where }: { where: { type: string } }) =>
      where.type === 'ARTIST' ? { ...artist, payoutMethodKind: 'PAYMENT_APP', payoutMethodDetails: 'test-private-payout' } : null);
    const body = await (await GET()).json();
    expect(body.guide.steps[3]).toMatchObject({ id: 'artist-payouts', done: true });
    expect(profileFindFirst.mock.calls[0][0].select).toMatchObject({ payoutMethodKind: true, payoutMethodDetails: true });
    expect(JSON.stringify(body)).not.toContain('test-private-payout');
  });

  it('gives a member with neither creator profile nor advertiser account the fan guide', async () => {
    profileFindFirst.mockResolvedValue(null);
    const body = await (await GET()).json();
    expect(body.guide.role).toBe('FAN');
    expect(body.guides).toHaveLength(1);
  });

  it('answers 503 when an ownership read fails, never inferring a fallback role', async () => {
    profileFindFirst.mockRejectedValue(new Error('down'));
    expect((await GET()).status).toBe(503);
    profileFindFirst.mockResolvedValue(null);
    advertiserFindUnique.mockRejectedValue(new Error('down'));
    expect((await GET()).status).toBe(503);
  });

  it('leaves a count unknown and unticked when only that read fails', async () => {
    mediaCount.mockRejectedValue(new Error('down'));
    const body = await (await GET()).json();
    expect(body.guide.steps.find((s: { id: string }) => s.id === 'artist-track').done).toBeNull();
  });

  it('gives the advertiser their own guide even when the session says FAN', async () => {
    authMock.mockResolvedValue({ user: { id: 'u1', role: 'FAN' } });
    profileFindFirst.mockResolvedValue(null);
    advertiserFindUnique.mockResolvedValue({ companyName: 'Sponsor' });
    const body = await (await GET()).json();
    expect(body.guide.role).toBe('ADVERTISER');
    expect(body.name).toBe('Sponsor');
    expect(body.guides.map((entry: { guide: { role: string } }) => entry.guide.role)).toEqual(['ADVERTISER', 'FAN']);
    expect(body.guide.steps.every((s: { done: boolean | null }) => s.done === null)).toBe(true);
  });

  it('returns each owned role and does not count a venue draft as a published event', async () => {
    profileFindFirst.mockImplementation(async ({ where }: { where: { type: string } }) =>
      where.type === 'ARTIST' ? { ...artist, verificationStatus: 'VERIFIED' } : venue);
    advertiserFindUnique.mockResolvedValue({ companyName: 'Sponsor' });
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.guides.map((entry: { guide: { role: string } }) => entry.guide.role)).toEqual(['ARTIST', 'VENUE', 'ADVERTISER', 'FAN']);
    expect(body.guides[0].guide.steps[1]).toMatchObject({ done: true, href: '/verify?profileId=p1' });
    expect(body.guides[1].guide.steps[1]).toMatchObject({ done: false, href: '/verify?profileId=p2', reviewStatus: 'PENDING' });
    expect(showCount).toHaveBeenCalledWith({ where: { venueProfileId: 'p2', status: { in: ['SCHEDULED', 'LIVE', 'ENDED'] }, moderationStatus: 'APPROVED' } });
    expect(body.guides[1].guide.steps.find((s: { id: string }) => s.id === 'venue-event').done).toBe(false);
  });
});
