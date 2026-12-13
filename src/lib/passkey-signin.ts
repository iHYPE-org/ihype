import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { isSafeLocalRedirect, resolvePostAuthRedirect } from '@/lib/auth-redirects';
import { buildAdminSessionCookie, buildAuthSessionCookie } from '@/lib/auth-session';
import { checkAndRecordLogin } from '@/lib/login-security';
import { getPasskeyAuthenticationOptions, verifyPasskeyAuthentication } from '@/lib/passkey';
import { claimPasskeyChallenge } from '@/lib/passkey-challenge';
import { consumeRateLimit } from '@/lib/rate-limit';
import { readClientAddress } from '@/lib/request-meta';
import { log } from '@/lib/logger';
import { bindAdminDeviceAfterPasskey } from '@/lib/admin-passkey-signin';
import { isAllowedAdminEmail } from '@/lib/admin-allowlist';
import { ADMIN_DEVICE_COOKIE } from '@/lib/auth-redirects';

const isProduction = process.env.NODE_ENV === 'production';

// GET — generate discoverable-credential authentication options
export async function getPasskeySignIn(request: Request, admin: boolean) {
  const challengeCookie = admin ? 'pk_admin_challenge' : 'pk_auth_challenge';
  const requestedRedirect = new URL(request.url).searchParams.get('callbackUrl');
  const safeRedirect = isSafeLocalRedirect(requestedRedirect) ? requestedRedirect : null;

  try {
    const clientAddress = readClientAddress(request);
    // Longer DO deadline than the default. This bucket is keyed per client
    // IP on an endpoint one person hits a few times a week, so its Durable
    // Object is evicted between uses and nearly every call pays a cold
    // start — that produced 67 timeouts against the 750ms default, each one
    // dropping sign-in to the halved KV limit. Sign-in already takes a
    // moment; an extra second on a cold object is invisible next to being
    // rate-limited out of your own account.
      const rl = await consumeRateLimit(`pk-auth-options:${clientAddress}`, { limit: 20, windowMs: 60 * 1000, timeoutMs: 2500 });
    if (!rl.allowed) return NextResponse.json({ error: 'Too many sign-in attempts — wait a minute and try again.' }, { status: 429 });

    const options = await getPasskeyAuthenticationOptions();

    const resp = NextResponse.json(options);
    resp.cookies.set(challengeCookie, options.challenge, {
      httpOnly: true,
      sameSite: 'strict',
      maxAge: 300,
      path: '/',
      secure: isProduction,
    });
    if (!admin && safeRedirect) {
      resp.cookies.set('pk_auth_callback', safeRedirect, {
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 300,
        path: '/',
        secure: isProduction,
      });
    } else if (!admin) {
      resp.cookies.delete('pk_auth_callback');
    }

    return resp;
  } catch (err) {
    log.error('[passkey/auth]', err instanceof Error ? err : { error: String(err) }, 'GET error');
    return NextResponse.json({ error: 'Could not start passkey sign-in.' }, { status: 500 });
  }
}

// POST — verify assertion and issue a session cookie
export async function postPasskeySignIn(request: Request, admin: boolean) {
  const challengeCookie = admin ? 'pk_admin_challenge' : 'pk_auth_challenge';
  const clearChallenge = (resp: NextResponse) => {
    resp.cookies.delete(challengeCookie);
    if (!admin) resp.cookies.delete('pk_auth_callback');
    return resp;
  };

  try {
    const clientAddress = readClientAddress(request);
    const rl = await consumeRateLimit(`pk-auth:${clientAddress}`, { limit: 10, windowMs: 60 * 1000, timeoutMs: 2500 });
    if (!rl.allowed) return NextResponse.json({ error: 'Too many sign-in attempts — wait a minute and try again.' }, { status: 429 });

    const { cookies } = await import('next/headers');
    const jar = await cookies();
    const challenge = jar.get(challengeCookie)?.value;
    const callbackRedirect = jar.get('pk_auth_callback')?.value;
    if (!challenge) return NextResponse.json({ error: 'Challenge expired. Try again.' }, { status: 400 });

    // Spend the challenge before verifying it. The cookie used to be the only
    // record it had ever been issued, so a captured request — assertion body
    // plus its Cookie header — could be replayed for five minutes and handed a
    // session. The refusal wears the same sentence as an expired challenge on
    // purpose: a distinct message would tell whoever is replaying exactly
    // which barrier they hit.
    if ((await claimPasskeyChallenge('signin', challenge)) === 'replay') {
      return clearChallenge(NextResponse.json({ error: 'Challenge expired. Try again.' }, { status: 400 }));
    }

    const body = await request.json();

    let userId: string | null;
    try {
      userId = await verifyPasskeyAuthentication(body, challenge);
    } catch (err) {
      log.error('[passkey/auth]', err instanceof Error ? err : { error: String(err) }, 'verification threw');
      return clearChallenge(NextResponse.json({ error: 'Passkey verification failed.' }, { status: 401 }));
    }

    if (!userId) return clearChallenge(NextResponse.json({ error: 'Passkey verification failed.' }, { status: 401 }));

    const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true, image: true, role: true, emailVerified: true, lastLoginCountry: true } });
    if (!user) return clearChallenge(NextResponse.json({ error: 'User not found.' }, { status: 404 }));

    if (admin && (user.role !== 'ADMIN' || !isAllowedAdminEmail(user.email))) {
      return clearChallenge(NextResponse.json({ error: 'Staff access required.' }, { status: 403 }));
    }
    const sessionCookie = await (admin ? buildAdminSessionCookie(user) : buildAuthSessionCookie(user));
    if (!sessionCookie) return clearChallenge(NextResponse.json({ error: 'Server misconfiguration.' }, { status: 500 }));

    void checkAndRecordLogin(user, request);

    // An administrator's passkey sign-in also binds this device to the
    // console, so /admin opens without a second passkey ceremony
    // (src/lib/admin-passkey-signin.ts). Never fails the sign-in.
    const deviceCookie = admin ? await bindAdminDeviceAfterPasskey({
      user,
      existingDeviceCookie: jar.get(ADMIN_DEVICE_COOKIE)?.value,
      userAgent: request.headers.get('user-agent') ?? '',
      ipAddress: clientAddress,
    }) : null;

    const resp = NextResponse.json({ redirect: admin ? '/admin' : resolvePostAuthRedirect(callbackRedirect) });
    resp.cookies.set(sessionCookie);
    if (deviceCookie) resp.cookies.set(deviceCookie);
    clearChallenge(resp);
    return resp;
  } catch (err) {
    log.error('[passkey/auth]', err instanceof Error ? err : { error: String(err) }, 'unhandled error');
    return NextResponse.json({ error: 'Sign-in failed. Please try again.' }, { status: 500 });
  }
}
