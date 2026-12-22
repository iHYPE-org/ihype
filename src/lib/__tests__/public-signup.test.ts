import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/kv', () => ({ kvGet: vi.fn().mockResolvedValue(true) }));
vi.mock('@/lib/logger', () => ({ log: { error: vi.fn() } }));
import { isInviteCodeRequiredRuntime } from '@/lib/runtime-flags';

describe('public signup', () => {
  it('does not require an invite even with legacy restrictions enabled', async () => {
    vi.stubEnv('FEATURE_REQUIRE_INVITE_CODE', 'true');
    try { expect(await isInviteCodeRequiredRuntime()).toBe(false); }
    finally { vi.unstubAllEnvs(); }
  });
});
