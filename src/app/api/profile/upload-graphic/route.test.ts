import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findFirst: vi.fn(),
  update: vi.fn(),
  configured: vi.fn(),
  store: vi.fn(),
  vet: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ auth: vi.fn(async () => ({ user: { id: 'owner' } })) }));
vi.mock('@/lib/db', () => ({ db: { profile: { findFirst: mocks.findFirst, update: mocks.update } } }));
vi.mock('@/lib/object-storage', () => ({ isObjectStorageConfigured: mocks.configured, storeMediaFile: mocks.store }));
vi.mock('@/lib/image-vetting', () => ({ vetImageUpload: mocks.vet }));
vi.mock('@/lib/runtime-flags', () => ({ areUploadsEnabledRuntime: vi.fn(async () => true) }));
vi.mock('@/lib/rate-limit', () => ({ consumeRateLimit: vi.fn(async () => ({ allowed: true })), rateLimitKey: vi.fn() }));

import { POST } from './route';

function upload(bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47])) {
  const form = new FormData();
  form.set('profileId', 'artist-1');
  form.set('field', 'siteBackgroundImage');
  form.set('file', new File([bytes], 'poster.png', { type: 'image/png' }));
  return POST(new Request('https://ihype.org/api/profile/upload-graphic', { method: 'POST', body: form }));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.findFirst.mockResolvedValue({ id: 'artist-1' });
  mocks.configured.mockReturnValue(true);
  mocks.vet.mockResolvedValue({ cleared: true });
  mocks.store.mockResolvedValue({ storageType: 'r2' });
});

describe('website background upload', () => {
  it('stores a reviewed image under the owning profile without changing profile artwork', async () => {
    const response = await upload();
    expect(response.status).toBe(200);
    const { filename } = await response.json();
    expect(mocks.findFirst).toHaveBeenLastCalledWith({ where: {
      id: 'artist-1', ownerId: 'owner', type: { in: ['ARTIST', 'VENUE'] },
    }, select: { id: true } });
    expect(mocks.store).toHaveBeenCalledWith(`profile/artist-1/site-backgrounds/${filename}`, expect.stringMatching(/^data:image\/png;base64,/), 'image/png');
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it('rejects a different owner, flagged images, and invalid bytes', async () => {
    mocks.findFirst.mockResolvedValueOnce({ id: 'other' }).mockResolvedValueOnce(null);
    expect((await upload()).status).toBe(404);
    mocks.vet.mockResolvedValueOnce({ cleared: false });
    expect((await upload()).status).toBe(422);
    expect((await upload(new Uint8Array([1, 2, 3, 4]))).status).toBe(400);
    expect(mocks.store).not.toHaveBeenCalled();
  });
});
