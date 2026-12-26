import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const mock = vi.hoisted(() => ({ auth: vi.fn(), owner: vi.fn(), candidates: vi.fn(), admin: vi.fn(), rate: vi.fn() }));
vi.mock('@/lib/auth', () => ({ auth: mock.auth }));
vi.mock('@/lib/db', () => ({ db: { profile: { findFirst: mock.owner, findMany: mock.candidates } } }));
vi.mock('@/lib/permissions', () => ({ isAdminSession: mock.admin }));
vi.mock('@/lib/rate-limit', () => ({ consumeRateLimit: mock.rate, rateLimitHeaders: () => ({}), rateLimitKey: (...parts: unknown[]) => parts.join(':') }));
vi.mock('@/lib/request-meta', () => ({ readClientAddress: () => 'scratch' }));
vi.mock('@/lib/runtime-flags', () => ({ getDemoOwnerExclusion: () => ({ owner: { email: { notIn: ['demo@example.test'] } } }) }));
import { GET } from './route';
const req = (q = 'music', type = 'ARTIST') => GET(new NextRequest(`https://ihype.org/api/shows/profile-picker?${new URLSearchParams({ q, type })}`));
beforeEach(() => {
  vi.resetAllMocks();
  mock.auth.mockResolvedValue({ user: { id: 'creator' } });
  mock.owner.mockResolvedValue({ id: 'own-profile' });
  mock.candidates.mockResolvedValue([]);
  mock.admin.mockReturnValue(false);
  mock.rate.mockResolvedValue({ allowed: true });
});

describe('private event preparation profile lookup', () => {
  it('rejects a missing session and a non-creator before reading candidates', async () => {
    mock.auth.mockResolvedValueOnce(null);
    expect((await req()).status).toBe(401);
    mock.owner.mockResolvedValueOnce(null);
    expect((await req()).status).toBe(403);
    expect(mock.owner).toHaveBeenCalledWith({ where: { ownerId: 'creator', type: { in: ['ARTIST', 'VENUE'] } }, select: { id: true } });
    expect(mock.candidates).not.toHaveBeenCalled();
  });
  it('allows discoverable pending candidates only for a legitimate creator without requesting private/contact fields', async () => {
    mock.candidates.mockResolvedValue([{ id: 'pending', name: 'Pending Artist', slug: 'pending', type: 'ARTIST' }, { id: 'verified', name: 'Verified Artist', slug: 'verified', type: 'ARTIST' }]);
    const result = await req();
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('private, no-store');
    expect(mock.candidates).toHaveBeenCalledWith({
      where: { type: 'ARTIST', discoverable: true, owner: { email: { notIn: ['demo@example.test'] } }, name: { contains: 'music', mode: 'insensitive' } },
      select: { id: true, name: true, slug: true, type: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 6,
    });
    expect((await result.json()).results.map((p: { id: string }) => p.id)).toEqual(['pending', 'verified']);
  });
  it('limits only supported creator types and escapes wildcards', async () => {
    expect((await req('x')).status).toBe(200);
    expect((await req('x'.repeat(101))).status).toBe(400);
    expect((await req('music', 'LISTENER')).status).toBe(400);
    expect(mock.candidates).not.toHaveBeenCalled();
    await req('a%_', 'VENUE');
    expect(mock.candidates.mock.calls[0][0].where).toMatchObject({ type: 'VENUE', name: { contains: 'a\\%\\_' } });
  });
});
