import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({ consumeRateLimit: vi.fn().mockResolvedValue({ allowed: true }), rateLimitKey: () => 'k' }));
vi.mock('@/lib/request-meta', () => ({ readClientAddress: () => '127.0.0.1' }));
vi.mock('@/lib/notify', () => ({ notifyUser: vi.fn().mockResolvedValue(undefined) }));

const showFindUnique = vi.fn();
const orderCount = vi.fn().mockResolvedValue(0);
const profileFindMany = vi.fn().mockResolvedValue([]);
const slotFindMany = vi.fn().mockResolvedValue([]);
const slotCreate = vi.fn();
const slotDelete = vi.fn();
const supersede = vi.fn();
const showUpdate = vi.fn();
const userFind = vi.fn().mockResolvedValue({ email: 'venue@example.test', emailVerified: new Date() });
vi.mock('@/lib/db', () => ({
  db: {
    show: { findUnique: (...a: unknown[]) => showFindUnique(...a) },
    ticketOrder: { count: (...a: unknown[]) => orderCount(...a) },
    profile: { findMany: (...a: unknown[]) => profileFindMany(...a) },
    showLineupSlot: { findMany: (...a: unknown[]) => slotFindMany(...a) },
    $transaction: async (callback: (t: unknown) => unknown) => callback({
      show: { findUnique: (...a: unknown[]) => showFindUnique(...a), update: (...a: unknown[]) => showUpdate(...a) },
      user: { findUnique: (...a: unknown[]) => userFind(...a) }, ticketOrder: { count: (...a: unknown[]) => orderCount(...a) },
      showLineupSlot: { findMany: (...a: unknown[]) => slotFindMany(...a), createMany: (...a: unknown[]) => slotCreate(...a), deleteMany: (...a: unknown[]) => slotDelete(...a) },
      showSplitAgreement: { updateMany: (...a: unknown[]) => supersede(...a) },
    }),
  },
}));

import { auth } from '@/lib/auth';
import { POST } from './route';

const SHOW = {
  id: 'show_1', slug: 'the-night', title: 'The Night', status: 'SCHEDULED', updatedAt: new Date(), startsAt: new Date(Date.now() + 14 * 86_400_000), timeZone: 'America/New_York',
  isTicketed: true, ticketPriceCents: 1_800,
  venueProfile: { id: 'venue_1', ownerId: 'venue-owner', type: 'VENUE', name: 'The Room', paymentReportHoldAt: null, addressLine1: '1 Main St', city: 'Portland', stateRegion: 'ME', postalCode: '04101' },
};
const params = { params: Promise.resolve({ showId: 'show_1' }) };
const OFFER = {
  slots: [{ profileId: 'cmfzzzzzzzzzzzzzzzzzzzzzz', splitPercent: 60, performance: { loadInTime: '16:00', soundcheckTime: '17:00', setStartTime: '21:00', setLengthMinutes: 60 } }],
  engagement: { purchaserLegalName: 'The Room LLC', purchaserContact: 'room@example.com', doorsTime: '19:00' },
  preview: true,
};

function post(body: unknown) {
  return new Request('https://ihype.org/api/shows/show_1/lineup', {
    method: 'POST', headers: { 'content-type': 'application/json', Origin: 'https://ihype.org' }, body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth).mockResolvedValue({ user: { id: 'venue-owner', email: 'v@example.com', role: 'VENUE' }, expires: '' } as never);
  showFindUnique.mockResolvedValue(SHOW);
  orderCount.mockResolvedValue(0);
});

describe('POST /api/shows/[showId]/lineup — the offer cannot be revised under sold tickets (row 533)', () => {
  it('refuses to send or re-send once a ticket has been sold, before reading the body', async () => {
    orderCount.mockResolvedValueOnce(2);
    const res = await POST(post(OFFER), params);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'AGREEMENT_HAS_SALES' });
    expect(profileFindMany).not.toHaveBeenCalled();
  });

  it('reaches the offer itself when nothing has been sold', async () => {
    // An offer naming an act the database does not hold answers 400 from the
    // act lookup — which is past the sales gate, and the point of the test.
    const res = await POST(post(OFFER), params);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining('could not be found') });
    expect(orderCount).toHaveBeenCalledWith({ where: { showId: 'show_1', status: 'CAPTURED' } });
  });
});

it('requires reviewed revision, explicit consent, actual venue ownership and rejects stale resend', async () => {
  profileFindMany.mockResolvedValue([{ id: OFFER.slots[0].profileId, name: 'The Act', ownerId: 'artist-owner' }]);
  slotFindMany.mockResolvedValue([]);
  const preview = await POST(post(OFFER), params);
  expect(preview.status).toBe(200);
  const { agreements, revision } = await preview.json();
  const ready = { ...OFFER, preview: false, signerName: 'Venue Signer', agreementHashes: { [OFFER.slots[0].profileId]: agreements[0].hash }, revision };
  expect((await POST(post(ready), params)).status).toBe(400);
  expect(slotCreate).not.toHaveBeenCalled();
  expect((await POST(post({ ...ready, electronicConsent: true }), params)).status).toBe(200);
  expect(slotCreate).toHaveBeenCalledOnce();
  expect(slotCreate.mock.calls[0][0].data[0]).toMatchObject({ agreementText: agreements[0].text, agreementHash: agreements[0].hash, venueConsentAt: expect.any(Date), venueSignerUserId: 'venue-owner' });
  slotFindMany.mockResolvedValue([{ id: 'new-slot', status: 'ACCEPTED', agreementHash: agreements[0].hash }]);
  expect((await POST(post({ ...ready, electronicConsent: true }), params)).status).toBe(409);
  expect(slotCreate).toHaveBeenCalledOnce();
});
