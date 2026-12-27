import { NextResponse } from 'next/server';
import { Prisma } from '@prisma/client/edge';
import { z } from 'zod';
import { db } from '@/lib/db';
import { log } from '@/lib/logger';
import { sendMagicLinkEmail } from '@/lib/magic-link';
import { useSecureAuthCookies } from '@/lib/auth-cookie';
import { appendPending, decoyDigest, magicLinkPendingCookie, readPendingCookie } from '@/lib/magic-link-pending';
import { deriveUsernameCandidate } from '@/lib/usernames';
import { randomHandle, resolveAvailableUsername } from '@/lib/available-username';
import { consumeRateLimit } from '@/lib/rate-limit';
import { readClientAddress } from '@/lib/request-meta';
import { isAdvertisingEnabledRuntime, isReservedPlatformEmail } from '@/lib/runtime-flags';
import { recordAuditEvent } from '@/lib/audit';

const ADVERTISER_CATEGORIES = ['LABEL', 'VENUE_PROMOTER', 'GEAR', 'TICKETING', 'MERCH', 'TOUR'] as const;

const schema = z.object({
  email: z.string().trim().email(),
  companyName: z.string().trim().min(2).max(120),
  contactName: z.string().trim().max(120).optional(),
  website: z.string().trim().url().or(z.literal('')).optional(),
  category: z.enum(ADVERTISER_CATEGORIES).optional(),
  pitch: z.string().trim().max(1000).optional(),
});

/**
 * Advertiser Profile — a private, non-"app-user" account for the
 * "3rd-Party Accounts" path (music stores, merch printers, live-production
 * companies) already described in Advertise.dc.html's copy but never
 * actually buildable before this. Deliberately separate from /api/register:
 * no Profile row is created (advertisers have no public page), none of the
 * music-industry-specific fields (hometown, genre, artist upload policy)
 * apply, and sign-in reuses the same passwordless magic-link mechanism as
 * every other account in this app rather than inventing a new one.
 */
export async function POST(request: Request) {
  try {
    if (!(await isAdvertisingEnabledRuntime())) {
      return NextResponse.json({ error: 'Advertiser registration is temporarily paused.' }, { status: 503 });
    }
    const clientAddress = readClientAddress(request);
    const rateLimit = await consumeRateLimit(`advertise-register:${clientAddress}`, {
      limit: 8,
      windowMs: 15 * 60 * 1000,
    });
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many signup attempts. Please wait a few minutes and try again.' },
        { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } },
      );
    }

    const body = schema.parse(await request.json());
    const email = body.email.toLowerCase();

    if (isReservedPlatformEmail(email)) {
      return NextResponse.json(
        { error: 'Please use an email address you control. @ihype.org email addresses are reserved.' },
        { status: 400 },
      );
    }

    // Do not reveal whether an address already belongs to a member. A
    // separate sign-in route is the safe recovery path (including for members
    // who want to add an advertiser profile without creating another user).
    function accepted(digest = decoyDigest()) {
      const response = NextResponse.json({ ok: true });
      response.cookies.set(magicLinkPendingCookie(appendPending(readPendingCookie(request), digest), useSecureAuthCookies()));
      return response;
    }

    const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) return accepted();

    const base = deriveUsernameCandidate(`adv-${body.companyName}`) ?? randomHandle();
    let user: { id: string; email: string | null } | undefined;
    // The unique constraint remains authoritative. If a simultaneous signup
    // took the generated handle, try a new one, never another account's email.
    for (let attempt = 0; attempt < 3; attempt++) {
      const username = await resolveAvailableUsername(attempt === 0 ? base : randomHandle());
      try {
        user = await db.$transaction(async (tx) => {
          const createdUser = await tx.user.create({
            data: {
              name: body.companyName,
              email,
              username,
              isThirteenOrOlder: true,
              role: 'ADVERTISER',
            },
            select: { id: true, email: true },
          });
          await tx.advertiserAccount.create({
            data: {
              userId: createdUser.id,
              companyName: body.companyName,
              contactName: body.contactName || null,
              website: body.website || null,
              category: body.category ?? null,
              pitch: body.pitch || null,
            },
          });
          return createdUser;
        });
        break;
      } catch (error) {
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') throw error;
        if (await db.user.findUnique({ where: { email }, select: { id: true } })) return accepted();
        if (attempt === 2) throw error;
      }
    }
    if (!user) throw new Error('Could not allocate advertiser account');
    await recordAuditEvent({
      actorUserId: user.id,
      action: 'advertiser_account_registered',
      entityType: 'user',
      entityId: user.id,
      ipAddress: clientAddress,
      metadata: { companyName: body.companyName },
    }).catch((error) => {
      log.error('[advertise/register]', error instanceof Error ? error : null, 'Audit event failed');
    });

    try {
      const sentDigest = await sendMagicLinkEmail(user.id, email);
      return accepted(sentDigest);
    } catch (error) {
      // Account creation committed. Never ask the member to create it again,
      // nor expose delivery/account existence through the response or cookie.
      log.error('[advertise/register]', error instanceof Error ? error : null, 'Sign-in link delivery failed');
      return accepted();
    }
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: error.issues[0]?.message ?? 'Invalid registration payload' },
        { status: 400 },
      );
    }
    log.error('[advertise/register]', error instanceof Error ? error : null, 'Advertiser registration failed');
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
