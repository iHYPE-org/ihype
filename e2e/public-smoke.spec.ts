import { expect, test } from '@playwright/test';
import { expectAdvertiseLandingPhoneFit } from './fixtures/advertise-landing';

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

  test.describe('public advertiser landing mobile fit', () => {
    test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
    test('advertiser actions have the same reachable 44px targets as the rest of the public app', async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
      const response = await page.goto('/advertise');
      expect(response?.status()).toBeLessThan(400);
      await expect(page).toHaveURL(/\/advertise$/);
      // Repeat the production phone-fit selector and visible-box predicate
      // on this route, before scrolling any action into view.
      const small = await page.evaluate(() => [...document.querySelectorAll('a,button,[role="button"],input,select,summary')]
        .map(el => ({ el, rect: el.getBoundingClientRect(), style: getComputedStyle(el) }))
        .filter(({ rect, style }) => (rect.width || rect.height) && style.visibility !== 'hidden' &&
          style.display !== 'none' && style.opacity !== '0' && (rect.height < 44 || rect.width < 30))
        .map(({ el, rect }) => ({ label: (el.textContent || '').trim(), className: el.className, width: rect.width, height: rect.height })));
      expect(small, 'production-equivalent small target probe on /advertise').toEqual([]);
      await expectAdvertiseLandingPhoneFit(page);
      await expect(page.getByRole('navigation', { name: 'Explore iHYPE' }).locator('[data-carousel-position="center"] a'))
        .toHaveAttribute('href', '/advertise');
    });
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

    const trustLink = page.getByRole('link', { name: 'Trust & Safety', exact: true });
    // Browser focus/scrollIntoView can reposition a native scroller before
    // clicking a side link. That passive scroll must not commit a different
    // legal document; the explicitly clicked href is the selected route.
    await trustLink.scrollIntoViewIfNeeded();
    await trustLink.click();
    await expect(page).toHaveURL(/\/info\?tab=trust$/);
    await expect(page.getByRole('navigation', { name: 'Explore iHYPE' }).locator('[data-carousel-position="center"] a'))
      .toHaveAttribute('href', '/info?tab=trust');
    const trust = page.getByRole('region', { name: 'Trust & Safety' });
    if (health.status() === 503) {
      await expect(trust.getByRole('status')).toHaveText(unavailable);
      await expect(trust.locator('.lp-stat-val')).toHaveCount(0);
    } else {
      await expect(trust.getByText('Reports received (all time)', { exact: true })).toBeVisible();
    }

    await page.getByRole('link', { name: 'Terms and privacy', exact: true }).click();
    await expect(page).toHaveURL(/\/info\?tab=terms$/);
    await expect(page.getByRole('heading', { name: 'Terms of service', exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/info\?tab=trust$/);
    await expect(trust.getByRole('heading', { name: 'Trust & safety report' })).toBeVisible();
    // Two quick keys must advance two destinations, even while an earlier
    // native scroll is still settling. The address and document must agree.
    const center = page.getByRole('navigation', { name: 'Explore iHYPE' }).locator('[data-carousel-position="center"] a');
    await center.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(page).toHaveURL(/\/info\?tab=charter$/);
    await expect(page.getByRole('region', { name: 'The Charter' })).toBeVisible();
    await center.focus();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await expect(page).toHaveURL(/\/info\?tab=trust$/);
    await expect(trust.getByRole('heading', { name: 'Trust & safety report' })).toBeVisible();
    if (health.status() === 503) {
      await expect(trust.getByRole('status')).toHaveText(unavailable);
      await expect(trust.locator('.lp-stat-val')).toHaveCount(0);
    } else {
      await expect(trust.getByText('Reports received (all time)', { exact: true })).toBeVisible();
    }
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

  test.describe('public account dimmed modal on a phone', () => {
    test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 3, reducedMotion: 'reduce' });
    test('dims the full viewport, keeps account choices reachable and restores the page on dismiss', async ({ page }) => {
      await page.addInitScript(() => {
        localStorage.setItem('ihype_cookie_consent', 'accepted');
        localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4, largeText: true, reduceMotion: true }));
      });
      for (const width of [320, 393]) {
        const height = width === 320 ? 568 : 600;
        await page.setViewportSize({ width, height });
        await page.goto('/mission');
        await expect(page.locator('html')).toHaveClass(/a11y-large-text/);
        const trigger = page.locator('.fan-entry-account > button');
        const dialog = page.getByRole('dialog', { name: 'Account', exact: true });
        const nav = dialog.getByRole('navigation', { name: 'Account', exact: true });
        const close = dialog.getByRole('button', { name: 'Close', exact: true });
        const signIn = nav.getByRole('link', { name: 'Sign In', exact: true });
        const join = nav.getByRole('link', { name: 'Sign Up to Join', exact: true });
        const logo = page.getByRole('link', { name: 'iHYPE home' });
        const logoBox = await logo.boundingBox();
        expect(logoBox).not.toBeNull();
        const initialOverflow = await page.evaluate(() => getComputedStyle(document.documentElement).overflowY);
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await trigger.tap();
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveAttribute('aria-modal', 'true');
        await expect(trigger).toHaveAttribute('aria-expanded', 'true');
        await expect(close).toBeFocused();
        const scrim = await dialog.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          const color = style.backgroundColor;
          const channels = color.match(/[\d.]+/g)?.map(Number) ?? [];
          const viewport = { width: innerWidth, height: visualViewport?.height ?? innerHeight };
          return {
            modal: el.matches(':modal'), color, alpha: channels[3],
            left: box.left, top: box.top, width: box.width, height: box.height, viewport,
            blocksBackground: document.elementFromPoint(2, viewport.height / 2) === el,
            documentOverflow: getComputedStyle(document.documentElement).overflowY,
          };
        });
        expect(scrim.modal).toBe(true);
        expect(scrim.alpha, scrim.color).toBeGreaterThanOrEqual(0.5);
        expect(scrim.alpha).toBeLessThan(1);
        expect(scrim.left).toBe(0);
        expect(scrim.top).toBe(0);
        expect(Math.abs(scrim.width - scrim.viewport.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(scrim.height - scrim.viewport.height)).toBeLessThanOrEqual(1);
        expect(scrim.blocksBackground).toBe(true);
        expect(scrim.documentOverflow).toBe('hidden');
        await expect(signIn).toHaveAttribute('href', '/login');
        await expect(join).toHaveAttribute('href', '/register');
        for (const target of [close, signIn, join]) {
          await expect(target).toBeVisible();
          const fit = await target.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return { r: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }, hit: hit === el || el.contains(hit) };
          });
          expect(fit.r.width).toBeGreaterThanOrEqual(44);
          expect(fit.r.height).toBeGreaterThanOrEqual(44);
          expect(fit.r.left).toBeGreaterThanOrEqual(0);
          expect(fit.r.top).toBeGreaterThanOrEqual(0);
          expect(fit.r.right).toBeLessThanOrEqual(width);
          expect(fit.r.bottom).toBeLessThanOrEqual(height);
          expect(fit.hit).toBe(true);
        }
        // Native inertness prevents even attempted programmatic background focus.
        await page.locator('.fan-entry-logo').evaluate((el: HTMLElement) => el.focus());
        await expect(close).toBeFocused();
        await page.keyboard.press('Shift+Tab');
        await expect(join).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(close).toBeFocused();
        await page.keyboard.press('Tab');
        await expect(signIn).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(dialog).toBeHidden();
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await expect(trigger).toBeFocused();
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).toBe(initialOverflow);
        await trigger.tap();
        // Tap over the underlying home link: dismiss but never activate it.
        await page.touchscreen.tap(logoBox!.x + logoBox!.width / 2, logoBox!.y + logoBox!.height / 2);
        await expect(dialog).toBeHidden();
        await expect(page).toHaveURL(/\/mission$/);
        await expect(trigger).toBeFocused();
        await trigger.tap();
        await close.tap();
        await expect(dialog).toBeHidden();
        await expect(trigger).toBeFocused();
        await page.mouse.move(8, height - 16);
        await page.mouse.wheel(0, 240);
        await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        const rail = page.getByRole('navigation', { name: 'Explore iHYPE' });
        const next = rail.locator('[data-carousel-position="next"] a');
        await next.focus();
        await page.keyboard.press('Enter');
        await expect(page).toHaveURL(/\/info\?tab=transparency$/);
        await expect(rail.locator('[data-carousel-position="center"] a')).toHaveAttribute('aria-current', 'page');
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY)).toBe(initialOverflow);
        await trigger.tap();
        await expect(dialog).toBeVisible();
        await page.goBack();
        await expect(page).toHaveURL(/\/mission$/);
        await expect(dialog).toBeHidden();
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      }
    });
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

  test('public carousel keeps its native track through release, repeated wraps and history', async ({ page, browserName }) => {
    test.setTimeout(90_000);
    type RailFrame = { time: number; x: number; step: number };
    type RailProbe = { node: HTMLElement; frames: RailFrame[]; changed: boolean; release: number };
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 852 });
      await page.goto('/');
      const account = page.getByRole('button', { name: 'Account', exact: true });
      await account.click();
      await expect(account).toHaveAttribute('aria-expanded', 'true');
      await page.keyboard.press('Escape');
      const nav = page.getByRole('navigation', { name: 'Explore iHYPE' });
      const rail = nav.locator('ul');
      const center = nav.locator('[data-carousel-position="center"] a');
      await expect(center).toHaveText('Mission');
      await expect.poll(() => rail.evaluate(el => el.children.length)).toBe(35);
      // Use the browser's actual scroll position on each rendered frame, not
      // animation calls or prescribed times. The same track must survive
      // every route, including the wrap and an ordinary browser Back.
      await page.evaluate(() => {
        const node = document.querySelector<HTMLElement>('.fan-entry-subnav ul')!;
        const state = window as Window & { railProbe?: RailProbe };
        const probe: RailProbe = { node, frames: [], changed: false, release: 0 };
        state.railProbe = probe;
        const sample = (time: number) => {
          if (state.railProbe !== probe) return;
          if (document.querySelector('.fan-entry-subnav ul') !== node) probe.changed = true;
          const step = Math.abs(node.children[1].getBoundingClientRect().left - node.children[0].getBoundingClientRect().left);
          probe.frames.push({ time, x: node.scrollLeft, step });
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
      const touch = width === 393 && browserName === 'chromium'
        ? await page.context().newCDPSession(page) : null;
      if (touch) await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
      const historyStart = await page.evaluate(() => history.length);
      for (const [direction, target, text] of [[-1, '/advertise', 'Advertise'], [1, '/mission', 'Mission'],
        [-1, '/advertise', 'Advertise'], [1, '/mission', 'Mission']] as const) {
        const before = await rail.evaluate(el => ({
          x: el.scrollLeft,
          step: Math.abs(el.children[1].getBoundingClientRect().left - el.children[0].getBoundingClientRect().left),
        }));
        const box = await center.boundingBox();
        expect(box).not.toBeNull();
        const x = box!.x + box!.width / 2;
        const y = box!.y + box!.height / 2;
        const dx = -direction * before.step * 0.76;
        await page.evaluate(() => {
          const probe = (window as Window & { railProbe?: RailProbe }).railProbe!;
          probe.frames = [];
          probe.release = 0;
        });
        if (touch) {
          await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          for (let step = 1; step <= 8; step++) {
            await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * step / 8, y }] });
          }
        } else {
          await page.mouse.move(x, y);
          await page.mouse.down();
          await page.mouse.move(x + dx, y, { steps: 8 });
        }
        await expect.poll(() => rail.evaluate((el, start) => Math.abs(el.scrollLeft - start), before.x)).toBeGreaterThan(20);
        await page.evaluate(() => {
          const probe = (window as Window & { railProbe?: RailProbe }).railProbe!;
          probe.release = probe.frames.length;
        });
        if (touch) await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        else await page.mouse.up();
        await expect(page).toHaveURL(new URL(target, page.url()).href);
        await expect(center).toHaveText(text);
        await expect(center).toHaveAttribute('aria-current', 'page');
        await expect.poll(async () => {
          const final = await center.boundingBox();
          return Math.abs(final!.x + final!.width / 2 - width / 2);
        }).toBeLessThanOrEqual(1);
        const after = await page.evaluate(() => {
          const probe = (window as Window & { railProbe?: RailProbe }).railProbe!;
          return { same: !probe.changed && probe.node === document.querySelector('.fan-entry-subnav ul'),
            frames: probe.frames, release: probe.release, end: probe.node.scrollLeft };
        });
        expect(after.same, 'the native rail must not remount on a page change').toBe(true);
        expect(Math.abs(after.end - before.x - direction * before.step)).toBeLessThanOrEqual(1);
        expect(after.frames.length).toBeGreaterThan(3);
        expect(after.frames.every(frame => Math.abs(frame.step - before.step) < 1), 'lane width changed during motion').toBe(true);
        // At least one rendered position between release and the final snap,
        // rather than a frozen drag followed by a remount/reset.
        const releaseX = after.frames[Math.max(0, after.release - 1)]?.x ?? before.x;
        expect(after.frames.slice(after.release).some(frame =>
          Math.abs(frame.x - releaseX) > 1 && Math.abs(frame.x - after.end) > 1),
          'release must continue native movement: ' + JSON.stringify({ width, direction, releaseX, end: after.end,
            frames: after.frames.slice(after.release - 2).map(frame => Math.round(frame.x)) })).toBe(true);
        for (let i = 1; i < after.frames.length; i++) {
          const previous = after.frames[i - 1], current = after.frames[i];
          // A long CI scheduling gap may contain multiple browser frames.
          // For adjacent frames, reject a complete lane jump.
          if (current.time - previous.time < 80) {
            expect(Math.abs(current.x - previous.x), 'visible rail jump between frames').toBeLessThan(before.step * 0.9);
          }
        }
        await expect(nav.getByRole('link')).toHaveCount(3);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
      if (touch) {
        await touch.send('Emulation.setTouchEmulationEnabled', { enabled: false });
        await touch.detach();
      }
      expect(await page.evaluate(() => history.length)).toBe(historyStart + 4);
      await page.goBack();
      await expect(page).toHaveURL(/\/advertise$/);
      await expect(center).toHaveText('Advertise');
      expect(await page.evaluate(() => {
        const probe = (window as Window & { railProbe?: RailProbe }).railProbe;
        return probe?.node === document.querySelector('.fan-entry-subnav ul');
      })).toBe(true);
    }

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Explore iHYPE' });
    const rail = nav.locator('ul');
    const center = nav.locator('[data-carousel-position="center"] a');
    await expect.poll(() => rail.evaluate(el => el.children.length)).toBe(35);
    const box = await center.boundingBox();
    const start = await rail.evaluate(el => el.scrollLeft);
    expect(box).not.toBeNull();
    const x = box!.x + box!.width / 2;
    const y = box!.y + box!.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 6 });
    expect(await rail.evaluate(el => el.scrollLeft)).toBe(start);
    await page.mouse.up();
    await expect(page).toHaveURL(/\/advertise$/);
    await expect(center).toHaveText('Advertise');
    // Exercise more than two whole cycles, forcing equivalent-copy rebase.
    // It must never run out of options or create more than one history entry.
    const paths = ['/mission', '/info?tab=transparency', '/info?tab=trust', '/info?tab=terms', '/info?tab=charter', '/info?tab=dmca', '/advertise'];
    const baseline = await page.evaluate(() => history.length);
    for (let i = 0; i < 15; i++) {
      const target = paths[i % paths.length];
      await nav.locator('[data-carousel-position="next"] a').click();
      await expect(page).toHaveURL(new URL(target, page.url()).href);
      await expect(center).toHaveAttribute('href', target);
      await expect(nav.getByRole('link')).toHaveCount(3);
    }
    expect(await page.evaluate(() => history.length)).toBe(baseline + 15);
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


test('public Start guide uses current listening and creator workflows at readable phone widths', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
  for (const width of [320, 393]) {
    await page.setViewportSize({ width, height: 600 });
    await page.goto('/walkthrough');
    await page.evaluate(() => document.documentElement.style.fontSize = '140%');
    const next = page.getByRole('button', { name: 'Next slide' });
    const before = await next.boundingBox();
    expect(before!.height).toBeGreaterThanOrEqual(44);
    expect(before!.width).toBeGreaterThanOrEqual(44);
    const checkFit = async () => {
      await expect.poll(() => page.locator('#wt-stage').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    };
    const advance = async () => { await next.click(); await checkFit(); };
    await checkFit();
    await advance();
    await expect(page.getByRole('heading', { name: 'Listen before joining' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Listen before joining' })).toHaveAttribute('href', '/listen-first');
    await expect(page.getByRole('link', { name: 'Find local music' })).toHaveAttribute('href', '/find-music');
    await expect(page.getByRole('link', { name: 'Join free' })).toHaveAttribute('href', '/register');
    await advance(); await advance();
    await expect(page.getByText(/local or artist radio/)).toBeVisible();
    await expect(page.getByText(/Up next, art, lyrics and available videos/)).toBeVisible();
    await advance(); await advance();
    await expect(page.getByText(/Create private event drafts/)).toBeVisible();
    await advance(); await advance();
    await expect(page.getByText(/Use Share on individual artist, venue or show pages/)).toBeVisible();
    await advance(); await advance();
    for (const text of [/saved music queue paused/, /swipe Dashboard, About, Stats & analytics/, /publish explicitly/, /QR tickets in Tickets/, /paid music ads are labeled/, /Tonight’s shows/]) {
      await expect(page.getByText(text).first()).toBeVisible();
      await page.getByText(text).first().scrollIntoViewIfNeeded();
    }
    const fit = await page.locator('#wt-stage').evaluate(el => ({ overflow: el.scrollWidth - el.clientWidth, scale: getComputedStyle(el).transform, bodySize: parseFloat(getComputedStyle(el.querySelector('p')!).fontSize) }));
    expect(fit.overflow).toBeLessThanOrEqual(1);
    expect(fit.scale).toBe('none');
    expect(fit.bodySize).toBeGreaterThanOrEqual(16);
    await expect(page.getByRole('button', { name: 'Previous slide' })).toBeVisible();
    await advance(); await advance();
  }
});
