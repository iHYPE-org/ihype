import { describe, expect, it } from 'vitest';
import { activeLyricIndex, MAX_LYRICS_LENGTH, parseTrackLyrics } from '@/lib/track-lyrics';

describe('artist lyrics', () => {
  it('preserves plain lyrics and stanza breaks', () => {
    expect(parseTrackLyrics('  First verse\r\n\r\nSecond verse  ')).toEqual({
      text: 'First verse\n\nSecond verse', cues: [],
    });
    expect(parseTrackLyrics('')).toEqual({ text: '', cues: [] });
  });

  it('finds the current line after playing forward or seeking backward', () => {
    const cues = parseTrackLyrics('[00:02.5] First\n[01:00.025] Second')!.cues;
    expect(cues).toEqual([{ seconds: 2.5, text: 'First' }, { seconds: 60.025, text: 'Second' }]);
    expect([0, 2.5, 60.024, 60.025, 100, 1].map((time) => activeLyricIndex(cues, time)))
      .toEqual([-1, 0, 0, 1, 1, -1]);
  });

  it.each([
    '[00:02] First\nSecond',
    '[00:60] Invalid seconds',
    '[00:03] First\n[00:02] Out of order',
    '[00:03] First\n[00:03] Duplicate',
    '[00:02]',
    'Too long'.repeat(MAX_LYRICS_LENGTH),
    'NUL\0byte',
  ])('rejects invalid or oversized lyrics', (source) => {
    expect(parseTrackLyrics(source)).toBeNull();
  });
});
