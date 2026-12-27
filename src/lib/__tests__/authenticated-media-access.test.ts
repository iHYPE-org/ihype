import { beforeEach, describe, expect, it, vi } from 'vitest';
const { auth, findUnique, serve } = vi.hoisted(() => ({ auth: vi.fn(), findUnique: vi.fn(), serve: vi.fn() }));
vi.mock('@/lib/auth', () => ({ auth }));
vi.mock('@/lib/db', () => ({ db: { artistMediaAsset: { findUnique } }, withDbRetry: (fn: () => unknown) => fn() }));
vi.mock('@/lib/media-response', () => ({ serveMediaAsset: serve }));
vi.mock('@/lib/runtime-flags', () => ({ demoUserEmails: [], shouldHideDemoContent: () => false, isDemoUser: () => false }));
const asset = {
  originalFileName: 'chime.wav', mimeType: 'audio/wav', fileDataBase64: 'AQI=', storageUrl: null,
  isPublished: true, publishAt: null,
  profile: { ownerId: 'owner', type: 'ARTIST', verificationStatus: 'VERIFIED', discoverable: true, owner: { email: null, username: null } },
};
async function get() {
  const { GET } = await import('@/app/api/media/[hexId]/route');
  return GET(new Request('https://ihype.org/api/media/0x123'), { params: Promise.resolve({ hexId: '0x123' }) });
}
describe('authenticated media boundary', () => {
  beforeEach(() => {
    auth.mockReset().mockResolvedValue({ user: { id: 'fan' } });
    findUnique.mockReset().mockResolvedValue(asset);
    serve.mockReset().mockImplementation(() => new Response('ok'));
  });
  it('allows a signed-in member to read current verified released audio through the private proxy', async () => {
    expect((await get()).status).toBe(200);
    expect(serve).toHaveBeenCalledWith(expect.any(Request), asset, { cacheControl: 'private, no-store' });
  });
  it.each([
    { ...asset, isPublished: false },
    { ...asset, publishAt: new Date(Date.now() + 60000) },
    { ...asset, profile: { ...asset.profile, discoverable: false } },
    { ...asset, profile: { ...asset.profile, verificationStatus: 'PENDING' } },
    null,
  ])('refuses an inaccessible track without fetching bytes', async (row) => {
    findUnique.mockResolvedValue(row);
    const response = await get();
    expect(response.status).toBe(404);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(serve).not.toHaveBeenCalled();
  });
  it('keeps owner preview of held material but requires a signed-in account', async () => {
    findUnique.mockResolvedValue({ ...asset, isPublished: false });
    auth.mockResolvedValue({ user: { id: 'owner' } });
    expect((await get()).status).toBe(200);
    auth.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
  });
});
