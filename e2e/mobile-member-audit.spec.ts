import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { applySessionCookie, canSeedSession, seedShowWithTicket } from './fixtures/session';

test.skip(!canSeedSession(), 'Needs Workerd scratch DB and auth secret.');

const viewports = [{ width: 320, height: 600 }, { width: 393, height: 600 }, { width: 393, height: 852 }];

async function geometryReport(page: Page, viewport: typeof viewports[number], info: TestInfo, route: string) {
  const pane = page.locator('.mmm-pane:visible');
  await expect(pane).toHaveCount(1);
  const geometry = await pane.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    const controls = [...el.querySelectorAll<HTMLElement>('a[href],button,input:not([type="hidden"]),select,textarea,summary,[role="button"],[role="tab"]')]
      .filter(node => {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && getComputedStyle(node).visibility !== 'hidden';
      }).map(node => {
        const box = node.getBoundingClientRect();
        return { tag: node.tagName, label: node.getAttribute('aria-label') ?? node.textContent?.trim().slice(0, 80) ?? '', x: box.x, y: box.y, width: box.width, height: box.height };
      });
    const headings = [...el.querySelectorAll<HTMLElement>('h1,h2,h3')]
      .filter(node => !node.classList.contains('sr-only') && getComputedStyle(node).visibility !== 'hidden')
      .map(node => ({ title: node.textContent?.trim().slice(0, 80), box: node.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0);
    const titleActionCollisions = headings.flatMap(({ title, box }) => controls
      .filter(control => control.x < box.right && control.x + control.width > box.left
        && control.y < box.bottom && control.y + control.height > box.top)
      .map(control => ({ title, action: control.label })));
    return {
      documentOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      paneOverflow: el.scrollWidth - el.clientWidth,
      titleActionCollisions,
      undersized: controls.filter(box => box.width < 44 || box.height < 44),
      outsidePane: controls.filter(box => box.x < bounds.left - 1 || box.x + box.width > bounds.right + 1),
    };
  });
  await info.attach(`${route.replace(/[^a-z0-9]+/gi, '-')}-${viewport.width}x${viewport.height}`, {
    body: JSON.stringify({ route, viewport, ...geometry }, null, 2),
    contentType: 'application/json',
  });
  // Report all actual undersized controls (including known inline links and
  // intentional horizontal rails) without pretending these routes are fixed.
  // The strict 44px floor below gates the wallet's changed controls.
  expect(geometry.documentOverflow, route).toBeLessThanOrEqual(0);
  return geometry;
}

async function target(control: Locator, viewport: typeof viewports[number]) {
  await expect(control).toBeVisible();
  const box = await control.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width);
  return box!;
}

async function preferences(page: Page) {
  await page.context().addInitScript(() => {
    localStorage.setItem('ihype_cookie_consent', 'accepted');
    localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
  });
}

async function checkRoute(page: Page, route: string) {
  await page.goto(route);
  await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);
  await expect(page).toHaveURL(url => url.pathname === route);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe('1.4');
}

test('held ticket stays readable and actionable, close restores keyboard focus at enlarged text', async ({ page, context }, info) => {
  const user = await applySessionCookie(context, 'e2e-mobile-wallet@ihype.test', { profiles: [] });
  const show = await seedShowWithTicket({ buyerUserId: user.user.id, buyerEmail: user.user.email, key: 'Long-Headliner-and-Friends-at-the-Hall' });
  await preferences(page);
  await page.setViewportSize(viewports[0]);
  await checkRoute(page, '/app/tickets');
  const row = page.locator('.mmm-ticket-row:visible', { hasText: show.title });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(show.serializedId);
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    const view = row.getByRole('button', { name: 'View ticket' });
    const main = row.locator('.mmm-ticket-main');
    const title = row.locator('.mmm-ticket-title');
    const viewBox = await target(view, viewport);
    const mainBox = (await main.boundingBox())!;
    const titleBox = (await title.boundingBox())!;
    expect(titleBox.width).toBeGreaterThan(viewport.width / 2);
    expect(viewBox.y).toBeGreaterThanOrEqual(mainBox.y + mainBox.height);
    expect(await row.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect((await geometryReport(page, viewport, info, '/app/tickets')).paneOverflow).toBeLessThanOrEqual(0);
    // Real keyboard activation of the actual held ticket.
    await view.focus();
    await view.press('Enter');
    const sheet = page.getByRole('dialog', { name: show.title });
    await expect(sheet).toBeVisible();
    const close = sheet.getByRole('button', { name: 'Close ticket' });
    const closeBox = await target(close, viewport);
    await expect(close).toBeFocused();
    const heading = (await sheet.getByRole('heading', { name: show.title }).boundingBox())!;
    expect(heading.y).toBeGreaterThanOrEqual(closeBox.y + closeBox.height);
    await expect(sheet.locator('.mmm-ticket-qr img')).toHaveAttribute('src', /^data:image\/svg\+xml/);
    await expect(sheet).toContainText(show.serializedId);
    await expect(sheet.getByRole('link', { name: 'Transfer this ticket' })).toHaveAttribute('href', `/app/me/tickets/${show.serializedId}`);
    expect(await sheet.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(view).toBeFocused();
  }
  await page.setViewportSize({ width: 1280, height: 852 });
  await expect.poll(() => row.evaluate(el => getComputedStyle(el).display)).toBe('flex');
});

test('fan routes: notification inbox, visitor profiles and show detail geometry report', async ({ page, context }, info) => {
  test.setTimeout(90_000);
  const user = await applySessionCookie(context, 'e2e-mobile-fan-audit@ihype.test', { profiles: [] });
  const show = await seedShowWithTicket({ buyerUserId: user.user.id, buyerEmail: user.user.email, key: 'fan-audit' });
  await preferences(page);
  for (const [route, identity] of [
    ['/app/me/notifications', 'Notifications'],
    [`/app/artists/${show.artistSlug}`, 'Artist'],
    [`/app/venues/${show.venueSlug}`, 'Venue'],
    [`/app/shows/${show.slug}`, show.title],
  ]) {
    await page.setViewportSize(viewports[0]);
    await checkRoute(page, route);
    await expect(page.locator('.mmm-pane:visible')).toContainText(identity);
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await geometryReport(page, viewport, info, route);
    }
  }
});

test('verified creator routes: real owner dashboards and analytics geometry report', async ({ page, context }, info) => {
  test.setTimeout(90_000);
  const owner = await applySessionCookie(context, 'e2e-mobile-creator-audit@ihype.test', {
    role: 'ARTIST',
    profiles: [{ type: 'ARTIST', name: 'E2E Artist Owner', verified: true }, { type: 'VENUE', name: 'E2E Venue Owner', verified: true }],
  });
  const artist = owner.profiles.find(profile => profile.type === 'ARTIST')!;
  const venue = owner.profiles.find(profile => profile.type === 'VENUE')!;
  await preferences(page);
  for (const [route, identity] of [
    [`/app/me/artists/${artist.slug}/dashboard`, artist.name],
    [`/app/me/artists/${artist.slug}/analytics`, artist.name],
    [`/app/me/venues/${venue.slug}/dashboard`, venue.name],
    [`/app/me/venues/${venue.slug}/analytics`, 'Analytics'],
  ]) {
    await page.setViewportSize(viewports[0]);
    await checkRoute(page, route);
    await expect(page.locator('.mmm-pane:visible')).toContainText(identity);
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await geometryReport(page, viewport, info, route);
    }
  }
});
