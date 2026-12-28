import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  auth: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), groupBy: vi.fn(), ai: vi.fn(), limit: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ auth: mocks.auth }));
vi.mock('@/lib/db', () => ({ db: { profile: { findFirst: mocks.findFirst, findMany: mocks.findMany }, show: { groupBy: mocks.groupBy } } }));
vi.mock('@/lib/ai-tour', () => ({ buildAiTourPlan: mocks.ai }));
vi.mock('@/lib/rate-limit', () => ({ consumeRateLimit: mocks.limit, rateLimitKey: vi.fn() }));
import { GET } from './route';

describe('selected artist tour suggestions', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.auth.mockResolvedValue({ user: { id: 'owner' } });
    mocks.limit.mockResolvedValue({ allowed: true });
    mocks.findMany.mockResolvedValue([]);
    mocks.groupBy.mockResolvedValue([]);
    mocks.ai.mockResolvedValue(null);
  });
  it('uses selected owned artist instead of arbitrary first profile', async () => {
    const artist = { name: 'Second artist', genres: ['rock'], city: 'Portland', stateRegion: 'ME', hypeCount: 123 };
    mocks.findFirst.mockResolvedValue(artist);
    const response = await GET(new Request('https://ihype.org/api/tour/suggestions?profileId=selected'));
    expect(response.status).toBe(200);
    expect(mocks.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { ownerId: 'owner', type: 'ARTIST', id: 'selected' } }));
    expect(mocks.ai).toHaveBeenCalledWith(artist, []);
  });
  it('denies an unowned or nonartist ID before demand aggregates or AI', async () => {
    mocks.findFirst.mockResolvedValue(null);
    expect((await GET(new Request('https://ihype.org/api/tour/suggestions?profileId=foreign'))).status).toBe(403);
    expect(mocks.findMany).not.toHaveBeenCalled();
    expect(mocks.ai).not.toHaveBeenCalled();
  });
  it('rate limits before profile or AI reads', async () => {
    mocks.limit.mockResolvedValue({ allowed: false });
    expect((await GET(new Request('https://ihype.org/api/tour/suggestions?profileId=selected'))).status).toBe(429);
    expect(mocks.findFirst).not.toHaveBeenCalled();
  });
});
