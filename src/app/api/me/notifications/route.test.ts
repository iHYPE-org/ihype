import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/auth', () => ({ auth: vi.fn() }));
vi.mock('@/lib/db', () => ({
  db: {
    notification: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn(),
    },
  },
}));
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { GET, POST } from './route';

const member = 'member-a';
const request = (query = '') => new Request(`https://ihype.test/api/me/notifications${query}`);
const post = (data: unknown) => new Request('https://ihype.test/api/me/notifications', { method: 'POST', body: JSON.stringify(data) });

describe('authenticated notification inbox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(auth).mockResolvedValue({ user: { id: member }, expires: '' } as never);
  });

  it('unread star uses one account-scoped indexed existence lookup', async () => {
    vi.mocked(db.notification.findFirst).mockResolvedValue({ id: 'one' } as never);
    const response = await GET(request('?summary=1'));
    expect(await response.json()).toEqual({ userId: member, hasUnread: true });
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(db.notification.findFirst).toHaveBeenCalledWith({ where: { userId: member, read: false }, select: { id: true } });
    expect(db.notification.findMany).not.toHaveBeenCalled();
    expect(db.notification.count).not.toHaveBeenCalled();
  });

  it('does not show an unread icon with no unread rows', async () => {
    vi.mocked(db.notification.findFirst).mockResolvedValue(null);
    expect(await (await GET(request('?summary=1'))).json()).toEqual({ userId: member, hasUnread: false });
  });

  it('returns a fresh private page and account-local total on each inbox entry', async () => {
    vi.mocked(db.notification.findMany).mockResolvedValue([{ id: 'new' }] as never);
    vi.mocked(db.notification.count).mockResolvedValueOnce(1).mockResolvedValueOnce(3);
    const response = await GET(request());
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(await response.json()).toEqual({ userId: member, notifications: [{ id: 'new' }], unreadCount: 1, totalCount: 3 });
    expect(db.notification.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { userId: member }, take: 50 }));
    expect(db.notification.count).toHaveBeenNthCalledWith(1, { where: { userId: member, read: false } });
    expect(db.notification.count).toHaveBeenNthCalledWith(2, { where: { userId: member } });
  });

  it('rejects foreign pagination cursors without returning rows', async () => {
    vi.mocked(db.notification.findFirst).mockResolvedValue(null);
    expect((await GET(request('?cursor=other'))).status).toBe(404);
    expect(db.notification.findFirst).toHaveBeenCalledWith({ where: { id: 'other', userId: member }, select: { id: true } });
    expect(db.notification.findMany).not.toHaveBeenCalled();
  });

  it('rejects read-all across a same-document account switch', async () => {
    expect((await POST(post({ all: true, expectedUserId: 'member-b' }))).status).toBe(409);
    expect(db.notification.updateMany).not.toHaveBeenCalled();
  });

  it('marks only this account’s still-unread rows and returns actual server count', async () => {
    vi.mocked(db.notification.updateMany).mockResolvedValue({ count: 1 });
    vi.mocked(db.notification.count).mockResolvedValue(2);
    expect(await (await POST(post({ ids: ['one', 'foreign'], expectedUserId: member }))).json()).toEqual({ ok: true, updated: 1, unreadCount: 2 });
    expect(db.notification.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['one', 'foreign'] }, userId: member, read: false }, data: { read: true } });
  });
  it('refreshes unread count when another tab has already read the selected row', async () => {
    vi.mocked(db.notification.updateMany).mockResolvedValue({ count: 0 });
    vi.mocked(db.notification.count).mockResolvedValue(0);
    expect(await (await POST(post({ ids: ['one'], expectedUserId: member }))).json()).toEqual({ ok: true, updated: 0, unreadCount: 0 });
    expect(db.notification.count).toHaveBeenCalledWith({ where: { userId: member, read: false } });
  });

});
