import { describe, expect, it, vi } from 'vitest';
import { isAdvertisingTrack, observeConfirmedAdPlayback } from '@/lib/confirmed-ad-playback';

function fixture() {
  const callbacks = new Map<string, (event: Event) => void>();
  const src = 'https://ihype.test/fixture.wav';
  const media = {
    currentSrc: src, currentTime: 0, paused: true, ended: false, seeking: false, error: null, readyState: 2,
    addEventListener: (name: string, callback: (event: Event) => void) => callbacks.set(name, callback),
    removeEventListener: (name: string) => callbacks.delete(name),
  };
  let current = true;
  const report = vi.fn();
  const unsubscribe = observeConfirmedAdPlayback(media as unknown as HTMLMediaElement, src, () => current, report);
  return { media, report, callbacks, unsubscribe, changeTrack: () => { current = false; }, emit: (name: string, isTrusted = true) => callbacks.get(name)?.({ isTrusted } as Event) };
}

describe('confirmed ad playback', () => {
  it('requires trusted playback progress and reports once', () => {
    const f = fixture();
    f.emit('playing');
    f.media.paused = false;
    f.emit('canplay');
    f.emit('playing');
    expect(f.report).not.toHaveBeenCalled();
    f.media.currentTime = 0.2;
    f.emit('timeupdate', false);
    expect(f.report).not.toHaveBeenCalled();
    f.emit('timeupdate');
    f.media.currentTime = 0.5;
    f.emit('timeupdate');
    expect(f.report).toHaveBeenCalledTimes(1);
    f.unsubscribe();
    expect(f.callbacks.size).toBe(0);
  });

  it('never reports blocked, paused, seek-only or unavailable audio', () => {
    const f = fixture();
    f.media.currentTime = 0.2;
    f.emit('timeupdate');
    f.media.paused = false;
    f.emit('playing');
    f.media.seeking = true;
    f.emit('seeking');
    f.media.currentTime = 25;
    f.emit('timeupdate');
    f.media.seeking = false;
    f.emit('seeked');
    f.emit('timeupdate');
    f.media.readyState = 1;
    f.media.currentTime = 25.5;
    f.emit('timeupdate');
    expect(f.report).not.toHaveBeenCalled();
  });

  it('rejects stale source and identity events and resets after buffering', () => {
    const f = fixture();
    f.media.paused = false;
    f.emit('playing');
    f.emit('waiting');
    f.media.currentTime = 0.5;
    f.emit('timeupdate');
    expect(f.report).not.toHaveBeenCalled();
    f.media.currentSrc += '?changed';
    f.media.currentTime = 1;
    f.emit('timeupdate');
    f.media.currentSrc = 'https://ihype.test/fixture.wav';
    f.emit('playing');
    f.changeTrack();
    f.media.currentTime = 2;
    f.emit('timeupdate');
    expect(f.report).not.toHaveBeenCalled();
  });

  it('identifies both live ad slots and old marketplace snapshots', () => {
    expect(isAdvertisingTrack({ id: 'mkt_ad' })).toBe(true);
    expect(isAdvertisingTrack({ id: 'new-queue-item', adClipId: '0x123' })).toBe(true);
    expect(isAdvertisingTrack({ id: '0x123' })).toBe(false);
  });
});
