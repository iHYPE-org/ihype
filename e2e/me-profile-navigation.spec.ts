import { test, expect } from '@playwright/test';
import { applySessionCookie, canSeedSession } from './fixtures/session';

test.skip(!canSeedSession(), 'Needs Workerd scratch DB and auth secret.');

test('profile selector, creation menu and stats preserve their separate surfaces', async ({ page, context }) => {
  const stamp = Date.now().toString(36);
  const seeded = await applySessionCookie(context, `e2e-me-choice-${stamp}@ihype.test`, {
    profiles: [
      { type: 'ARTIST', name: 'Scratch Choice Artist', verified: true },
      { type: 'VENUE', name: 'Scratch Choice Venue', verified: true },
    ],
  });
  await page.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/app/me?role=fan');
  const picker = page.getByLabel('View as');
  await expect(picker).toBeVisible();
  await expect(picker.locator('option')).toContainText(['Fan', 'Artist', 'Venue', 'Advertiser', 'New profile']);
  const artist = seeded.profiles.find(profile => profile.type === 'ARTIST')!;
  await picker.selectOption(`profile:${artist.id}`);
  await expect.poll(() => new URL(page.url()).searchParams.get('profile')).toBe(artist.id);
  await expect(page.getByText('Scratch Choice Artist', { exact: true }).first()).toBeVisible();
  await page.goto('/app/me');
  await expect.poll(() => new URL(page.url()).searchParams.get('profile')).toBe(artist.id);
  await picker.selectOption('new');
  await expect(page.getByRole('link', { name: /Add artist profile/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Add venue profile/ })).toBeVisible();
  await expect(page.locator('.mmm-hype-floating')).toBeVisible();
  await page.goto('/app/me?role=fan&view=stats');
  await expect(page.locator('.mmm-stat-grid').first()).toBeVisible();
  await expect(page.locator('.mmm-hype-floating')).toHaveCount(0);
});
