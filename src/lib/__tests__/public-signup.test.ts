import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { POST as retiredRequest } from '@/app/api/beta-access-request/route';

describe('public signup', () => {
  it('rejects obsolete access-request submissions with the public signup path', async () => {
    const response = await retiredRequest();
    expect(response.status).toBe(410);
    expect(await response.json()).toMatchObject({ registrationPath: '/register' });
  });

  it('has no admission mode while keeping the separate registration safety switch', () => {
    const route = readFileSync('src/app/api/register/route.ts', 'utf8');
    const flags = readFileSync('src/lib/runtime-flags.ts', 'utf8');
    expect(route).toContain('areRegistrationsEnabledRuntime');
    expect(route).toContain('verifyTurnstileToken');
    expect(route).toContain('isThirteenOrOlder');
    expect(route).toContain('body.ref ??');
    expect(route).not.toMatch(/isInviteCodeRequiredRuntime|dbInviteCodeId|InviteCodeClaimedError/);
    expect(flags).not.toMatch(/FEATURE_REQUIRE_INVITE_CODE|BETA_INVITE_CODES|invite_only_signup|invite_code_sharing/);
  });
});
