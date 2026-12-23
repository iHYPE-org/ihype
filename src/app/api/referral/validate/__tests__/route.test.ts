import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/rate-limit', () => ({
  consumeRateLimit: vi.fn().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 }),
}));
vi.mock('@/lib/request-meta', () => ({ readClientAddress: vi.fn().mockReturnValue('1.2.3.4') }));
vi.mock('@/lib/logger', () => ({ log: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

import { consumeRateLimit } from '@/lib/rate-limit';
import { POST } from '@/app/api/referral/validate/route';

const mockConsumeRateLimit = vi.mocked(consumeRateLimit);

function post(body: unknown) {
  return POST(new Request('https://ihype.org/api/referral/validate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockConsumeRateLimit.mockResolvedValue({ allowed: true, retryAfterSeconds: 0 } as Awaited<ReturnType<typeof consumeRateLimit>>);
});

describe('POST /api/referral/validate', () => {
  it('accepts a nonempty code with public signup', async () => {
    const res = await post({ code: 'anything' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ valid: true });
  });

  it('returns 429 with retry information when rate limited', async () => {
    mockConsumeRateLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 42 } as Awaited<ReturnType<typeof consumeRateLimit>>);
    const res = await post({ code: 'x' });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('42');
  });

  it('rejects an empty code', async () => {
    const res = await post({ code: '' });
    expect(res.status).toBe(400);
    expect((await res.json()).valid).toBe(false);
  });
});
