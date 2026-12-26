/** The caller supplies the account's existing canonical invite URL. No lookup,
 * network delay, or mutation precedes the browser's user-activated share. */
export async function shareHypeLink(url: string, title: string, text: string): Promise<'shared' | 'copied' | 'cancelled' | 'manual'> {
  if (navigator.share) {
    try {
      await navigator.share({ url, title, text });
      return 'shared';
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return 'cancelled';
    }
  }
  return copyHypeLink(url);
}

export async function copyHypeLink(url: string): Promise<'copied' | 'manual'> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      return 'copied';
    }
  } catch {
    // The member can still select the real URL manually.
  }
  return 'manual';
}
