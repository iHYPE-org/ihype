import { afterEach, describe, expect, it, vi } from 'vitest';
import { DATA_SAVING_PLAYBACK_KEY, getDataSavingPlaybackSnapshot, setDataSavingPlayback } from '@/lib/playback-data-saving';

function browser() {
  const entries = new Map<string, string>();
  const events = new EventTarget();
  vi.stubGlobal('window', Object.assign(events, {
    navigator: { connection: { saveData: true } }, // not an implicit opt-in
    localStorage: { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => entries.set(key, value) },
  }));
  return entries;
}

afterEach(() => vi.unstubAllGlobals());

describe('data-saving playback browser preference', () => {
  it('does not speculate during SSR, stays off by default, and saves explicit choices', () => {
    expect(getDataSavingPlaybackSnapshot()).toBeNull();
    const entries = browser();
    expect(getDataSavingPlaybackSnapshot()).toBe(false);
    setDataSavingPlayback(true);
    expect(entries.get(DATA_SAVING_PLAYBACK_KEY)).toBe('1');
    expect(getDataSavingPlaybackSnapshot()).toBe(true);
    setDataSavingPlayback(false);
    expect(entries.get(DATA_SAVING_PLAYBACK_KEY)).toBe('0');
    expect(getDataSavingPlaybackSnapshot()).toBe(false);
    entries.set(DATA_SAVING_PLAYBACK_KEY, 'invalid');
    expect(getDataSavingPlaybackSnapshot()).toBe(false);
  });

  it('keeps an explicit choice for this running tab if a browser refuses writes', () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error('blocked'); } };
    vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: storage }));
    setDataSavingPlayback(true);
    expect(getDataSavingPlaybackSnapshot()).toBe(true);
    setDataSavingPlayback(false);
    expect(getDataSavingPlaybackSnapshot()).toBe(false);
    browser();
    setDataSavingPlayback(false); // drop the memory-only fallback
  });
});
