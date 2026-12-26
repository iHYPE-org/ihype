import { expect, type Page } from '@playwright/test';

/** Navigate the actual shared shell's looping creator rail, not hidden DOM copies. */
export async function chooseCreatorWorkspace(page: Page, name: string, id: string) {
  const navigation = page.getByRole('navigation', { name: 'Profile options' });
  const center = navigation.locator('[data-carousel-position="center"] button');
  await expect(center).toHaveAttribute('aria-selected', 'true');
  for (let n = 0; n < 8 && (await center.innerText()) !== name; n++) {
    const before = await center.innerText();
    await center.press('ArrowRight');
    await expect(center).not.toHaveText(before);
    await expect(center).toHaveAttribute('aria-selected', 'true');
    // Route-driven changes must finish before advancing another lane.
    await expect(page.locator('.creator-workspace-panel:visible')).toHaveCount(1);
  }
  await expect(center).toHaveText(name);
  await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-workspace', id);
  if (id !== 'dashboard') await expect.poll(() => new URL(page.url()).searchParams.get('workspace')).toBe(id);
}
