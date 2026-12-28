import { describe, expect, it, vi } from 'vitest';
import { publicShareUrl, publicTrackAnchor, sharePublicLink } from '@/lib/public-share';

const origin = 'https://ihype.org';
describe('public-only generic share', () => {
  it('keeps canonical public paths and fragments without attaching personal attribution', () => {
    expect(publicShareUrl('/', origin)).toBe(origin + '/');
    expect(publicShareUrl('/register', origin)).toBe(origin + '/register');
    expect(publicShareUrl('/site/artist-one#track-0xa1b2', origin)).toBe(origin + '/site/artist-one#track-0xa1b2');
    expect(publicShareUrl('/site/artist-one#release', origin)).toBe(origin + '/site/artist-one#release');
    expect(publicShareUrl('/listen-first?track=0xabc', origin)).toBe(origin + '/listen-first?track=0xabc');
    expect(publicShareUrl('/shows/local-show', origin)).toBe(origin + '/shows/local-show');
    expect(publicTrackAnchor('0xa1b2')).toBe('track-0xa1b2');
    expect(publicTrackAnchor('private/id')).toBeNull();
  });
  it.each([
    null, 'https://elsewhere.invalid/site/a', '//elsewhere.invalid', '/app/artists/a',
    '/app/tracks/0xabc', '/site/a?preview=draft', '/site/a?ref=secret', '/site/a#contact',
    '/listen-first?track=0xabc&ref=secret', '/listen-first?track=private', '/listen-first?track=0xabc#foo', '/api/media/secret', '/shows/a?checkout=success', '/shows/a/poster', '/site/a/edit',
  ])('refuses non-public or personalized targets: %s', path => {
    expect(publicShareUrl(path, origin)).toBeNull();
  });
  it('invokes native share with title + canonical URL and no copy or lookup', async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn();
    expect(await sharePublicLink('/site/a', 'Artist', origin, { share, clipboard: { writeText } })).toEqual({ state: 'shared' });
    expect(share).toHaveBeenCalledExactlyOnceWith({ title: 'Artist', url: origin + '/site/a' });
    expect(writeText).not.toHaveBeenCalled();
  });
  it('does not silently copy after the visitor cancels the native sheet', async () => {
    const share = vi.fn().mockRejectedValue(new DOMException('cancel', 'AbortError'));
    const writeText = vi.fn();
    expect(await sharePublicLink('/shows/a', 'Show', origin, { share, clipboard: { writeText } })).toEqual({ state: 'cancelled' });
    expect(writeText).not.toHaveBeenCalled();
  });
  it('copies only the canonical URL when native share is absent or unavailable', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    expect(await sharePublicLink('/site/a#release', 'Release', origin, { clipboard: { writeText } })).toEqual({ state: 'copied' });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(origin + '/site/a#release');
  });
  it('reports a selectable fallback on denial, never false success', async () => {
    const share = vi.fn().mockRejectedValue(new Error('unavailable'));
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    expect(await sharePublicLink('/shows/a', 'Show', origin, { share, clipboard: { writeText } })).toEqual({ state: 'copy', url: origin + '/shows/a' });
  });
});
