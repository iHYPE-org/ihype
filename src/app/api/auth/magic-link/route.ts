import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { log } from '@/lib/logger';
import { publicListenReturnPath } from '@/lib/public-listen-paths';
import { sendMagicLinkEmail } from '@/lib/magic-link';
import { isAllowedAdminEmail } from '@/lib/admin-allowlist';
import { consumeRateLimit } from '@/lib/rate-limit';
import { readClientAddress } from '@/lib/request-meta';
import { useSecureAuthCookies } from '@/lib/auth-cookie';
import { appendPending, decoyDigest, magicLinkPendingCookie, readPendingCookie } from '@/lib/magic-link-pending';

/* Every 200 adds a digest to this browser's pending list: the sent token's when
   a link went out, a random decoy when nothing did (unknown address, admin,
   rate limit), so the marker reveals nothing an `ok:true` does not. The confirm
   page auto-submits only the link whose digest is on the list
   (magic-link-pending.ts). */
export async function POST(request: Request) {
  let sentDigest: string | null = null;
  const response = await requestMagicLink(request, (digest) => {
    sentDigest = digest;
  });
  if (response.status === 200) {
    const value = appendPending(readPendingCookie(request), sentDigest ?? decoyDigest());
    response.cookies.set(magicLinkPendingCookie(value, useSecureAuthCookies()));
  }
  return response;
}

async function requestMagicLink(request: Request, onSent: (digest: string) => void) {
  try {
    const clientAddress = readClientAddress(request);
    // Longer DO deadline than the default. This bucket is keyed per client
    // IP on an endpoint one person hits a few times a week, so its Durable
    // Object is evicted between uses and nearly every call pays a cold
    // start — that produced 67 timeouts against the 750ms default, each one
    // dropping sign-in to the halved KV limit. Sign-in already takes a
    // moment; an extra second on a cold object is invisible next to being
    // rate-limited out of your own account.
      const rl = await consumeRateLimit(`magic-link:${clientAddress}`, { limit: 5, windowMs: 15 * 60 * 1000, timeoutMs: 2500 });
    if (!rl.allowed) {
      return NextResponse.json(
        { error: 'Too many attempts. Wait a few minutes and try again.' },
        { status: 429 },
      );
    }

    let email: string;
    let callbackUrl: string | undefined;
    try {
      const body = await request.json();
      email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
      callbackUrl = publicListenReturnPath(body.callbackUrl);
    } catch {
      return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
    }

    if (!email) return NextResponse.json({ error: 'Email is required.' }, { status: 400 });

    /* Per-ADDRESS limit on top of the per-IP one (security sweep, 2026-09-02).
       The IP bucket alone let N addresses send 5N sign-in emails every 15
       minutes to one member — inbox bombing, each mail carrying a live
       15-minute bearer token. Answered `ok:true` like every other refusal
       here, so the limit reveals nothing about whether the account exists. */
    const perEmail = await consumeRateLimit(`magic-link:email:${email}`, {
      limit: 3,
      windowMs: 15 * 60 * 1000,
      timeoutMs: 2500,
    });
    if (!perEmail.allowed) return NextResponse.json({ ok: true });

    const user = await db.user.findUnique({ where: { email }, select: { id: true, role: true } });
    if (!user) {
      // Do not reveal whether an account exists.
      return NextResponse.json({ ok: true });
    }

    /* The admin signs in with a passkey and nothing else (owner, 2026-08-24:
       "Admin Mode needs passkey only security"). A magic link is exactly the
       email-deliverable credential that policy exists to remove, so the admin
       account never gets one — answered with the same ok:true as an unknown
       address, because "this address is the admin" is itself information. */
    if (user.role === 'ADMIN' || isAllowedAdminEmail(email)) {
      log.warn('magic-link: refused for admin account (passkey-only policy)');
      return NextResponse.json({ ok: true });
    }

    onSent(await sendMagicLinkEmail(user.id, email, callbackUrl));

    return NextResponse.json({ ok: true });
  } catch (error) {
    log.error('[magic-link]', error instanceof Error ? error : null, 'Magic link request failed');
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
