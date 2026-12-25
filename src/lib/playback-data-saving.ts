'use client';

import { useSyncExternalStore } from 'react';

// This is a device/network preference, not personal profile state. It has no
// account API, service or analytics. Like accessibility settings it is saved
// on this browser, with an in-memory fallback if storage is unavailable.
export const DATA_SAVING_PLAYBACK_KEY = 'ihype-data-saving-playback';
const CHANGE = 'ihype-data-saving-playback-changed';
let memoryPreference: boolean | null = null;

export function getDataSavingPlaybackSnapshot(): boolean | null {
  if (typeof window === 'undefined') return null;
  if (memoryPreference !== null) return memoryPreference;
  try {
    return window.localStorage.getItem(DATA_SAVING_PLAYBACK_KEY) === '1';
  } catch { return false; }
}

const serverSnapshot = () => null;
function subscribe(notify: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (!event.key || event.key === DATA_SAVING_PLAYBACK_KEY) notify();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(CHANGE, notify);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(CHANGE, notify);
  };
}

/** null is the hydration window: don't start speculative media until known. */
export function useDataSavingPlayback(): boolean | null {
  return useSyncExternalStore(subscribe, getDataSavingPlaybackSnapshot, serverSnapshot);
}

export function setDataSavingPlayback(enabled: boolean) {
  try {
    window.localStorage.setItem(DATA_SAVING_PLAYBACK_KEY, enabled ? '1' : '0');
    memoryPreference = null;
  } catch { memoryPreference = enabled; }
  window.dispatchEvent(new Event(CHANGE));
}
