import { beforeEach, describe, expect, it, vi } from 'vitest';

const { auth, findFirst } = vi.hoisted(() => ({ auth: vi.fn(), findFirst: vi.fn() }));
vi.mock('@/lib/auth', () => ({ auth }));
vi.mock('@/lib/db', () => ({
  db: { artistMediaAsset: { findFirst } },
  withDbRetry: (read: () => unknown) => read(),
}));

import { GET } from './route';

const request = new Request('https://ihype.org/api/media/0x123/lyrics');
const params = { params: Promise.resolve({ hexId: '0x123' }) };

describe('track lyrics', () => {
  beforeEach(() => vi.resetAllMocks());

  it('requires a member session before querying lyrics', async () => {
    auth.mockResolvedValue(null);
    expect((await GET(request, params)).status).toBe(401);
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('applies owner and release visibility rules before returning lyrics', async () => {
    auth.mockResolvedValue({ user: { id: 'member' } });
    findFirst.mockResolvedValue({ lyrics: '[00:08] The first line' });
    const response = await GET(request, params);
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        hexId: '0x123',
        OR: [
          { profile: { ownerId: 'member' } },
          {
            isPublished: true,
            OR: [{ publishAt: null }, { publishAt: { lte: expect.any(Date) } }],
            profile: { discoverable: true },
          },
        ],
      },
      select: { lyrics: true },
    });
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ lyrics: '[00:08] The first line' });
    findFirst.mockResolvedValue(null);
    expect((await GET(request, params)).status).toBe(404);
  });
});
