import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client/edge';

const f = vi.hoisted(() => ({
  findUnique: vi.fn(), findMany: vi.fn(), createUser: vi.fn(), createAdvertiser: vi.fn(),
  send: vi.fn(), audit: vi.fn(),
}));
vi.mock('@/lib/db', () => ({
  db: {
    user: { findUnique: f.findUnique, findMany: f.findMany },
    $transaction: (run: (tx: unknown) => unknown) => run({
      user: { create: f.createUser }, advertiserAccount: { create: f.createAdvertiser },
    }),
  },
}));
vi.mock('@/lib/rate-limit', () => ({ consumeRateLimit: vi.fn().mockResolvedValue({ allowed: true }) }));
vi.mock('@/lib/runtime-flags', () => ({ isAdvertisingEnabledRuntime: vi.fn().mockResolvedValue(true), isReservedPlatformEmail: () => false }));
vi.mock('@/lib/audit', () => ({ recordAuditEvent: f.audit }));
vi.mock('@/lib/magic-link', () => ({ sendMagicLinkEmail: f.send }));
import { POST } from './route';
import { MAGIC_LINK_PENDING_COOKIE } from '@/lib/magic-link-pending';

const sent = 'a'.repeat(32);
const request = (email = 'one@example.test') => new Request('https://ihype.org/api/advertise/register', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email, companyName: 'Synthetic Music' }),
});
const collision = () => new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });

beforeEach(() => {
  vi.clearAllMocks();
  f.findUnique.mockResolvedValue(null);
  f.findMany.mockResolvedValue([]);
  f.createUser.mockResolvedValue({ id: 'new-user', email: 'one@example.test' });
  f.createAdvertiser.mockResolvedValue({});
  f.audit.mockResolvedValue(undefined);
  f.send.mockResolvedValue(sent);
});
describe('private advertiser registration', () => {
  it('allocates distinct derived handles for the same company name', async () => {
    f.findMany.mockResolvedValueOnce([{ username: 'adv-syntheticmusic' }]);
    const r = await POST(request('two@example.test'));
    expect(r.status).toBe(200);
    expect(f.createUser).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ username: 'adv-syntheticmusic2', email: 'two@example.test', role: 'ADVERTISER' }) }));
    expect(f.createAdvertiser).toHaveBeenCalledTimes(1);
    expect(r.cookies.get(MAGIC_LINK_PENDING_COOKIE)?.value).toContain(sent);
  });
  it('recovers a concurrent handle collision and never creates a duplicate account', async () => {
    f.createUser.mockRejectedValueOnce(collision());
    expect((await POST(request())).status).toBe(200);
    const handles = f.createUser.mock.calls.map(([arg]) => arg.data.username);
    expect(handles).toHaveLength(2);
    expect(handles[0]).not.toBe(handles[1]);
    expect(f.createAdvertiser).toHaveBeenCalledTimes(1);
    expect(f.send).toHaveBeenCalledTimes(1);
  });
  it('returns indistinguishable acceptance after committed creation and failed email, or an existing email', async () => {
    f.send.mockRejectedValueOnce(new Error('synthetic delivery failure'));
    const failed = await POST(request());
    expect(failed.status).toBe(200);
    expect(await failed.json()).toEqual({ ok: true });
    expect(f.createUser).toHaveBeenCalledTimes(1);
    const marker = failed.cookies.get(MAGIC_LINK_PENDING_COOKIE)?.value;
    expect(marker).toBeTruthy();
    expect(marker).not.toContain(sent);
    f.findUnique.mockResolvedValueOnce({ id: 'existing-member' });
    const existing = await POST(request());
    expect(existing.status).toBe(200);
    expect(await existing.json()).toEqual({ ok: true });
    expect(existing.cookies.get(MAGIC_LINK_PENDING_COOKIE)?.value).toHaveLength(marker!.length);
    expect(f.createUser).toHaveBeenCalledTimes(1);
    expect(f.createAdvertiser).toHaveBeenCalledTimes(1);
    expect(f.send).toHaveBeenCalledTimes(1);
  });
  it('treats a concurrent existing email the same as a previously existing member', async () => {
    f.createUser.mockRejectedValueOnce(collision());
    f.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'existing-user' });
    const r = await POST(request());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(r.cookies.get(MAGIC_LINK_PENDING_COOKIE)?.value).toBeTruthy();
    expect(f.createAdvertiser).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
  });
});
