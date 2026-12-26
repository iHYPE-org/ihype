/**
 * Report only confirmed advancement of the active media element. The player's
 * optimistic "playing" state, loaded metadata and a successful play() promise
 * are not evidence of playback. Seek/buffer/pause/source changes reset the
 * baseline. A real timeupdate must advance from a matching source.
 */
export function observeConfirmedAdPlayback(
  media: HTMLMediaElement,
  source: string,
  isCurrent: () => boolean,
  report: () => void,
): () => void {
  let baseline: number | null = null;
  let confirmed = false;
  const matches = () => isCurrent() && media.currentSrc === source &&
    !media.paused && !media.ended && !media.seeking && !media.error &&
    media.readyState >= 2 && Number.isFinite(media.currentTime);
  const reset = () => { baseline = null; };
  const start = (event: Event) => {
    baseline = event.isTrusted && matches() ? media.currentTime : null;
  };
  const progress = (event: Event) => {
    if (confirmed || !event.isTrusted) return;
    if (!matches()) { reset(); return; }
    if (baseline !== null && media.currentTime > baseline + 0.01) {
      confirmed = true;
      report();
      return;
    }
    baseline = media.currentTime;
  };
  const resetEvents = ['pause', 'seeking', 'seeked', 'waiting', 'stalled', 'loadstart', 'emptied', 'error', 'ended'] as const;
  media.addEventListener('playing', start);
  media.addEventListener('timeupdate', progress);
  for (const event of resetEvents) media.addEventListener(event, reset);
  return () => {
    media.removeEventListener('playing', start);
    media.removeEventListener('timeupdate', progress);
    for (const event of resetEvents) media.removeEventListener(event, reset);
  };
}

/** Old player snapshots dropped adClipId and could resurrect paid spots as
 * ordinary songs. Never restore such entries or persist listener receipts. */
export function isAdvertisingTrack(track: { id: string; adClipId?: string | null }): boolean {
  return Boolean(track.adClipId) || track.id.startsWith('mkt_');
}
