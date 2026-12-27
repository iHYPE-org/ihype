import { NextResponse, type NextRequest } from 'next/server';
import { Prisma } from '@prisma/client/edge';
import { db } from '@/lib/db';
import { constructWebhookEvent, getStripe, isStripeConfigured, WebhookSecretUnavailableError } from '@/lib/stripe';
import { log } from '@/lib/logger';
import { readRuntimeEnv } from '@/lib/runtime-env';
import { finalizeCapturedTicketOrder, voidReservedTicketOrder } from '@/lib/ticket-order-state';
import { processNotificationJobs } from '@/lib/notification-jobs';
import { deferWork } from '@/lib/defer-work';
import {
  adEventIsPlatform,
  amountCoversOrder,
  declaredLivemode,
  holdCoversBudget,
  livemodeMatchesKey,
  isUsdCurrency,
  ticketOrderMatchesEvent,
} from '@/lib/stripe-webhook-guards';

/* Every ticket-order branch reads the settlement account, charge and current
   payment identity. See stripe-webhook-guards for why a signature alone is not proof. */
const ORDER_GUARD_SELECT = { id: true, settlementMode: true, settlementAccountId: true, totalChargeCents: true, stripePaymentIntentId: true } as const;

// Compare-and-set AFTER the verified event's account/currency/amount checks.
// A second valid webhook can race the first, but must never replace its
// intent or finalize an order whose settlement facts changed after the read.
async function bindTicketIntent(tx: Pick<typeof db, 'ticketOrder'>, order: Prisma.TicketOrderGetPayload<{ select: typeof ORDER_GUARD_SELECT }>, intentId: string) {
  if (order.stripePaymentIntentId && order.stripePaymentIntentId !== intentId) return false;
  const result = await tx.ticketOrder.updateMany({
    where: { id: order.id, settlementMode: order.settlementMode, settlementAccountId: order.settlementAccountId,
      totalChargeCents: order.totalChargeCents,
      OR: [{ stripePaymentIntentId: null }, { stripePaymentIntentId: intentId }] },
    data: { stripePaymentIntentId: intentId },
  });
  return result.count === 1;
}

export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  if (process.env.NODE_ENV === 'production' && readRuntimeEnv('STRIPE_SECRET_KEY')?.startsWith('sk_test_')) {
    log.error('[stripe/webhook]', null, 'WARNING: Using test Stripe key in production!');
  }

  if (!isStripeConfigured()) {
    return NextResponse.json({ error: 'Payments not configured.' }, { status: 503 });
  }

  const signature = request.headers.get('stripe-signature');
  if (!signature) return NextResponse.json({ error: 'Missing signature.' }, { status: 400 });

  const payload = await request.text();

  /* A delivery that DECLARES the other mode can never verify under this key:
     Stripe signs a sandbox event with the sandbox endpoint's secret, which a
     live Worker does not hold. So it is refused before the signature check,
     at warn rather than error, naming the cause — a Stripe webhook endpoint
     in the other mode pointing at this URL, a dashboard defect and not a
     forged request. 341 error-level Sentry events between 2026-08-26 and
     2026-09-19 were this shape (DESIGN_SYNC row 504) and buried real ones.
     The status stays 400 so the sandbox dashboard shows the failure; the body
     is unverified and is used only to refuse, and the verified-event check
     below still runs for a body that lies about its mode. */
  const secretKey = readRuntimeEnv('STRIPE_SECRET_KEY');
  const declared = declaredLivemode(payload);
  if (secretKey && declared !== null && !livemodeMatchesKey(declared, secretKey)) {
    log.warn(
      '[stripe/webhook]',
      { declaredLivemode: declared },
      `Refused an unverified ${declared ? 'live' : 'test'}-mode delivery under a ${declared ? 'test' : 'live'} key: a Stripe webhook endpoint in the other mode points at this URL. Delete it in the Stripe Dashboard with that mode selected — no code change fixes this.`,
    );
    return NextResponse.json({ error: 'Event mode does not match this endpoint.' }, { status: 400 });
  }

  let event;
  try {
    event = constructWebhookEvent(payload, signature);
  } catch (error) {
    if (error instanceof WebhookSecretUnavailableError) {
      /* The secret is SET — this request's Cloudflare env binding came back
         empty (an intermittent platform fault, ~8% of deliveries on
         2026-08-30). 503 tells Stripe to retry; the retry is a fresh
         invocation with a fresh context, so it self-heals. 400 here would
         mislabel a transient fault as a bad delivery and stop nothing. */
      log.error('[stripe/webhook]', error, 'Webhook secret unreadable this invocation (env binding lost) — answered 503 for a Stripe retry');
      return NextResponse.json({ error: 'Webhook secret unavailable.' }, { status: 503 });
    }
    log.error('[stripe/webhook]', error instanceof Error ? error : null, 'Invalid webhook signature');
    return NextResponse.json({ error: 'Invalid signature.' }, { status: 400 });
  }

  /* A test-mode event must never drive state under a live key, nor a live
     event under a test key. Signatures already keep the two apart when each
     endpoint has its own secret; this is the check for the day they do not,
     and for a body that declared one mode and was signed for the other. */
  if (secretKey && !livemodeMatchesKey(event.livemode === true, secretKey)) {
    log.error('[stripe/webhook]', null, `Refused a ${event.livemode ? 'live' : 'test'}-mode event under the other mode's key (${event.type})`);
    return NextResponse.json({ error: 'Event mode does not match this endpoint.' }, { status: 400 });
  }
  const eventAccount = event.account ?? null;

  let finalizedOrderId: string | null = null;
  let authorizedAdId: string | null = null;
  let cancelledAdId: string | null = null;
  let duplicate = false;
  let savedPaymentMethod: {
    userId: string;
    paymentMethodId: string;
    brand: string | null;
    last4: string | null;
  } | null = null;

  if (event.type === 'checkout.session.completed') {
    const checkoutSession = event.data.object;
    if (checkoutSession.mode === 'setup' && checkoutSession.metadata?.purpose === 'ticket_payment_method') {
      const userId = checkoutSession.metadata.userId;
      const setupIntentId = typeof checkoutSession.setup_intent === 'string' ? checkoutSession.setup_intent : null;
      if (userId && setupIntentId) {
        const setupIntent = await getStripe().setupIntents.retrieve(setupIntentId, { expand: ['payment_method'] });
        const paymentMethod = typeof setupIntent.payment_method === 'string' ? null : setupIntent.payment_method;
        if (paymentMethod?.id) {
          savedPaymentMethod = {
            userId,
            paymentMethodId: paymentMethod.id,
            brand: paymentMethod.card?.brand ?? null,
            last4: paymentMethod.card?.last4 ?? null,
          };
        }
      }
    }
  }

  try {
    const result = await db.$transaction(async (tx) => {
      const existing = await tx.processedWebhookEvent.findUnique({
        where: { source_eventId: { source: 'stripe', eventId: event.id } },
        select: { id: true },
      });
      if (existing) {
        return {
          duplicate: true,
          finalizedOrderId: null as string | null,
          authorizedAdId: null as string | null,
          cancelledAdId: null as string | null,
        };
      }

      let capturedOrderId: string | null = null;
      let authorizedAdId: string | null = null;
      let cancelledAdId: string | null = null;

      if (savedPaymentMethod) {
        await tx.user.updateMany({
          where: { id: savedPaymentMethod.userId },
          data: {
            storedPaymentTokenRef: savedPaymentMethod.paymentMethodId,
            storedPaymentTokenBrand: savedPaymentMethod.brand,
            storedPaymentTokenLast4: savedPaymentMethod.last4,
          },
        });
      }

      switch (event.type) {
        /* THREE EVENTS, NOT ONE, and only the first was handled.
         *
         * Stripe is explicit that `checkout.session.completed` means the
         * customer "successfully AUTHORIZED the payment by submitting the
         * Checkout form", and that the next step is to "wait for the payment
         * to succeed or fail". For a card that is the same instant, which is
         * why one handler looked sufficient. For a delayed-notification method
         * — ACH, SEPA, Pay by Bank, Boleto, BLIK — it is 2 to 14 days later,
         * and the outcome arrives as `checkout.session.async_payment_succeeded`
         * or `..._failed`.
         *
         * We do not pin `payment_method_types`, so Checkout offers whatever the
         * account has enabled. These methods are reachable.
         *
         * The `payment_status === 'paid'` guard below was already right and is
         * what stopped the dangerous half of this: a ticket was never issued
         * before the money landed. What it could not do is issue one AFTER.
         * With no async handler, an ACH buyer paid, the funds arrived, and no
         * ticket was ever created — money taken, nothing delivered, and no
         * error anywhere because every handler did exactly what it said.
         *
         * A failure was the mirror image: the session has already COMPLETED, so
         * `checkout.session.expired` never fires for it, and the reserved order
         * sat holding a seat forever against a payment that will never arrive.
         */
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded': {
          const checkoutSession = event.data.object;
          if (
            checkoutSession.mode === 'payment' &&
            checkoutSession.payment_status === 'paid' &&
            checkoutSession.metadata?.purpose === 'ticket_purchase'
          ) {
            const confirmationCode = checkoutSession.metadata.confirmationCode;
            const paymentIntentId = typeof checkoutSession.payment_intent === 'string'
              ? checkoutSession.payment_intent
              : null;
            if (confirmationCode && paymentIntentId) {
              const order = await tx.ticketOrder.findUnique({
                where: { confirmationCode },
                select: ORDER_GUARD_SELECT,
              });
              if (order && !ticketOrderMatchesEvent(order, eventAccount)) {
                log.error('[stripe/webhook]', null, `Refused ${event.type} for order ${order.id}: event account does not match the order's settlement account`);
              } else if (order && !isUsdCurrency(checkoutSession.currency)) {
                log.error('[stripe/webhook]', null, `Refused ${event.type} for order ${order.id}: currency does not match USD`);
              } else if (order && !amountCoversOrder(checkoutSession.amount_total, order.totalChargeCents)) {
                log.error('[stripe/webhook]', null, `Refused ${event.type} for order ${order.id}: session total ${checkoutSession.amount_total ?? 'unknown'} is under the order's ${order.totalChargeCents}`);
              } else if (order && await bindTicketIntent(tx, order, paymentIntentId)) {
                /* Safe to receive twice. A card sale sends `completed` already
                   paid and no async event; a bank debit sends `completed`
                   unpaid and then `async_payment_succeeded` paid. Should both
                   ever arrive paid, `finalizeCapturedTicketOrder` reports
                   `changed: false` on the second and no tickets are reissued. */
                const finalized = await finalizeCapturedTicketOrder(tx, order.id, new Date(event.created * 1000));
                if (finalized.changed) capturedOrderId = order.id;
              } else if (order) {
                log.error('[stripe/webhook]', null, `Refused ${event.type} for order ${order.id}: payment intent or settlement no longer matches`);
              }
            }
          }
          break;
        }

        case 'checkout.session.async_payment_failed': {
          /* The bank debit was declined days after checkout. Release the seat.
             `checkout.session.expired` cannot do this — the session completed,
             so it never expires — and nothing else was watching, so the order
             held capacity indefinitely for a sale that had already failed. */
          const checkoutSession = event.data.object;
          if (checkoutSession.metadata?.purpose === 'ticket_purchase') {
            const confirmationCode = checkoutSession.metadata.confirmationCode;
            if (confirmationCode) {
              const order = await tx.ticketOrder.findUnique({
                where: { confirmationCode },
                select: ORDER_GUARD_SELECT,
              });
              // Same guard as the paid branch: a connected account must not be
              // able to void someone else's reserved seat by naming its code.
              if (order && ticketOrderMatchesEvent(order, eventAccount)) await voidReservedTicketOrder(tx, order.id);
            }
          }
          break;
        }

        case 'checkout.session.expired': {
          const checkoutSession = event.data.object;
          if (checkoutSession.metadata?.purpose === 'ticket_purchase') {
            const confirmationCode = checkoutSession.metadata.confirmationCode;
            if (confirmationCode) {
              const order = await tx.ticketOrder.findUnique({
                where: { confirmationCode },
                select: ORDER_GUARD_SELECT,
              });
              if (order && ticketOrderMatchesEvent(order, eventAccount)) await voidReservedTicketOrder(tx, order.id);
            }
          }
          break;
        }

        case 'payment_intent.amount_capturable_updated': {
          // LEGACY: a manual-capture hold from before 2026-09-02, when ad
          // budgets were only authorised at checkout. Campaigns paid since
          // then are charged up front and go live on `payment_intent.succeeded`
          // below; this branch stays so a checkout session issued under the
          // old model and completed after the deploy still goes live.
          const paymentIntent = event.data.object;
          /* RESOLVED BY METADATA WHEN THE COLUMN IS EMPTY, and it usually is.
             Checkout creates its PaymentIntent lazily, so the campaign row has
             no `stripePaymentIntentId` until this event arrives — matching on
             the column alone found nothing and the campaign stayed
             AWAITING_PAYMENT forever with the advertiser's money on hold. The
             id is backfilled below so settlement can capture against it. */
          if (!adEventIsPlatform(eventAccount)) {
            // Ads are charged on the platform account only; a connected
            // account's manual-capture intent naming our `adId` is not ours.
            break;
          }
          const ad = await tx.ad.findUnique({
            where: { stripePaymentIntentId: paymentIntent.id },
            select: { id: true, status: true, runDays: true, budgetCents: true },
          }) ?? (typeof paymentIntent.metadata?.adId === 'string'
            ? await tx.ad.findUnique({
                where: { id: paymentIntent.metadata.adId },
                select: { id: true, status: true, runDays: true, budgetCents: true },
              })
            : null);
          if (ad && ad.status === 'AWAITING_PAYMENT' && !isUsdCurrency(paymentIntent.currency)) {
            log.error('[stripe/webhook]', null, `Refused authorization for ad ${ad.id}: currency does not match USD`);
          } else if (ad && ad.status === 'AWAITING_PAYMENT' && !holdCoversBudget(paymentIntent.amount_capturable, ad.budgetCents)) {
            log.error('[stripe/webhook]', null, `Refused authorization for ad ${ad.id}: hold ${paymentIntent.amount_capturable} is under the budget ${ad.budgetCents}`);
          } else if (ad && ad.status === 'AWAITING_PAYMENT') {
            const startsAt = new Date(event.created * 1000);
            const endsAt = new Date(startsAt.getTime() + (ad.runDays ?? 7) * 24 * 60 * 60 * 1000);
            await tx.ad.update({
              where: { id: ad.id },
              data: {
                status: 'APPROVED',
                authorizedAt: startsAt,
                startsAt,
                endsAt,
                // Settlement captures against this, so it has to be stored.
                stripePaymentIntentId: paymentIntent.id,
              },
            });
            authorizedAdId = ad.id;
          }
          break;
        }

        case 'payment_intent.payment_failed':
        case 'payment_intent.canceled': {
          const paymentIntent = event.data.object;
          const orders = await tx.ticketOrder.findMany({
            where: { stripePaymentIntentId: paymentIntent.id },
            select: ORDER_GUARD_SELECT,
          });
          for (const order of orders) {
            if (ticketOrderMatchesEvent(order, eventAccount)) await voidReservedTicketOrder(tx, order.id);
          }

          if (!adEventIsPlatform(eventAccount)) break;
          // Same lazy-PaymentIntent problem as the authorization case above.
          const ad = await tx.ad.findUnique({
            where: { stripePaymentIntentId: paymentIntent.id },
            select: { id: true, status: true },
          }) ?? (typeof paymentIntent.metadata?.adId === 'string'
            ? await tx.ad.findUnique({
                where: { id: paymentIntent.metadata.adId },
                select: { id: true, status: true },
              })
            : null);
          if (ad && ad.status === 'AWAITING_PAYMENT') {
            await tx.ad.update({ where: { id: ad.id }, data: { status: 'CANCELLED' } });
            cancelledAdId = ad.id;
          }
          break;
        }

        case 'payment_intent.succeeded': {
          const paymentIntent = event.data.object;
          let order = await tx.ticketOrder.findUnique({
            where: { stripePaymentIntentId: paymentIntent.id },
            select: ORDER_GUARD_SELECT,
          });
          /* A hosted checkout's order learns its PaymentIntent id only from
             `checkout.session.completed` — and on 2026-09-02 the LIVE endpoint
             in the Stripe dashboard was found not to subscribe to that event
             at all, so this branch would have looked the paid order up by an
             id nothing had stored and finalised nothing: a fan charged, no
             tickets, the reservation voided by the expiry cron. The intent
             carries the order's `confirmationCode` in its own metadata (set
             through `payment_intent_data` at session creation), so it is
             resolved here as well; the account and amount guards below apply
             to either lookup. This makes finalisation depend on one event
             subscription, not two. */
          if (!order) {
            const confirmationCode = paymentIntent.metadata?.confirmationCode;
            if (confirmationCode) {
              order = await tx.ticketOrder.findUnique({
                where: { confirmationCode },
                select: ORDER_GUARD_SELECT,
              });
            }
          }
          if (order && !ticketOrderMatchesEvent(order, eventAccount)) {
            log.error('[stripe/webhook]', null, `Refused ${event.type} for order ${order.id}: event account does not match the order's settlement account`);
          } else if (order && !isUsdCurrency(paymentIntent.currency)) {
            log.error('[stripe/webhook]', null, `Refused ${event.type} for order ${order.id}: currency does not match USD`);
          } else if (order && !amountCoversOrder(paymentIntent.amount_received, order.totalChargeCents)) {
            log.error('[stripe/webhook]', null, `Refused ${event.type} for order ${order.id}: received ${paymentIntent.amount_received} is under the order's ${order.totalChargeCents}`);
          } else if (order && await bindTicketIntent(tx, order, paymentIntent.id)) {
            const finalized = await finalizeCapturedTicketOrder(tx, order.id, new Date(event.created * 1000));
            if (finalized.changed) capturedOrderId = order.id;
          } else if (order) {
            log.error('[stripe/webhook]', null, `Refused ${event.type} for order ${order.id}: payment intent or settlement no longer matches`);
          }

          /* AD CAMPAIGNS GO LIVE HERE (charged up front, 2026-09-02). The
             budget is captured the moment the advertiser pays, so this is the
             event that says the money landed and the purchased run starts.
             Resolved by `metadata.adId` because Checkout creates the intent
             lazily and the row has no intent id until this arrives. Platform
             account only, and the amount received must cover the budget —
             the same guards as every other money-moving branch. */
          if (adEventIsPlatform(eventAccount) && typeof paymentIntent.metadata?.adId === 'string') {
            const ad = await tx.ad.findUnique({
              where: { id: paymentIntent.metadata.adId },
              select: { id: true, status: true, runDays: true, budgetCents: true },
            });
            if (ad && ad.status === 'AWAITING_PAYMENT' && !isUsdCurrency(paymentIntent.currency)) {
              log.error('[stripe/webhook]', null, `Refused payment for ad ${ad.id}: currency does not match USD`);
            } else if (ad && ad.status === 'AWAITING_PAYMENT' && !holdCoversBudget(paymentIntent.amount_received, ad.budgetCents)) {
              log.error('[stripe/webhook]', null, `Refused payment for ad ${ad.id}: received ${paymentIntent.amount_received} is under the budget ${ad.budgetCents}`);
            } else if (ad && ad.status === 'AWAITING_PAYMENT') {
              const startsAt = new Date(event.created * 1000);
              const endsAt = new Date(startsAt.getTime() + (ad.runDays ?? 7) * 24 * 60 * 60 * 1000);
              await tx.ad.update({
                where: { id: ad.id },
                data: {
                  status: 'APPROVED',
                  authorizedAt: startsAt,
                  startsAt,
                  endsAt,
                  // Settlement refunds against this, so it has to be stored.
                  stripePaymentIntentId: paymentIntent.id,
                },
              });
              authorizedAdId = ad.id;
            }
          }
          break;
        }

        case 'account.updated': {
          /* `charges_enabled` is the wrong signal and this used to trust it.
             It asks whether the account can accept CARD PAYMENTS; iHYPE
             captures every ticket to its own balance and pays the shares out
             as transfers, so a connected account never requests
             `card_payments` and reports `charges_enabled: false` no matter how
             completely it has onboarded. Writing that into
             `stripeConnectOnboarded` meant the flag could never become true:
             the "Verified" pill in payout settings stayed off forever and the
             Connect health cron flagged every correctly-onboarded account.

             `payouts_enabled` is the closest v1 field to the real question —
             can money reach this account — so the flag can now at least turn
             ON here. The authoritative check is `isConnectPayoutReady()` in
             the return route, which reads the v2 recipient capability
             directly; this handler is a backstop for a status that changes
             later (a verification lapsing), and is deliberately one-way: it
             never clears a flag the capability check has set, because a v1
             event about a v2 account is the less informed of the two.

             A VENUE IS EXCLUDED, BECAUSE IT HAS A HIGHER BAR AND THIS EVENT
             CANNOT SEE IT. `connect/return` sets the flag for a venue only on
             `payoutReady && merchantReady` — it is the merchant on its own
             shows, so `card_payments` is what makes that true — and this
             handler used to set it on `payouts_enabled` alone for every
             profile type, which is precisely the case that comment warns
             about: "Verified" over an account that cannot take a charge.

             That is not a cosmetic disagreement. `stripeConnectOnboarded` is
             what `POST /api/shows/[showId]/tickets` reads to pick a settlement
             mode, so a venue flagged here would be chosen for VENUE_DIRECT —
             a charge created on an account whose `card_payments` is not
             active — and it fails at PURCHASE TIME, for the buyer, on the
             venue's own show.

             The gate is a type filter rather than a capability call because
             this runs inside the webhook transaction: asking Stripe about
             `card_payments` here would put a network round trip inside it. A
             venue's flag is owned by the return route, which already asks
             that question in a place where it can. "One-way" was only ever
             about not CLEARING a flag; setting one on a weaker test than the
             authoritative path is the defect, and being one-way made it
             permanent. */
          const account = event.data.object;
          if (account.payouts_enabled) {
            await tx.profile.updateMany({
              where: { stripeConnectAccountId: account.id, type: { not: 'VENUE' } },
              data: { stripeConnectOnboarded: true },
            });
          }
          break;
        }

        case 'charge.dispute.created': {
          /* DETECTED, NOT AUTOMATED, and the distinction is deliberate.
           *
           * Where this lands depends entirely on the settlement mode, and the
           * two cases are opposites:
           *   - VENUE_DIRECT: the charge is on the venue, so Stripe debits the
           *     VENUE. Under this platform's Stripe-managed risk configuration
           *     an unrecoverable shortfall is Stripe's. iHYPE is not involved.
           *   - DESTINATION / PLATFORM: Stripe debits the PLATFORM, "with or
           *     without on_behalf_of". This is the exposure the 1.5% reserve
           *     line funds, against a fund that starts at zero.
           *
           * Stripe's guidance for the second case is to recover by reversing
           * the transfer to the act. That is real money taken back from a
           * musician, sometimes for a show they played, and it is not a
           * decision a webhook handler should make unattended. So this reports
           * and a human decides. `log.error` is what reaches Sentry here;
           * `console.error` lands in Worker logs nobody tails. */
          const dispute = event.data.object;
          log.error(
            '[stripe/webhook]',
            null,
            `DISPUTE ${dispute.id}: ${dispute.amount} ${dispute.currency} on charge ${typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id} — reason ${dispute.reason}. Check the order's settlementMode before acting: VENUE_DIRECT is the venue's, DESTINATION and PLATFORM are ours.`,
          );
          break;
        }

        case 'charge.updated': {
          /* A SKIPPED TRANSFER, which mode 2 has no other way to notice.
           *
           * On an asynchronous payment method there is a gap between
           * authorization and funds landing. If the destination account loses
           * its transfer capability or is closed in that window, Stripe SKIPS
           * the transfer and leaves the money in the platform balance, marking
           * it by setting `transfer_data` to null on the charge.
           *
           * That is silent here in a way it is not for other modes:
           * `DESTINATION` deliberately writes NO AccountsPayableEntry for the
           * act, because the transfer is supposed to be atomic with the charge.
           * So a skipped transfer leaves nobody owed anything in our database
           * and the act's share sitting on the platform, with every row looking
           * correct. Nothing else would ever ask. */
          const charge = event.data.object;
          if (
            charge.metadata?.settlementMode === 'destination' &&
            charge.transfer_data === null &&
            charge.status === 'succeeded'
          ) {
            log.error(
              '[stripe/webhook]',
              null,
              `SKIPPED TRANSFER on charge ${charge.id} (${charge.amount} ${charge.currency}): the destination lost its transfer capability or was closed, so the act's share is sitting in the platform balance with no payable row behind it. Create the transfer manually once the account is fixed.`,
            );
          }
          break;
        }

        default:
          break;
      }

      if (capturedOrderId) {
        await tx.notificationJob.upsert({
          where: { dedupeKey: `ticket-issued:${capturedOrderId}` },
          create: { type: 'TICKET_ISSUED', dedupeKey: `ticket-issued:${capturedOrderId}`, entityId: capturedOrderId },
          update: {},
        });
      }
      if (authorizedAdId) {
        await tx.notificationJob.upsert({
          where: { dedupeKey: `ad-approved:${authorizedAdId}` },
          create: { type: 'AD_APPROVED', dedupeKey: `ad-approved:${authorizedAdId}`, entityId: authorizedAdId },
          update: {},
        });
      }
      if (cancelledAdId) {
        await tx.notificationJob.upsert({
          where: { dedupeKey: `ad-payment-failed:${cancelledAdId}` },
          create: { type: 'AD_PAYMENT_FAILED', dedupeKey: `ad-payment-failed:${cancelledAdId}`, entityId: cancelledAdId },
          update: {},
        });
      }

      await tx.processedWebhookEvent.create({
        data: { source: 'stripe', eventId: event.id },
      });
      return { duplicate: false, finalizedOrderId: capturedOrderId, authorizedAdId, cancelledAdId };
    });

    duplicate = result.duplicate;
    finalizedOrderId = result.finalizedOrderId;
    authorizedAdId = result.authorizedAdId;
    cancelledAdId = result.cancelledAdId;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      duplicate = true;
    } else {
      log.error('[stripe/webhook]', error instanceof Error ? error : null, `Processing failed for ${event.id}`);
      return NextResponse.json({ error: 'Webhook processing failed.' }, { status: 500 });
    }
  }

  // Delivery is backed by a transactional job written alongside the payment
  // state above. Try immediately for low latency; the cron worker retries any
  // transient failure without asking Stripe to replay an already-processed
  // business event.
  if (finalizedOrderId || authorizedAdId || cancelledAdId || duplicate) {
    /* After the response, not before it (2026-09-24, DESIGN_SYNC row 513).
       The jobs are the oldest five pending, which may be any member's, and
       each is a claim, a delivery and a status write in series; Stripe waited
       on all of it to learn the event had landed. `deferWork` keeps the
       Worker alive for them through `waitUntil`, and the cron still retries
       anything that fails. */
    deferWork(processNotificationJobs(5), 'stripe-webhook-notify');
  }

  return NextResponse.json({ received: true, duplicate });
}
