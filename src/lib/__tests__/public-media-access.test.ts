import { vi, describe, it, expect } from 'vitest';
vi.mock('@/lib/runtime-flags', () => ({
  demoUserEmails: ['demo@example.test'],
  shouldHideDemoContent: () => true,
  isDemoUser: (owner: { email?: string; username?: string }) => owner.email === 'demo@example.test' || owner.username === 'demo',
}));
import { canReadPublicArtistMedia, publicPlayableMediaWhere } from '@/lib/public-media-access';

describe('public media baseline', () => {
  it('requires playable, released audio from a verified discoverable artist, not publication of a separate microsite', () => {
    const now = new Date('2026-12-26');
    const filter = publicPlayableMediaWhere(now);
    expect(filter).toMatchObject({
      mimeType: { startsWith: 'audio/' },
      profile: { is: { type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED' } },
      AND: [{ isPublished: true, OR: [{ publishAt: null }, { publishAt: { lte: now } }] }, { OR: [{ storageUrl: { not: null, notIn: [''] } }, { fileDataBase64: { not: null, notIn: [''] } }] }],
    });
    expect(JSON.stringify(filter)).not.toContain('siteConfig');
  });
  it('never treats unverified, hidden, non-artist or demo profile as public and permits verified passkey-only owner', () => {
    const artist = { type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED', owner: { email: null, username: 'artist' } };
    expect(canReadPublicArtistMedia(artist)).toBe(true);
    expect(canReadPublicArtistMedia({ ...artist, discoverable: false })).toBe(false);
    expect(canReadPublicArtistMedia({ ...artist, verificationStatus: 'UNVERIFIED' })).toBe(false);
    expect(canReadPublicArtistMedia({ ...artist, type: 'VENUE' })).toBe(false);
    expect(canReadPublicArtistMedia({ ...artist, owner: { email: 'demo@example.test', username: 'artist' } })).toBe(false);
    expect(canReadPublicArtistMedia({ ...artist, owner: { email: null, username: 'demo' } })).toBe(false);
  });
});
