export const DOOR_VIEWER_KEY = "ihype-door-active-viewer";
type Evidence = { hash: string; at: string; sync: 'local-only'; code: ''; name: null; evidenceOnly: true };

function safeRows(storage: Storage, key: string): Record<string, unknown>[] {
  try {
    const value = JSON.parse(storage.getItem(key) ?? '[]');
    return Array.isArray(value) ? value.filter(row => row && typeof row === 'object') : [];
  } catch { return []; }
}
function asEvidence(row: Record<string, unknown>): Evidence | null {
  if (typeof row.hash !== 'string' || !/^[a-f0-9]{64}$/.test(row.hash)
      || typeof row.at !== 'string' || !Number.isFinite(Date.parse(row.at))) return null;
  return { hash: row.hash, at: row.at, sync: 'local-only', code: '', name: null, evidenceOnly: true };
}

/** Preserve only non-redeemable proof when the original scanner account is
 * unknown or leaving. Never move a bearer code to another account's queue. */
export function quarantineDoorStorage(storage: Storage, keepViewerId?: string): void {
  for (let i = storage.length - 1; i >= 0; i--) {
    const key = storage.key(i);
    if (!key?.startsWith('ihype-door:')) continue;
    const match = /^ihype-door:(?:v2:([^:]+):)?([^:]+):(manifest|scans)$/.exec(key);
    if (!match || (keepViewerId && match[1] === keepViewerId)) continue;
    if (match[3] === 'scans') {
      const quarantineKey = `ihype-door-quarantine:${match[2]}`;
      const pending = safeRows(storage, key).filter(row => (row.sync === 'pending' || row.evidenceOnly === true)).map(asEvidence).filter((row): row is Evidence => Boolean(row));
      const prior = safeRows(storage, quarantineKey).map(asEvidence).filter((row): row is Evidence => Boolean(row));
      const unique = [...new Map([...prior, ...pending].map(row => [`${row.hash}:${row.at}`, row])).values()];
      if (unique.length) {
        try { storage.setItem(quarantineKey, JSON.stringify(unique)); }
        catch { /* Storage full: replace old queue with a smaller, scrubbed copy instead. */
          try { storage.setItem(key, JSON.stringify(unique)); continue; } catch { /* Remove the bearer cache if even scrubbed storage cannot be written. */ }
        }
      }
    }
    storage.removeItem(key);
  }
}

export function hasPendingDoorScans(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key?.startsWith('ihype-door:') && key.endsWith(':scans') && safeRows(window.localStorage, key).some(row => row.sync === 'pending')) return true;
    }
  } catch { /* Storage may be unavailable. */ }
  return false;
}
