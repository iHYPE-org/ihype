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
    await expect(links).toHaveText(['Advertise', 'Mission', 'Transparency']);
    expect(await links.evaluateAll((elements) => elements.map((link) => link.getAttribute('href')))).toEqual([
      '/advertise', '/mission', '/info?tab=transparency',
    ]);
    await expect(landing.locator('.fan-entry-legal')).toHaveText('© 2026 iHYPE');
    await expect(landing.locator('.fan-entry-legal a')).toHaveCount(0);
    await landing.getByRole('button', { name: 'Account', exact: true }).click();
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
      const nav = shell.getByRole('navigation', { name: 'Explore iHYPE' });
      await expect(nav.getByRole('link')).toHaveCount(3);
      const centered = nav.locator('[data-carousel-position="center"] a');
      await expect(centered).toHaveText(path === '/info?tab=transparency' ? 'Transparency' : path === '/advertise' ? 'Advertise' : 'Mission');
      const trigger = shell.getByRole('button', { name: 'Account', exact: true });
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await trigger.click();
      const account = shell.getByRole('navigation', { name: 'Account' });
      await expect(account).toHaveClass(/fan-entry-account-popover/);
      await expect(account.getByRole('link')).toHaveCount(2);
      await expect(account.getByRole('link', { name: 'Sign In' })).toHaveAttribute('href', '/login');
      await expect(account.getByRole('link', { name: 'Sign Up to Join' })).toHaveAttribute('href', '/register');
      await page.keyboard.press('Escape');
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(trigger).toBeFocused();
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
    const transparency = page.getByRole('region', { name: 'Transparency' });
    if (health.status() === 503) {
      await expect(transparency.getByRole('status')).toHaveText(unavailable);
      await expect(transparency.locator('.lp-stat-val')).toHaveCount(0);
    } else {
      await expect(transparency.getByText('Artists on platform', { exact: true })).toBeVisible();
    }

    await page.getByRole('link', { name: 'Trust & Safety', exact: true }).click();
    const trust = page.getByRole('region', { name: 'Trust & Safety' });
    if (health.status() === 503) {
      await expect(trust.getByRole('status')).toHaveText(unavailable);
      await expect(trust.locator('.lp-stat-val')).toHaveCount(0);
    } else {
      await expect(trust.getByText('Reports received (all time)', { exact: true })).toBeVisible();
    }

    await page.getByRole('link', { name: 'Terms and privacy', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Terms of service', exact: true })).toBeVisible();
  });

  test('transparency documents open directly without the old masthead or print action', async ({ page }) => {
    for (const [tab, label] of [
      ['trust', 'Trust & Safety'], ['transparency', 'Transparency'], ['terms', 'Terms and privacy'],
      ['charter', 'The Charter'], ['dmca', 'DMCA'], ['privacy', 'Terms and privacy'],
    ]) {
      await page.goto(`/info?tab=${tab}`);
      const wrap = page.locator('.legal-wrap');
      await expect(wrap.locator('.legal-label, .legal-standfirst, .legal-print-btn')).toHaveCount(0);
      await expect(wrap.getByRole('heading', { level: 1, name: label })).toHaveCount(1);
      await expect(page.getByRole('navigation', { name: 'Explore iHYPE' }).getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
      await expect(wrap.getByRole('region', { name: label, exact: true })).toBeVisible();
      if (tab === 'terms' || tab === 'privacy') await expect(wrap.getByRole('region', { name: label, exact: true }).locator('.legal-updated:visible')).toHaveCount(1);
    }
  });

  test('public header fits a narrow screen', async ({ page }) => {
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 740 });
      await page.goto('/');
      const shell = page.locator('.fan-entry');
      const accessibility = await shell.getByRole('button', { name: 'Open accessibility preferences' }).boundingBox();
      const logo = await shell.getByRole('link', { name: 'iHYPE home' }).boundingBox();
      const trigger = shell.getByRole('button', { name: 'Account', exact: true });
      const account = await trigger.boundingBox();
      expect(accessibility && logo && account).toBeTruthy();
      expect(accessibility!.x + accessibility!.width).toBeLessThanOrEqual(logo!.x);
      expect(logo!.x + logo!.width).toBeLessThanOrEqual(account!.x);
      expect(Math.abs(logo!.x + logo!.width / 2 - width / 2)).toBeLessThanOrEqual(1);
      expect(accessibility!.height).toBeGreaterThanOrEqual(44);
      expect(account!.height).toBeGreaterThanOrEqual(44);
      expect(account!.width).toBeGreaterThanOrEqual(44);
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await trigger.focus();
      await page.keyboard.press('Enter');
      const accountNav = shell.getByRole('navigation', { name: 'Account' });
      await expect(accountNav).toBeVisible();
      for (const link of await accountNav.getByRole('link').all()) {
        const box = await link.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.height).toBeGreaterThanOrEqual(44);
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      }
      await page.keyboard.press('Escape');
      await expect(accountNav).toBeHidden();
      await expect(trigger).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });

  test('the play account control reaches both authentication routes', async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto('/');
    const trigger = page.getByRole('button', { name: 'Account', exact: true });
    await trigger.click();
    await page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Sign In', exact: true }).click();
    await expect(page).toHaveURL(/\/login(?:\?|$)/);
    await trigger.click();
    await page.getByRole('navigation', { name: 'Account' }).getByRole('link', { name: 'Sign Up to Join', exact: true }).click();
    await expect(page).toHaveURL(/\/register(?:\?|$)/);
  });

  test('the three-choice carousel loops in both directions and supports swipes', async ({ page }) => {
    test.setTimeout(90_000);
    const paths = ['/mission', '/info?tab=transparency', '/info?tab=trust', '/info?tab=terms', '/info?tab=charter', '/info?tab=dmca', '/advertise'];
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto('/');
    const rail = page.getByRole('navigation', { name: 'Explore iHYPE' });
    const center = rail.locator('[data-carousel-position="center"] a');
    const next = rail.locator('[data-carousel-position="next"] a');
    const previous = rail.locator('[data-carousel-position="previous"] a');
    await expect(center).toHaveText('Mission');
    for (const path of [...paths.slice(1), paths[0]]) {
      await expect(next).toHaveAttribute('href', path);
      await next.click();
      await expect(page).toHaveURL(new URL(path, page.url()).href);
      await expect(center).toHaveAttribute('href', path);
      await expect(center).toHaveAttribute('aria-current', 'page');
    }
    for (const path of [...paths.slice(1).reverse(), paths[0]]) {
      await expect(previous).toHaveAttribute('href', path);
      await previous.click();
      await expect(page).toHaveURL(new URL(path, page.url()).href);
      await expect(center).toHaveAttribute('href', path);
    }
    // A real pointer swipe must cross the cycle boundary without activating
    // the link the pointer happens to land on.
    const box = await rail.locator('ul').boundingBox();
    expect(box).not.toBeNull();
    const y = box!.y + box!.height / 2;
    await page.mouse.move(box!.x + 70, y);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width - 70, y, { steps: 8 });
    await page.mouse.up();
    await expect(page).toHaveURL(/\/advertise$/);
    await expect(center).toHaveText('Advertise');
    await page.mouse.move(box!.x + box!.width - 70, y);
    await page.mouse.down();
    await page.mouse.move(box!.x + 70, y, { steps: 8 });
    await page.mouse.up();
    await expect(page).toHaveURL(/\/mission$/);
    await expect(center).toHaveText('Mission');
    await center.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page).toHaveURL(/\/info\?tab=transparency$/);
    await expect(center).toHaveText('Transparency');
  });

  test('public carousel follows horizontal input and settles both wrap directions smoothly', async ({ page, browserName }) => {
    // Observe the actual native animations, without replacing timing or
    // overriding the application's navigation. This is more reliable than
    // sleeping a fixed number of milliseconds between browser frames.
    type MotionLog = { href: string; from: number; to: number; settled: boolean };
    await page.addInitScript(() => {
      const state = window as Window & { carouselMotion?: MotionLog[] };
      state.carouselMotion = [];
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (keyframes, options) {
        const animation = animate.call(this, keyframes, options);
        if (this instanceof HTMLAnchorElement && this.closest('.fan-entry-subnav')) {
          const frames = (animation.effect as KeyframeEffect).getKeyframes();
          const entry = {
            href: this.getAttribute('href') ?? '',
            from: new DOMMatrix(String(frames[0].transform)).m41,
            to: new DOMMatrix(String(frames[frames.length - 1].transform)).m41,
            settled: false,
          };
          state.carouselMotion!.push(entry);
          void animation.finished.then(() => { entry.settled = true; }, () => {});
        }
        return animation;
      };
    });

    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 852 });
      await page.goto('/');
      // The account control confirms that the client tree has hydrated.
      const account = page.getByRole('button', { name: 'Account', exact: true });
      await account.click();
      await expect(account).toHaveAttribute('aria-expanded', 'true');
      await page.keyboard.press('Escape');
      const nav = page.getByRole('navigation', { name: 'Explore iHYPE' });
      const center = nav.locator('[data-carousel-position="center"] a');
      await expect(center).toHaveText('Mission');
      // Mouse exercises the standard pointer path at 320px. At 393px use
      // Chromium's actual browser touch events, not a DOM event mock.
      const touch = width === 393 && browserName === 'chromium'
        ? await page.context().newCDPSession(page) : null;
      if (touch) await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      for (const [dx, target, text] of [[60, '/advertise', 'Advertise'], [-60, '/mission', 'Mission']] as const) {
        const initial = await center.boundingBox();
        expect(initial).not.toBeNull();
        const x = initial!.x + initial!.width / 2;
        const y = initial!.y + initial!.height / 2;
        if (touch) {
          await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          for (let step = 1; step <= 6; step++) {
            await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * step / 6, y }] });
          }
        } else {
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + dx, y, { steps: 6 });
        }
        // The labels actually move while the pointer is still down, not
        // only after releasing it and receiving a server-rendered page.
        await expect.poll(async () => {
          const dragged = await center.boundingBox();
          return Math.sign(dx) * ((dragged?.x ?? initial!.x) - initial!.x);
        }).toBeGreaterThan(20);
        if (touch) await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        else await page.mouse.up();
        await expect(page).toHaveURL(new URL(target, page.url()).href);
        await expect(center).toHaveText(text);
        const motionForTarget = () => page.evaluate(target => {
          const motions = (window as Window & { carouselMotion?: MotionLog[] }).carouselMotion ?? [];
          return motions.filter((motion) => motion.href === target).at(-1) ?? null;
        }, target);
        await expect.poll(motionForTarget, { message: 'native route motion for ' + target + ' at ' + width + 'px' })
          .toMatchObject({ href: target, to: 0, settled: true });
        const motion = await motionForTarget();
        expect(Math.sign(dx) * motion!.from, 'signed incoming translation at ' + width + 'px').toBeLessThan(-1);
        const final = await center.boundingBox();
        expect(final).not.toBeNull();
        expect(Math.abs(final!.x + final!.width / 2 - width / 2)).toBeLessThanOrEqual(1);
        await expect(nav.getByRole('link')).toHaveCount(3);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
      if (touch) {
        await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await touch.detach();
      }
    }

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Explore iHYPE' });
    const center = nav.locator('[data-carousel-position="center"] a');
    const initial = await center.boundingBox();
    expect(initial).not.toBeNull();
    const x = initial!.x + initial!.width / 2;
    const y = initial!.y + initial!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 6 });
    const still = await center.boundingBox();
    expect(Math.abs(still!.x - initial!.x)).toBeLessThanOrEqual(1);
    await page.mouse.up();
    await expect(page).toHaveURL(/\/advertise$/);
    await expect(center).toHaveText('Advertise');
    expect(await page.evaluate(() => (window as Window & { carouselMotion?: MotionLog[] }).carouselMotion)).toEqual([]);
  });

  test('public Transparency starts content immediately after compact navigation, including large text', async ({ page }) => {
    // Set the saved preference before the application bootstrap or hydration
    // runs, so a previous provider cannot overwrite the requested setting.
    await page.addInitScript(() => {
      const scale = new URL(location.href).searchParams.get('e2eTextScale');
      if (scale !== '1' && scale !== '1.4') return;
      const key = 'ihype-accessibility-settings';
      localStorage.setItem(key, JSON.stringify({ textScale: Number(scale) }));
    });
    for (const width of [320, 393]) {
      for (const textScale of [1, 1.4]) {
        await page.setViewportSize({ width, height: 852 });
        await page.goto(`/info?tab=transparency&e2eTextScale=${textScale}`);
        await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe(String(textScale));
        const tabs = page.getByRole('navigation', { name: 'Explore iHYPE' });
        const heading = page.getByRole('heading', { name: 'Transparency report', exact: true });
        await expect(heading).toBeVisible();
        const tabsBox = await tabs.boundingBox();
        const headingBox = await heading.boundingBox();
        expect(tabsBox).not.toBeNull();
        expect(headingBox).not.toBeNull();
        expect(headingBox!.y - tabsBox!.y - tabsBox!.height).toBeGreaterThanOrEqual(0);
        expect(headingBox!.y - tabsBox!.y - tabsBox!.height, `report heading gap at ${width}px / ${textScale}× text`).toBeLessThan(88);
        expect(headingBox!.y).toBeLessThan(540);
        const account = page.getByRole('button', { name: 'Account', exact: true });
        // The active choice remains exactly centered, with the adjacent
        // choices on either side. Labels never split mid-word; side labels
        // can ellipsize at extreme sizes and remain full accessible names.
        const rail = tabs.locator('ul');
        const center = rail.locator('[data-carousel-position="center"] a');
        const centerBox = await center.boundingBox();
        expect(centerBox).not.toBeNull();
        expect(Math.abs(centerBox!.x + centerBox!.width / 2 - width / 2)).toBeLessThanOrEqual(1);
        await expect(center).toHaveText('Transparency');
        await expect(tabs.getByRole('link')).toHaveCount(3);
        for (const link of await tabs.getByRole('link').all()) {
          const result = await link.locator('span').evaluate((node) => {
            const range = new Range();
            range.selectNodeContents(node);
            const rects = [...range.getClientRects()];
            const style = getComputedStyle(node);
            return {
              label: node.textContent,
              whiteSpace: style.whiteSpace,
              verticalSpread: Math.max(...rects.map(rect => rect.top)) - Math.min(...rects.map(rect => rect.top)),
            };
          });
          // Chromium can return multiple rectangles for an ellipsized single
          // line. Check baselines instead of the raw rectangle count.
          expect(result.whiteSpace).toBe('nowrap');
          expect(result.verticalSpread, `${result.label} at ${width}px/${textScale}x`).toBeLessThanOrEqual(2);
        }
        for (const target of [...await tabs.getByRole('link').all(), account]) {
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
