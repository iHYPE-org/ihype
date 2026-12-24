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

  test('public registration and old signup links have no invitation gate', async ({ page, request }) => {
    await page.goto('/beta');
    await expect(page).toHaveURL(/\/register(?:\?|$)/);
    await expect(page.getByRole('tablist', { name: 'Signup method' })).toBeVisible();
    await expect(page.getByText(/private alpha|request alpha access|HYPE referral code/i)).toHaveCount(0);
    const headers = { Origin: new URL(page.url()).origin };
    const retired = await request.post('/api/beta-access-request', { data: {}, headers });
    expect(retired.status()).toBe(410);
    expect(await retired.json()).toMatchObject({ registrationPath: '/register' });
    // Older clients may still preflight a code; it cannot decide admission.
    const legacy = await request.post('/api/referral/validate', { data: { code: 'retired-launch-probe' }, headers });
    expect(legacy.status()).toBe(200);
    expect(await legacy.json()).toMatchObject({ valid: true });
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
    const sectionNav = landing.getByRole('navigation', { name: 'Explore iHYPE' });
    const links = sectionNav.getByRole('link');
    await expect(links).toHaveText(['Transparency', 'Mission', 'Advertise']);
    expect(await links.evaluateAll((elements) => elements.map((link) => link.getAttribute('href')))).toEqual([
      '/info?tab=transparency', '/mission', '/advertise',
    ]);
    await expect(landing.locator('.fan-entry-legal')).toHaveText('© 2026 iHYPE');
    await expect(landing.locator('.fan-entry-legal a')).toHaveCount(0);
    await expect(landing.getByRole('link', { name: 'Sign Up to Join' })).toHaveAttribute('href', '/register');
    await expect(landing.getByRole('link', { name: 'Sign In' })).toHaveAttribute('href', '/login');
    await expect(landing.locator('audio, form')).toHaveCount(0);
    await expect(page.locator('.search-bar-desktop')).toHaveCount(0);
  });

  test('mission, transparency and advertising share public navigation', async ({ page }) => {
    for (const path of ['/mission', '/info?tab=transparency', '/advertise', '/login', '/register']) {
      const response = await page.goto(path);
      expect(response?.status(), path).toBeLessThan(400);
      const shell = page.locator('.fan-entry');
      await expect(shell.getByRole('navigation', { name: 'Explore iHYPE' }).getByRole('link')).toHaveText(['Transparency', 'Mission', 'Advertise']);
      const account = shell.getByRole('navigation', { name: 'Account' });
      await expect(account).toHaveClass(/fan-entry-account-pill/);
      await expect(account.getByRole('link')).toHaveCount(2);
      await expect(account.getByRole('link', { name: 'Sign In' })).toHaveAttribute('href', '/login');
      await expect(account.getByRole('link', { name: 'Sign Up to Join' })).toHaveAttribute('href', '/register');
      await expect(shell.getByRole('button', { name: 'Open accessibility preferences' })).toBeVisible();
      await expect(shell.locator('.fan-entry-legal')).toHaveText('© 2026 iHYPE');
      await expect(shell.locator('.fan-entry-legal a')).toHaveCount(0);
    }
    await page.goto('/mission');
    await page.getByRole('button', { name: 'Open accessibility preferences' }).click();
    await expect(page.getByRole('region', { name: 'Accessibility settings' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'For the artists' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'For the venues' })).toBeVisible();
  });

  test('an unavailable live report does not hide public legal documents', async ({ page, request }) => {
    const health = await request.get('/api/health');
    await page.goto('/info?tab=transparency');
    await expect(page.getByRole('heading', { name: 'Who runs iHYPE' })).toBeVisible();
    const unavailable = 'Live statistics are temporarily unavailable. Please try again later.';
    const transparency = page.getByRole('tabpanel', { name: 'Transparency' });
    if (health.status() === 503) {
      await expect(transparency.getByRole('status')).toHaveText(unavailable);
      await expect(transparency.locator('.lp-stat-val')).toHaveCount(0);
    } else {
      await expect(transparency.getByText('Artists on platform', { exact: true })).toBeVisible();
    }

    await page.getByRole('tab', { name: 'Trust & Safety' }).click();
    const trust = page.getByRole('tabpanel', { name: 'Trust & Safety' });
    if (health.status() === 503) {
      await expect(trust.getByRole('status')).toHaveText(unavailable);
      await expect(trust.locator('.lp-stat-val')).toHaveCount(0);
    } else {
      await expect(trust.getByText('Reports received (all time)', { exact: true })).toBeVisible();
    }

    await page.getByRole('tab', { name: 'Terms and privacy' }).click();
    await expect(page.getByRole('heading', { name: 'Terms of service', exact: true })).toBeVisible();
  });

  test('transparency tabs open directly without the old masthead or print action', async ({ page }) => {
    for (const [tab, label] of [
      ['trust', 'Trust & Safety'], ['transparency', 'Transparency'], ['terms', 'Terms and privacy'],
      ['charter', 'The Charter'], ['dmca', 'DMCA'], ['privacy', 'Terms and privacy'],
    ]) {
      await page.goto(`/info?tab=${tab}`);
      const wrap = page.locator('.legal-wrap');
      await expect(wrap.locator('.legal-label, .legal-standfirst, .legal-print-btn')).toHaveCount(0);
      await expect(wrap.getByRole('heading', { level: 1, name: label })).toHaveCount(1);
      await expect(wrap.getByRole('tab', { name: label, exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(wrap.getByRole('tabpanel', { name: label, exact: true })).toBeVisible();
      if (tab === 'terms' || tab === 'privacy') await expect(wrap.getByRole('tabpanel', { name: label, exact: true }).locator('.legal-updated:visible')).toHaveCount(1);
    }
  });

  test('public header fits a narrow screen', async ({ page }) => {
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 740 });
      await page.goto('/');
      const shell = page.locator('.fan-entry');
      const accessibility = await shell.getByRole('button', { name: 'Open accessibility preferences' }).boundingBox();
      const logo = await shell.getByRole('link', { name: 'iHYPE home' }).boundingBox();
      const accountNav = shell.getByRole('navigation', { name: 'Account' });
      const account = await accountNav.boundingBox();
      for (const link of await accountNav.getByRole('link').all()) {
        const box = await link.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }
      expect(accessibility && logo && account).toBeTruthy();
      expect(accessibility!.x + accessibility!.width).toBeLessThanOrEqual(logo!.x);
      expect(logo!.x + logo!.width).toBeLessThanOrEqual(account!.x);
      expect(Math.abs(logo!.x + logo!.width / 2 - width / 2)).toBeLessThanOrEqual(1);
      expect(accessibility!.height).toBeGreaterThanOrEqual(44);
      const signIn = await accountNav.getByRole('link', { name: 'Sign In' }).boundingBox();
      const join = await accountNav.getByRole('link', { name: 'Sign Up to Join' }).boundingBox();
      expect(Math.abs(signIn!.y - join!.y)).toBeLessThanOrEqual(1);
      await expect(accountNav.locator('.fan-entry-join-short')).toBeVisible();
      await expect(accountNav.locator('.fan-entry-join-full')).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });

  test('public Transparency starts content immediately after compact navigation, including large text', async ({ page }) => {
    for (const width of [320, 393]) {
      for (const textScale of [1, 1.4]) {
        await page.setViewportSize({ width, height: 852 });
        await page.goto('/info?tab=transparency');
        // Persist the real preference before reloading, rather than setting a
        // transient property that AccessibilityProvider could overwrite.
        await expect.poll(() => page.evaluate(() => Boolean(localStorage.getItem('ihype-accessibility-settings')))).toBe(true);
        await page.evaluate((scale) => {
          const key = 'ihype-accessibility-settings';
          const settings = JSON.parse(localStorage.getItem(key) || '{}');
          localStorage.setItem(key, JSON.stringify({ ...settings, textScale: scale }));
        }, textScale);
        await page.reload();
        await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe(String(textScale));
        const tabs = page.getByRole('tablist', { name: 'Transparency' });
        const heading = page.getByRole('heading', { name: 'Transparency report', exact: true });
        await expect(heading).toBeVisible();
        const tabsBox = await tabs.boundingBox();
        const headingBox = await heading.boundingBox();
        expect(tabsBox).not.toBeNull();
        expect(headingBox).not.toBeNull();
        expect(headingBox!.y - tabsBox!.y - tabsBox!.height).toBeGreaterThanOrEqual(0);
        expect(headingBox!.y - tabsBox!.y - tabsBox!.height, `report heading gap at ${width}px / ${textScale}× text`).toBeLessThan(88);
        expect(headingBox!.y).toBeLessThan(540);
        const account = page.getByRole('navigation', { name: 'Account' });
        for (const target of [...await tabs.getByRole('tab').all(), ...await account.getByRole('link').all()]) {
          const box = await target.boundingBox();
          expect(box!.height).toBeGreaterThanOrEqual(44);
          expect(box!.width).toBeGreaterThanOrEqual(44);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    }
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
