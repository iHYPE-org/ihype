import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('follower email choice independent of in-app notification settings', () => {
  const fanMail = readFileSync('src/app/api/profile/[slug]/fan-mail/route.ts', 'utf8');
  const settings = readFileSync('src/components/mmm/MmmSettings.tsx', 'utf8');
  const migration = readFileSync('prisma/migrations/20261227110000_follower_email_preference/migration.sql', 'utf8');
  const unsubscribe = readFileSync('src/app/api/email/unsubscribe/route.ts', 'utf8');

  it('preserves historic opt-out before making the independent preference available', () => {
    expect(migration).toContain('NOT "newShows" AND NOT "milestones" AND NOT "weeklyDigest"');
    expect(migration).toContain('SET "followerEmail" = false');
  });

  it('uses the same explicit opt-out in settings, fan mail and unsubscribe', () => {
    expect(fanMail).toContain('notificationPreference?.followerEmail === false');
    expect(settings).toContain('prefs.followerEmail');
    expect(settings).not.toContain('prefs.weeklyDigest');
    expect(unsubscribe).toContain('const OPT_OUT = { followerEmail: false }');
  });
});
