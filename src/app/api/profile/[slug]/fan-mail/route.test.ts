import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), profile: vi.fn(), update: vi.fn(), follows: vi.fn(), subscribers: vi.fn(), suppressed: vi.fn(), send: vi.fn(),
}));
vi.mock('@/lib/auth', () => ({ auth: mocks.auth }));
vi.mock('@/lib/db', () => ({ db: { profile: { findUnique: mocks.profile, updateMany: mocks.update }, follow: { findMany: mocks.follows }, newsletterSubscription: { findMany: mocks.subscribers }, user: { findMany: mocks.suppressed } } }));
vi.mock('@/lib/mailer', () => ({ buildUnsubscribeUrl: (id: string) => `https://ihype.org/unsubscribe/${id}`, sendGenericEmail: mocks.send }));
vi.mock('@/lib/newsletter-unsubscribe', () => ({ newsletterUnsubscribeUrl: (id: string) => `https://ihype.org/newsletter/${id}` }));

import { NextRequest } from 'next/server';
import { POST } from './route';

const params = { params: Promise.resolve({ slug: 'profile1' }) };
const request = () => new NextRequest('https://ihype.org/api/profile/profile1/fan-mail', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subject: 'New music', content: 'Hello fans' }),
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ user: { id: 'owner1' } });
  mocks.profile.mockResolvedValue({ id: 'profile1', name: 'The Band', type: 'ARTIST', fanMailLastSentAt: null, owner: { email: 'artist@example.com', emailVerified: new Date() } });
  mocks.update.mockResolvedValue({ count: 1 });
  mocks.follows.mockResolvedValue([
    { follower: { id: 'fan1', email: 'one@example.com', emailBounced: false, notificationPreference: null } },
    { follower: { id: 'fan2', email: 'two@example.com', emailBounced: false, notificationPreference: null } },
  ]);
  mocks.subscribers.mockResolvedValue([]);
  mocks.suppressed.mockResolvedValue([]);
  mocks.send.mockResolvedValue({ mode: 'resend' });
});

describe('follower mail privacy', () => {
  it('sends separate messages with the verified owner as reply-to and returns no addresses', async () => {
    const response = await POST(request(), params);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, sent: 2, recipients: 2 });
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.send.mock.calls.map(([message]) => message.to)).toEqual(['one@example.com', 'two@example.com']);
    for (const [message] of mocks.send.mock.calls) {
      expect(message.replyTo).toBe('artist@example.com');
      expect(message.headers['List-Unsubscribe']).toBeTruthy();
      expect(message.to).not.toBeInstanceOf(Array);
    }
  });

  it('does not email opted-out or bounced followers even with duplicate confirmed subscriptions', async () => {
    mocks.follows.mockResolvedValue([
      { follower: { id: 'fan1', email: 'one@example.com', emailBounced: false, notificationPreference: { followerEmail: false } } },
      { follower: { id: 'fan2', email: 'two@example.com', emailBounced: true, notificationPreference: { followerEmail: true } } },
      { follower: { id: 'fan3', email: 'three@example.com', emailBounced: false, notificationPreference: { followerEmail: true } } },
    ]);
    mocks.subscribers.mockResolvedValue([
      { id: 'sub1', email: 'ONE@example.com' },
      { id: 'sub2', email: 'two@example.com' },
      { id: 'sub3', email: 'four@example.com' },
      { id: 'sub4', email: 'five@example.com' },
    ]);
    mocks.suppressed.mockResolvedValue([{ email: 'FIVE@example.com' }]);
    const response = await POST(request(), params);
    expect(await response.json()).toEqual({ ok: true, sent: 2, recipients: 2 });
    expect(mocks.send.mock.calls.map(([message]) => message.to)).toEqual(['three@example.com', 'four@example.com']);
  });

  it('rejects a missing verified reply address without sending', async () => {
    mocks.profile.mockResolvedValue({ id: 'profile1', name: 'The Band', type: 'ARTIST', owner: { email: 'artist@example.com', emailVerified: null } });
    expect((await POST(request(), params)).status).toBe(400);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('rejects a profile the session does not own', async () => {
    mocks.profile.mockResolvedValue(null);
    expect((await POST(request(), params)).status).toBe(403);
    expect(mocks.profile).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'profile1', ownerId: 'owner1' } }));
    expect(mocks.send).not.toHaveBeenCalled();
  });
});
