import { expect, test, type Page } from '@playwright/test';
import { applySessionCookie, canSeedSession } from './fixtures/session';
import { expectAdvertiseLandingPhoneFit } from './fixtures/advertise-landing';

test('the charter privacy link opens and scrolls to the privacy policy', async ({ page }) => {
  await page.goto('/info?tab=charter');
  await page.getByRole('link', { name: 'Privacy Policy', exact: true }).click();
  await expect(page).toHaveURL(/\/info\?tab=privacy$/);
  await expect(page.getByRole('link', { name: 'Terms and privacy' })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#legal-privacy')).toBeInViewport();
  await page.goBack();
  await expect(page.getByRole('link', { name: 'The Charter' })).toHaveAttribute('aria-current', 'page');
});

async function expectOrganizationPhone(page: Page) {
  const facts = page.getByRole('region', { name: 'Who runs iHYPE' });
  const phone = facts.getByRole('link', { name: '(207) 200-6430', exact: true });
  await expect(phone).toBeVisible();
  await expect(phone).toHaveAttribute('href', 'tel:+12072006430');
  await expect(facts.locator('a[href^="tel:"]')).toHaveCount(1);
  await phone.scrollIntoViewIfNeeded();
  await expect(phone).toBeInViewport();
}

test('public Transparency publishes the current organization phone on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/transparency');
  await expect(page).toHaveURL(/\/info\?tab=transparency$/);
  await expectOrganizationPhone(page);
});

test('signed-in Transparency publishes the same organization phone on mobile', async ({ page, context }) => {
  test.skip(!canSeedSession(), 'Needs a scratch database and auth secret to seed a session.');
  await applySessionCookie(context, 'e2e-org-contact@ihype.org');
  await context.addInitScript(() => {
    try { localStorage.setItem('ihype_cookie_consent', 'accepted'); } catch { /* private mode */ }
  });
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/app/me/info/transparency');
  await expect(page.locator('.mmm-frame:visible')).toBeVisible();
  await expectOrganizationPhone(page);
});

test.describe('signed-in advertiser landing mobile fit', () => {
  test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
  test('a signed-in member sees the same reachable advertiser landing actions', async ({ page, context }) => {
    test.skip(!canSeedSession(), 'Needs a scratch database and auth secret to seed a session.');
    await applySessionCookie(context, 'e2e-advertise-landing@ihype.org');
    await context.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
    await page.goto('/advertise');
    await expect(page).toHaveURL(/\/advertise$/);
    await expectAdvertiseLandingPhoneFit(page);
  });
});
