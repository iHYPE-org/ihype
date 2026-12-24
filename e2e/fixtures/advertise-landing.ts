import { expect, type Page } from '@playwright/test';

const ACTIONS = [
  ['Create advertiser account', '/advertise/register'],
  ['Sign in', '/login?callbackUrl=/app/me/advertising'],
  ['Get started', '/advertise/register'],
] as const;

// Test the actual rendered controls, not a CSS class or a declared size.
// This also catches losing the advertiser-only stylesheet when a route
// moves: unstyled links keep their hrefs but become 20px-high text.
export async function expectAdvertiseLandingPhoneFit(page: Page) {
  const landing = page.locator('.mmm-ad-landing');
  await expect(landing).toBeVisible();
  await expect(landing.locator('.mmm-btn-primary, .mmm-btn-ghost')).toHaveCount(ACTIONS.length);
  const layout = await landing.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return {
      left: rect.left, right: rect.right, viewport: document.documentElement.clientWidth,
      actions: getComputedStyle(el.querySelector('.mmm-ad-actions')!).display,
      steps: getComputedStyle(el.querySelector('.mmm-ad-steps')!).display,
    };
  });
  expect(layout.left, 'advertiser page inset').toBeGreaterThanOrEqual(12);
  expect(layout.right, 'advertiser page right inset').toBeLessThanOrEqual(layout.viewport - 12);
  expect(layout.actions).toBe('flex');
  expect(layout.steps).toBe('grid');

  for (const [name, href] of ACTIONS) {
    const link = landing.getByRole('link', { name, exact: true });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute('href', href);
    const actual = await link.evaluate(el => {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return {
        height: rect.height, width: rect.width, display: style.display,
        minHeight: parseFloat(style.minHeight),
        padding: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom),
      };
    });
    expect(actual.minHeight, name + ' intended 48px touch floor').toBeGreaterThanOrEqual(48);
    expect(actual.height, name + ' actual tap height').toBeGreaterThanOrEqual(44);
    expect(actual.width, name + ' actual tap width').toBeGreaterThanOrEqual(44);
    expect(actual.display).toContain('flex');
    expect(actual.padding).toBeGreaterThan(0);
    await link.scrollIntoViewIfNeeded();
    await expect(link).toBeInViewport();
    const hit = await link.evaluate(el => {
      const r = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    });
    expect(hit, name + ' must be reachable at its center').toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
}
