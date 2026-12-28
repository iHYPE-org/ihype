import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client/edge';
import Stripe from 'stripe';

// Exercises the REAL route handler (src/app/api/stripe/webhook/route.ts),
// unlike src/lib/__tests__/webhook-idempotency.test.ts, which only tests a
// hand-rolled in-memory reimplementation of the idempotency pattern and
// never actually imports or calls this file. Signature verification itself
// is Stripe SDK's job (constructWebhookEvent is mocked here, not
// re-verified) — what's under test is the route's own dispatch and
// dedup/rollback orchestration.

const constructWebhookEvent = vi.fn();
const isStripeConfigured = vi.fn().mockReturnValue(true);
vi.mock('@/lib/stripe', () => {
  // Defined inside the factory so the route's `instanceof` check compares
  // against the same class this test throws.
  class WebhookSecretUnavailableError extends Error {}
  return {
    WebhookSecretUnavailableError,
    constructWebhookEvent: (...args: unknown[]) => constructWebhookEvent(...args),
    isStripeConfigured: () => isStripeConfigured(),
  };
});

const finalizeCapturedTicketOrder = vi.fn();
const voidReservedTicketOrder = vi.fn().mockResolvedValue(true);
vi.mock('@/lib/ticket-order-state', () => ({
  finalizeCapturedTicketOrder: (...args: unknown[]) => finalizeCapturedTicketOrder(...args),
  voidReservedTicketOrder: (...args: unknown[]) => voidReservedTicketOrder(...args),
}));

const processNotificationJobs = vi.fn().mockResolvedValue({ selected: 1, completed: 1, failed: 0 });
vi.mock('@/lib/notification-jobs', () => ({
  processNotificationJobs: (...args: unknown[]) => processNotificationJobs(...args),
}));
const logError = vi.fn();
const logWarn = vi.fn();
vi.mock('@/lib/logger', () => ({ log: { error: (...a: unknown[]) => logError(...a), warn: (...a: unknown[]) => logWarn(...a) } }));

/* The route reads STRIPE_SECRET_KEY to judge an event's mode. Undefined by
   default, as in every test written before the pre-signature mode check, so
   those keep exercising the signature path exactly as they did. */
const readRuntimeEnv = vi.fn<(name: string) => string | undefined>(() => undefined);
vi.mock('@/lib/runtime-env', () => ({ readRuntimeEnv: (name: string) => readRuntimeEnv(name) }));

// In-memory table backing tx.processedWebhookEvent, so a real event ID
// replayed twice actually hits the same duplicate-detection path the live
// unique constraint enforces (findUnique sees it, then create P2002s).
let processedEvents: Set<string>;

const ticketOrderFindUnique = vi.fn();
const adFindUnique = vi.fn();
const adUpdate = vi.fn().mockResolvedValue({});
/* An in-memory Profile table, for the same reason processedWebhookEvent is
   backed by a real Set above: `account.updated` is judged by WHICH rows it
   flags, not by the shape of the call it made. A where-clause assertion would
   pass on a filter that matches nothing. */
type TestProfile = { id: string; type: string; stripeConnectAccountId: string; stripeConnectOnboarded: boolean };
let profiles: TestProfile[];
const profileUpdateMany = vi.fn(
  async ({ where, data }: { where: { stripeConnectAccountId: string; type?: { not: string } }; data: { stripeConnectOnboarded: boolean } }) => {
    const matched = profiles.filter(
      (p) => p.stripeConnectAccountId === where.stripeConnectAccountId && (!where.type || p.type !== where.type.not),
    );
    for (const p of matched) p.stripeConnectOnboarded = data.stripeConnectOnboarded;
    return { count: matched.length };
  },
);
const ticketOrderFindMany = vi.fn().mockResolvedValue([]);
const ticketOrderUpdate = vi.fn().mockResolvedValue({ count: 1 });
const notificationUpsert = vi.fn().mockResolvedValue({});
const dbTicketOrderFindUniqueTopLevel = vi.fn();
const dbAdFindUniqueTopLevel = vi.fn();

vi.mock('@/lib/db', () => ({
  db: {
    ticketOrder: { findUnique: (...a: unknown[]) => dbTicketOrderFindUniqueTopLevel(...a) },
    ad: { findUnique: (...a: unknown[]) => dbAdFindUniqueTopLevel(...a) },
    $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => {
      const tx = {
        processedWebhookEvent: {
          findUnique: vi.fn(async ({ where }: { where: { source_eventId: { source: string; eventId: string } } }) => {
            const key = `${where.source_eventId.source}:${where.source_eventId.eventId}`;
            return processedEvents.has(key) ? { id: key } : null;
          }),
          create: vi.fn(async ({ data }: { data: { source: string; eventId: string } }) => {
            const key = `${data.source}:${data.eventId}`;
            if (processedEvents.has(key)) {
              throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
                code: 'P2002',
                clientVersion: 'test',
              });
            }
            processedEvents.add(key);
            return { id: key };
          }),
        },
        ad: { findUnique: (...a: unknown[]) => adFindUnique(...a), update: (...a: unknown[]) => adUpdate(...a) },
        ticketOrder: { findUnique: (...a: unknown[]) => ticketOrderFindUnique(...a), findMany: (...a: unknown[]) => ticketOrderFindMany(...a), updateMany: (...a: unknown[]) => ticketOrderUpdate(...a) },
        profile: { updateMany: profileUpdateMany },
        notificationJob: { upsert: notificationUpsert },
      };
      return cb(tx);
    }),
  },
}));

import { POST } from './route';

function makeRequest(body: unknown) {
  return new Request('https://ihype.org/api/stripe/webhook', {
    method: 'POST',
    headers: { 'stripe-signature': 't=1,v1=stub' },
    body: JSON.stringify(body),
  }) as unknown as import('next/server').NextRequest;
}

function succeededEvent(id: string, paymentIntentId: string) {
  return {
    id,
    type: 'payment_intent.succeeded',
    created: Math.floor(Date.now() / 1000),
    data: { object: { id: paymentIntentId, amount_received: 2000, currency: 'usd' } },
  };
}

function accountUpdated(id: string, accountId: string, payoutsEnabled: boolean) {
  return {
    id,
    type: 'account.updated',
    created: 1_700_000_000,
    data: { object: { id: accountId, payouts_enabled: payoutsEnabled } },
  };
}

// The order every ticket branch reads: settles on the platform, charges $20.
const PLATFORM_ORDER = { id: 'order_1', settlementMode: 'PLATFORM', settlementAccountId: null, totalChargeCents: 2000, stripePaymentIntentId: null };

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks clears calls, not implementations: a test that armed a live
  // key would otherwise arm every test after it.
  readRuntimeEnv.mockImplementation(() => undefined);
  processedEvents = new Set();
  profiles = [
    { id: 'artist', type: 'ARTIST', stripeConnectAccountId: 'acct_artist_payee', stripeConnectOnboarded: false },
    { id: 'venue', type: 'VENUE', stripeConnectAccountId: 'acct_venue_payee', stripeConnectOnboarded: false },
  ];
  isStripeConfigured.mockReturnValue(true);
  ticketOrderFindUnique.mockResolvedValue(PLATFORM_ORDER);
  dbTicketOrderFindUniqueTopLevel.mockResolvedValue({
    id: 'order_1',
    buyerEmail: 'fan@ihype.org',
    buyerName: 'Fan One',
    totalChargeCents: 2000,
    tickets: [{ id: 't1', serializedId: 'ser1', status: 'CAPTURED' }],
    show: { title: 'Neon Night', ticketingOpensAt: null, venueProfile: { name: 'The Venue' } },
  });
  finalizeCapturedTicketOrder.mockResolvedValue({ changed: true });
  ticketOrderUpdate.mockResolvedValue({ count: 1 });
});

describe('POST /api/stripe/webhook', () => {
  it('returns 503 without reading the request body when payments are not configured', async () => {
    isStripeConfigured.mockReturnValue(false);

    const res = await POST(makeRequest({}));

    expect(res.status).toBe(503);
    expect(constructWebhookEvent).not.toHaveBeenCalled();
  });

  it('returns 400 for a missing signature header', async () => {
    const req = new Request('https://ihype.org/api/stripe/webhook', { method: 'POST', body: '{}' }) as unknown as import('next/server').NextRequest;
    const res = await POST(req);
    expect(res.status).toBe(400);
  });

  it('returns 400 when the Stripe signature is invalid', async () => {
    constructWebhookEvent.mockImplementation(() => {
      throw new Error('signature mismatch');
    });

    const res = await POST(makeRequest({}));
    expect(res.status).toBe(400);
  });

  it('refuses a delivery declaring the other mode BEFORE the signature check, at warn and never error (DESIGN_SYNC row 504)', async () => {
    // A sandbox endpoint pointing at production: Stripe signs with a secret
    // this Worker does not hold, so the signature can only ever fail. The
    // route names the cause instead of paging on a bad signature.
    readRuntimeEnv.mockImplementation((name) => (name === 'STRIPE_SECRET_KEY' ? 'sk_live_x' : undefined));

    const res = await POST(makeRequest({ id: 'evt_sandbox', type: 'payment_intent.created', livemode: false }));

    expect(res.status).toBe(400);
    expect(constructWebhookEvent).not.toHaveBeenCalled();
    expect(logWarn).toHaveBeenCalledTimes(1);
    expect(String(logWarn.mock.calls[0]?.[2])).toMatch(/other mode points at this URL/);
    expect(logError).not.toHaveBeenCalled();
  });

  it('still verifies a delivery that declares the key\'s own mode, and one that declares none', async () => {
    readRuntimeEnv.mockImplementation((name) => (name === 'STRIPE_SECRET_KEY' ? 'sk_live_x' : undefined));
    constructWebhookEvent.mockImplementation(() => {
      throw new Error('signature mismatch');
    });

    const live = await POST(makeRequest({ id: 'evt_live', type: 'payment_intent.created', livemode: true }));
    const silent = await POST(makeRequest({ id: 'evt_silent', type: 'payment_intent.created' }));

    expect(live.status).toBe(400);
    expect(silent.status).toBe(400);
    expect(constructWebhookEvent).toHaveBeenCalledTimes(2);
    expect(logWarn).not.toHaveBeenCalled();
    expect(logError).toHaveBeenCalledTimes(2);
  });

  it('returns 503, not 400, when the webhook secret is unreadable this invocation', async () => {
    // The transient env-binding loss of 2026-08-30: the secret IS set, this
    // one request's Cloudflare context came back empty. 400 tells Stripe the
    // delivery is bad and mislabels the fault as a signature failure; 503 is
    // retryable, and the retry arrives with a fresh (working) context.
    const { WebhookSecretUnavailableError } = await import('@/lib/stripe');
    constructWebhookEvent.mockImplementation(() => {
      throw new WebhookSecretUnavailableError();
    });

    const res = await POST(makeRequest({}));
    expect(res.status).toBe(503);
  });

  it('finalizes the ticket order on a successful payment_intent.succeeded event', async () => {
    const event = succeededEvent('evt_1', 'pi_1');
    constructWebhookEvent.mockReturnValue(event);

    const res = await POST(makeRequest(event));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.duplicate).toBe(false);
    expect(finalizeCapturedTicketOrder).toHaveBeenCalledTimes(1);
  });

  it('finalizes a hosted checkout from payment_intent.succeeded alone when checkout.session.completed never arrived', async () => {
    // The live endpoint was found not subscribed to checkout.session.* on
    // 2026-09-02, so the order never learned its intent id. The intent's own
    // metadata names the order; the lookup falls back to it and stores the id.
    const event = succeededEvent('evt_pi_only', 'pi_only');
    (event.data.object as Record<string, unknown>).metadata = { confirmationCode: 'ABCD1234', showId: 'show_1' };
    constructWebhookEvent.mockReturnValue(event);
    ticketOrderFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...PLATFORM_ORDER, stripePaymentIntentId: null });

    const res = await POST(makeRequest(event));

    expect(res.status).toBe(200);
    expect(ticketOrderFindUnique).toHaveBeenNthCalledWith(2, expect.objectContaining({ where: { confirmationCode: 'ABCD1234' } }));
    expect(ticketOrderUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'order_1', OR: [{ stripePaymentIntentId: null }, { stripePaymentIntentId: 'pi_only' }] }),
      data: { stripePaymentIntentId: 'pi_only' },
    }));
    expect(finalizeCapturedTicketOrder).toHaveBeenCalledWith(expect.anything(), 'order_1', expect.any(Date));
  });

  it('does not let an intent claim an order already bound to a different intent', async () => {
    const event = succeededEvent('evt_pi_other', 'pi_other');
    (event.data.object as Record<string, unknown>).metadata = { confirmationCode: 'ABCD1234' };
    constructWebhookEvent.mockReturnValue(event);
    ticketOrderFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...PLATFORM_ORDER, stripePaymentIntentId: 'pi_original' });

    const res = await POST(makeRequest(event));

    expect(res.status).toBe(200);
    expect(ticketOrderUpdate).not.toHaveBeenCalled();
    expect(finalizeCapturedTicketOrder).not.toHaveBeenCalled();
  });

  it('finalizes a hosted ticket checkout and stores its PaymentIntent', async () => {
    const event = {
      id: 'evt_checkout',
      type: 'checkout.session.completed',
      created: Math.floor(Date.now() / 1000),
      data: { object: {
        id: 'cs_1', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_checkout', amount_total: 2000, currency: 'usd',
        metadata: { purpose: 'ticket_purchase', confirmationCode: 'ABCD1234', showId: 'show_1' },
      } },
    };
    constructWebhookEvent.mockReturnValue(event);

    const res = await POST(makeRequest(event));

    expect(res.status).toBe(200);
    expect(ticketOrderUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'order_1', OR: [{ stripePaymentIntentId: null }, { stripePaymentIntentId: 'pi_checkout' }] }),
      data: { stripePaymentIntentId: 'pi_checkout' },
    }));
    expect(finalizeCapturedTicketOrder).toHaveBeenCalledWith(expect.anything(), 'order_1', expect.any(Date));
  });

  it('refuses a connected-account checkout that names a platform order (security sweep, 2026-09-02)', async () => {
    // A venue with its own Stripe keys pays fifty cents on ITS account with
    // someone else's confirmationCode in metadata. Signed by Stripe, real
    // event — and not about this order.
    const event = {
      id: 'evt_forged', type: 'checkout.session.completed', created: Math.floor(Date.now() / 1000),
      account: 'acct_venue',
      data: { object: {
        id: 'cs_forged', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_forged', amount_total: 50, currency: 'usd',
        metadata: { purpose: 'ticket_purchase', confirmationCode: 'ABCD1234', showId: 'show_1' },
      } },
    };
    constructWebhookEvent.mockReturnValue(event);

    const res = await POST(makeRequest(event));

    expect(res.status).toBe(200); // acknowledged so Stripe stops retrying; nothing changed
    expect(ticketOrderUpdate).not.toHaveBeenCalled();
    expect(finalizeCapturedTicketOrder).not.toHaveBeenCalled();
  });

  it('refuses a session paid for less than the order charges', async () => {
    const event = {
      id: 'evt_short', type: 'checkout.session.completed', created: Math.floor(Date.now() / 1000),
      data: { object: {
        id: 'cs_short', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_short', amount_total: 50, currency: 'usd',
        metadata: { purpose: 'ticket_purchase', confirmationCode: 'ABCD1234', showId: 'show_1' },
      } },
    };
    constructWebhookEvent.mockReturnValue(event);

    const res = await POST(makeRequest(event));

    expect(res.status).toBe(200);
    expect(finalizeCapturedTicketOrder).not.toHaveBeenCalled();
  });

  it('accepts a venue-direct sale only from the venue account', async () => {
    ticketOrderFindUnique.mockResolvedValue({ id: 'order_vd', settlementMode: 'VENUE_DIRECT', settlementAccountId: 'acct_venue', totalChargeCents: 2000 });
    const base = {
      type: 'checkout.session.completed', created: Math.floor(Date.now() / 1000),
      data: { object: {
        id: 'cs_vd', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_vd', amount_total: 2000, currency: 'usd',
        metadata: { purpose: 'ticket_purchase', confirmationCode: 'VD1', showId: 'show_1' },
      } },
    };
    constructWebhookEvent.mockReturnValue({ ...base, id: 'evt_vd_wrong', account: 'acct_other' });
    await POST(makeRequest(base));
    expect(finalizeCapturedTicketOrder).not.toHaveBeenCalled();

    constructWebhookEvent.mockReturnValue({ ...base, id: 'evt_vd_right', account: 'acct_venue' });
    await POST(makeRequest(base));
    expect(finalizeCapturedTicketOrder).toHaveBeenCalledWith(expect.anything(), 'order_vd', expect.any(Date));
  });

  it('releases inventory when hosted checkout expires', async () => {
    const event = {
      id: 'evt_expired', type: 'checkout.session.expired', created: Math.floor(Date.now() / 1000),
      data: { object: { id: 'cs_expired', metadata: { purpose: 'ticket_purchase', confirmationCode: 'ABCD1234' } } },
    };
    constructWebhookEvent.mockReturnValue(event);

    const res = await POST(makeRequest(event));

    expect(res.status).toBe(200);
    expect(voidReservedTicketOrder).toHaveBeenCalledWith(expect.anything(), 'order_1');
  });

  it('is idempotent: the same event ID replayed does not re-finalize or re-email', async () => {
    const event = succeededEvent('evt_replay', 'pi_replay');
    constructWebhookEvent.mockReturnValue(event);

    const first = await POST(makeRequest(event));
    expect((await first.json()).duplicate).toBe(false);
    expect(finalizeCapturedTicketOrder).toHaveBeenCalledTimes(1);
    expect(processNotificationJobs).toHaveBeenCalledTimes(1);

    // Stripe resends webhooks on any non-2xx or timeout — a real retry
    // looks exactly like this: same event.id, sent again.
    const second = await POST(makeRequest(event));
    const secondJson = await second.json();

    expect(second.status).toBe(200);
    expect(secondJson.duplicate).toBe(true);
    // The core assertion: replay must not double-issue tickets or emails.
    expect(finalizeCapturedTicketOrder).toHaveBeenCalledTimes(1);
    expect(processNotificationJobs).toHaveBeenCalledTimes(2);
  });

  it('treats a raced duplicate insert (P2002) the same as an already-seen event', async () => {
    // Simulates two concurrent deliveries both passing the findUnique dedup
    // check before either has committed its processedWebhookEvent row — the
    // route's own catch(P2002) branch is what has to save it here.
    const event = succeededEvent('evt_race', 'pi_race');
    constructWebhookEvent.mockReturnValue(event);
    processedEvents.add('stripe:evt_race'); // pre-seed so create() throws P2002
    // But make findUnique (the dedup read) miss, to force the code down the
    // "not a duplicate yet" path into the create() that then races.
    const originalHas = processedEvents.has.bind(processedEvents);
    let findUniqueCalls = 0;
    processedEvents.has = ((key: string) => {
      if (key === 'stripe:evt_race' && findUniqueCalls === 0) {
        findUniqueCalls++;
        return false;
      }
      return originalHas(key);
    }) as typeof processedEvents.has;

    const res = await POST(makeRequest(event));
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.duplicate).toBe(true);
  });

  it('puts an ad campaign live when its up-front charge succeeds, and refuses a short payment', async () => {
    // Charged up front (2026-09-02): the campaign goes live on the event that
    // says the money landed, with the run starting at the event's time.
    adFindUnique.mockResolvedValue({ id: 'ad_1', status: 'AWAITING_PAYMENT', runDays: 14, budgetCents: 12000 });
    ticketOrderFindUnique.mockResolvedValue(null);
    const event = {
      id: 'evt_ad_paid', type: 'payment_intent.succeeded', created: 1_700_000_000,
      data: { object: { id: 'pi_ad', amount_received: 12000, currency: 'usd', metadata: { adId: 'ad_1' } } },
    };
    constructWebhookEvent.mockReturnValue(event);
    const res = await POST(makeRequest(event));
    expect(res.status).toBe(200);
    expect(adUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'ad_1' },
      data: expect.objectContaining({ status: 'APPROVED', stripePaymentIntentId: 'pi_ad' }),
    }));
    const { startsAt, endsAt } = adUpdate.mock.calls[0][0].data as { startsAt: Date; endsAt: Date };
    expect(endsAt.getTime() - startsAt.getTime()).toBe(14 * 24 * 60 * 60 * 1000);

    // Fifty cents against a $120 budget: signed, real, and not enough.
    adUpdate.mockClear();
    adFindUnique.mockResolvedValue({ id: 'ad_2', status: 'AWAITING_PAYMENT', runDays: 14, budgetCents: 12000 });
    const short = {
      id: 'evt_ad_short', type: 'payment_intent.succeeded', created: 1_700_000_000,
      data: { object: { id: 'pi_ad_short', amount_received: 50, currency: 'usd', metadata: { adId: 'ad_2' } } },
    };
    constructWebhookEvent.mockReturnValue(short);
    const res2 = await POST(makeRequest(short));
    expect(res2.status).toBe(200);
    expect(adUpdate).not.toHaveBeenCalled();
  });

  it('flags a non-venue payee onboarded when its account reports payouts_enabled', async () => {
    const event = accountUpdated('evt_acct_artist', 'acct_artist_payee', true);
    constructWebhookEvent.mockReturnValue(event);

    const res = await POST(makeRequest(event));

    expect(res.status).toBe(200);
    expect(profiles.find((p) => p.id === 'artist')?.stripeConnectOnboarded).toBe(true);
  });

  it('never flags a VENUE from this event, because the return route asks a harder question', async () => {
    /* A venue is the merchant on its own shows, so `connect/return` sets the
       flag only on `payoutReady && merchantReady`. `payouts_enabled` says
       nothing about `card_payments`, and `stripeConnectOnboarded` is what
       POST /api/shows/[showId]/tickets reads to pick a settlement mode — so a
       venue flagged here is chosen for VENUE_DIRECT, a charge created on an
       account that cannot take one, failing for the buyer at purchase time. */
    const event = accountUpdated('evt_acct_venue', 'acct_venue_payee', true);
    constructWebhookEvent.mockReturnValue(event);

    const res = await POST(makeRequest(event));

    expect(res.status).toBe(200);
    expect(profiles.find((p) => p.id === 'venue')?.stripeConnectOnboarded).toBe(false);
  });

  it('writes nothing while the account still cannot receive payouts', async () => {
    const event = accountUpdated('evt_acct_not_yet', 'acct_artist_payee', false);
    constructWebhookEvent.mockReturnValue(event);

    const res = await POST(makeRequest(event));

    expect(res.status).toBe(200);
    expect(profileUpdateMany).not.toHaveBeenCalled();
  });

  it('voids reserved ticket orders on payment_intent.payment_failed', async () => {
    const event = {
      id: 'evt_failed',
      type: 'payment_intent.payment_failed',
      created: Math.floor(Date.now() / 1000),
      data: { object: { id: 'pi_failed' } },
    };
    constructWebhookEvent.mockReturnValue(event);
    ticketOrderFindMany.mockResolvedValue([{ ...PLATFORM_ORDER, id: 'order_9' }]);
    adFindUnique.mockResolvedValue(null);

    const res = await POST(makeRequest(event));

    expect(res.status).toBe(200);
    expect(voidReservedTicketOrder).toHaveBeenCalledWith(expect.anything(), 'order_9');
  });
});

describe('signed synthetic payment intent association', () => {
  const stripe = new Stripe('sk_test_synthetic_unit_only');
  const secret = 'whsec_synthetic_unit_only';
  async function signed(event: Record<string, unknown>) {
    const payload = JSON.stringify({ livemode: false, ...event });
    const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
    // Use the real SDK signature verification; only DB state and provider
    // integration are mocked. The SDK makes no network call here.
    constructWebhookEvent.mockImplementation((body: string, sig: string) => stripe.webhooks.constructEvent(body, sig, secret));
    readRuntimeEnv.mockImplementation(name => name === 'STRIPE_SECRET_KEY' ? 'sk_test_synthetic_unit_only' : undefined);
    return POST(new Request('https://ihype.org/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': signature }, body: payload }) as import('next/server').NextRequest);
  }
  const intent = (id: string, currency: string | null = 'usd', amount = 2000, account?: string) => ({
    id, type: 'payment_intent.succeeded', created: 1700000000, account,
    data: { object: { id: 'pi_synthetic', currency, amount_received: amount, metadata: { confirmationCode: 'ABCD1234' } } },
  });
  it.each([
    ['wrong-account', intent('evt_wrong_account', 'usd', 2000, 'acct_wrong')],
    ['short', intent('evt_short_amount', 'usd', 50)],
    ['wrong-currency', intent('evt_wrong_currency', 'eur')],
    ['missing-currency', intent('evt_missing_currency', null)],
  ])('does not associate, finalize or enqueue for a genuinely signed %s event', async (_label, event) => {
    ticketOrderFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(PLATFORM_ORDER);
    expect((await signed(event)).status).toBe(200);
    expect(ticketOrderUpdate).not.toHaveBeenCalled();
    expect(finalizeCapturedTicketOrder).not.toHaveBeenCalled();
    expect(notificationUpsert).not.toHaveBeenCalled();
  });
  it('does not finalize if the conditional association loses a concurrent race', async () => {
    ticketOrderFindUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(PLATFORM_ORDER);
    ticketOrderUpdate.mockResolvedValueOnce({ count: 0 });
    expect((await signed(intent('evt_lost_race'))).status).toBe(200);
    expect(ticketOrderUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'order_1', totalChargeCents: 2000, OR: [{ stripePaymentIntentId: null }, { stripePaymentIntentId: 'pi_synthetic' }] }),
    }));
    expect(finalizeCapturedTicketOrder).not.toHaveBeenCalled();
    expect(notificationUpsert).not.toHaveBeenCalled();
  });
  it('refuses checkout that tries to replace an already associated intent', async () => {
    ticketOrderFindUnique.mockResolvedValue({ ...PLATFORM_ORDER, stripePaymentIntentId: 'pi_original' });
    const event = { id: 'evt_checkout_rebind', type: 'checkout.session.completed', created: 1700000000,
      data: { object: { id: 'cs_rebind', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_other', amount_total: 2000, currency: 'usd', metadata: { purpose: 'ticket_purchase', confirmationCode: 'ABCD1234' } } } };
    expect((await signed(event)).status).toBe(200);
    expect(ticketOrderUpdate).not.toHaveBeenCalled();
    expect(finalizeCapturedTicketOrder).not.toHaveBeenCalled();
    expect(notificationUpsert).not.toHaveBeenCalled();
  });
  it('keeps an otherwise sufficient but wrong-currency ad payment from entering delivery', async () => {
    ticketOrderFindUnique.mockResolvedValue(null);
    adFindUnique.mockResolvedValue({ id: 'ad_1', status: 'AWAITING_PAYMENT', runDays: 14, budgetCents: 2000 });
    const event = { id: 'evt_ad_currency', type: 'payment_intent.succeeded', created: 1700000000,
      data: { object: { id: 'pi_ad', amount_received: 2000, currency: 'eur', metadata: { adId: 'ad_1' } } } };
    expect((await signed(event)).status).toBe(200);
    expect(adUpdate).not.toHaveBeenCalled();
    expect(notificationUpsert).not.toHaveBeenCalled();
  });
});
