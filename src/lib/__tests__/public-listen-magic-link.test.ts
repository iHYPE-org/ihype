import { describe, it, expect, beforeEach, vi } from 'vitest';
const f = vi.hoisted(() => ({ create: vi.fn(), send: vi.fn(), remove: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: { magicLinkToken: { create: f.create, delete: f.remove } } }));
vi.mock('@/lib/mailer', () => ({ sendGenericEmail: f.send }));
vi.mock('@/lib/i18n/server', () => ({ getTForLocale: async () => (_key: string, fallback: string) => fallback }));
vi.mock('@/lib/user-locale', () => ({ readUserLocale: async () => 'en' }));
import { sendMagicLinkEmail } from '@/lib/magic-link';
beforeEach(() => { vi.clearAllMocks(); f.create.mockResolvedValue({}); f.send.mockResolvedValue({ mode: 'sink' }); });
describe('public listening context in magic links', () => {
  it('includes an allowed read-only destination in the actual mail payload, escaped in HTML', async () => {
    const callback = '/app/shows/a-show?from=listen#save-show';
    await sendMagicLinkEmail('test-member', 'recipient@example.test', callback);
    const payload = f.send.mock.calls[0][0];
    const url = new URL(payload.text.match(/https?:\/\/[^\s]+/)![0]);
    expect(url.searchParams.get('callbackUrl')).toBe(callback);
    expect(url.pathname).toBe('/api/auth/magic');
    expect(payload.html).toContain('&amp;callbackUrl=');
    expect(f.create).toHaveBeenCalledTimes(1);
  });
  it('does not include arbitrary action or external destinations', async () => {
    for (const callback of ['//evil.example', '/api/hype', '/app/artists/a?auto=true']) {
      await sendMagicLinkEmail('test-member', 'recipient@example.test', callback);
      const payload = f.send.mock.calls.at(-1)![0];
      expect(new URL(payload.text.match(/https?:\/\/[^\s]+/)![0]).searchParams.has('callbackUrl')).toBe(false);
    }
  });
});
