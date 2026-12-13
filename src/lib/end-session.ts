import { type NextRequest, NextResponse } from 'next/server';
import { decode } from 'next-auth/jwt';
import { useSecureAuthCookies } from '@/lib/auth-cookie';
import { readSigningSecrets } from '@/lib/signing-secrets';
import { revokeSessionJti, sessionRevocationId } from '@/lib/session-revocation';
import { log } from '@/lib/logger';

/**
 * Read the session token the browser is presenting, so the server can mark it
 * dead rather than merely asking the browser to forget it.
 *
 * NextAuth splits an oversized token across `…-token.0`, `…-token.1`, which is
 * why the chunks are joined when the whole cookie is absent — the same set the
 * clearing below covers.
 */
async function readSessionClaims(request: NextRequest, name: string) {
  /* Every key a live session could have been signed with, newest first —
     a sign-out during a rotation window must still find the jti to revoke. */
  const secret = readSigningSecrets();
  if (secret.length === 0) return null;

  const whole = request.cookies.get(name)?.value;
  const chunked = [0, 1, 2]
    .map((index) => request.cookies.get(`${name}.${index}`)?.value)
    .filter(Boolean)
    .join('');
  const raw = whole || chunked;
  if (!raw) return null;

  try {
    return await decode({ token: raw, secret, salt: name });
  } catch (error) {
    // A token we cannot read is a token nobody can use either. Signing out
    // must still clear the cookies, so this is a note rather than a failure.
    log.error('[signout]', error instanceof Error ? error : { error: String(error) }, 'could not decode the session token');
    return null;
  }
}

export async function endSession(request: NextRequest, name: string, redirectTo: string, status: number) {
  const response = NextResponse.redirect(new URL(redirectTo, request.url), status);

  /* Expiring the cookie only ends the session in THIS browser. The token is a
     self-contained signed JWT good for twelve hours, so a copy taken before
     the member pressed sign-out kept working — which matters most in exactly
     the situation that makes someone press it. Revoking the sign-in's `sid` (stable
     across Auth.js's re-encodes, unlike `jti`) ends this one device's session without touching the member's others.
     (Security sweep follow-up, 2026-09-02.) */
  const claims = await readSessionClaims(request, name);
  await revokeSessionJti(
    sessionRevocationId(claims),
    typeof claims?.exp === 'number' ? claims.exp : null,
  );

  const options = {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: useSecureAuthCookies(),
    maxAge: 0,
  };
  // Expire the session cookie and any chunked variants NextAuth may have
  // written for an oversized token (…-token.0, …-token.1).
  response.cookies.set(name, '', options);
  response.cookies.set(`${name}.0`, '', options);
  response.cookies.set(`${name}.1`, '', options);
  return response;
}

