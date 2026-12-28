import { expect, type Page } from '@playwright/test';

/** Move through the real looping selector; only its center and neighbors are
 * exposed to assistive technology, so test actual user-facing navigation. */
export async function openBuilderMode(page: Page, mode: string) {
  const rail = page.getByRole('navigation', { name: 'Page creator views' });
  const center = rail.locator('[data-carousel-position="center"] button');
  const modes = ['Automatic', 'Appearance', 'Advanced', 'Goal', 'Layouts', 'Content', 'Share', 'Publication', 'Videos', 'Manage', 'Followers'];
  // Followers is available to the profile owner. All fixtures that call this
  // helper here own the selected creator profile.
  const current = modes.indexOf((await center.innerText()).trim());
  const target = modes.indexOf(mode);
  if (current < 0 || target < 0) throw new Error('Unknown page creator mode');
  const forward = (target - current + modes.length) % modes.length;
  const backward = (current - target + modes.length) % modes.length;
  const delta = forward <= backward ? 1 : -1;
  for (let step = 1; step <= Math.min(forward, backward); step++) {
    const next = modes[(current + modes.length + delta * step) % modes.length];
    await expect(center).toBeEnabled();
    await center.press(delta === 1 ? 'ArrowRight' : 'ArrowLeft');
    await expect(center).toHaveText(next);
    await expect(center).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(center).toHaveText(mode);
  await expect(center).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-builder-panel]:visible')).toHaveCount(1);
}
