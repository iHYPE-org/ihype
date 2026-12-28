import { expect, test } from '@playwright/test';
import { applySessionCookie, canSeedSession } from './fixtures/session';

test.skip(!canSeedSession(), 'Needs isolated Workerd scratch database.');
test('new members see genuine empty wallet and chart, never invented tickets or ranks', async ({page,context}) => {
  await applySessionCookie(context, `empty-launch-${Date.now().toString(36)}@ihype.test`, {profiles:[]});
  await page.addInitScript(()=>localStorage.setItem('ihype_cookie_consent','accepted'));
  await page.setViewportSize({width:393,height:600});
  await page.goto('/app/tickets');
  await expect(page.getByText(/Your real tickets, entry codes and transfer status/)).toBeVisible();
  await expect(page.getByText('Have a transfer code?')).toBeVisible();
  await expect(page.getByRole('link',{name:'Explore the map'})).toHaveAttribute('href','/app/map?layer=events');
  await expect(page.locator('.mmm-ticket-row')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'View ticket'})).toHaveCount(0);
  await expect(page.getByText('Demo content',{exact:true})).toHaveCount(0);
  await page.route('**/api/charts?**', route=>route.fulfill({json:{rows:[],genres:[],viewerPlace:{},reason:'no-tracks'}}));
  await page.goto('/app/music/charts');
  const filters=page.locator('.mmm-mobile-chart-filters:visible');
  await filters.locator('summary').click();
  await filters.getByRole('combobox',{name:'Area scope'}).selectOption('global');
  await expect(page.getByText('No released music here yet.',{exact:true})).toBeVisible();
  await expect(page.getByText('Demo content',{exact:true})).toHaveCount(0);
  await expect(page.locator('.mmm-demo-row')).toHaveCount(0);
});
