import { beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ auth: vi.fn(), findFirst: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn(), findUnique: vi.fn(), count: vi.fn(), create: vi.fn(), showFind: vi.fn() }));
vi.mock('@/lib/auth', () => ({ auth: f.auth }));
vi.mock('@/lib/rate-limit', () => ({ consumeRateLimit: vi.fn().mockResolvedValue({ allowed: true }) }));
vi.mock('@/lib/db', () => {
  const savedShow = { findFirst: f.findFirst, findMany: f.findMany, deleteMany: f.deleteMany, findUnique: f.findUnique, count: f.count, create: f.create };
  return { db: { savedShow, $transaction: (callback: (tx: unknown) => unknown) => callback({ savedShow, show: { findFirst: f.showFind } }) } };
});
import { GET, PUT } from './route';
const request = (query = '') => new Request('https://ihype.org/api/saved-shows' + query);
const put = (saved = true, origin = 'https://ihype.org') => new Request(request().url, { method: 'PUT', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ showId: 'show1', saved }) });
const venueProfile = { type: 'VENUE', discoverable: true, latitude: 43, longitude: -70, name: 'Hall', city: 'Portland' };
const show = { id: 'show1', slug: 'test', title: 'Concert', startsAt: new Date('2030-01-01'), endsAt: null, timeZone: 'America/New_York', venueProfile };
beforeEach(() => {
  vi.clearAllMocks();
  f.auth.mockResolvedValue({ user: { id: 'owner' } });
  f.findFirst.mockResolvedValue(null);
  f.findMany.mockResolvedValue([{ show }]);
  f.showFind.mockResolvedValue({ venueProfile });
  f.findUnique.mockResolvedValue(null);
  f.count.mockResolvedValue(0);
});
describe('private saved shows', () => {
  it('requires auth and exact origin for writes', async () => {
    f.auth.mockResolvedValueOnce(null);
    expect((await GET(request())).status).toBe(401);
    expect((await PUT(put(true, 'https://other.test'))).status).toBe(403);
    expect(f.create).not.toHaveBeenCalled();
  });
  it('returns only the subject’s upcoming public shows ordered by the actual time', async () => {
    const res = await GET(request());
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect((await res.json()).shows[0]).not.toHaveProperty('venueProfile');
    expect(f.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'owner', show: expect.objectContaining({ status: 'SCHEDULED', moderationStatus: 'APPROVED', startsAt: expect.any(Object) }) }), orderBy: [{ show: { startsAt: 'asc' } }, { showId: 'asc' }] }));
  });
  it('exports only a visible saved show belonging to the current user', async () => {
    expect((await GET(request('?calendar=show1'))).status).toBe(404);
    f.findFirst.mockResolvedValue({ show });
    const res = await GET(request('?calendar=show1'));
    expect(res.headers.get('content-type')).toContain('text/calendar');
    expect(await res.text()).toContain('BEGIN:VCALENDAR');
    expect(f.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ userId: 'owner', showId: 'show1' }) }));
    f.findFirst.mockResolvedValue({ show: { ...show, venueProfile: { ...venueProfile, discoverable: false } } });
    expect((await GET(request('?calendar=show1'))).status).toBe(404);
  });
  it('save is idempotent, scoped, rate-limited and rejects an unavailable show', async () => {
    expect((await PUT(put())).status).toBe(200);
    expect(f.create).toHaveBeenCalledWith({ data: { userId: 'owner', showId: 'show1' } });
    f.create.mockClear();
    f.findUnique.mockResolvedValue({ showId: 'show1' });
    expect((await PUT(put())).status).toBe(200);
    expect(f.create).not.toHaveBeenCalled();
    f.showFind.mockResolvedValue(null);
    expect((await PUT(put())).status).toBe(404);
    expect((await PUT(put(false))).status).toBe(200);
    expect(f.deleteMany).toHaveBeenCalledWith({ where: { userId: 'owner', showId: 'show1' } });
  });
});
