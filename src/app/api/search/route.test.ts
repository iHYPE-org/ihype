import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newProfileSite } from '@/lib/profile-site';

const mocks = vi.hoisted(() => ({ profiles: vi.fn(), tracks: vi.fn(), shows: vi.fn(), playlists: vi.fn(), auth: vi.fn(), rate: vi.fn(), warn: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { profile: { findMany: mocks.profiles }, artistMediaAsset: { findMany: mocks.tracks }, show: { findMany: mocks.shows }, fanPlaylist: { findMany: mocks.playlists } } }));
vi.mock('@/lib/auth', () => ({ auth: mocks.auth }));
vi.mock('@/lib/rate-limit', () => ({ consumeRateLimit: mocks.rate, rateLimitHeaders: () => ({}) }));
vi.mock('@/lib/request-meta', () => ({ readClientAddress: () => 'scratch' }));
vi.mock('@/lib/logger', () => ({ log: { warn: mocks.warn } }));
vi.mock('@/lib/runtime-flags', () => ({ getDemoOwnerExclusion: () => ({ owner: { email: { notIn: ['demo@example.test'] } } }), getDemoCreatorExclusion: () => ({ creator: { email: { notIn: ['demo@example.test'] } } }) }));
import { GET } from './route';

const req = (query: string, type = 'all', limit = '60') => GET(new NextRequest(`https://ihype.org/api/search?${new URLSearchParams({ q: query, type, limit })}`));
beforeEach(() => {
  vi.resetAllMocks();
  for (const method of [mocks.profiles, mocks.tracks, mocks.shows, mocks.playlists]) method.mockResolvedValue([]);
  mocks.rate.mockResolvedValue({ allowed: true });
  mocks.auth.mockResolvedValue(null);
});

describe('bounded grouped public catalog search', () => {
  it('does not query for short, oversized or unsupported input', async () => {
    expect((await req('x')).status).toBe(200);
    expect((await req('x'.repeat(101))).status).toBe(400);
    expect((await req('artist', 'invalid')).status).toBe(400);
    expect(mocks.profiles).not.toHaveBeenCalled(); expect(mocks.tracks).not.toHaveBeenCalled();
  });
  it('reads independently bounded verified artist and venue groups, released playable music, approved upcoming public shows, and never uses account data', async () => {
    const response = await req('dance');
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(mocks.auth).not.toHaveBeenCalled(); expect(mocks.playlists).not.toHaveBeenCalled();
    for (const [i, type] of ['ARTIST', 'VENUE'].entries()) expect(mocks.profiles.mock.calls[i][0]).toMatchObject({
      take: 12, where: { type, discoverable: true, verificationStatus: 'VERIFIED', owner: { email: { notIn: ['demo@example.test'] } } },
    });
    expect(mocks.tracks.mock.calls[0][0]).toMatchObject({
      take: 12, where: { mimeType: { startsWith: 'audio/' }, profile: { type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED' }, AND: [
        { isPublished: true }, { OR: [{ storageUrl: { not: null, notIn: [''] } }, { fileDataBase64: { not: null, notIn: [''] } }] }, expect.anything(),
      ] },
    });
    expect(JSON.stringify(mocks.tracks.mock.calls[0][0])).not.toContain('"notes"');
    expect(mocks.shows.mock.calls[0][0]).toMatchObject({ take: 12, where: {
      status: { in: ['SCHEDULED', 'LIVE'] }, moderationStatus: 'APPROVED', canceledAt: null, startsAt: { gte: expect.any(Date) },
      venueProfile: { is: { type: 'VENUE', discoverable: true, verificationStatus: 'VERIFIED', owner: { email: { notIn: ['demo@example.test'] } } } },
      creator: { email: { notIn: ['demo@example.test'] } },
    } });
  });
  it('only offers a public listening context for a published music-enabled site, and never returns raw audio data', async () => {
    const site = newProfileSite('ARTIST');
    mocks.tracks.mockResolvedValue([
      { hexId: '0xabc', title: 'A', profile: { name: 'Artist', slug: 'artist', genres: [], siteConfig: { ...site, published: true } }, loudnessLufs: null, truePeakDbtp: null },
      { hexId: '0xdef', title: 'B', profile: { name: 'Artist', slug: 'artist', genres: [], siteConfig: { ...site, published: true, sections: { ...site.sections, music: false } } } },
    ]);
    const payload = await (await req('artist', 'song')).json();
    expect(payload.results[0]).toMatchObject({ publicPath: '/listen-first?track=0xabc', id: '0xabc' });
    expect(payload.results[1]).not.toHaveProperty('publicPath');
    expect(JSON.stringify(payload)).not.toMatch(/storageUrl|fileDataBase64|siteConfig|ownerId/);
  });
  it('restricts the explicit playlist scope to the requesting member and no-store', async () => {
    expect((await (await req('private','playlist')).json()).results).toEqual([]);
    expect(mocks.playlists).not.toHaveBeenCalled();
    mocks.auth.mockResolvedValue({ user: { id: 'owner' } });
    mocks.playlists.mockResolvedValue([{ id: 'p', name: 'Private playlist', _count: { items: 1 } }]);
    const response = await req('private','playlist');
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(mocks.playlists.mock.calls[0][0].where).toMatchObject({ userId: 'owner' });
    expect((await response.json()).results).toMatchObject([{ id: 'p', name: 'Private playlist', type: 'playlist' }]);
  });
  it('escapes wildcard operators and never includes a failing search term in logs', async () => {
    await req('a%_');
    expect(mocks.profiles.mock.calls[0][0].where.AND[0].OR[0].name.contains).toBe('a\\%\\_');
    mocks.profiles.mockRejectedValue(new Error('confidential query words'));
    expect((await req('confidential query words')).status).toBe(503);
    expect(mocks.warn).toHaveBeenCalledWith('[api/search] catalog read unavailable');
  });
});
