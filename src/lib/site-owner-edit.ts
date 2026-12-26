/** Only these non-mutating navigation intents can be emitted by the
 * owner-only embedded draft. No arbitrary URLs, selectors or API actions. */
export const ownerEditTargets = ['artwork', 'bio', 'tracks', 'gallery', 'externalVideo', 'videos'] as const;
export type OwnerEditTarget = typeof ownerEditTargets[number];

export function isOwnerEditTarget(value: unknown): value is OwnerEditTarget {
  return typeof value === 'string' && ownerEditTargets.some(target => target === value);
}
