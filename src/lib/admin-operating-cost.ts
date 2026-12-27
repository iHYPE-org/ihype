/** Staff supply actual verified closed-month USD costs AND the contemporaneous
 * distinct active-member aggregate for the same month. The app cannot
 * reconstruct historical MAU from mutable latest-completion records. */
export type OperatingCost = { month: string; currency: 'USD'; amountCents: number; activeMembers: number; verifiedAt: string; costPerActiveCents: number | null };

export function parseOperatingCost(raw: string | undefined, now: Date): OperatingCost | null {
  if (!raw || raw.length > 2048) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const { month, currency, amountCents, activeMembers, verifiedAt, basis } = value as Record<string, unknown>;
    const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    const closedAt = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
    if (month !== previousMonth || currency !== 'USD' || basis !== 'verified-actual'
      || typeof amountCents !== 'number' || !Number.isSafeInteger(amountCents) || amountCents < 0
      || typeof activeMembers !== 'number' || !Number.isSafeInteger(activeMembers) || activeMembers < 0
      || typeof verifiedAt !== 'string') return null;
    const verifiedMs = Date.parse(verifiedAt);
    if (!Number.isFinite(verifiedMs) || new Date(verifiedMs).toISOString() !== verifiedAt
      || verifiedMs < closedAt || verifiedMs > now.getTime()) return null;
    return { month, currency, amountCents, activeMembers, verifiedAt, costPerActiveCents: activeMembers > 0 ? amountCents / activeMembers : null };
  } catch {
    return null;
  }
}
