import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/rate-limit', () => ({ consumeRateLimit: vi.fn().mockResolvedValue({ allowed: true }), rateLimitKey: vi.fn() }));
const showFind = vi.fn(), userFind = vi.fn(), grantUpsert = vi.fn(), grantFind = vi.fn(), grantDelete = vi.fn(), auditCreate = vi.fn();
vi.mock('@/lib/db', () => ({
  db: {
    show: { findUnique: (...args: unknown[]) => showFind(...args) },
    user: { findUnique: (...args: unknown[]) => userFind(...args) },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      show: { findUnique: showFind },
      doorScannerGrant: { upsert: grantUpsert, findFirst: grantFind, deleteMany: grantDelete },
      auditLog: { create: auditCreate },
    }),
  },
}));
import { auth } from '@/lib/auth';
import { POST } from './route';
const params = { params: Promise.resolve({ showId: 'show1' }) };
function member(id: string) { vi.mocked(auth).mockResolvedValue({ user: { id }, expires: '' } as never); }
function request(data: unknown, origin = 'https://ihype.org') { return new Request('https://ihype.org/api/shows/show1/door-staff', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(data) }); }

beforeEach(() => {
  vi.clearAllMocks();
  showFind.mockResolvedValue({ id: 'show1', creatorId: 'creator', venueProfileId: 'venue1', venueProfile: { ownerId: 'owner' }, headlinerProfile: { ownerId: 'artist' }, status: 'SCHEDULED', isTicketed: true });
  userFind.mockResolvedValue({ id: 'staff', emailVerified: new Date() });
  grantFind.mockResolvedValue({ id: 'grant1', userId: 'staff' });
});

describe('venue owner scanner delegation', () => {
  it('allows only the actual event venue owner, not staff, artist or creator', async () => {
    for (const id of ['staff', 'artist', 'creator']) {
      member(id);
      expect((await POST(request({ action: 'grant', username: 'exact' }), params)).status).toBe(403);
    }
    expect(userFind).not.toHaveBeenCalled();
    expect(grantUpsert).not.toHaveBeenCalled();
  });
  it('rejects a cross-origin request and an unverified account', async () => {
    member('owner');
    expect((await POST(request({ action: 'grant', username: 'exact' }, 'https://other.test'), params)).status).toBe(403);
    userFind.mockResolvedValue({ id: 'staff', emailVerified: null });
    expect((await POST(request({ action: 'grant', username: 'exact' }), params)).status).toBe(400);
    expect(grantUpsert).not.toHaveBeenCalled();
  });
  it('records exact event grant and audit in one transaction', async () => {
    member('owner');
    expect((await POST(request({ action: 'grant', username: 'exact' }), params)).status).toBe(200);
    expect(grantUpsert).toHaveBeenCalledWith(expect.objectContaining({ where: { showId_userId: { showId: 'show1', userId: 'staff' } }, create: { showId: 'show1', userId: 'staff', venueProfileId: 'venue1', venueOwnerId: 'owner' } }));
    expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'door_staff.granted', entityId: 'show1' }) }));
  });
  it('revokes only a grant under the owner and event and audits it', async () => {
    member('owner');
    expect((await POST(request({ action: 'revoke', grantId: 'grant1' }), params)).status).toBe(200);
    expect(grantDelete).toHaveBeenCalledWith({ where: { id: 'grant1', showId: 'show1', venueProfileId: 'venue1', venueOwnerId: 'owner' } });
    expect(auditCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'door_staff.revoked', entityId: 'show1' }) }));
    grantFind.mockResolvedValue(null);
    expect((await POST(request({ action: 'revoke', grantId: 'other' }), params)).status).toBe(404);
  });
});

it('does not let a stale owner overwrite a grant after venue transfer', async () => {
  member('owner');
  const first = await showFind();
  showFind.mockResolvedValueOnce(first).mockResolvedValueOnce({ ...first, venueProfile: { ownerId: 'new-owner' } });
  expect((await POST(request({ action: 'grant', username: 'exact' }), params)).status).toBe(403);
  expect(grantUpsert).not.toHaveBeenCalled();
});
