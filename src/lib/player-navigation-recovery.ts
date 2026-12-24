/** Short-lived in-tab seek recovery for the header's explicit document rescue.
 * Not a general playback history or a playback authorization. */
export const PLAYER_NAVIGATION_RESCUE_EVENT = 'ihype-player-navigation-rescue';
export const PLAYER_NAVIGATION_RESCUE_KEY = 'ihype-player-navigation-rescue';
export const PLAYER_NAVIGATION_RECOVERY_MAX_AGE_MS = 15_000;

export type PlayerNavigationRecovery = {
  memberId: string;
  trackId: string;
  path: string;
  at: number;
  seconds: number;
};

export function matchesPlayerNavigationRecovery(value: unknown, memberId: string, trackId: string, path: string, now: number): value is PlayerNavigationRecovery {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<PlayerNavigationRecovery>;
  return Boolean(memberId && trackId && path.startsWith('/app/') &&
    v.memberId === memberId && v.trackId === trackId && v.path === path &&
    typeof v.at === 'number' && Number.isFinite(v.at) && now >= v.at && now - v.at <= PLAYER_NAVIGATION_RECOVERY_MAX_AGE_MS &&
    typeof v.seconds === 'number' && Number.isFinite(v.seconds) && v.seconds > 0);
}

export function recoverySeek(seconds: number, duration: number): number | null {
  if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(duration) || duration <= 0) return null;
  return Math.min(seconds, Math.max(0, duration - 0.05));
}
