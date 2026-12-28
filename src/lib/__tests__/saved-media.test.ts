import { beforeEach, describe, expect, it, vi } from 'vitest';
const { findMany } = vi.hoisted(() => ({ findMany: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { artistMediaAsset: { findMany } } }));
vi.mock('@/lib/runtime-flags', () => ({ demoUserEmails: [], shouldHideDemoContent: () => false, isDemoUser: () => false }));
import { readSavedMedia, rehydrateSavedMedia, resolveSavedMedia } from '@/lib/saved-media';

const track = {
  id: 'row-id', hexId: '0xabc', title: 'Catalog song', storageUrl: 'https://ihype.org/cdn/artist-media/p/0xabc/song.wav',
  storageProvider: 'r2', fileSizeBytes: 100, artworkUrl: '/cover.png', album: null,
  profile: { name: 'Catalog artist', slug: 'catalog-artist', type: 'ARTIST', verificationStatus: 'VERIFIED', discoverable: true, owner: { email: null, username: null } },
};
describe('canonical saved media', () => {
  beforeEach(() => findMany.mockReset().mockResolvedValue([track]));
  it('resolves legacy row IDs and canonical hex IDs, ignoring denormalized URL and title', async () => {
    const catalog = await readSavedMedia(['row-id', '0xabc', 'missing']);
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ isPublished: true, profile: { is: { type: 'ARTIST', verificationStatus: 'VERIFIED', discoverable: true } } }) }));
    const rows = rehydrateSavedMedia([
      { id: 'saved-1', mediaId: 'row-id', title: 'spoof', url: '/api/health', artworkUrl: 'https://example.invalid/pixel' },
      { id: 'saved-2', mediaId: 'missing', title: 'stale', url: '/cdn/deleted' },
    ], catalog);
    expect(rows).toEqual([{ id: 'saved-1', mediaId: '0xabc', title: 'Catalog song', artistName: 'Catalog artist', artistProfileSlug: 'catalog-artist', url: '/api/media/0xabc', artworkUrl: '/cover.png' }]);
    expect(catalog.get('row-id')).toEqual(catalog.get('0xabc'));
  });

  it('fails closed for revoked media, including a stale ineligible profile', async () => {
    findMany.mockResolvedValue([{ ...track, profile: { ...track.profile, verificationStatus: 'PENDING' } }]);
    expect(await resolveSavedMedia('row-id')).toBeNull();
    findMany.mockResolvedValue([]);
    expect(await resolveSavedMedia('0xabc')).toBeNull();
  });

  it('can display eligible metadata-only rows without making an invented source playable', async () => {
    findMany.mockResolvedValue([{ ...track, storageUrl: '', fileSizeBytes: 0 }]);
    expect((await readSavedMedia(['0xabc'])).get('0xabc')).toMatchObject({ url: '' });
    expect(await resolveSavedMedia('0xabc')).toBeNull();
  });

  it('checks database bytes without selecting the audio blob', async () => {
    findMany.mockResolvedValueOnce([{ ...track, storageProvider: 'database', storageUrl: null }]).mockResolvedValueOnce([{ id: track.id }]);
    expect(await resolveSavedMedia('0xabc')).toMatchObject({ url: '/api/media/0xabc' });
    expect(findMany).toHaveBeenLastCalledWith({ where: { id: { in: [track.id] }, fileDataBase64: { not: null, notIn: [''] } }, select: { id: true } });
  });
});
