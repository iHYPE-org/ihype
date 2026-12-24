import { expect, test } from '@playwright/test';

test.describe('Public application smoke', () => {
  test('landing and login pages render without server errors', async ({ page }) => {
    const hydrationErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error' && /hydrated|hydration mismatch/i.test(message.text())) {
        hydrationErrors.push(message.text());
      }
    });

    for (const path of ['/', '/login']) {
      const response = await page.goto(path);
      expect(response?.status(), `${path} should return a successful response`).toBeLessThan(400);
      await expect(page).toHaveTitle(/iHYPE/i);
      await expect(page.locator('body')).not.toContainText('Internal Server Error');
    }

    expect(hydrationErrors, 'public auth surfaces should hydrate without React mismatches').toEqual([]);
  });

  test('registration consent has usable tap targets on narrow screens', async ({ page }) => {
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 852 });
      await page.goto('/register');
      const methods = page.getByRole('tablist', { name: 'Signup method' });
      for (const method of [/Magic link/, /Passkey/]) {
        await methods.getByRole('tab', { name: method }).click();
        const checkbox = page.getByRole('checkbox', { name: /I attest that I am 13/ });
        const consentLinks = page.locator('.authcard-consent a');
        await expect(checkbox).toBeVisible();
        await expect(checkbox).not.toBeChecked();
        await expect(consentLinks).toHaveCount(3);
        for (const target of [checkbox, ...await consentLinks.all()]) {
          await expect(target).toBeVisible();
          const box = await target.boundingBox();
          expect(box, `tap target at ${width}px`).not.toBeNull();
          expect(box!.height, `tap target height at ${width}px`).toBeGreaterThanOrEqual(44);
          expect(box!.width, `tap target width at ${width}px`).toBeGreaterThanOrEqual(44);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    }
  });

  test('the home alias enters canonical MMM and anonymous MMM requires login', async ({ page }) => {
    await page.goto('/home');
    await expect(page).toHaveURL(/\/login(?:\?|$)/, { timeout: 20_000 });
  });

  test('anonymous landing presents its mission and account links', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('.site-dock')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /play now|pause/i })).toHaveCount(0);
    const landing = page.locator('.fan-entry');
    const sections = landing.locator('section');
    await expect(sections).toHaveCount(1);
    expect(await sections.evaluateAll((elements) => elements.map(({ id }) => id))).toEqual([
      'mission',
    ]);
    const sectionNav = landing.getByRole('navigation', { name: 'On this page' });
    const links = sectionNav.getByRole('link');
    await expect(links).toHaveText(['Mission', 'Transparency']);
    expect(await links.evaluateAll((elements) => elements.map((link) => link.getAttribute('href')))).toEqual([
      '#mission', '/info?tab=transparency',
    ]);
    await expect(landing.getByRole('link', { name: 'A 501(c)(3) nonprofit' })).toHaveAttribute('href', '/info?tab=transparency');
    await expect(landing.getByRole('link', { name: 'Join free' })).toHaveAttribute('href', '/register');
    await expect(landing.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/login');
    await expect(landing.locator('audio, form')).toHaveCount(0);
    await expect(page.locator('.search-bar-desktop')).toHaveCount(0);
  });

  test('public health endpoint reports a truthful liveness probe', async ({ request }) => {
    // The endpoint runs a real DB check for unauthenticated callers (a
    // hardcoded 200 previously let a real production outage go undetected —
    // see DESIGN_SYNC history). This suite runs against `next dev`, which
    // cannot load the `@prisma/client/wasm` engine at all (a longstanding,
    // workerd-only requirement of this project — see scripts/workerd-smoke.mjs),
    // so the DB check here always reports degraded; that's the correct,
    // truthful behavior for this environment, not a bug. The real, DB-backed
    // 200 case is covered by the Workerd smoke stage instead.
    const response = await request.get('/api/health');
    expect([200, 503]).toContain(response.status());
    await expect(response.json()).resolves.toMatchObject({
      status: response.status() === 200 ? 'ok' : 'degraded',
      scope: 'liveness',
    });
  });
});
