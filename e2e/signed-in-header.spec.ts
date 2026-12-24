import { test, expect } from '@playwright/test';
import { applySessionCookie, canSeedSession } from './fixtures/session';

test.skip(!canSeedSession(), 'Needs Workerd scratch DB and auth secret.');

test('mobile signed-in header folds only on deliberate pane scroll and can be pinned', async ({ page, context }) => {
  await applySessionCookie(context, 'e2e-compact-header@ihype.org');
  await context.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/app/music/discover');
  const header = page.locator('.adaptive-site-header.is-app');
  const pane = page.locator('.mmm-pane:visible');
  const nav = header.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link', { name: 'Listen', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link')).toHaveCount(4);
  // Scratch catalogs can be empty. Add inert layout space, not fake app
  // data, to exercise the real pane's scroll event and viewport geometry.
  await pane.evaluate((node) => {
    const spacer = document.createElement('div');
    spacer.style.height = '1800px';
    spacer.setAttribute('aria-hidden', 'true');
    node.appendChild(spacer);
  });
  await pane.evaluate((node) => { node.scrollTop = 180; });
  await expect(header).toHaveAttribute('data-nav-collapsed', 'true');
  await expect(nav).toBeHidden();
  const reveal = header.getByRole('button', { name: 'Main' });
  const box = await reveal.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  await pane.evaluate((node) => { node.scrollTop = 100; });
  await expect(nav).toBeVisible();
  await pane.evaluate((node) => { node.scrollTop = 250; });
  await expect(reveal).toBeVisible();
  await reveal.click();
  await expect(nav).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Listen', exact: true })).toBeFocused();
  await pane.evaluate((node) => { node.scrollTop = 500; });
  await expect(nav).toBeVisible();
  await nav.getByRole('link', { name: 'Tickets', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/tickets/);
  await expect(nav.getByRole('link', { name: 'Tickets', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(nav).toBeVisible();
  await nav.getByRole('link', { name: 'Map', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/map/);
  await expect(nav).toBeVisible();
});
