/** Only the existing, explicitly public page family. Never include referral,
 * checkout, owner or private media URLs, even if a caller passes one. */
const PUBLIC_PATH = /^(?:\/(?:register)?|\/site\/[a-z0-9_-]+(?:#(?:release|track-0x[a-f0-9]+))?|\/shows\/[a-z0-9_-]+|\/listen-first\?track=0x[a-f0-9]{1,128})$/i;

export function publicShareUrl(path: string | null, origin: string): string | null {
  if (!path || !PUBLIC_PATH.test(path)) return null;
  try {
    const base = new URL(origin);
    if (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))) return null;
    return new URL(path, base.origin).href;
  } catch {
    return null;
  }
}

export function canUsePublicSharePath(path: string | null): path is string {
  return Boolean(path && PUBLIC_PATH.test(path));
}

export function publicTrackAnchor(hexId: string) {
  return /^0x[a-f0-9]+$/i.test(hexId) ? 'track-' + hexId : null;
}

type SharePort = {
  share?: (data: ShareData) => Promise<void>;
  clipboard?: { writeText: (text: string) => Promise<void> };
};

export type PublicShareResult = { state: 'shared' | 'copied' | 'cancelled' | 'unavailable' }
  | { state: 'copy'; url: string };

/** Call directly from the click, with no network read before Web Share. A
 * dismissed native sheet is a cancellation, not permission to copy/send. */
export async function sharePublicLink(path: string | null, title: string, origin: string, port: SharePort): Promise<PublicShareResult> {
  const url = publicShareUrl(path, origin);
  if (!url) return { state: 'unavailable' };
  if (port.share) {
    try {
      await port.share({ title, url });
      return { state: 'shared' };
    } catch (error) {
      if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') return { state: 'cancelled' };
    }
  }
  if (port.clipboard?.writeText) {
    try {
      await port.clipboard.writeText(url);
      return { state: 'copied' };
    } catch { /* Expose a selectable URL instead of claiming success. */ }
  }
  return { state: 'copy', url };
}
