import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('platform bulk mail retirement', () => {
  it('old direct endpoints no longer exist or accept stale callers', () => {
    for (const endpoint of ['admin/broadcast', 'cron/weekly-digest', 'cron/welcome-sequence', 'cron/artist-earnings']) {
      expect(existsSync(`src/app/api/${endpoint}/route.ts`)).toBe(false);
    }
    const cron = readFileSync('src/app/api/cron/route.ts', 'utf8');
    expect(cron).toContain("return NextResponse.json({ error: 'Bulk email retired.' }, { status: 410 })");
  });

  it('never runs retired email jobs or health alarms for them', () => {
    const dispatch = readFileSync('workers/cron.ts', 'utf8');
    const health = readFileSync('src/lib/cron-health.ts', 'utf8');
    for (const job of ['digest', 'artist-digest', 'onboarding', 'show-reminders', 'weekly-picks', 'new-to-scene', 'artist-onboarding', 'follow-digest']) {
      expect(dispatch).not.toContain(`'/api/cron?job=${job}'`);
      expect(health).not.toContain(`'${job}'`);
    }
    for (const job of ['health-check', 'db-health', 'show-payouts', 'split-settlement', 'ad-settlement', 'stripe-reconcile']) {
      expect(dispatch).toContain(`'/api/cron?job=${job}'`);
    }
    for (const job of ['notification-jobs', 'rsvp-reminders', 'post-show-recap', 'backup-verify', 'dmca-enforce']) {
      expect(dispatch).toContain(`'/api/cron/${job}'`);
    }
  });
});
