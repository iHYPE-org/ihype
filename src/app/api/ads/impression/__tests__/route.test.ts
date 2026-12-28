import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Auto-mocked Prisma (Proxy pattern from show-payouts.test.ts): every model
// resolves to inert defaults; each test programs only what it needs.
vi.mock('@/lib/db', () => {
  const models = new Map<string, Record<string, ReturnType<typeof vi.fn>>>();
  function makeModel() {
    return {
      findUnique: vi.fn().mockResolvedValue(null),
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    };
  }
  const transaction = vi.fn(async (callback: (tx: unknown) => unknown) => callback(db));
  const db = new Proxy({} as Record<string, unknown>, {
    get(_t, prop: string) {
      if (prop === '$transaction') return transaction;
      if (!models.has(prop)) models.set(prop, makeModel());
      return models.get(prop);
    },
  });
  return { db };
});

// A signed-in listener by default: since the 2026-09-02 sweep an anonymous
// caller is refused outright, because an impression spends real budget.
vi.mock('@/lib/auth', () => ({ auth: vi.fn().mockResolvedValue({ user: { id: 'listener_1' } }) }));
vi.mock('@/lib/rate-limit', () => ({
  consumeRateLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 }),
}));
vi.mock('@/lib/request-meta', () => ({ readClientAddress: vi.fn().mockReturnValue('9.9.9.9') }));

import { db } from '@/lib/db';
import { auth } from '@/lib/auth';
import { consumeRateLimit } from '@/lib/rate-limit';
import { POST } from '@/app/api/ads/impression/route';
import { AD_PLAY_TOKEN_TTL_MS, createAdPlayToken } from '@/lib/ad-play-token';

const mockAuth = auth as unknown as ReturnType<typeof vi.fn>;

const mockDb = db as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>;
const transaction = vi.mocked(db.$transaction);
const mockRate = consumeRateLimit as unknown as ReturnType<typeof vi.fn>;

const HOUR = 60 * 60 * 1000;
function ad(overrides: Record<string, unknown> = {}) {
  /* Defaults to METERED so every case below still exercises the model it was
     written against. Sponsorship cases pass it explicitly. */
  return { status: 'APPROVED', startsAt: null, endsAt: null, budgetCents: 10000, spentCents: 0, pricingModel: 'METERED', ...overrides };
}
/* The route reads the campaign out of a signed play token, never off the
   body, so every test that expects a charge has to be served one first — which
   is the point. `subject` is the listener the token was minted for; '' is the
   signed-out show page. */
function play(adId: string, subject: string | null = 'listener_1', now = Date.now()) {
  return { playToken: createAdPlayToken(adId, subject, now) };
}
function post(body: unknown) {
  return POST(new Request('https://ihype.org/api/ads/impression', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }) as never);
}

let originalSecret: string | undefined;
beforeAll(() => {
  originalSecret = process.env.AUTH_SECRET;
  process.env.AUTH_SECRET = 'impression-route-test-secret-value';
});
afterAll(() => {
  if (originalSecret === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = originalSecret;
});

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.mockResolvedValue({ user: { id: 'listener_1' } });
  mockRate.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  mockDb.ad.findUnique.mockResolvedValue(null);
  mockDb.adImpression.findFirst.mockResolvedValue(null);
  mockDb.adImpression.create.mockResolvedValue({});
  mockDb.ad.updateMany.mockResolvedValue({ count: 1 });
});

describe('POST /api/ads/impression — only servable ads spend budget', () => {
  it('charges an APPROVED, in-window ad with budget remaining', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad());
    const res = await post(play('a1'));
    expect(await res.json()).toEqual({ ok: true });
    expect(mockDb.ad.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'a1', status: 'APPROVED' }),
        data: expect.objectContaining({ spentCents: { increment: 9 } }),
      }),
    );
    expect(mockDb.adImpression.create).toHaveBeenCalledTimes(1);
  });

  it('skips an unknown adId without spending or throwing (no P2025 500)', async () => {
    mockDb.ad.findUnique.mockResolvedValue(null);
    const res = await post(play('ghost'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, skipped: true, reason: 'unknown_ad' });
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
    expect(mockDb.adImpression.create).not.toHaveBeenCalled();
  });

  it('does not charge a non-APPROVED (e.g. PAUSED) campaign', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad({ status: 'PAUSED' }));
    const res = await post(play('a1'));
    expect((await res.json()).reason).toBe('not_active');
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('does not charge before the run window starts', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad({ startsAt: new Date(Date.now() + HOUR) }));
    const res = await post(play('a1'));
    expect((await res.json()).reason).toBe('not_active');
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('does not charge after the run window ends', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad({ endsAt: new Date(Date.now() - HOUR) }));
    const res = await post(play('a1'));
    expect((await res.json()).reason).toBe('not_active');
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('does not charge once the budget is exhausted', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad({ budgetCents: 100, spentCents: 100 }));
    const res = await post(play('a1'));
    expect((await res.json()).reason).toBe('budget_exhausted');
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('treats budgetCents 0 as unlimited and still charges', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad({ budgetCents: 0, spentCents: 999999 }));
    const res = await post(play('a1'));
    expect(await res.json()).toEqual({ ok: true });
    expect(mockDb.ad.updateMany).toHaveBeenCalled();
  });

  it('does not record an impression when the conditional spend loses the race', async () => {
    // The pre-read said the campaign was servable, but by the time the write
    // ran another concurrent impression had exhausted the budget (or the
    // campaign was paused). The guard lives in the WHERE clause, so the
    // update matches nothing — and the impression row must not be written
    // either, or spentCents and the impression count would disagree.
    mockDb.ad.findUnique.mockResolvedValue(ad({ budgetCents: 100, spentCents: 91 }));
    mockDb.ad.updateMany.mockResolvedValue({ count: 0 });
    const res = await post(play('a1'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, skipped: true, reason: 'not_active' });
    expect(mockDb.adImpression.create).not.toHaveBeenCalled();
  });

  it('guards the budget in the query, not only in the pre-read', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad({ budgetCents: 5000, spentCents: 10 }));
    await post(play('a1'));
    expect(mockDb.ad.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ spentCents: { lte: 4991 } }) }),
    );
  });

  it('never overspends the last eight cents of legacy budget', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad({ budgetCents: 100, spentCents: 92 }));
    const result = await post(play('a1'));
    expect((await result.json()).reason).toBe('budget_exhausted');
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('keeps the exact last nine-cent legacy delivery possible', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad({ budgetCents: 100, spentCents: 91 }));
    expect((await (await post(play('a1'))).json())).toEqual({ ok: true });
    expect(mockDb.ad.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ spentCents: { lte: 91 } }) }));
  });

  it('retries a serialization conflict with a fresh dedup lookup', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad());
    transaction.mockRejectedValueOnce({ code: 'P2034' });
    mockDb.adImpression.findFirst.mockResolvedValue({ id: 'concurrent-winner' });
    expect((await (await post(play('a1'))).json())).toEqual({ ok: true, skipped: true });
    expect(transaction).toHaveBeenCalledTimes(2);
    expect(transaction).toHaveBeenLastCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('bounds retries and never retries an ambiguous insert failure', async () => {
    transaction.mockRejectedValueOnce({ code: 'P2034' }).mockRejectedValueOnce({ code: 'P2034' }).mockRejectedValueOnce({ code: 'P2034' });
    expect((await post(play('a1'))).status).toBe(503);
    expect(transaction).toHaveBeenCalledTimes(3);
    transaction.mockClear();
    mockDb.ad.findUnique.mockResolvedValue(ad());
    mockDb.adImpression.create.mockRejectedValueOnce(new Error('database error'));
    expect((await post(play('a1'))).status).toBe(503);
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(transaction).toHaveBeenLastCalledWith(expect.any(Function), { isolationLevel: 'Serializable' });
  });

  it('does not meter a SPONSORSHIP, and cannot retire one for spend', async () => {
    /* A sponsorship buys a term. Metering it is what let a $45 campaign go
       dark after 500 of the 240,000 impressions it was quoted, so the update
       must neither increment spentCents nor gate on it. */
    mockDb.ad.findUnique.mockResolvedValue(ad({ pricingModel: 'SPONSORSHIP', budgetCents: 7500, spentCents: 0 }));
    await post(play('a1'));
    const call = mockDb.ad.updateMany.mock.calls[0][0];
    expect(call.data).toEqual({ impressions: { increment: 1 } });
    expect(call.where.spentCents).toBeUndefined();
  });

  it('still records the impression for a sponsorship, because that is the delivery report', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad({ pricingModel: 'SPONSORSHIP', budgetCents: 7500, spentCents: 0 }));
    mockDb.ad.updateMany.mockResolvedValue({ count: 1 });
    const res = await post(play('a1'));
    expect(res.status).toBe(200);
    expect(mockDb.adImpression.create).toHaveBeenCalled();
  });

  it('rejects with 429 when rate limited (before any DB work)', async () => {
    mockRate.mockResolvedValue({ allowed: false, retryAfterSeconds: 30 });
    const res = await post(play('a1'));
    expect(res.status).toBe(429);
    expect(mockDb.ad.findUnique).not.toHaveBeenCalled();
  });

  it('charges an anonymous listener through a one-per-day address+ad bucket, not per hit', async () => {
    mockAuth.mockResolvedValue(null);
    mockDb.ad.findUnique.mockResolvedValue(ad());
    const res = await post(play('a1', ''));
    expect(await res.json()).toEqual({ ok: true });
    expect(mockRate).toHaveBeenCalledWith('ad-impression:play:9.9.9.9:a1', expect.objectContaining({ limit: 1, requireAtomic: true }));
    // The bucket says this address already played this ad today → skipped, no spend.
    mockRate.mockImplementation(async (key: string) => ({ allowed: !key.startsWith('ad-impression:play:'), retryAfterSeconds: 0 }));
    mockDb.ad.updateMany.mockClear();
    const again = await post(play('a1', ''));
    expect(await again.json()).toEqual({ ok: true, skipped: true });
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('charges one listener once per ad per day', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad());
    mockDb.adImpression.findFirst.mockResolvedValue({ id: 'imp_1' });
    const res = await post(play('a1'));
    expect(await res.json()).toEqual({ ok: true, skipped: true });
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a bare adId — the body cannot name the campaign to charge', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad());
    const res = await post({ adId: 'a1' });
    expect(res.status).toBe(400);
    expect((await res.json()).reason).toBe('missing');
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a token minted for a different listener', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad());
    const res = await post(play('a1', 'somebody_else'));
    expect(res.status).toBe(400);
    expect((await res.json()).reason).toBe('wrong_listener');
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a tampered token rather than charging the campaign it names', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad());
    const good = createAdPlayToken('a1', 'listener_1') as string;
    const [version, , signature] = good.split('.');
    const forged = Buffer.from(JSON.stringify({ a: 'expensive', s: 'listener_1', x: 9_999_999_999 }), 'utf8').toString('base64url');
    const res = await post({ playToken: `${version}.${forged}.${signature}` });
    expect(res.status).toBe(400);
    expect((await res.json()).reason).toBe('bad_signature');
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('skips an expired token quietly — a late report from a queue served hours ago is not an error', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad());
    const res = await post(play('a1', 'listener_1', Date.now() - AD_PLAY_TOKEN_TTL_MS - 1000));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, skipped: true, reason: 'expired' });
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });

  it('refuses a body adId that disagrees with the token', async () => {
    mockDb.ad.findUnique.mockResolvedValue(ad());
    const res = await post({ ...play('a1'), adId: 'a2' });
    expect(res.status).toBe(400);
    expect((await res.json()).reason).toBe('ad_mismatch');
    expect(mockDb.ad.updateMany).not.toHaveBeenCalled();
  });
});
