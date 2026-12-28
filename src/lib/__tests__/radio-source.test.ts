import { describe, expect, it } from 'vitest';
import { appendRadioPage, continuationUrl, readRadioSource } from '@/lib/radio-source';
import { toQueue } from '@/lib/mmm-play';
import type { MediaTrack } from '@/components/GlobalMediaPlayer';

const music = (id: string): MediaTrack => ({ id, mediaId: id, artistName: 'Fixture', title: id, url: '/audio/samples/signal-chime.wav' });
const ad = (id: string): MediaTrack => ({ ...music(id), mediaId: null, adClipId: 'mkt_fixture', adPlayToken: 'receipt' });

describe('explicit radio continuation', () => {
  it('retains source through queue conversion, ignoring malformed data', () => {
    const source = { kind: 'artist', slug: 'artist-a' };
    expect(toQueue([{ hexId: 'a', mediaUrl: '/fixture.wav', radioSource: source }])[0].radioSource).toEqual(source);
    expect(readRadioSource({ kind: 'station', slug: 'local', nextCursor: 123 })).toBeUndefined();
  });
  it('stays on the selected artist or actual station cursor; stops at exhaustion without a wider fallback', () => {
    expect(continuationUrl({ kind: 'artist', slug: 'artist-a' }, ['a','b'])).toBe('/api/radio/artist?exclude=a%2Cb&artist=artist-a');
    expect(continuationUrl({ kind: 'station', slug: 'local', nextCursor: 'row-id' }, ['a'])).toBe('/api/stations/local/tracks?cursor=row-id');
    expect(continuationUrl({ kind: 'station', slug: 'local', nextCursor: null }, ['a'])).toBeNull();
    expect(continuationUrl({ kind: 'artist', slug: 'artist-a' }, Array.from({ length: 400 }, (_, i) => `${i}`))).toBeNull();
    expect(continuationUrl(undefined, ['a'])).toBe('/api/radio?exclude=a');
  });
  it('appends actual new music and preserves interior receipt-carrying breaks with unique occurrences', () => {
    const added = appendRadioPage([music('a'), ad('ad-old')], [music('a'), ad('ad-leading'), music('b'), ad('ad-1'), ad('ad-2'), music('c'), ad('ad-trailing')]);
    expect(added.map(track => track.id)).toEqual(['b','ad-1','ad-2','c']);
    expect(added.filter(track => track.adClipId).map(track => track.adPlayToken)).toEqual(['receipt','receipt']);
    expect(appendRadioPage([music('a')], [music('a'), ad('ad-alone')])).toEqual([]);
  });
});
