import { expect, test, type Locator, type Page, type Request, type TestInfo } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { applySessionCookie, canSeedSession, databaseUrl, seedPlayableStation, seedShowWithTicket } from './fixtures/session';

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
    await expect(close).toBeFocused();
    await target(close, viewport);
    // One layout sample, after focus; sequential samples can straddle a
    // focus-induced scroll or viewport reflow and compare two coordinate frames.
    const geometry = await sheet.evaluate(el => {
      const close = el.querySelector('.mmm-ticket-close')!.getBoundingClientRect();
      const title = el.querySelector('.mmm-ticket-sheet-title')!.getBoundingClientRect();
      return {closeBottom:close.bottom, titleTop:title.top};
    });
    expect(geometry.titleTop).toBeGreaterThanOrEqual(geometry.closeBottom);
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
    await measureJourney(page, info, `route-${route.split('/').filter(Boolean).slice(0, 2).join('-')}-${route.split('/').at(-1) === 'analytics' ? 'analytics' : route.split('/').at(-1) === 'dashboard' ? 'dashboard' : route.endsWith('/new') ? 'editor' : 'detail'}`, 0, async () => {
      await checkRoute(page, route);
      await expect(page.locator('.mmm-pane:visible')).toContainText(identity);
    });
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
    ['/app/me/events/new', 'Create an event.'],
  ]) {
    await page.setViewportSize(viewports[0]);
    await measureJourney(page, info, `route-${route.split('/').filter(Boolean).slice(0, 2).join('-')}-${route.split('/').at(-1) === 'analytics' ? 'analytics' : route.split('/').at(-1) === 'dashboard' ? 'dashboard' : route.endsWith('/new') ? 'editor' : 'detail'}`, 0, async () => {
      await checkRoute(page, route);
      await expect(page.locator('.mmm-pane:visible')).toContainText(identity);
    });
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      await geometryReport(page, viewport, info, route);
    }
  }
});


// Report observable timings and request categories from the actual scratch
// application. This is not a timing SLA, SQL query counter, or live benchmark.
async function measureJourney(page: Page, info: TestInfo, label: string, taps: number, action: () => Promise<void>) {
  const counts = { document: 0, api: 0, otherSameOrigin: 0, external: 0 };
  const origin = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000').origin;
  const record = (request: Request) => {
    const url = new URL(request.url());
    if (url.origin !== origin) counts.external++;
    else if (request.isNavigationRequest()) counts.document++;
    else if (url.pathname.startsWith('/api/')) counts.api++;
    else counts.otherSameOrigin++;
  };
  page.on('request', record);
  const started = performance.now();
  try { await action(); } finally { page.off('request', record); }
  const report = { label, deliberateTaps: taps, elapsedMs: Math.round(performance.now() - started), requestsBeforeVisibleResult: counts, viewport: page.viewportSize() };
  await info.attach(label, { body: JSON.stringify(report), contentType: 'application/json' });
  // CI logs preserve successful evidence even if the runner retains only
  // failure screenshots. Never print URLs, cookies, or user identifiers.
  console.log('Journey observation:', JSON.stringify(report));
}

test('artist album and deferred Tour date remain reachable on narrow screens', async ({ page, context }, info) => {
  test.setTimeout(90_000);
  const stamp = Date.now().toString(36);
  const fan = await applySessionCookie(context, `e2e-tour-perf-${stamp}@ihype.test`, { profiles: [] });
  const seeded = await seedPlayableStation({ fanUserId: fan.user.id, key: `tour-perf-${stamp}` });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const profile = await prisma.profile.findUniqueOrThrow({ where: { slug: seeded.artistSlug }, select: { id: true } });
  const note = 'Scratch scheduled tour date ' + stamp;
  const date = await prisma.availabilityDate.create({ data: { profileId: profile.id, kind: 'TOUR', date: new Date(Date.now() + 86400_000 * 7), note } });
  await preferences(page);
  await context.addInitScript(() => {
    localStorage.setItem('ihype-data-saving-playback', '1');
    if (!localStorage.getItem('ihype-global-media-player')) localStorage.setItem('ihype-global-media-player', JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
  });
  try {
    for (const viewport of viewports.slice(0, 2)) {
      await page.setViewportSize(viewport);
      const route = `/app/artists/${seeded.artistSlug}`;
      await page.goto('/app/music/discover');
      // The fixture may not be in the finite randomized Discover list on
      // every run. Open the canonical route directly rather than invent a
      // baseline tap count. The actual Tour transition below uses the rail.
      await measureJourney(page, info, `artist-albums-${viewport.width}`, 0, async () => {
        await page.goto(route);
        await expect(page.locator('#tunerpanel-albums:visible')).toBeVisible();
        await expect(page.locator('.profile-quick-actions:visible').getByRole('button', { name: `Play ${seeded.title}`, exact: true })).toBeVisible();
      });
      await expect(page.getByText(note, { exact: true })).toHaveCount(0);
      await measureJourney(page, info, `artist-play-${viewport.width}`, 1, async () => {
        await page.locator('.profile-quick-actions:visible').getByRole('button', { name: `Play ${seeded.title}`, exact: true }).click();
        await expect(page.locator('.mmm-mini:visible')).toContainText(seeded.title);
        await expect.poll(() => page.locator('audio').first().evaluate((el: HTMLAudioElement) => !el.paused && el.readyState >= 2)).toBe(true);
      });
      const tour = page.getByRole('navigation', { name: 'Artist sections' }).locator('[data-carousel-position="next"] button');
      await expect(tour).toHaveText('Tour');
      await measureJourney(page, info, `artist-tour-${viewport.width}`, 1, async () => {
        await tour.click();
        await expect(page).toHaveURL(url => url.searchParams.get('tab') === 'tour');
        await expect(page.getByText(note, { exact: true })).toBeVisible();
      });
      await geometryReport(page, viewport, info, route + '?tab=tour');
    }
  } finally {
    await prisma.availabilityDate.delete({ where: { id: date.id } });
    await prisma.$disconnect();
  }
});
