export type ReviewQueue = {
  label: string;
  href: string;
  owner: string;
  priority: number;
  count: number | null;
  oldest: Date | null;
  targetHours: number;
};

export function queueAgeHours(queue: ReviewQueue, now: Date): number | null {
  return queue.oldest && queue.count !== null && queue.count > 0
    ? Math.max(0, (now.getTime() - queue.oldest.getTime()) / 3600000)
    : null;
}

export function queueStatus(queue: ReviewQueue, now: Date): string {
  if (queue.count === null) return 'Unverified';
  if (!queue.count) return 'Clear';
  const age = queueAgeHours(queue, now);
  if (age === null) return 'Waiting · age unknown';
  return age >= queue.targetHours ? 'Past review target' : 'Waiting';
}

export function prioritizeReviewQueues(queues: readonly ReviewQueue[], now: Date): ReviewQueue[] {
  function rank(q: ReviewQueue) {
    if (q.count === null) return 0;
    if ((queueAgeHours(q, now) ?? -1) >= q.targetHours) return 1;
    return q.count > 0 ? 2 : 3;
  }
  return [...queues].sort((a, b) => rank(a) - rank(b) || a.priority - b.priority
    || (queueAgeHours(b, now) ?? 0) - (queueAgeHours(a, now) ?? 0));
}

/** Gross added track payload bytes at the last 30-day pace, not vendor usage. */
export function forecastTrackBytes60d(bytes30d: number | null): number | null {
  return bytes30d !== null && Number.isFinite(bytes30d) && bytes30d >= 0 ? bytes30d * 2 : null;
}
