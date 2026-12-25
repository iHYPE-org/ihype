import { describe, expect, it } from 'vitest';
import { hasPlayableRelease, type ReadinessTrack } from '../creator-readiness';

const now = Date.parse('2026-12-25T00:00:00Z');
const ready: ReadinessTrack = { isPublished: true, publishAt: null, storageUrl: '/audio/samples/signal-chime.wav' };

describe('creator readiness release status', () => {
  it('requires released media with storage, not a held upload or future embargo', () => {
    expect(hasPlayableRelease([], now)).toBe(false);
    expect(hasPlayableRelease([
      { ...ready, isPublished: false },
      { ...ready, publishAt: '2026-12-25T00:00:01Z' },
      { ...ready, storageUrl: null },
      { ...ready, storageUrl: ' ' },
      { ...ready, publishAt: 'invalid' },
    ], now)).toBe(false);
  });
  it('recognizes an immediate or due release without fetching audio', () => {
    expect(hasPlayableRelease([ready], now)).toBe(true);
    expect(hasPlayableRelease([{ ...ready, publishAt: '2026-12-25T00:00:00Z' }], now)).toBe(true);
  });
});
