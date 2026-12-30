import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  authorized: vi.fn(),
  get: vi.fn(),
  put: vi.fn(),
  del: vi.fn(),
  incr: vi.fn(),
  send: vi.fn(),
}));

vi.mock('@/lib/cron-auth', () => ({ isCronRequestAuthorized: mocks.authorized }));
vi.mock('@/lib/env', () => ({ getAdminAlertRecipients: () => ['ops@example.invalid'] }));
vi.mock('@/lib/kv', () => ({
  kvGet: mocks.get, kvPut: mocks.put, kvDel: mocks.del, kvIncr: mocks.incr,
}));
vi.mock('@/lib/mailer', () => ({ sendOperationalEmail: mocks.send }));
vi.mock('@/lib/logger', () => ({ log: { error: vi.fn() } }));

import { POST } from './route';

const path = '/api/cron/notification-jobs';
const alertedKey = `cron-fail-alerted:${path}`;
const report = (body: object = { path, status: 500 }) =>
  POST(new NextRequest('http://ihype.test/api/cron/report-failure', {
    method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.authorized.mockReturnValue(true);
  mocks.incr.mockResolvedValue(3);
  mocks.get.mockResolvedValue(null);
  mocks.send.mockResolvedValue(true);
});

describe('cron failure alerts', () => {
  it('keeps an undelivered alert eligible for the next failing run', async () => {
    mocks.send.mockResolvedValueOnce(false);
    const response = await report();
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ ok: false, streak: 3, alertDelivered: false });
    expect(mocks.put).not.toHaveBeenCalled();
    const retry = await report();
    expect(retry.status).toBe(200);
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.put).toHaveBeenCalledWith(alertedKey, expect.any(Number), { ex: 86400 });
  });

  it('suppresses a repeat once an alert has been accepted', async () => {
    mocks.get.mockResolvedValue(1);
    expect((await report()).status).toBe(200);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
  });

  it('does not alert below the threshold', async () => {
    mocks.incr.mockResolvedValue(2);
    expect((await report()).status).toBe(200);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('clears the streak and latch on recovery', async () => {
    expect((await report({ path, ok: true })).status).toBe(200);
    expect(mocks.del).toHaveBeenCalledWith(`cron-fail:${path}`);
    expect(mocks.del).toHaveBeenCalledWith(alertedKey);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('does not process unauthorized outcomes', async () => {
    mocks.authorized.mockReturnValue(false);
    expect((await report()).status).toBe(401);
    expect(mocks.incr).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
