/** Only the read-only destinations offered by the visitor listening page.
 * Never accept arbitrary redirects, action tokens, affiliate data or queries.
 * These paths preserve context, not a pending mutation. */
const DESTINATION = /^\/app\/(?:artists\/[a-z0-9_-]{1,120}|tracks\/0x[a-fA-F0-9]{1,128}|shows\/[a-z0-9_-]{1,120}\?from=listen#save-show)$/;
export function publicListenReturnPath(value: unknown): string | undefined {
  return typeof value === 'string' && !/[\u0000-\u001f\u007f\\]/.test(value) && DESTINATION.test(value) ? value : undefined;
}
export function publicListenJoinPath(destination: string) {
  const path = publicListenReturnPath(destination);
  return path ? '/register?callbackUrl=' + encodeURIComponent(path) : '/register';
}

/** Authenticated first-run onboarding is a read-only destination, never an
 * invitation action. Returning sign-in still omits a callback by default. */
export function emailAuthReturnPath(value: unknown): string | undefined {
  return value === '/welcome' ? value : publicListenReturnPath(value);
}
