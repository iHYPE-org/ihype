import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client/edge';
import { db } from '@/lib/db';
import { log } from '@/lib/logger';
import { verifyResendSignature } from '@/lib/resend-webhook';
import { classifyEmailOutcome, emailReceiptDay } from '@/lib/resend-outcomes';
import { readRuntimeEnv } from '@/lib/runtime-env';

export async function POST(request: NextRequest) {
  const secret = readRuntimeEnv('RESEND_WEBHOOK_SECRET');
  if (!secret) {
    return NextResponse.json({ error: 'Webhook secret not configured' }, { status: 500 });
  }

  const svixId = request.headers.get('svix-id') ?? '';
  const svixTimestamp = request.headers.get('svix-timestamp') ?? '';
  const svixSignature = request.headers.get('svix-signature') ?? '';
  const body = await request.text();

  if (!verifyResendSignature(body, svixId, svixTimestamp, svixSignature, secret)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  let event: { type?: unknown; data?: { to?: unknown; bounce?: { type?: unknown } } };
  try {
    event = JSON.parse(body);
    if (!event || typeof event !== 'object' || typeof event.type !== 'string') throw new Error('Invalid event');
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const outcome = classifyEmailOutcome(event.type, event.data?.bounce?.type);
  try {
    const duplicate = await db.$transaction(async (tx) => {
      const existing = await tx.processedWebhookEvent.findUnique({
        where: { source_eventId: { source: 'resend', eventId: svixId } },
        select: { id: true },
      });
      if (existing) return true;

      // Claim before writes; a concurrent duplicate rolls back the whole transaction.
      await tx.processedWebhookEvent.create({
        data: { source: 'resend', eventId: svixId },
      });
      if (outcome === 'permanent' || outcome === 'complained') {
        const recipients = Array.isArray(event.data?.to) ? event.data.to : [];
        const emails = [...new Set(recipients.filter((email): email is string => typeof email === 'string')
          .map((email) => email.trim().toLowerCase()).filter(Boolean))];
        for (const email of emails) {
          await tx.user.updateMany({
            where: { email },
            data: { emailBounced: true },
          });
        }
      }

      if (outcome) {
        const day = emailReceiptDay(new Date());
        await tx.emailWebhookDaily.upsert({
          where: { day_outcome: { day, outcome } },
          create: { day, outcome, count: 1 },
          update: { count: { increment: 1 } },
        });
        const oldest = new Date(day.getTime() - 89 * 86400000);
        await tx.emailWebhookDaily.deleteMany({ where: { day: { lt: oldest } } });
      }
      return false;
    });

    return NextResponse.json({ ok: true, duplicate });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      // Adapter error metadata differs by engine. Only acknowledge a race if
      // the actual event ledger now proves a committed competing receipt.
      const committed = await db.processedWebhookEvent.findUnique({
        where: { source_eventId: { source: 'resend', eventId: svixId } },
        select: { id: true },
      }).catch(() => null);
      if (committed) return NextResponse.json({ ok: true, duplicate: true });
    }
    log.error('[resend/webhook]', null, 'Processing failed');
    return NextResponse.json({ error: 'Webhook processing failed' }, { status: 500 });
  }
}
