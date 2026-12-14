import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findUnique: vi.fn(),
  findFirst: vi.fn(),
  count: vi.fn(),
  findMany: vi.fn(),
  create: vi.fn(),
  notify: vi.fn(),
  locate: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ auth: mocks.auth }));
vi.mock('@/lib/db', () => ({ db: {
  profile: { findUnique: mocks.findUnique, findFirst: mocks.findFirst },
  venueConnectionRequest: { count: mocks.count, findMany: mocks.findMany, create: mocks.create },
} }));
vi.mock('@/lib/rate-limit', () => ({ consumeRateLimit: vi.fn(async () => ({ allowed: true })), rateLimitKey: vi.fn() }));
vi.mock('@/lib/notify', () => ({ notifyUser: mocks.notify }));
vi.mock('@/lib/request-location', () => ({ detectRequestLocation: mocks.locate }));

import { POST } from './route';

const artistProfileId = 'cartist123456789012345678';
const venueProfileId = 'cvenue1234567890123456789';
const recommend = (extra: Record<string, unknown> = {}) => POST(new Request('https://ihype.org/api/venue-requests', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ artistProfileId, venueProfileId, requesterType: 'LISTENER', recommendationOnly: true, ...extra }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ user: { id: 'private-fan-id' } });
  mocks.findUnique.mockResolvedValueOnce({ id: venueProfileId, type: 'VENUE', name: 'The Room', ownerId: 'venue-owner', discoverable: true })
    .mockResolvedValueOnce({ id: artistProfileId, type: 'ARTIST', name: 'The Act', ownerId: 'artist-owner', slug: 'the-act', discoverable: true });
  mocks.findFirst.mockResolvedValue({ city: 'Portland', stateRegion: 'Maine', country: 'US' });
  mocks.count.mockResolvedValue(0);
  mocks.findMany.mockResolvedValue([]);
  mocks.create.mockResolvedValue({ requesterId: 'private-fan-id' });
});

describe('website recommendations', () => {
  it('writes to shared stats and notifies both owners with only the coarse area', async () => {
    const response = await recommend();
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
    expect(mocks.locate).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      artistProfileId, venueProfileId, requesterCity: 'Portland', requesterStateRegion: 'Maine',
      requesterLatitude: null, requesterLongitude: null, notifyOnBooking: false, note: undefined, fromWebsite: true,
    }) });
    expect(mocks.notify.mock.calls.map(call => call[0])).toEqual(['venue-owner', 'artist-owner']);
    expect(JSON.stringify(mocks.notify.mock.calls)).toContain('Portland, Maine, US');
    expect(JSON.stringify(mocks.notify.mock.calls)).not.toContain('private-fan-id');
  });

  it('rejects a custom message in an anonymous recommendation', async () => {
    expect((await recommend({ note: 'Call me' })).status).toBe(400);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });
});
