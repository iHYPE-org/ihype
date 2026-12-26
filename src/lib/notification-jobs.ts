import { db } from '@/lib/db';
import { notifyAdvertiser } from '@/lib/ad-campaign-notify';
import { sendIssuedTicketEmail } from '@/lib/mailer';
import { formatCurrencyFromCents } from '@/lib/ticketing';
import {
  buildTicketQrCodeDataUrl,
  buildTicketVerificationUrl,
  formatTicketStatus,
} from '@/lib/tickets';
import { log } from '@/lib/logger';
import { AgreementCopyNeedsReview, deliverAgreementCopy } from '@/lib/split-agreement-copy';
import { formatDoorTime } from '@/lib/format-locale';

const LOCK_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 8;

async function deliverTicketOrder(orderId: string) {
  const order = await db.ticketOrder.findUnique({
    where: { id: orderId },
    include: {
      tickets: true,
      show: {
        select: {
          title: true,
          startsAt: true,
          timeZone: true,
          venueProfile: { select: { name: true } },
        },
      },
    },
  });
  if (!order) throw new Error(`Ticket order ${orderId} no longer exists.`);

  const tickets = await Promise.all(
    order.tickets.map(async (ticket, index) => ({
      id: ticket.id,
      serializedId: ticket.serializedId,
      status: formatTicketStatus(ticket.status),
      verificationUrl: buildTicketVerificationUrl(ticket.serializedId),
      qrCodeDataUrl: await buildTicketQrCodeDataUrl(ticket.serializedId),
      label: `Ticket ${index + 1}`,
    })),
  );
  await sendIssuedTicketEmail({
    idempotencyKey: `ticket-issued/${orderId}`,
    email: order.buyerEmail,
    name: order.buyerName,
    showTitle: order.show.title,
    venueName: order.show.venueProfile?.name,
    /* The DOOR time, on the venue's clock, named. This read `ticketingOpensAt`
       — when SALES opened — under a label that says "Event time", so the one
       email a buyer keeps told them the wrong thing twice over: the wrong
       moment, in the Worker's zone (DESIGN_SYNC row 464). */
    eventOpensAtLabel: formatDoorTime('en', order.show.startsAt, order.show.timeZone),
    // An email has no reader locale on file (User carries none), so it is English.
    totalChargeLabel: formatCurrencyFromCents(order.totalChargeCents, 'en'),
    tickets,
  });
}

async function deliverAdvertiserStatus(entityId: string, approved: boolean) {
  const ad = await db.ad.findUnique({
    where: { id: entityId },
    select: { title: true, advertiserId: true, advertiser: { select: { email: true } } },
  });
  if (!ad) throw new Error(`Ad ${entityId} no longer exists.`);
  await notifyAdvertiser(
    ad.advertiserId,
    ad.advertiser.email,
    ad.title,
    approved ? 'APPROVED' : 'PAYMENT_FAILED',
    approved ? 'Payment authorized.' : 'The card was declined or the checkout was abandoned.',
    undefined,
    `${approved ? 'ad-approved' : 'ad-payment-failed'}/${entityId}`,
  );
}

async function deliver(type: string, entityId: string) {
  if (type === 'TICKET_ISSUED') return deliverTicketOrder(entityId);
  if (type === 'AD_APPROVED') return deliverAdvertiserStatus(entityId, true);
  if (type === 'AD_PAYMENT_FAILED') return deliverAdvertiserStatus(entityId, false);
  throw new Error(`Unsupported notification job type: ${type}`);
}

export async function processNotificationJobs(limit = 10) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - LOCK_TIMEOUT_MS);
  const candidates = await db.notificationJob.findMany({
    where: {
      status: 'PENDING',
      nextAttemptAt: { lte: now },
      OR: [{ lockedAt: null }, { lockedAt: { lt: staleBefore } }],
    },
    orderBy: { createdAt: 'asc' },
    take: Math.max(1, Math.min(limit, 25)),
    select: { id: true, type: true, entityId: true, attempts: true, dedupeKey: true, recipientEmail: true, recipientKind: true, firstAttemptAt: true },
  });

  let completed = 0;
  let failed = 0;
  const deadline = Date.now() + 40_000;
  for (const job of candidates) {
    if (Date.now() >= deadline) break;
    const claimed = await db.notificationJob.updateMany({
      where: {
        id: job.id,
        status: 'PENDING',
        OR: [{ lockedAt: null }, { lockedAt: { lt: staleBefore } }],
      },
      data: { lockedAt: now, attempts: { increment: 1 }, ...(job.type === 'SIGNED_AGREEMENT_COPY' && !job.firstAttemptAt ? { firstAttemptAt: now } : {}) },
    });
    if (claimed.count !== 1) continue;

    try {
      if (job.type === 'SIGNED_AGREEMENT_COPY') {
        // Resend retains idempotency keys for 24 hours. Never blindly retry an
        // ambiguous acceptance outside that window; surface terminal review.
        if (job.firstAttemptAt && now.getTime() - job.firstAttemptAt.getTime() >= 23 * 3600_000) throw new AgreementCopyNeedsReview('Provider idempotency window expired; review required.');
        await deliverAgreementCopy(job.entityId, job.recipientEmail, job.recipientKind, job.dedupeKey);
      } else await deliver(job.type, job.entityId);
      await db.notificationJob.update({
        where: { id: job.id },
        data: { status: 'COMPLETED', completedAt: new Date(), lockedAt: null, lastError: null, ...(job.type === 'SIGNED_AGREEMENT_COPY' ? { recipientEmail: null } : {}) },
      });
      completed += 1;
    } catch (error) {
      const attempts = job.attempts + 1;
      const terminal = attempts >= MAX_ATTEMPTS || error instanceof AgreementCopyNeedsReview;
      const delayMinutes = Math.min(360, 2 ** attempts);
      await db.notificationJob.update({
        where: { id: job.id },
        data: {
          status: terminal ? 'FAILED' : 'PENDING',
          lockedAt: null,
          nextAttemptAt: new Date(Date.now() + delayMinutes * 60 * 1000),
          lastError: job.type === 'SIGNED_AGREEMENT_COPY' ? 'Agreement copy delivery requires retry or review.' : (error instanceof Error ? error.message : String(error)).slice(0, 2000),
          ...(terminal && job.type === 'SIGNED_AGREEMENT_COPY' ? { recipientEmail: null } : {}),
        },
      });
      log.error(
        '[notification-jobs]',
        job.type === 'SIGNED_AGREEMENT_COPY' ? { agreementId: job.entityId, jobId: job.id, recipientKind: job.recipientKind, terminal } : error instanceof Error ? error : { error: String(error) },
        `${job.type} delivery failed (attempt ${attempts}/${MAX_ATTEMPTS})`,
      );
      failed += 1;
    }
  }

  return { selected: candidates.length, completed, failed };
}
