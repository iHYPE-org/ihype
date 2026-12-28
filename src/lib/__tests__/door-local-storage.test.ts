import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOOR_VIEWER_KEY, quarantineDoorStorage } from '@/lib/door-local-storage';
import { clearPrivateCaches } from '@/lib/private-cache';

const hash = 'a'.repeat(64);
const pending = { hash, at: '2026-12-25T12:00:00Z', sync: 'pending', code: 'opaque-credential', name: 'Private attendee' };

describe('door cache isolation', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    const storage: Storage = {
      get length() { return values.size; },
      clear: () => values.clear(),
      getItem: key => values.get(key) ?? null,
      key: index => [...values.keys()][index] ?? null,
      removeItem: key => { values.delete(key); },
      setItem: (key, value) => { values.set(key, value); },
    };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', { localStorage: storage });
  });
  afterEach(() => vi.unstubAllGlobals());
  it('quarantines old and other-account pending evidence without names or bearer codes', () => {
    localStorage.clear();
    localStorage.setItem('ihype-door:show1:manifest', JSON.stringify({ name: 'Private attendee' }));
    localStorage.setItem('ihype-door:show1:scans', JSON.stringify([pending]));
    localStorage.setItem('ihype-door:v2:other:show1:scans', JSON.stringify([pending]));
    localStorage.setItem('ihype-door:v2:current:show1:manifest', '{}');
    quarantineDoorStorage(localStorage, 'current');
    expect(localStorage.getItem('ihype-door:show1:manifest')).toBeNull();
    expect(localStorage.getItem('ihype-door:v2:other:show1:scans')).toBeNull();
    expect(localStorage.getItem('ihype-door:v2:current:show1:manifest')).toBe('{}');
    const evidence = localStorage.getItem('ihype-door-quarantine:show1')!;
    expect(JSON.parse(evidence)).toHaveLength(1);
    expect(evidence).toContain(hash);
    expect(evidence).not.toContain('opaque-credential');
    expect(evidence).not.toContain('Private attendee');
    localStorage.clear();
  });

  it('signout removes current cached manifest and preserves only fingerprint evidence even without SW', async () => {
    localStorage.clear();
    localStorage.setItem(DOOR_VIEWER_KEY, 'current');
    localStorage.setItem('ihype-door:v2:current:show1:manifest', '{}');
    localStorage.setItem('ihype-door:v2:current:show1:scans', JSON.stringify([pending]));
    await clearPrivateCaches();
    expect(localStorage.getItem(DOOR_VIEWER_KEY)).toBeNull();
    expect(localStorage.getItem('ihype-door:v2:current:show1:manifest')).toBeNull();
    expect(localStorage.getItem('ihype-door:v2:current:show1:scans')).toBeNull();
    expect(localStorage.getItem('ihype-door-quarantine:show1')).not.toContain('opaque-credential');
    localStorage.clear();
  });
});
