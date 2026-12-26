import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/request-meta', () => ({ readClientAddress: () => '127.0.0.1' }));
const notifyUser = vi.fn().mockResolvedValue(undefined);
vi.mock('@/lib/notify', () => ({ notifyUser: (...a: unknown[]) => notifyUser(...a) }));
const jobCreate = vi.fn().mockResolvedValue({ count: 3 });
const signerRead = vi.fn((args: { where: { id: string } }) => Promise.resolve({ email: args.where.id + '@example.com', emailVerified: new Date() as Date | null }));

const slotFindFirst = vi.fn();
const showFindUnique = vi.fn();
const slotUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
const agreementCreate = vi.fn().mockResolvedValue({ id: 'agr_1' });
const slotFindMany = vi.fn().mockResolvedValue([{ status: 'ACCEPTED' }]);
const showUpdate = vi.fn().mockResolvedValue({});
vi.mock('@/lib/db', () => {
  const tx = {
    showLineupSlot: { updateMany: (...a: unknown[]) => slotUpdateMany(...a), findMany: (...a: unknown[]) => slotFindMany(...a) },
    showSplitAgreement: { create: (...a: unknown[]) => agreementCreate(...a) },
    show: { update: (...a: unknown[]) => showUpdate(...a), findUnique: (...a: unknown[]) => showFindUnique(...a) },
    user: { findUnique: (...a: Parameters<typeof signerRead>) => signerRead(...a) }, notificationJob: { createMany: (...a: unknown[]) => jobCreate(...a) },
  };
  return {
    db: {
      profile: { findMany: vi.fn().mockResolvedValue([{ id: 'artist_1' }]) },
      showLineupSlot: { findFirst: (...a: unknown[]) => slotFindFirst(...a), updateMany: (...a: unknown[]) => slotUpdateMany(...a) },
      show: { findUnique: (...a: unknown[]) => showFindUnique(...a) },
      $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx),
    },
  };
});

import { auth } from '@/lib/auth';
import { SPLIT_AGREEMENT_VERSION, renderAndHashAgreement } from '@/lib/split-agreement';
import { termsFor } from '@/lib/split-agreement-data';
import { PATCH } from './route';

const SHOW = {
  id: 'show_1', slug: 'the-night', title: 'The Night', status: 'DRAFT', updatedAt: new Date('2026-09-27'), startsAt: new Date('2026-12-01T01:00:00Z'), timeZone: 'America/New_York',
  isTicketed: true, ticketPriceCents: 1_800, ticketingOpensAt: null,
  venueProfile: { id: 'venue_1', ownerId: 'venue-owner', name: 'The Room', addressLine1: '1 Main St', city: 'Portland', stateRegion: 'ME', postalCode: '04101' },
};
const SLOT_TERMS = { splitPercent: 70, guaranteeCents: null, approvedDeductions: [], guarantorName: null, juryWaiver: false };
let hash = '', text = '';

function slot(overrides: Record<string, unknown> = {}) {
  return {
    id: 'slot_1', status: 'PENDING', profileId: 'artist_1', ...SLOT_TERMS,
    agreementVersion: SPLIT_AGREEMENT_VERSION, agreementHash: hash, agreementText: text, venueConsentAt: new Date('2026-09-27'),
    venueSignerUserId: 'venue-owner', venueSignerName: 'Pat Venue', venueSignedAt: new Date('2026-09-27T00:00:00Z'), venueSignerIp: null, venueSignerDevice: null,
    profile: { name: 'The Band', ownerId: 'artist-owner', payoutMethodKind: 'PAYMENT_APP', payoutMethodDetails: 'Venmo @band' },
    ...overrides,
  };
}
const params = { params: Promise.resolve({ showId: 'show_1' }) };
const req = (body: unknown) => new Request('https://ihype.org/api/shows/show_1/lineup/respond', { method: 'PATCH', headers: { 'content-type': 'application/json', Origin: 'https://ihype.org' }, body: JSON.stringify(body) });

beforeEach(async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-30T01:00:00Z'));
  vi.clearAllMocks();
  vi.mocked(auth).mockResolvedValue({ user: { id: 'artist-owner' } } as never);
  const rendered = await renderAndHashAgreement(termsFor({ show: SHOW, venue: SHOW.venueProfile, artistName: 'The Band', slot: SLOT_TERMS }));
  hash = rendered.hash; text = rendered.text;
  showFindUnique.mockResolvedValue(SHOW);
  slotFindFirst.mockResolvedValue(slot());
  slotUpdateMany.mockResolvedValue({ count: 1 });
  slotFindMany.mockResolvedValue([{ status: 'ACCEPTED' }]);
});

afterEach(() => vi.mocked(Date.now).mockRestore());

describe('PATCH /api/shows/[showId]/lineup/respond — the act signs the split agreement', () => {
  it('records the signed agreement with the exact text, schedules the show and opens sales on the last signature', async () => {
    const res = await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: hash, signerName: 'Sam Band' }), params);
    expect(res.status).toBe(200);
    const [{ data }] = agreementCreate.mock.calls[0] as [{ data: Record<string, unknown> }];
    expect(data.textHash).toBe(hash);
    expect(String(data.text)).toContain('SHOW REVENUE SPLIT AGREEMENT');
    expect(data.artistSignerName).toBe('Sam Band');
    expect(data.artistPaymentMethod).toBe('Payment app: Venmo @band');
    expect(showUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ status: 'SCHEDULED', ticketingOpensAt: expect.any(Date) }) }));
    expect(jobCreate).toHaveBeenCalledOnce();
    expect(jobCreate.mock.calls[0][0].data.map((row: { recipientEmail: string }) => row.recipientEmail).sort()).toEqual(['admin@ihype.org', 'artist-owner@example.com', 'venue-owner@example.com']);
    expect(data.venueConsentAt).toBeInstanceOf(Date); expect(data.artistConsentAt).toBeInstanceOf(Date);
  });

  it('refuses a signature after the show has started, and on a cancelled show, but still takes a decline', async () => {
    showFindUnique.mockResolvedValue({ ...SHOW, startsAt: new Date(Date.now() - 60_000) });
    const late = await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: hash, signerName: 'Sam Band' }), params);
    expect(late.status).toBe(409);
    expect((await late.json()).code).toBe('OFFER_CLOSED');
    showFindUnique.mockResolvedValue({ ...SHOW, status: 'CANCELED' });
    const cancelled = await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: hash, signerName: 'Sam Band' }), params);
    expect(cancelled.status).toBe(409);
    expect(agreementCreate).not.toHaveBeenCalled();
    const declined = await PATCH(req({ status: 'DECLINED', profileId: 'artist_1', agreementHash: hash }), params);
    expect(declined.status).toBe(200);
  });

  it('refuses to sign text that differs from what the act was shown', async () => {
    const res = await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: 'a'.repeat(64), signerName: 'Sam Band' }), params);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'AGREEMENT_CHANGED' });
    expect(agreementCreate).not.toHaveBeenCalled();
  });

  it('refuses when the show changed after the venue signed, so the stored hash no longer matches', async () => {
    showFindUnique.mockResolvedValueOnce({ ...SHOW, title: 'Renamed' });
    const res = await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: hash, signerName: 'Sam Band' }), params);
    expect(res.status).toBe(409);
    // The venue signed other text, so the act is told the VENUE must resend.
    expect(await res.json()).toMatchObject({ code: 'OFFER_OUTDATED' });
    expect(agreementCreate).not.toHaveBeenCalled();
  });

  it('needs a payment method on file before the act can sign (5.2)', async () => {
    slotFindFirst.mockResolvedValueOnce(slot({ profile: { name: 'The Band', ownerId: 'artist-owner', payoutMethodKind: null, payoutMethodDetails: null } }));
    const res = await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: hash, signerName: 'Sam Band' }), params);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'PAYOUT_METHOD_REQUIRED' });
  });

  it('cannot sign an offer the venue has not signed', async () => {
    slotFindFirst.mockResolvedValueOnce(slot({ agreementHash: null, venueSignedAt: null }));
    const res = await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: hash, signerName: 'Sam Band' }), params);
    expect(res.status).toBe(409);
  });

  it('leaves the show a draft while another act has not signed', async () => {
    slotFindMany.mockResolvedValueOnce([{ status: 'ACCEPTED' }, { status: 'PENDING' }]);
    const res = await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: hash, signerName: 'Sam Band' }), params);
    expect(res.status).toBe(200);
    expect(showUpdate).not.toHaveBeenCalled();
  });

  it('writes nothing if the slot changed under it (a revision or a second tap)', async () => {
    slotUpdateMany.mockResolvedValueOnce({ count: 0 });
    const res = await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: hash, signerName: 'Sam Band' }), params);
    expect(res.status).toBe(409);
    expect(agreementCreate).not.toHaveBeenCalled();
  });
});

it('rejects absent consent, impersonation, unverified signer and changed venue owner', async () => {
  expect((await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', agreementHash: hash, signerName: 'Sam Band' }), params)).status).toBe(400);
  vi.mocked(auth).mockResolvedValueOnce({ user: { id: 'artist-owner', impersonatorId: 'admin' } } as never);
  expect((await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: hash, signerName: 'Sam Band' }), params)).status).toBe(403);
  signerRead.mockResolvedValueOnce({ email: 'venue@example.com', emailVerified: null });
  expect((await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: hash, signerName: 'Sam Band' }), params)).status).toBe(409);
  showFindUnique.mockResolvedValueOnce({ ...SHOW, venueProfile: { ...SHOW.venueProfile, ownerId: 'new-owner' } });
  expect((await PATCH(req({ status: 'ACCEPTED', profileId: 'artist_1', electronicConsent: true, agreementHash: hash, signerName: 'Sam Band' }), params)).status).toBe(409);
  expect(agreementCreate).not.toHaveBeenCalled();
  expect(jobCreate).not.toHaveBeenCalled();
});
