import { test, expect, type APIRequestContext, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { PrismaClient, Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { newProfileSite } from '../src/lib/profile-site';
import { applySessionCookie, canSeedSession, databaseUrl, openHypeWindow, seedPlayableStation, seedShowWithTicket } from './fixtures/session';
import { MMM_MUSIC_TABS } from '../src/lib/mmm-nav';

/**
 * The Music · Map · Me shell contract, as executable assertions.
 *
 * The design bundle ships its own verification checklist
 * (`design/handoff-music-map-me/FRONTEND_GOTCHAS.md` §9). Most of its items are
 * exactly the kind that regress silently — an item present in the manifest but
 * clipped off-screen, a fan that animates all at once, a player that stays
 * reachable behind the scrim — so the checklist is encoded here rather than
 * being a document someone remembers to re-read.
 *
 * Environment: same as every other authenticated spec. This cannot pass under
 * plain `npm run dev` (src/lib/db.ts imports the wasm/workerd Prisma engine, so
 * auth() throws there and every request 401s). Run it through
 * `node scripts/e2e-workerd.mjs`.
 *
 * ## Why so many locators here carry `:visible`
 *
 * `/app`'s layout is async, so these routes STREAM. While a page is still
 * arriving, Next holds a copy of the content in a hidden staging node
 * (`<div hidden id="S:0">`) and moves it into place with a script — so for a
 * window of a few hundred milliseconds the document genuinely contains two of
 * everything, and a bare `.mmm-frame` resolves to two elements on a page that
 * is entirely correct. It shows up as a strict-mode violation naming a path
 * like `[id="S:0"] > .mmm-frame > .mmm-pane`, and it is intermittent, so it
 * reads as flake rather than as a fixable cause.
 *
 * Waiting on some other element first does NOT fix it — the anchor you wait on
 * is duplicated too. `:visible` does, because the staging node is `hidden` and
 * its copy therefore has no box. It also happens to be what these assertions
 * actually mean: a member can only see the live one.
 */

async function chooseMeSection(page: Page, label: string) {
  const center = page.getByRole('navigation', { name: 'Sections in ME' }).locator('[data-carousel-position="center"] button');
  await expect(center).toBeVisible();
  const order = ['Profiles', 'Stats', 'Notifications', 'Info', 'Settings'];
  for (let i = 0; i < order.length; i++) {
    const current = (await center.textContent())?.trim() ?? '';
    if (current === label) return;
    const index = order.indexOf(current);
    const destination = order.indexOf(label);
    expect(index).toBeGreaterThanOrEqual(0);
    expect(destination).toBeGreaterThanOrEqual(0);
    const right = (destination - index + order.length) % order.length;
    const left = (index - destination + order.length) % order.length;
    const crossesNotification = (direction: number, steps: number) =>
      Array.from({ length: steps - 1 }, (_, n) => order[(index + direction * (n + 1) + order.length * 2) % order.length]).includes('Notifications');
    const goRight = label === 'Notifications' ? right <= left : !crossesNotification(1, right) && (crossesNotification(-1, left) || right <= left);
    await center.press(goRight ? 'ArrowRight' : 'ArrowLeft');
    const next = order[(index + (goRight ? 1 : -1) + order.length) % order.length];
    await expect(center).toHaveText(next);
    await expect(center).toHaveAttribute('aria-selected', 'true');
  }
  await expect(center).toHaveText(label);
}

const EMAIL = 'e2e-mmm-fan@ihype.org';
const ARTIST_EMAIL = 'e2e-mmm-artist@ihype.org';

test.skip(!canSeedSession(), 'Needs E2E_WORKERD_DATABASE_URL + AUTH_SECRET to seed a session.');

/**
 * Signs in a seeded account. Defaults to NO Profile row, which is a real state
 * worth defaulting to: the HYPE link is keyed on the member's first profile's
 * hexId (the value `/api/me` returns as `inviteHexId`), so a profile-less
 * account has no link and the card must be absent rather than blank. The
 * profile-bearing paths get their own describe block below.
 */
async function signIn(context: BrowserContext, email = EMAIL, profiles: { type: 'ARTIST' | 'VENUE'; name: string }[] = []) {
  await applySessionCookie(context, email, { profiles });
  // Pre-accept cookie consent. Not cosmetic: the consent dialog is pinned to the
  // bottom of the viewport, which is exactly where this shell puts its logo
  // trigger and fan, so at phone width it intercepts every click on the nav.
  // Seeding the same localStorage key CookieConsent reads keeps these tests
  // about the shell instead of about the banner. The overlap itself is a real
  // product question and is recorded in DESIGN_SYNC row 268, not hidden here.
  await context.addInitScript(() => {
    try { localStorage.setItem('ihype_cookie_consent', 'accepted'); } catch { /* private mode */ }
  });
}

/**
 * Show a map layer.
 *
 * The layer was a chip row above the map, then a station on the dock's dial
 * (2026-08-22), and is a brass segmented control on the map again (MIDDLE ROAD,
 * 2026-09-04) now that the dial no longer exists to collide with it. Through
 * all three it has been `?layer=`, which is why these tests navigate to the
 * layer directly: they are about the MAP's own behaviour, not about whichever
 * control is currently pushing that URL.
 */
/**
 * Whether the radio has any audio to play — asked ONCE, and cheaply.
 *
 * ## Why this is cached, and why it checks only the first station
 *
 * The first version of this walked EVERY station and fetched each one's tracks,
 * inside `page.evaluate`, on every surface and every retry: eight stations
 * across seven surfaces with three attempts is ~168 station-track queries
 * through one long-lived `wrangler dev` process, on top of the rest of the
 * suite. That run died with `V8 fatal error … JavaScript heap out of memory`
 * after the process heap reached **1393 MB**, which killed the server and
 * failed twenty tests with `ECONNREFUSED` — none of them about playback. The
 * previous PR's version of this test used a DOM count and passed.
 *
 * So: two requests, cached for the whole file, and the FIRST station rather
 * than any station — which is also a truer precondition, because
 * `defaultStationSlug` is what the dock's fallback actually picks. If that
 * station has no audio, the fallback cannot start anything, whatever the other
 * seven hold.
 *
 * A test that needs a database is expensive by nature. Making the precondition
 * cheap is the difference between expensive and fatal.
 */
let radioAudio: Promise<boolean> | null = null;
function radioHasAudio(request: APIRequestContext): Promise<boolean> {
  radioAudio ??= (async () => {
    const list = await request.get('/api/stations');
    if (!list.ok()) return false;
    const stations = ((await list.json()) as { stations?: { slug?: string; trackCount?: number | null }[] }).stations ?? [];
    const slug = stations.find((station) => station.slug && typeof station.trackCount === 'number' && station.trackCount > 0)?.slug;
    if (!slug) return false;
    const tracks = await request.get(`/api/stations/${slug}/tracks`);
    if (!tracks.ok()) return false;
    const rows = ((await tracks.json()) as { tracks?: { mediaUrl?: string | null }[] }).tracks ?? [];
    return rows.some((row) => row.mediaUrl);
  })();
  return radioAudio;
}

async function showLayer(page: Page, layer: 'events' | 'venues' | 'artists') {
  await page.goto(`/app/map?layer=${layer}`);
  /* `.first()`, because during a soft navigation React can have the outgoing
     and incoming trees mounted at once and this resolved to TWO canvases —
     a strict-mode violation that fails the helper rather than the test using
     it. The claim here is "a map canvas is on screen", not "exactly one": the
     single-instance guarantee is what `the map element is not remounted`
     asserts, and it does so with a tagged node rather than a count. */
  await expect(page.locator('.mmm-map-canvas').first()).toBeVisible();
}

test.describe('Music · Map · Me shell', () => {
  test.beforeEach(async ({ context }) => { await signIn(context); });

  test('/app redirects to the MAP surface', async ({ page }) => {
    await page.goto('/app');
    await expect(page).toHaveURL(/\/app\/map$/);
  });

  // Rule 1: the site header, and no other chrome. The legacy app shell's
  // header and context strip, the phone tab bar and the global player dock
  // are all stood down here; what IS on screen is the ONE site header, which
  // carries the four destinations since the bottom dock went (2026-09-22).
  test('renders the site header and no other bar', async ({ page }) => {
    await page.goto('/app/map');
    await expect(page.locator('.mmm-frame:visible')).toBeVisible();
    // Real class names, checked against the components: AppShellHeader renders
    // `.shell-header`, AppShellContextStrip `.shell-context-strip`,
    // MobileBottomNav `.ihype-mobile-nav`, GlobalMediaPlayer `.site-dock`. A
    // guessed name would make this pass whether or not the chrome rendered.
    //
    // `toBeHidden`, not `toHaveCount(0)`: the last one renders from the ROOT
    // layout and is therefore always in the DOM on this route — mmm.css stands
    // it down with `display: none`. What matters is that none of it is
    // presented or focusable, and toBeHidden covers absent AND hidden.
    await expect(page.locator('.shell-header')).toBeHidden();
    await expect(page.locator('.shell-context-strip')).toBeHidden();
    await expect(page.locator('.ihype-mobile-nav')).toBeHidden();
    await expect(page.locator('.site-dock')).toBeHidden();
    /* The header is VISIBLE — until 2026-09-22 this rule hid it, and the
       assertion here read the other way. It is slim inside the shell, and the
       frame starts at its bottom edge rather than under it. */
    const header = page.locator('.adaptive-site-header');
    await expect(header).toBeVisible();
    await expect(header).toHaveClass(/is-app/);
    const [headerBottom, frameTop] = await page.evaluate(() => [
      document.querySelector('.adaptive-site-header')!.getBoundingClientRect().bottom,
      [...document.querySelectorAll('.mmm-frame')].find((n) => (n as HTMLElement).offsetParent !== null || getComputedStyle(n).position === 'fixed')!.getBoundingClientRect().top,
    ]);
    expect(Math.round(frameTop), 'the frame does not start at the header\'s bottom edge').toBe(Math.round(headerBottom));
  });

  test('the header carries the navigation, and nothing else persists', async ({ page }) => {
    await page.goto('/app/map');
    /* The whole of the navigation: four text links in the site header
       (2026-09-22, owner: "The chrome button bottom nav is no longer the
       direction we're going … remove those components to save space"). The
       walnut dock and its tab row are GONE, and so is everything before it —
       assert absent rather than hidden, because a hidden control still in the
       DOM is a second way to navigate waiting to be un-hidden. */
    const nav = page.locator('.adaptive-site-header .site-nav-links');
    await expect(nav).toBeVisible();
    for (const label of ['Listen', 'Map', 'Tickets', 'Me']) {
      await expect(nav.getByRole('link', { name: label, exact: true })).toBeVisible();
    }
    /* No transport over silence: the pill exists only with a track loaded. */
    await expect(page.getByRole('button', { name: 'Play the radio' })).toHaveCount(0);
    await expect(page.locator('.mmm-mini')).toHaveCount(0);

    for (const retired of [
      // The pre-console chrome.
      '.mmm-logo', '.mmm-nav-anchor', '.mmm-nav-scrim', '.mmm-ray-disc', '.mmm-player', '.mmm-nav-hint', '.mmm-console',
      // The console's own hardware, retired by the middle road. A knob or a
      // dial reappearing here is the whole decision quietly coming back.
      '.mmm-knob', '.mmm-hifi-dial', '.mmm-dial-station', '.mmm-stick', '.mmm-gate', '.mmm-dock-badge', '.mmm-dock-plate',
      // The middle road's own bar, and the public pages' bottom tab bar.
      '.mmm-dock', '.mmm-tabs', '.mmm-tab', '.site-tabbar',
    ]) {
      await expect(page.locator(retired), `${retired} is retired chrome`).toHaveCount(0);
    }
  });

  for (const width of [320, 393]) {
    test(`compact Radio and Charts filters stay actionable at ${width}×600`, async ({ page, context }) => {
      const listener = await applySessionCookie(context, `e2e-music-filters-${width}@ihype.test`, { profiles: [] });
      const seeded = await seedPlayableStation({ fanUserId: listener.user.id, key: `filters-${width}` });
      const textScale = width === 320 ? 1.4 : 1;
      // Exercise the actual persisted accessibility preference, not a CSS override.
      await context.addInitScript(scale => {
        localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: scale }));
      }, textScale);
      await page.setViewportSize({ width, height: 600 });
      const checkTarget = async (target: Locator) => {
        await expect(target).toBeVisible();
        await expect.poll(() => target.evaluate(element => Number.parseFloat(getComputedStyle(element).minHeight))).toBeGreaterThanOrEqual(48);
        const box = await target.boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width).toBeGreaterThanOrEqual(44);
        expect(box!.height).toBeGreaterThanOrEqual(44);
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      };

      await page.goto('/app/music/radio');
      await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe(String(textScale));
      await expect(page).toHaveURL(/\/app\/music\/radio$/);
      const radioFilters = page.locator('.mmm-frame:visible .mmm-mobile-radio-filters:visible');
      await expect(radioFilters).toHaveCount(1);
      const category = radioFilters.getByRole('combobox', { name: 'Station category' });
      await checkTarget(category);
      const categoryBox = (await category.boundingBox())!;
      expect(categoryBox.y).toBeGreaterThanOrEqual(0);
      expect(categoryBox.y + categoryBox.height).toBeLessThanOrEqual(601);
      await expect(category.locator('option')).toHaveText(['Genre', 'New', 'Local', 'From others', 'Your history']);
      await expect(category).toHaveValue('genre');
      await expect(page.locator('.mmm-desktop-radio-filters:visible')).toHaveCount(0);
      const stationsResponse = await page.request.get('/api/stations');
      expect(stationsResponse.ok()).toBe(true);
      const { stations } = await stationsResponse.json() as { stations: { title: string; kind: string; trackCount: number | null }[] };
      for (const [value, kind] of [['new', 'new'], ['local', 'local'], ['others', 'friends'], ['history', 'for_you'], ['genre', 'genre']]) {
        await category.selectOption(value);
        await expect(category).toHaveValue(value);
        const visibleStations = stations.filter(station => station.kind === kind && station.trackCount !== 0);
        await expect(page.locator('.mmm-station:visible .mmm-row-title')).toHaveText(visibleStations.map(station => station.title));
        for (const waiting of stations.filter(station => station.kind === kind && station.trackCount === 0)) {
          await expect(page.locator('.mmm-empty:visible, .mmm-me-note:visible').filter({ hasText: waiting.title })).toBeVisible();
        }
      }

      await page.goto('/app/music/charts');
      await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe(String(textScale));
      await expect(page).toHaveURL(/\/app\/music\/charts$/);
      const filters = page.locator('.mmm-frame:visible .mmm-mobile-chart-filters:visible');
      await expect(filters).toHaveCount(1);
      const summary = filters.locator('summary');
      await checkTarget(summary);
      const summaryBox = (await summary.boundingBox())!;
      expect(summaryBox.y).toBeGreaterThanOrEqual(0);
      expect(summaryBox.y + summaryBox.height).toBeLessThanOrEqual(601);
      await expect(summary).toContainText('Area · Local');
      await expect(page.locator('.mmm-desktop-chart-filters:visible')).toHaveCount(0);
      await summary.click();
      await expect(filters).toHaveAttribute('open', '');
      const dataset = filters.getByRole('combobox', { name: 'Chart type' });
      const scope = filters.getByRole('combobox', { name: 'Area scope' });
      await checkTarget(dataset);
      await checkTarget(scope);
      await expect(dataset.locator('option')).toHaveText(['Area', 'Genre', 'Friends']);
      await expect(scope.locator('option')).toHaveText(['Local', 'Regional', 'National', 'Global']);
      const scoped = page.waitForResponse(response => response.url().includes('/api/charts?dataset=area&scope=regional'));
      await scope.selectOption('regional');
      expect((await scoped).ok()).toBe(true);
      await expect(summary).toContainText('Area · Regional');
      const genres = page.waitForResponse(response => response.url().includes('/api/charts?dataset=genre&genre='));
      await dataset.selectOption('genre');
      expect((await genres).ok()).toBe(true);
      const genre = filters.getByRole('combobox', { name: 'Genre', exact: true });
      await expect(genre.locator('option').filter({ hasText: 'Dream-pop' })).toHaveCount(1);
      await checkTarget(genre);
      const chosen = page.waitForResponse(response => response.url().includes('/api/charts?dataset=genre&genre=Dream-pop'));
      await genre.selectOption('Dream-pop');
      expect((await chosen).ok()).toBe(true);
      await expect(summary).toContainText('Genre · Dream-pop');
      await expect(page.locator(`a[href="/app/artists/${seeded.artistSlug}"]:visible`).getByText(seeded.title, { exact: true })).toBeVisible();
      await genre.selectOption('');
      await expect(genre).toHaveValue('');
      await expect(page.locator('.mmm-empty:visible')).toHaveText('Pick a genre.');
      const friends = page.waitForResponse(response => response.url().includes('/api/charts?dataset=friends'));
      await dataset.selectOption('friends');
      expect((await friends).ok()).toBe(true);
      await expect(summary).toContainText('Friends');
      await expect(filters.getByRole('combobox', { name: 'Area scope' })).toHaveCount(0);
      await expect(genre).toHaveCount(0);
      await summary.focus();
      await expect(summary).toBeFocused();
      await summary.press('Enter');
      await expect(filters).not.toHaveAttribute('open', '');
      await checkTarget(summary);
      await expect(summary).toContainText('Friends');
      // At desktop width, the same state is selected in the existing chips.
      await page.setViewportSize({ width: 1024, height: 768 });
      await expect(filters).toHaveCount(0);
      const desktopFilters = page.locator('.mmm-frame:visible .mmm-desktop-chart-filters:visible');
      await expect(desktopFilters).toHaveCount(1);
      await expect(desktopFilters.getByRole('button', { name: 'Friends', exact: true })).toHaveAttribute('aria-pressed', 'true');
    });
  }

  // Rule 5: the module pane is the only scroll container; the document is locked.
  test('locks document scroll', async ({ page }) => {
    await page.goto('/app/music/radio');
    await expect(page.locator('html')).toHaveClass(/mmm-locked/);
    const overflow = await page.evaluate(() => getComputedStyle(document.documentElement).overflow);
    expect(overflow).toBe('hidden');
  });

  /* The navigation is one row at every width, nothing overflows, and every
     control clears the 44px floor MOBILE.md sets for desktop as well as phone.
     This used to assert that the two brass knobs matched at 74px, then that
     the dock's tab row held; the hardware and the bar are gone, the
     requirement underneath them is not — the chrome must not wrap, must not
     push the page sideways, and must not hand anyone a target too small to
     hit. `measure:chrome` measures all of it in more detail without a
     database; this is the same claim against the REAL app. */
  test('the header navigation is one row at every width, with no target under 44px', async ({ page }) => {
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/app/map');
      const nav = page.locator('.adaptive-site-header .site-nav-links');
      await expect(nav).toHaveCount(1);
      const box = await nav.evaluate((row) => {
        const controls = [...row.querySelectorAll('.site-nav-link')];
        const rects = controls.map((child) => child.getBoundingClientRect());
        return {
          /* Vertical OVERLAP, not distinct tops: the row centres items of
             different content heights, and counting distinct `top` values once
             reported two rows for a bar that had not wrapped at all. */
          overlapping: rects.every((rect) => rect.top < rects[0].bottom && rect.bottom > rects[0].top),
          count: controls.length,
          under44: rects.filter((rect) => rect.width < 44 || rect.height < 44).length,
          scrollWidth: document.documentElement.scrollWidth,
        };
      });
      expect(box.overlapping, `the navigation wrapped at ${width}px`).toBe(true);
      /* FOUR destinations and nothing else. It was five until the owner
         retired the cold-start radio key ("remove radio tab on bottom it's
         already under listen"), and this assertion survived that change while
         three siblings in this file were updated — so CI failed the app for
         obeying the instruction. `wiring-guards.test.ts` now reads this figure
         against MMM_NAV, which is why it is still a literal. */
      expect(box.count, `wrong number of controls at ${width}px`).toBe(4);
      expect(box.under44, `a control is under the 44px floor at ${width}px`).toBe(0);
      expect(box.scrollWidth, `page scrolls sideways at ${width}px`).toBeLessThanOrEqual(width);
    }
  });

  /* Every destination reaches its route and the header reports where you are.
     The knob version of this had to be tapped in a fixed cycle because a rotary
     switch only steps to its neighbour; a row of links goes anywhere from
     anywhere, which is the whole argument for it, so the test goes anywhere
     too. */
  test('every destination navigates, and exactly one is current', async ({ page }) => {
    await page.goto('/app/map');
    for (const [label, url] of [
      ['Tickets', /\/app\/tickets$/],
      ['Listen', /\/app\/music\/discover$/],
      ['Me', /\/app\/me$/],
      ['Map', /\/app\/map$/],
    ] as const) {
      await page.getByRole('link', { name: label, exact: true }).click();
      await expect(page).toHaveURL(url);
      /* One lit destination, always. Two is a routing bug and none means a
         member cannot tell where they are — and `moduleForPath` answering the
         wrong module for `/app/tickets` (it is tested before `/app/me` for
         exactly this reason) shows up here first. */
      const current = page.locator('.adaptive-site-header .site-nav-link[aria-current="page"]');
      await expect(current).toHaveCount(1);
      await expect(current).toHaveText(label);
      await expect(current).toHaveAttribute('data-on', 'true');
    }
  });

  /* §9: "All 5 MUSIC items are visible and reachable, no clipping." The
     MECHANISM has now changed four times — a level-2 arc, a pane tab strip, the
     dock's dial, and now a pane strip again (MIDDLE ROAD, 2026-09-04) — while
     the requirement has not, and the requirement is what is written here.

     The strip's answer to "no clipping" is not that all five fit: five sections
     at 13px do not fit 375px and are not allowed to shrink to make them. They
     SCROLL, so what is asserted is that each one can be reached and, once
     reached, is fully on screen and hit-testable at its own centre. A strip
     that hid a section silently is the failure the dial was right about, so
     that is the failure this test is shaped to catch. */
  test('all five MUSIC destinations remain reachable at 320px, with one visible closed control', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 320, height: 852 });
    await page.goto('/app/music/discover');
    const mobileHeader = page.locator('.adaptive-site-header.is-app');
    await expect(mobileHeader.getByRole('link', { name: 'Listen', exact: true })).toBeVisible();
    const headerBox = await mobileHeader.boundingBox();
    expect(headerBox!.height).toBe(48);
    for (const name of ['Listen', 'Map', 'Tickets', 'Me']) {
      const link = mobileHeader.getByRole('link', { name, exact: true });
      const box = await link.boundingBox();
      expect(box!.width).toBe(44);
      expect(box!.height).toBe(44);
      expect(await link.locator('svg').boundingBox()).toMatchObject({ width: 22, height: 22 });
    }
    const trigger = page.getByRole('button', { name: /Sections in MUSIC:/i });
    const strip = page.getByRole('tablist', { name: /Sections in MUSIC/i });
    await expect(trigger).toHaveText('Discover');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(strip).toHaveCount(0);

    for (const item of MMM_MUSIC_TABS) {
      await trigger.click();
      await expect(trigger).toHaveAttribute('aria-expanded', 'true');
      await expect(strip.getByRole('tab')).toHaveCount(MMM_MUSIC_TABS.length);
      if (item.id === 'discover') await testInfo.attach('music-selector-open-320', { body: await page.screenshot(), contentType: 'image/png' });
      const pill = strip.getByRole('tab', { name: item.label, exact: true });
      await pill.scrollIntoViewIfNeeded();
      const box = await pill.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(320);
      expect(await pill.evaluate(node => {
        const box = node.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return Boolean(hit && node.contains(hit));
      })).toBe(true);
      await pill.click();
      await expect(page).toHaveURL(new RegExp(`${item.href}$`));
      await expect(trigger).toHaveText(item.label);
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(strip).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
    const closed = await trigger.boundingBox();
    console.log('Compact music selector 320px:', JSON.stringify(closed));
    await testInfo.attach('music-selector-closed-320', { body: await page.screenshot(), contentType: 'image/png' });
    expect(closed!.height).toBeGreaterThanOrEqual(44);
    expect(closed!.width).toBeGreaterThanOrEqual(44);
  });

  /* Keyboard retains every route as a real link, while the closed mobile
     disclosure does not send focus into hidden navigation. */
  test('music disclosure is keyboard reachable at 393px with large text and reduced motion', async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/app/music/discover');
    const trigger = page.getByRole('button', { name: /Sections in MUSIC:/i });
    const strip = page.getByRole('tablist', { name: /Sections in MUSIC/i });
    await expect(trigger).toBeVisible();
    await page.evaluate(() => document.documentElement.classList.add('a11y-large-text'));
    await expect(page.locator('html')).toHaveClass(/a11y-large-text/);
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(strip.getByRole('tab', { name: 'Discover', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Tab');
    await expect(strip.getByRole('tab', { name: 'Discover', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(strip.getByRole('tab', { name: 'Radio', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/app\/music\/radio$/);
    await expect(trigger).toHaveText('Radio');
    await expect(trigger).toBeFocused();
    await expect(strip).toHaveCount(0);
    await page.keyboard.press('Space');
    await expect(strip.getByRole('tab', { name: 'Radio', exact: true })).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Escape');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toBeFocused();
    await expect(strip).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);

    // Map layers still have their own visible control; Tickets has no section row.
    await page.goto('/app/map');
    await expect(page.getByRole('button', { name: /Sections in MUSIC:/i })).toHaveCount(0);
    await expect(page.getByRole('tablist', { name: /Sections in MAP/i }).getByRole('tab')).toHaveCount(3);
    await page.goto('/app/tickets');
    await expect(page.getByRole('button', { name: /Sections in MUSIC:/i })).toHaveCount(0);
    await expect(page.locator('.mmm-pane .mmm-strip')).toHaveCount(0);
  });

  test('mobile web search uses one same-row icon and retains direct query/keyboard access', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 393, height: 600 });
    await page.goto('/app/music/discover');
    const section = page.getByRole('button', { name: /Sections in MUSIC: Discover/i });
    const search = page.getByRole('button', { name: 'Search artists, tracks, venues, events, cities and playlists' });
    const field = page.getByRole('searchbox', { name: 'Search artists, tracks, venues, events, cities and playlists' });
    await expect(search).toBeVisible();
    await expect(field).toHaveCount(0);
    const sectionBox = await section.boundingBox(), searchBox = await search.boundingBox();
    expect(searchBox!.width).toBe(44);
    expect(searchBox!.height).toBe(44);
    expect(Math.abs(sectionBox!.y - searchBox!.y)).toBeLessThan(2);
    await testInfo.attach('compact-listen-web-393x600', { body: await page.screenshot(), contentType: 'image/png' });
    await search.focus();
    await page.keyboard.press('Space');
    await expect(field).toBeFocused();
    await field.fill('Portland');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Clear search', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    const filter = page.getByRole('combobox', { name: 'Filter results' });
    await expect(filter).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(filter).toHaveValue('artists');
    await page.keyboard.press('Escape');
    await expect(search).toBeFocused();
    await expect(field).toHaveCount(0);
    await page.goto('/app/music/discover?focus=search&q=Portland');
    await expect(field).toHaveValue('Portland');
    await expect(field).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
  });

  /* The transport with nothing playing — the state a fresh session is actually
     in, and the reason this asserts what it does.

     There is NO chrome over silence (2026-09-22, owner: "Floating pill while
     playing … no chrome the rest of the time"): the now-playing pill exists
     only once a track is loaded, and nothing else in the shell carries a
     transport. */
  test('over silence the shell carries no transport at all', async ({ page }) => {
    await page.goto('/app/music/discover');
    await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);
    /* This test asserted the OPPOSITE until 2026-09-04 — that an idle bar
       carries a "Radio" key, because the console's rule was that the transport
       is universal and never inert. The owner retired that key ("remove radio
       tab on bottom it's already under listen"), and then the bar (2026-09-22),
       so silence is chrome-free and that is the correct state rather than a
       regression. What survives of the old rule is that there is never MORE
       than one transport. */
    await expect(page.getByRole('button', { name: 'Play the radio' })).toHaveCount(0);
    await expect(page.locator('.mmm-mini')).toHaveCount(0);
    await expect(page.locator('.mmm-key')).toHaveCount(0);
    /* `MmmFullPlayer` renders NOTHING without a track (its contract returns
       null) — ADHERENCE rule 15, never render a control guaranteed to fail —
       so nothing on the bar can conjure one over silence. */
    await expect(page.locator('.mmm-full')).toHaveCount(0);
  });

  /* The transport can START playback, not only pause what is already playing —
     and it can do it EVERYWHERE. Before MmmPlayIntent the dock passed
     `canTogglePlay={Boolean(currentTrack)}` straight through and a tap was a
     no-op when that was false, so on a freshly opened app the whole transport
     was inert and the only way in was a play button drawn inside a card.
     Reported as "media joystick not connected to player", then as needing
     "universal play ability". **The joystick is gone and this resolution order
     is not** — it is the thing most easily lost in a chrome rewrite, which is
     why the same surfaces are still checked as a set.

     Asserted on the bar's own state change: over silence there is no mini
     player (and, since row 341, no radio key either), and after the tap there
     is a mini player naming a real track. Nothing in the dock computes that — the mini player appears only
     once the audio element actually holds something.

     The surfaces are checked as a SET rather than one at a time, because the
     claim is about the transport being universal wherever a surface offers a
     play control. MAP and ME offer none over silence — the cold-start radio
     key left the bar with the MIDDLE ROAD (row 341) and that cost is recorded
     there — so they are asserted as silent; the music tabs each register
     something, and any of them leaving the transport dead is the bug. */
  /* A fan of its own, WARMED: `seedPlayableStation` hypes an artist with a
     released, playable track for this fan, so `for-you` — the first station
     `/api/stations` lists and therefore `defaultStationSlug()`'s pick — has
     something to start. The rest of this file signs in EMAIL, a COLD fan, and
     several tests read that coldness (empty plates, a cold Recommended tab);
     warming EMAIL would move them, so the listener is a separate account.

     Until 2026-09-14 these tests skipped instead: a fresh fan's `for_you` is
     `profileId in hypedProfileIds` over an empty list, the precondition below
     read false, and every surface skipped on every CI run since the tests were
     written — the harness could not see a skip (row 432), and this is the first
     thing it saw. DESIGN_SYNC row 434. */
  const LISTENER_EMAIL = 'e2e-mmm-listener@ihype.org';
  const warmListener = async (context: BrowserContext) => {
    const session = await applySessionCookie(context, LISTENER_EMAIL, { profiles: [] });
    return seedPlayableStation({ fanUserId: session.user.id });
  };
  type Warmed = Awaited<ReturnType<typeof warmListener>>;

  /* Since the MIDDLE ROAD (row 341) the bar carries no cold-start transport:
     a surface with nothing of its own to play offers NO play control until
     something is loaded from LISTEN. That is a recorded product cost, not a
     gap in the fixture, so MAP and ME are asserted as exactly that rather
     than skipped as "offers no play control for this account" — a skip there
     was the test declining to say what the surface does. */
  for (const surface of ['/app/map', '/app/me'] as const) {
    test(`${surface} offers no transport over silence, and no mini player`, async ({ page, context }) => {
      await warmListener(context);
      /* `page.request`, never the `request` fixture: that fixture is an ISOLATED
         APIRequestContext with no cookies, so the old precondition asked
         `/api/stations` as a stranger — whose `for-you` is empty by definition.
         That anonymous read was a second reason it was false on every run. */
      expect(await radioHasAudio(page.request), 'the fixture seeded a playable track into the default station').toBe(true);

      await page.setViewportSize({ width: 393, height: 852 });
      await page.goto(surface);
      await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);
      await expect(page.getByRole('button', { name: 'Play the radio' })).toHaveCount(0);
      await expect(page.locator('.mmm-mini')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^Play / })).toHaveCount(0);
    });
  }

  /* Each surface names its OWN play control, because they are not one
     control: the deck's key is labelled "Play the clip", a chart row and a
     recommended row "Play <title>…", the Playlists stations shelf
     "Play <station>", and on Radio the station ROW is the control — its name
     is the station's title and subtitle, with no "Play" in it. One regex over
     all five was the first draft, and it found no control on Radio while a
     member had one under their thumb. */
  const PLAY_CONTROLS: ReadonlyArray<{ surface: string; path: (warmed: Warmed) => string; control: (page: Page, warmed: Warmed) => Locator; completion: boolean }> = [
    /* `completion: false` on the deck ONLY, and it is a recorded harness limit,
       not a product one: every other surface hands `storageUrl` straight to
       <audio>, while the deck streams through `/api/media/<hexId>`, whose
       proxy fetches only from R2 or the configured `/cdn/` origin over https —
       so the fixture's loopback file answers 410 there and the clip never
       plays to its end. The deck's completion carries the same `mediaId` as
       the others (MmmMusic `playCard`, row 436) and the route test proves the
       write; what is unproven here is that ONE surface's tap reaches it. */
    { surface: '/app/music/discover', path: () => '/app/music/discover', control: (page) => page.getByRole('button', { name: 'Play the clip' }).first(), completion: false },
    { surface: '/app/music/radio', path: () => '/app/music/radio', control: (page) => page.locator('.mmm-station:not([disabled])').first(), completion: true },
    { surface: '/app/music/charts', path: () => '/app/music/charts', control: (page) => page.getByRole('button', { name: /^Play / }).first(), completion: true },
    /* By NAME, not `.first()`: the engine excludes every act the fan knows, so
       its rows are other artists — the fixture's neighbour among whatever else
       the database holds — and only the neighbour's audio is a file the
       harness serves, which the completion assertion below needs. */
    { surface: '/app/music/recommended', path: () => '/app/music/recommended', control: (page, w) => page.getByRole('button', { name: `Play ${w.neighbourTitle}` }).first(), completion: true },
    { surface: '/app/music/playlists', path: () => '/app/music/playlists', control: (page) => page.getByRole('button', { name: /^Play / }).first(), completion: true },
    /* The two panes that hand their subject to the dock through `MmmPlayHere`
       and, until row 435, offered no key of their own — a track's own page
       and a shared playlist. Their URLs carry the fixture's ids. */
    { surface: '/app/tracks/[hexId]', path: (w) => `/app/tracks/${w.trackHexId}`, control: (page) => page.getByRole('button', { name: /^Play / }).first(), completion: true },
    { surface: '/app/playlists/[id]', path: (w) => `/app/playlists/${w.playlistId}`, control: (page) => page.getByRole('button', { name: /^Play / }).first(), completion: true },
  ];

  for (const { surface, path, control, completion } of PLAY_CONTROLS) {
    test(`a surface's own play control loads the mini player on ${surface}`, async ({ page, context }) => {
      const warmed = await warmListener(context);
      /* Asked before the page loads, and cached across the file — see
         `radioHasAudio`. The fixture just made this true; a false here is a
         broken fixture or a broken station, and both are failures. Read with
         `page.request` (the page's own cookie jar), never the isolated
         `request` fixture — see the MAP/ME block above. */
      expect(await radioHasAudio(page.request), 'the fixture seeded a playable track into the default station').toBe(true);

      await page.setViewportSize({ width: 393, height: 852 });
      await page.goto(path(warmed));
      /* Count-settled, not just visibility: while the route streams there are
         briefly TWO frames — the live one and Next's staging copy — and a bare
         visibility check fails strict mode on the duplicate. Same class and
         same fix as the four ME-pane tests hardened on 2026-08-26. */
      await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);

      /* Nothing in the chrome carries a cold-start transport, so this is
         driven from the SURFACE's own play control, which is how a member
         starts audio now. What the test proves is the part worth keeping: once
         something is loaded the now-playing pill appears, it carries the
         transport, and there is never a second one. */
      await expect(page.getByRole('button', { name: 'Play the radio' })).toHaveCount(0);
      await expect(page.locator('.mmm-mini')).toHaveCount(0);

      /* The surface was seeded content, so a missing control is the surface
         failing to offer one — not a reason to skip. The first run of this
         test found exactly that on Recommended AND Charts (rows were links
         only; the transport they relied on left the bar with row 341), and on
         Discover found the deck's invisible Skip stamp sitting over the play
         key and taking the tap. All three are fixed; all three are what this
         test is for. */
      const play = control(page, warmed);
      await expect(play, `${surface} offers no play control for a fan whose default station has a track`).toBeVisible();
      /* Armed BEFORE the tap: the fixture's track is a one-second chime, so
         the completion can land before an afterwards-registered waiter. */
      const completionPost = completion
        ? page.waitForResponse(
            (response) => response.url().includes('/api/media-listens') && response.request().method() === 'POST',
            { timeout: 15_000 },
          )
        : null;
      await play.click();

      // The pill only exists once a track is loaded, so its arrival is the
      // proof the tap reached the media player rather than the surface.
      const pill = page.locator('.mmm-mini:visible');
      await expect(pill).toHaveCount(1);
      await expect(pill.locator('.mmm-key')).toHaveCount(3);
      // And still exactly one pill and no cold-start key. NOT "exactly one
      // Pause button on the page": the surface's own control legitimately
      // reads Pause too while its clip plays, and the fixture's chime is a
      // second long, so a page-wide count read 2 and then 0 within the same
      // wait — measured on the first run of this assertion.
      await expect(page.getByRole('button', { name: 'Play the radio' })).toHaveCount(0);

      /* And the play is HEARD by the product: when the chime ends the player
         posts the completion, and the route must record it. Until 2026-09-14
         the player posted the track's hexId and the route looked the row up by
         id, so every real completion answered 404 while the walk's items,
         which post the row id, passed — and the first run of THIS assertion
         found three more refusals in the same call (row 436): a relative
         `mediaUrl` was a 400, a playlist row was posted under its ITEM id, and
         a deck card carried no `mediaId` at all. The assertion is on the
         response, whatever was started, so a surface that plays something
         other than the fixture's own track is still measured. */
      if (completionPost) {
        const recorded = await completionPost;
        expect(recorded.status(), `the completion POST answered ${recorded.status()}: ${await recorded.text()}`).toBe(200);
        expect(await recorded.json()).toMatchObject({ recorded: true });
      }
      if (surface === '/app/music/radio') {
        const trigger = page.getByRole('button', { name: /Sections in MUSIC: Radio/i });
        await trigger.focus();
        await page.evaluate(() => window.addEventListener('keydown', event => { setTimeout(() => { document.documentElement.dataset.playerShortcutProbe = String(event.defaultPrevented); }, 0); }, { once: true }));
        await page.keyboard.press('Space');
        await expect(page.locator('html')).toHaveAttribute('data-player-shortcut-probe', 'false');
        await expect(page.getByRole('tablist', { name: /Sections in MUSIC/i })).toBeVisible();
        await expect(pill).toHaveCount(1);
        await expect(pill.locator('.mmm-key')).toHaveCount(3);
        await page.keyboard.press('Escape');
        await expect(trigger).toHaveAttribute('aria-expanded', 'false');
        await expect(pill).toHaveCount(1);
        // The global shortcut still handles Space away from interactive
        // controls. A real keyboard event is observed AFTER the global
        // listener, while the actual track remains loaded in the pill.
        await page.evaluate(() => {
          document.body.tabIndex = -1;
          document.body.focus();
          window.addEventListener('keydown', event => { setTimeout(() => { document.documentElement.dataset.playerShortcutProbe = String(event.defaultPrevented); }, 0); }, { once: true });
        });
        await page.keyboard.press('Space');
        await expect(page.locator('html')).toHaveAttribute('data-player-shortcut-probe', 'true');
        await expect(pill).toHaveCount(1);
      }
    });
  }

  test('swipe opens the player and preserves the loaded audio and queue across navigation', async ({ page, context }) => {
    const listener = await applySessionCookie(context, 'e2e-mmm-player-retention@ihype.org', { profiles: [] });
    const warmed = await seedPlayableStation({ fanUserId: listener.user.id, key: 'player-retention', includeNeighbour: true });
    await context.addInitScript((accountId) => {
      try {
        localStorage.setItem('ihype_cookie_consent', 'accepted');
        // Repeat the existing one-second chime to avoid racing its natural
        // end. The test never enables radio autoplay.
        localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
      } catch { /* storage may be unavailable */ }
    }, listener.user.id);
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto(`/app/playlists/${warmed.playlistId}`);
    await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);
    await page.getByRole('button', { name: `Play ${warmed.title}`, exact: true }).click();

    const pill = page.locator('.mmm-mini:visible');
    await expect(pill).toHaveCount(1);
    await expect(pill.locator('.mmm-mini-title')).toHaveText(warmed.title);
    const audio = page.locator('audio').first();
    await expect.poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused && (element as HTMLAudioElement).readyState >= 2)).toBe(true);
    // Mark the actual audio element: matching src alone cannot distinguish
    // a remount from uninterrupted ownership by the root media provider.
    await audio.evaluate((element) => { (element as HTMLAudioElement).dataset.retentionProbe = 'same-element'; });

    const open = pill.locator('.mmm-mini-open');
    const box = await open.boundingBox();
    expect(box).not.toBeNull();
    const x = Math.round(box!.x + box!.width / 2);
    const y = Math.round(box!.y + box!.height / 2);
    const cdp = await context.newCDPSession(page);
    try {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 70 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await cdp.detach(); }

    const full = page.locator('.mmm-full:visible');
    await expect(full).toHaveCount(1);
    await expect(full.getByRole('tab', { name: 'Cover' })).toHaveAttribute('aria-selected', 'true');
    await full.getByRole('tab', { name: /Up next/ }).click();
    await expect(full.getByRole('region', { name: 'Up next' }).getByText(warmed.neighbourTitle)).toBeVisible();
    await full.getByRole('tab', { name: 'Lyrics', exact: true }).click();
    await expect(full.getByText('Lyrics unavailable')).toBeVisible();
    await full.getByRole('button', { name: 'Shrink back to the mini player' }).click();

    // A Next Link, not page.goto: browsing the shell must leave the same
    // audio element alive, still playing the same track with its queue.
    await page.locator('.adaptive-site-header .site-nav-links').getByRole('link', { name: 'Me', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/app/me(?:[?/#]|$)'));
    await expect(pill.locator('.mmm-mini-title')).toHaveText(warmed.title);
    await expect(audio).toHaveAttribute('data-retention-probe', 'same-element');
    await expect.poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused && (element as HTMLAudioElement).readyState >= 2)).toBe(true);
    await open.click();
    await full.getByRole('tab', { name: /Up next/ }).click();
    await expect(full.getByRole('region', { name: 'Up next' }).getByText(warmed.neighbourTitle)).toBeVisible();
    // Selecting a distinct queue entry backed by the same checked-in
    // chime URL must reset playback, without remounting or replaying old time.
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect.poll(() => audio.evaluate(el => {
        const a = el as HTMLAudioElement;
        return !a.paused && a.currentTime > .2 && a.currentTime < a.duration - .15;
      })).toBe(true);
      await full.getByRole('button', { name: 'Pause', exact: true }).click();
      if (await audio.evaluate(el => (el as HTMLAudioElement).currentTime) > .1) break;
      await full.getByRole('button', { name: 'Play', exact: true }).click();
    }
    await expect.poll(() => audio.evaluate(el => (el as HTMLAudioElement).paused && (el as HTMLAudioElement).currentTime > .1)).toBe(true);
    await audio.evaluate(el => {
      el.addEventListener('seeking', () => {
        (el as HTMLAudioElement).dataset.transitionSeek = String((el as HTMLAudioElement).currentTime);
      }, { once: true });
    });
    await full.getByRole('region', { name: 'Up next' }).getByRole('button', { name: new RegExp(warmed.neighbourTitle) }).click();
    await expect.poll(async () => Number(await audio.getAttribute('data-transition-seek') ?? 'NaN')).toBeLessThan(.1);
    await expect(full.locator('.mmm-full-title')).toHaveText(warmed.neighbourTitle);
    await expect(full.getByRole('region', { name: 'Up next' }).getByText('Queue is empty.')).toBeVisible();
    await expect(audio).toHaveAttribute('data-retention-probe', 'same-element');
  });

  test('music queue resumes paused for its own account and never follows another account', async ({ page, context }) => {
    const stamp = Date.now();
    const email = `e2e-player-resume-${stamp}@ihype.test`;
    const listener = await applySessionCookie(context, email);
    const warmed = await seedPlayableStation({ fanUserId: listener.user.id, key: `resume-${stamp}`, includeNeighbour: true });
    await context.addInitScript((id) => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      const key = `ihype-global-media-player:${id}`;
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
    }, listener.user.id);
    await page.setViewportSize({ width: 320, height: 600 });
    await page.goto(`/app/playlists/${warmed.playlistId}`);
    await page.getByRole('button', { name: `Play ${warmed.title}`, exact: true }).click();
    const audio = page.locator('audio').first();
    const pill = page.locator('.mmm-mini:visible');
    await expect.poll(() => audio.evaluate(a => !(a as HTMLAudioElement).paused)).toBe(true);
    await expect.poll(() => page.evaluate(id => JSON.parse(localStorage.getItem(`ihype-global-media-player:${id}`) ?? '{}').queue?.length, listener.user.id)).toBe(2);
    await page.reload();
    await expect(pill.locator('.mmm-mini-title')).toHaveText(warmed.title);
    await expect.poll(() => audio.evaluate(a => (a as HTMLAudioElement).paused)).toBe(true);
    await pill.locator('.mmm-mini-open').click();
    await page.locator('.mmm-full:visible').getByRole('tab', { name: /Up next/ }).click();
    await expect(page.getByRole('region', { name: 'Up next' }).getByText(warmed.neighbourTitle)).toBeVisible();
    await page.locator('.mmm-full:visible').getByRole('button', { name: 'Shrink back to the mini player' }).click();
    await pill.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => audio.evaluate(a => !(a as HTMLAudioElement).paused)).toBe(true);
    // The synthetic cookie replacement is out-of-band, not the app's hard
    // sign-out. NextAuth refreshes only a visible document. Establish the real
    // new authenticated identity before judging the account boundary, without
    // navigating or mocking session/UI state. No old player may survive it.
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible');
    await page.evaluate(() => { document.documentElement.dataset.queueSessionProbe = 'same-document'; });
    const other = await applySessionCookie(context, `e2e-player-other-${stamp}@ihype.test`);
    const sessionRefresh = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/session' && response.request().method() === 'GET', { timeout: 5000 });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    const confirmedSession = await sessionRefresh;
    expect(confirmedSession.ok()).toBe(true);
    expect((await confirmedSession.json()).user.id).toBe(other.user.id);
    await expect(page.locator('html')).toHaveAttribute('data-queue-session-probe', 'same-document');
    await expect(pill).toHaveCount(0);
    await expect.poll(() => audio.evaluate(a => (a as HTMLAudioElement).paused)).toBe(true);
    await applySessionCookie(context, email);
    await page.goto('/app/me');
    await expect(pill.locator('.mmm-mini-title')).toHaveText(warmed.title);
    await expect.poll(() => audio.evaluate(a => (a as HTMLAudioElement).paused)).toBe(true);
  });

  test('a late first-run guide waits for the immersive player and restores its opener after dismissal', async ({ page, context }) => {
    const listener = await applySessionCookie(context, `e2e-guide-player-${Date.now()}@ihype.org`);
    const warmed = await seedPlayableStation({ fanUserId: listener.user.id, key: 'guide-player' });
    await context.addInitScript((accountId) => {
      Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
    }, listener.user.id);
    // Hold the real, authenticated guide response, not a fabricated payload.
    let release = () => {};
    const hold = new Promise<void>(resolve => { release = resolve; });
    let fetched = (_status: number) => {};
    const ready = new Promise<number>(resolve => { fetched = resolve; });
    await page.route('**/api/me/getting-started', async route => {
      try {
        const response = await route.fetch();
        fetched(response.status());
        await hold;
        await route.fulfill({ response });
      } catch {
        fetched(0);
        await route.abort().catch(() => {});
      }
    });
    try {
      await page.setViewportSize({ width: 393, height: 600 });
      await page.goto(`/app/playlists/${warmed.playlistId}`);
      expect(await ready).toBe(200);
      await page.getByRole('button', { name: `Play ${warmed.title}`, exact: true }).click();
      const pill = page.locator('.mmm-mini:visible');
      const opener = pill.locator('.mmm-mini-open');
      await expect(pill).toHaveCount(1);
      const audio = page.locator('audio').first();
      await audio.evaluate(el => { (el as HTMLAudioElement).dataset.guidePlayerProbe = 'same-audio'; });
      await opener.click();
      const player = page.getByRole('dialog', { name: 'Now playing' });
      const closePlayer = player.getByRole('button', { name: 'Shrink back to the mini player' });
      await expect(closePlayer).toBeFocused();

      const received = page.waitForResponse(r => new URL(r.url()).pathname === '/api/me/getting-started');
      release();
      const delivered = await received;
      expect(delivered.ok()).toBe(true);
      await delivered.finished();
      // Wait for the browser to paint the post-fetch React state, not for a
      // guessed timeout. A wrongly opened guide can then steal focus.
      await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      // Exercise the actual player focus trap after the guide response.
      await page.keyboard.press('Tab');
      await expect.poll(() => player.evaluate(el => el.contains(document.activeElement))).toBe(true);
      const guide = page.getByRole('dialog', { name: 'How iHYPE works' });
      await expect(guide).toHaveCount(0);
      expect(await page.evaluate(id => sessionStorage.getItem(`ihype:getting-started:seen:${id}`), listener.user.id)).toBeNull();

      await closePlayer.click();
      await expect(player).toHaveCount(0);
      await expect(guide).toBeVisible();
      await expect.poll(() => guide.evaluate(el => el.contains(document.activeElement))).toBe(true);
      expect(await page.evaluate(id => sessionStorage.getItem(`ihype:getting-started:seen:${id}`), listener.user.id)).toBe('1');
      await guide.getByRole('button', { name: 'Got it' }).click();
      await expect(guide).toHaveCount(0);
      await expect(opener).toBeFocused();
      await expect(audio).toHaveAttribute('data-guide-player-probe', 'same-audio');

      // Manual reopening still follows the real compact ME section control
      // and settings link; Escape dismisses it without losing the seen marker.
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Me', exact: true }).click();
      await expect(page).toHaveURL(/\/app\/me(?:[?/#]|$)/);
      await chooseMeSection(page, 'Info');
      await page.getByRole('link', { name: 'How to use iHYPE' }).click();
      await expect(guide).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(guide).toHaveCount(0);
      await expect(page).not.toHaveURL(/guide=1/);
      expect(await page.evaluate(id => sessionStorage.getItem(`ihype:getting-started:seen:${id}`), listener.user.id)).toBe('1');
    } finally { release(); }
  });

  test('immersive player fits mobile web, reveals real lyrics and authorized artist-video choices explicitly', async ({ page, context, request }) => {
    const listener = await applySessionCookie(context, 'e2e-mmm-immersive@ihype.org', { profiles: [] });
    const warmed = await seedPlayableStation({ fanUserId: listener.user.id, key: 'immersive-player', includeNeighbour: true });
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    const profile = await prisma.profile.findUniqueOrThrow({ where: { slug: warmed.artistSlug } });
    const track = await prisma.artistMediaAsset.findUniqueOrThrow({ where: { hexId: warmed.trackHexId } });
    const playlist = await prisma.fanPlaylistItem.findFirstOrThrow({ where: { playlistId: warmed.playlistId, mediaId: warmed.trackHexId } });
    const site = newProfileSite('ARTIST');
    const clipIds: string[] = [];
    const videoRequests: string[] = [];
    try {
      // Reuse the exact existing track-lyrics unit-test string, not a song
      // transcription or generated music. The app icon is fixture artwork.
      await prisma.artistMediaAsset.update({ where: { id: track.id }, data: { lyrics: 'First verse\n\nSecond verse', artworkUrl: '/icons/icon-512.png' } });
      await prisma.fanPlaylistItem.update({ where: { id: playlist.id }, data: { artworkUrl: '/icons/icon-512.png' } });
      await prisma.profile.update({ where: { id: profile.id }, data: {
        verificationStatus: 'VERIFIED', discoverable: true,
        siteConfig: JSON.parse(JSON.stringify({ ...site, published: true, sections: { ...site.sections, videos: true } })),
      } });
      for (const [title, status, isPublished, playbackId] of [
        ['Synthetic public artist video', 'READY', true, 'qa-player-hosted-video'],
        ['Synthetic hidden video', 'READY', false, 'qa-player-hidden-video'],
        ['Synthetic pending video', 'WAITING', true, 'qa-player-pending-video'],
        ['Synthetic malformed video', 'READY', true, 'qa/player-invalid'],
      ] as const) {
        const clip = await prisma.profileVideo.create({ data: { profileId: profile.id, title, status, isPublished, muxPlaybackId: playbackId, muxUploadId: `qa-immersive-${playbackId}-${Date.now()}` } });
        clipIds.push(clip.id);
      }
      // Anonymous and unpublished-site reads must not expose even playback
      // identifiers. The actual video host is never contacted in this test.
      const endpoint = `/api/media/${warmed.trackHexId}/player-videos`;
      expect((await request.get(endpoint)).status()).toBe(401);
      const published = await page.request.get(endpoint);
      expect(published.status()).toBe(200);
      expect(published.headers()['cache-control']).toContain('no-store');
      const publishedClips = (await published.json()).videos;
      expect(publishedClips.map((v: { title: string }) => v.title)).toEqual(['Synthetic public artist video']);
      expect(Object.keys(publishedClips[0]).sort()).toEqual(['id', 'muxPlaybackId', 'title']);
      expect((await (await page.request.get(`/api/media/0x${'f'.repeat(65)}/player-videos`)).json()).videos).toEqual([]);
      await prisma.profile.update({ where: { id: profile.id }, data: { siteConfig: JSON.parse(JSON.stringify({ ...site, published: false })) } });
      expect((await (await page.request.get(endpoint)).json()).videos).toEqual([]);
      await prisma.profile.update({ where: { id: profile.id }, data: { siteConfig: JSON.parse(JSON.stringify({ ...site, published: true, sections: { ...site.sections, videos: false } })) } });
      expect((await (await page.request.get(endpoint)).json()).videos).toEqual([]);
      await prisma.profile.update({ where: { id: profile.id }, data: { verificationStatus: 'PENDING', siteConfig: JSON.parse(JSON.stringify({ ...site, published: true, sections: { ...site.sections, videos: true } })) } });
      expect((await (await page.request.get(endpoint)).json()).videos).toEqual([]);
      await prisma.profile.update({ where: { id: profile.id }, data: { verificationStatus: 'VERIFIED' } });

      const frameSources = (policy: string | undefined) => policy?.split(';').find(d => d.trim().startsWith('frame-src')) ?? '';
      // The same approved Mux origin remains available on published sites;
      // public/root documents remain strict, shell gets no external embeds.
      const publicSite = await request.get(`/site/${warmed.artistSlug}`);
      expect(frameSources(publicSite.headers()['content-security-policy'])).toContain('https://player.mux.com');
      const publicHome = await request.get('/');
      expect(frameSources(publicHome.headers()['content-security-policy'])).not.toContain('https://player.mux.com');

      await page.route('https://player.mux.com/**', async route => {
        videoRequests.push(route.request().url());
        await route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>QA fixture only</body></html>' });
      });
      await context.addInitScript((accountId) => {
        try {
          localStorage.setItem('ihype_cookie_consent', 'accepted');
          localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
        } catch { /* storage unavailable */ }
      }, listener.user.id);
      await page.setViewportSize({ width: 393, height: 852 });
      const shellDocument = await page.goto(`/app/playlists/${warmed.playlistId}`);
      const policy = shellDocument?.headers()['content-security-policy'];
      expect(frameSources(policy)).toContain('https://player.mux.com');
      expect(frameSources(policy)).not.toContain('youtube');
      expect(frameSources(policy)).not.toContain('vimeo');
      expect(policy?.split(';').find(d => d.trim().startsWith('connect-src'))).not.toContain('mux.com');

      await expect(page.locator('.mmm-mini')).toHaveCount(0);
      await page.getByRole('button', { name: `Play ${warmed.title}`, exact: true }).click();
      const pill = page.locator('.mmm-mini:visible');
      await expect(pill).toHaveCount(1);
      const audio = page.locator('audio').first();
      await expect.poll(() => audio.evaluate(element => !(element as HTMLAudioElement).paused)).toBe(true);
      await audio.evaluate(element => { (element as HTMLAudioElement).dataset.immersiveProbe = 'same-audio'; });
      await pill.locator('.mmm-mini-open').click();
      const full = page.getByRole('dialog', { name: 'Now playing' });
      await expect(full).toBeVisible();
      const collapseButton = full.getByRole('button', { name: 'Shrink back to the mini player' });
      await expect(collapseButton).toBeFocused();
      await expect.poll(() => pill.locator('.mmm-mini-open').evaluate(el => Boolean(el.closest('[inert]')))).toBe(true);
      await pill.locator('.mmm-mini-open').evaluate(el => (el as HTMLElement).focus());
      await expect(collapseButton).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect.poll(() => full.evaluate(el => el.contains(document.activeElement))).toBe(true);
      await expect(collapseButton).not.toBeFocused();
      await page.keyboard.press('Tab');
      await expect(collapseButton).toBeFocused();
      await expect(full.locator('.mmm-full-art img')).toBeVisible();
      await expect(full.getByRole('tab', { name: 'Cover' })).toHaveAttribute('aria-selected', 'true');
      await expect(full.getByRole('tab', { name: 'Artist videos' })).toBeVisible();
      expect(videoRequests).toEqual([]);
      await expect(full.locator('iframe')).toHaveCount(0);

      for (const viewport of [{ width: 320, height: 600 }, { width: 393, height: 600 }, { width: 393, height: 852 }]) {
        await page.setViewportSize(viewport);
        const geometry = await full.evaluate(el => {
          const rect = el.getBoundingClientRect();
          const body = el.querySelector('.mmm-full-scroll')!;
          return { top: rect.top, left: rect.left, width: rect.width, height: rect.height, scroll: el.scrollWidth - el.clientWidth, bodyScroll: body.scrollWidth - body.clientWidth };
        });
        expect(Math.abs(geometry.top)).toBeLessThanOrEqual(2);
        expect(Math.abs(geometry.left)).toBeLessThanOrEqual(2);
        expect(Math.abs(geometry.width - viewport.width)).toBeLessThanOrEqual(2);
        expect(Math.abs(geometry.height - viewport.height)).toBeLessThanOrEqual(2);
        expect(geometry.scroll).toBeLessThanOrEqual(1);
        expect(geometry.bodyScroll, `player content overflows at ${viewport.width}×${viewport.height}`).toBeLessThanOrEqual(1);
        expect((await full.getByRole('button', { name: 'Shrink back to the mini player' }).boundingBox())?.height).toBeGreaterThanOrEqual(44);
      }
      await page.setViewportSize({ width: 320, height: 600 });
      const backgroundPane = page.locator('.mmm-pane');
      const previousBackgroundScroll = await backgroundPane.evaluate(el => el.scrollTop);
      const scrollingBody = full.locator('.mmm-full-scroll');
      await scrollingBody.evaluate(el => { el.scrollTop = 0; });
      await scrollingBody.hover();
      await page.mouse.wheel(0, 250);
      await expect.poll(() => scrollingBody.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
      expect(await backgroundPane.evaluate(el => el.scrollTop)).toBe(previousBackgroundScroll);
      await scrollingBody.evaluate(el => { el.scrollTop = 0; });
      await full.evaluate(el => {
        (el as HTMLElement).style.setProperty('--mmm-safe-top', '36px');
        (el as HTMLElement).style.setProperty('--mmm-safe-bottom', '28px');
      });
      const safeGeometry = await full.evaluate(el => ({
        closeTop: el.querySelector('.mmm-full-back')!.getBoundingClientRect().top,
        bodyBottom: el.querySelector('.mmm-full-scroll')!.getBoundingClientRect().bottom,
      }));
      expect(safeGeometry.closeTop).toBeGreaterThanOrEqual(36);
      expect(safeGeometry.bodyBottom).toBeLessThanOrEqual(573);
      await full.evaluate(el => {
        (el as HTMLElement).style.removeProperty('--mmm-safe-top');
        (el as HTMLElement).style.removeProperty('--mmm-safe-bottom');
      });
      await page.evaluate(() => { document.documentElement.style.fontSize = '150%'; });
      await expect.poll(async () => full.evaluate(el => {
        const body = el.querySelector('.mmm-full-scroll')!;
        return Math.max(el.scrollWidth - el.clientWidth, body.scrollWidth - body.clientWidth);
      })).toBeLessThanOrEqual(1);
      const transport = full.locator('.mmm-full-play');
      await transport.scrollIntoViewIfNeeded();
      await expect(transport).toBeInViewport();
      expect((await transport.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      const cover = full.getByRole('tab', { name: 'Cover' });
      await cover.focus();
      await page.keyboard.press('ArrowRight');
      await expect(full.getByRole('tab', { name: 'Lyrics', exact: true })).toBeFocused();
      await expect(full.getByRole('tab', { name: 'Lyrics', exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(full.getByText('First verse', { exact: false })).toBeVisible();
      await expect(full.getByText('Second verse', { exact: false })).toBeVisible();
      await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
      await page.setViewportSize({ width: 393, height: 852 });

      await full.getByRole('tab', { name: 'Artist videos' }).click();
      await expect(full.getByRole('button', { name: 'Synthetic public artist video' })).toBeVisible();
      await expect(full.getByText('Synthetic hidden video')).toHaveCount(0);
      expect(videoRequests).toEqual([]);
      await full.getByRole('button', { name: 'Synthetic public artist video' }).click();
      const frame = full.locator('iframe');
      await expect(frame).toHaveAttribute('src', /qa-player-hosted-video[?]autoplay=false$/);
      await expect.poll(() => videoRequests.length).toBeGreaterThan(0);
      await expect.poll(() => audio.evaluate(element => (element as HTMLAudioElement).paused)).toBe(true);
      await full.getByRole('tab', { name: /Up next/ }).click();
      await expect(frame).toHaveCount(0);
      await expect(full.getByRole('region', { name: 'Up next' }).getByText(warmed.neighbourTitle)).toBeVisible();
      await expect(audio).toHaveAttribute('data-immersive-probe', 'same-audio');
      await expect.poll(() => audio.evaluate(element => (element as HTMLAudioElement).paused)).toBe(true);
      // Playback resumes only when the member chooses Play.
      await full.getByRole('button', { name: 'Play', exact: true }).click();
      await expect.poll(() => audio.evaluate(element => !(element as HTMLAudioElement).paused)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(full).toHaveCount(0);
      await expect(pill.locator('.mmm-mini-open')).toBeFocused();
      expect(await pill.locator('.mmm-mini-open').evaluate(el => Boolean(el.closest('[inert]')))).toBe(false);
      await expect(audio).toHaveAttribute('data-immersive-probe', 'same-audio');
    } finally {
      await prisma.profileVideo.deleteMany({ where: { id: { in: clipIds } } });
      await prisma.profile.update({ where: { id: profile.id }, data: { verificationStatus: profile.verificationStatus, siteConfig: profile.siteConfig === null ? Prisma.DbNull : JSON.parse(JSON.stringify(profile.siteConfig)), discoverable: profile.discoverable } });
      await prisma.artistMediaAsset.update({ where: { id: track.id }, data: { lyrics: track.lyrics, artworkUrl: track.artworkUrl } });
      await prisma.fanPlaylistItem.update({ where: { id: playlist.id }, data: { artworkUrl: playlist.artworkUrl } });
      await prisma.$disconnect();
    }
  });

  test('document navigation rescue restores the same seek position paused, never autoplaying', async ({ page, context }) => {
    const listener = await applySessionCookie(context, 'e2e-mmm-player-rescue@ihype.org', { profiles: [] });
    const warmed = await seedPlayableStation({ fanUserId: listener.user.id, key: 'player-rescue' });
    await context.addInitScript((accountId) => {
      try {
        localStorage.setItem('ihype_cookie_consent', 'accepted');
        if (!localStorage.getItem(`ihype-global-media-player:${accountId}`)) {
          localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
        }
      } catch { /* storage may be unavailable */ }
    }, listener.user.id);

    // The checked-in chime is the existing fixture, not a new generated
    // recording. Supply standards-correct byte ranges explicitly because the
    // dev static asset path is not the production media range endpoint.
    const chime = readFileSync('public/audio/samples/signal-chime.wav');
    await page.route('**/audio/samples/signal-chime.wav', async (route) => {
      const requested = /^bytes=([0-9]+)-([0-9]*)$/.exec(route.request().headers().range ?? '');
      const headers = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
      if (!requested) {
        await route.fulfill({ status: 200, headers: { ...headers, 'content-length': String(chime.length) }, body: chime });
        return;
      }
      const first = Number(requested[1]);
      const last = requested[2] ? Math.min(Number(requested[2]), chime.length - 1) : chime.length - 1;
      if (first >= chime.length || first > last) {
        await route.fulfill({ status: 416, headers: { ...headers, 'content-range': `bytes */${chime.length}` } });
        return;
      }
      await route.fulfill({
        status: 206,
        headers: { ...headers, 'content-range': `bytes ${first}-${last}/${chime.length}`, 'content-length': String(last - first + 1) },
        body: chime.subarray(first, last + 1),
      });
    });
    // Observation only: forward every write to the native media setter.
    // This makes a real failed seek distinguishable from never attempting it.
    await context.addInitScript(() => {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      const nativeSet = descriptor?.set;
      if (!descriptor?.configurable || !nativeSet) return;
      Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', {
        ...descriptor,
        set(value: number) {
          (this as HTMLMediaElement).dataset.lastNativeSeek = String(value);
          nativeSet.call(this, value);
        },
      });
    });

    // Stall only a client RSC fetch; the real document navigation remains
    // available so the header's 1.2s recovery is driven exactly as shipped.
    let stalled = false;
    await page.route((url) => url.pathname === '/app/me', async (route) => {
      if (route.request().isNavigationRequest()) { await route.continue(); return; }
      stalled = true;
      await new Promise((resolve) => setTimeout(resolve, 3500));
      await route.abort().catch(() => {});
    });
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto(`/app/playlists/${warmed.playlistId}`);
    await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);
    await page.getByRole('button', { name: `Play ${warmed.title}`, exact: true }).click();
    const audio = page.locator('audio').first();
    await expect.poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused && (element as HTMLAudioElement).readyState >= 2)).toBe(true);
    const pill = page.locator('.mmm-mini:visible');
    await pill.locator('.mmm-mini-open').click();
    const full = page.locator('.mmm-full:visible');
    // Use real decoded playback to establish a nonzero seek position. A
    // one-second looping fixture can hit the loop boundary during a click;
    // wait for the middle of the actual audio and repeat only if that race
    // happened. We do not write currentTime or stub the media clock.
    let seconds = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect.poll(() => audio.evaluate((element) => {
        const a = element as HTMLAudioElement;
        return !a.paused && a.currentTime > 0.2 && a.currentTime < a.duration - 0.15;
      })).toBe(true);
      await full.getByRole('button', { name: 'Pause', exact: true }).click();
      await expect.poll(() => audio.evaluate((element) => (element as HTMLAudioElement).paused)).toBe(true);
      seconds = await audio.evaluate((element) => (element as HTMLAudioElement).currentTime);
      if (seconds > 0.1) break;
      if (attempt < 2) await full.getByRole('button', { name: 'Play', exact: true }).click();
    }
    expect(seconds, 'actual paused playback offset before the rescue').toBeGreaterThan(0.1);
    await audio.evaluate((element) => { (element as HTMLAudioElement).dataset.retentionProbe = 'old-document'; });
    await full.getByRole('button', { name: 'Shrink back to the mini player' }).click();
    await page.evaluate(() => {
      // Registered after the provider's listener; capture only whether its
      // marker was actually written and the measured seek range, not IDs.
      window.addEventListener('ihype-player-navigation-rescue', () => {
        const raw = sessionStorage.getItem('ihype-player-navigation-rescue');
        const audio = document.querySelector('audio');
        sessionStorage.setItem('e2e-player-rescue-capture', JSON.stringify({
          markerWritten: Boolean(raw),
          seconds: raw ? JSON.parse(raw).seconds : null,
          seekable: audio ? Array.from({ length: audio.seekable.length }, (_, j) => [audio.seekable.start(j), audio.seekable.end(j)]) : [],
        }));
      }, { once: true });
    });
    await page.locator('.adaptive-site-header .site-nav-links').getByRole('link', { name: 'Me', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/app/me(?:[?/#]|$)'));
    expect(stalled).toBe(true);
    await expect(pill.locator('.mmm-mini-title')).toHaveText(warmed.title);
    await expect(audio).not.toHaveAttribute('data-retention-probe', 'old-document');
    const capture = await page.evaluate(() => {
      const raw = sessionStorage.getItem('e2e-player-rescue-capture');
      sessionStorage.removeItem('e2e-player-rescue-capture');
      return raw ? JSON.parse(raw) : null;
    });
    expect(capture, 'the explicit header rescue reached the live provider').toMatchObject({ markerWritten: true });
    expect(Math.abs(capture.seconds - seconds)).toBeLessThan(0.1);
    try {
      await expect.poll(async () => Math.abs(await audio.evaluate((element) => (element as HTMLAudioElement).currentTime) - seconds)).toBeLessThan(0.1);
    } catch (error) {
      console.error('Rescue seek diagnostics', JSON.stringify({ capture, media: await audio.evaluate((element) => {
        const a = element as HTMLAudioElement;
        return { currentTime: a.currentTime, duration: a.duration, readyState: a.readyState, seeking: a.seeking, lastNativeSeek: a.dataset.lastNativeSeek ?? null,
          seekable: Array.from({ length: a.seekable.length }, (_, j) => [a.seekable.start(j), a.seekable.end(j)]) };
      }) }));
      throw error;
    }
    await expect.poll(() => audio.evaluate((element) => (element as HTMLAudioElement).paused)).toBe(true);
    // The mini indicator follows the actual restored paused position, not an
    // independent timer, and is decorative rather than a second seek control.
    const miniProgress = pill.locator('.mmm-mini-progress');
    await expect(miniProgress).toHaveAttribute('aria-hidden', 'true');
    await expect.poll(async () => {
      const fraction = await miniProgress.locator('span').evaluate(el => Number((el as HTMLElement).style.transform.match(/scaleX\(([^)]+)\)/)?.[1]));
      const expected = await audio.evaluate(el => (el as HTMLAudioElement).currentTime / (el as HTMLAudioElement).duration);
      return Math.abs(fraction - expected);
    }).toBeLessThan(0.05);
    expect(await page.evaluate(() => sessionStorage.getItem('ihype-player-navigation-rescue'))).toBeNull();
    await pill.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => audio.evaluate((element) => !(element as HTMLAudioElement).paused)).toBe(true);
  });

  /* The full player's HYPE, for the artist of the track that is PLAYING.
     Until 2026-09-22 the shell gated that control on NO track being loaded —
     `canHype = !currentTrack && …` — while the player can only be opened from
     the pill, which exists only WITH a track loaded. Nothing measured the
     player's controls, so the button was dead for the life of the middle road
     and the owner found it ("I don't see hype button"; DESIGN_SYNC row 503).
     The member here is NOT the shared listener: the fixture leaves a hype on
     the station artist for the fan it warms, and this test needs a window
     that is open, so it warms the station for one member and presses as
     another, with `openHypeWindow` making the second run the same as the
     first. `hypeBalance` is stated, because a fresh member has 0 and the
     ledger refuses the spend — a real state, and not the one under test.
     Played from the TRACK PAGE with autoplay off, not from Radio: the
     fixture's chime is one second long, and on a station queue its end
     advances to the neighbour — a different artist, whose state the player
     then re-reads — while a one-track queue with autoplay off just stops on
     the artist under test. The first drive of this on the built worker read
     the control mid-swap and found nothing; that was the harness's race,
     and the pill-then-player path is the same on both surfaces. */
  test('the full player offers HYPE for the playing artist, and a press spends it', async ({ page, context }) => {
    const warmed = await warmListener(context);
    const presser = await applySessionCookie(context, 'e2e-mmm-hype-listener@ihype.org', { profiles: [], hypeBalance: 5 });
    await openHypeWindow({ fanUserId: presser.user.id, profileSlug: warmed.artistSlug });
    await context.addInitScript((accountId) => {
      try { window.localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ isAutoplay: false })); } catch { /* storage may be unavailable */ }
    }, presser.user.id);

    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto(`/app/tracks/${warmed.trackHexId}`);
    await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);
    await page.getByRole('button', { name: /^Play / }).first().click();
    const pill = page.locator('.mmm-mini:visible');
    await expect(pill).toHaveCount(1);
    /* Armed before the pill opens: the player reads the hype state from
       `GET /api/hype` as the track loads, and the control is drawn only once
       that answer names a hypeable profile — an absent answer draws nothing,
       which is what the old gate did for a different reason. */
    const status = page.waitForResponse((r) => r.url().includes('/api/hype?') && r.request().method() === 'GET', { timeout: 15_000 });
    await pill.locator('.mmm-mini-open').click();
    await expect(page.locator('.mmm-full')).toBeVisible();
    expect((await status).status(), 'the hype status read failed').toBe(200);

    const hype = page.locator('.mmm-full-hype');
    await expect(hype, 'the full player draws no HYPE control over a playing track').toBeVisible();
    await expect(hype).toHaveAttribute('aria-pressed', 'false');
    await expect(hype).toBeEnabled();

    const spend = page.waitForResponse((r) => r.url().endsWith('/api/hype') && r.request().method() === 'POST', { timeout: 15_000 });
    await hype.click();
    const spent = await spend;
    expect(spent.status(), `the hype POST answered ${spent.status()}: ${await spent.text()}`).toBe(200);
    // Pressed, and locked for the window with the wait stated — the same
    // control the artist page draws, saying when rather than no.
    await expect(hype).toHaveAttribute('aria-pressed', 'true');
    await expect(hype).toBeDisabled();
    await expect(hype.locator('.mmm-full-hype-wait')).toBeVisible();
  });

  /* A heart pressed while a DECK card plays is stored under the track's hexId.
     The deck's queue entry is named by the asset's ROW id (its `id` is what
     `/api/discover/seeds/[id]/[action]` is addressed by), and the shell's
     heart used to post `currentTrack.id` — so a like from the deck went into
     `FanFavoriteMedia` under a cuid, never lit when the same track came round
     on a station (named by hexId), and was stored a second time there
     (DESIGN_SYNC row 437). Before the fix this test read a cuid; the same
     fixture card, the same press. The deck is used on purpose: it is the one
     surface whose queue `id` is NOT the hexId, so it is the one that proves
     the heart reads `mediaId`. Audio need not play for this — a card is
     loaded on the press, whatever the proxy answers (see `completion: false`
     above). Before the fix this test read `[]`: the like was refused outright,
     because the deck's url is a relative path and the favourite route
     demanded an absolute one — the heart lit, then quietly went dark. */
  test('a heart pressed on a deck card is stored under the track\'s hexId, not the deck\'s row id', async ({ page, context }) => {
    await warmListener(context);
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto('/app/music/discover');
    await page.getByRole('button', { name: 'Play the clip' }).first().click();

    const pill = page.locator('.mmm-mini:visible');
    const open = pill.getByRole('button', { name: /^Now playing: / });
    await expect(open).toBeVisible();
    const label = (await open.getAttribute('aria-label')) ?? '';
    const title = /^Now playing: (.+) by .+\. Open the player\.$/.exec(label)?.[1];
    expect(title, `the mini player names the loaded card: ${label}`).toBeTruthy();
    await open.click();

    /* The RESPONSE, not the heart: the control is optimistic and lights before
       the route answers, then reverts on a failure — which is how a like from
       the deck was a 400 for as long as the deck has existed (its url is the
       relative `/api/media/<hexId>` and the route required `.url()`) while
       every press looked like it worked. */
    const saved = page.waitForResponse((r) => r.url().includes('/api/fan-favorites') && r.request().method() === 'POST');
    await page.getByRole('button', { name: `Save ${title} to your library` }).click();
    const answered = await saved;
    expect(answered.status(), `the like answered ${answered.status()}: ${await answered.text()}`).toBe(201);
    /* Deliberately NOT asserted: that the heart now reads "Remove …". In this
       harness the card's audio cannot play (the proxy answers 410), the
       player then advances, and the heart re-reads for whatever is current —
       so the DOM here measures the harness, not the like. The account is the
       record, and it is read back below. */

    const favourites = ((await (await page.request.get('/api/fan-favorites')).json()) as { favorites: Array<{ mediaId: string; title: string }> }).favorites;
    const mine = favourites.find((row) => row.title === title);
    expect(mine, `the like reached the account: ${JSON.stringify(favourites).slice(0, 200)}`).toBeTruthy();
    // A hexId, the name every other writer and the shared playlist page use —
    // never the asset's cuid, which is what the deck's queue entry is named by.
    expect(mine!.mediaId).toMatch(/^0x[0-9a-f]+$/);
    expect(mine!.mediaId).not.toMatch(/^c[a-z0-9]{20,}$/);
    // And the heart reads back under that same name.
    const liked = await (await page.request.get(`/api/fan-favorites?mediaId=${encodeURIComponent(mine!.mediaId)}`)).json();
    expect(liked).toMatchObject({ liked: true });

    // Unlike, so a re-run against the same database starts with the heart dark.
    const removed = await page.request.delete('/api/fan-favorites', { data: { mediaId: mine!.mediaId } });
    expect(removed.ok()).toBe(true);
  });

  /* The deck's own SAVE and HYPE are optimistic too, and until 2026-09-14
     `act()` never read the response and swallowed the failure — so a save the
     route refused (404, 429, 500) still read "1 saved" and the card advanced
     away with nothing in the Discover playlist, and a refused HYPE lit the
     heart for the rest of the session. The route is forced to 500 here, which
     is the only way to measure the failure branch on a fixture whose real
     route answers 200. The RESPONSE is awaited before the DOM is read, because
     an optimistic control lights first and reverts afterwards. */
  test('a save the seed route refuses is put back, named, and keeps the card', async ({ page, context }, testInfo) => {
    /* Its OWN listener, per attempt AND per run: the landed save at the end
       of this test judges the fixture's one card, and a deck shows a member
       only cards they have not judged — so a retry under the shared listener
       finds no card and measures the last attempt, not the deck (seen
       locally). The run stamp is the same rule one level up: against a
       persistent scratch database every PASS spent one fixed address for
       ever, and the test then failed on its first attempt on every later run
       — three addresses, three passes, then red (row 509). A fixture owns
       its state (row 434); this one owns it by never reusing a judge. */
    const session = await applySessionCookie(context, `e2e-mmm-deck-listener-${testInfo.retry}-${Date.now().toString(36)}@ihype.org`, { profiles: [] });
    await seedPlayableStation({ fanUserId: session.user.id });
    await page.setViewportSize({ width: 393, height: 852 });
    await page.route(/\/api\/discover\/seeds\/[^/]+\/save$/, (route) =>
      route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ ok: false }) }),
    );
    await page.goto('/app/music/discover');

    const save = page.getByRole('button', { name: /^Save .+ to your Discover playlist$/ });
    await expect(save).toBeVisible();
    const before = await save.getAttribute('aria-label');
    /* The card's id, not its label: the label is the track's TITLE, and a
       title is not unique — the creation spec uploads the same one on every
       attempt, so after a retry the next card carries this card's label and
       "the card left" cannot be read off it (measured on a scratch database
       holding three copies). `.first()` because the card can be in the
       document twice for a frame while React swaps the streamed segment in
       (CI read two nodes carrying the same id). */
    const card = page.locator('.mmm-deck-card').first();
    const cardId = await card.getAttribute('data-item');
    expect(cardId, 'the deck card names its item').toBeTruthy();
    const answered = page.waitForResponse((r) => /\/api\/discover\/seeds\/[^/]+\/save$/.test(r.url()) && r.request().method() === 'POST');
    await save.click();
    expect((await answered).status()).toBe(500);

    const note = page.locator('.mmm-deck-note');
    await expect(note).toHaveText(/did not go through/);
    await expect(page.locator('.mmm-deck-count')).not.toContainText('saved');
    /* The same card: a save that did not land must not move on, because
       moving on loses exactly the track the member asked to keep. */
    await expect(page.getByRole('button', { name: /^Save .+ to your Discover playlist$/ })).toHaveAttribute('aria-label', before ?? '');
    await expect(card).toHaveAttribute('data-item', cardId ?? '');

    /* And the control still works once the route does: the note clears and
       the card moves on. NOT asserted: "1 saved" in the count — the fixture
       deck holds one card, so a landed save ends the deck and the count line
       goes with it; the card leaving is the claim a landed save may make.
       (Measured: the first run of this test asserted the count and failed
       only there, with every failure-branch assertion above it passing.) */
    await page.unroute(/\/api\/discover\/seeds\/[^/]+\/save$/);
    const landed = page.waitForResponse((r) => /\/api\/discover\/seeds\/[^/]+\/save$/.test(r.url()) && r.request().method() === 'POST');
    await save.click();
    expect((await landed).status()).toBe(200);
    await expect(note).toHaveCount(0);
    await expect(page.locator(`.mmm-deck-card[data-item="${cardId}"]`)).toHaveCount(0);
  });

  // The module tab is a route, not state: it must survive a reload and a
  // back-button press, which the prototype's local state did not.
  test('the MUSIC destination is a real route', async ({ page }) => {
    await page.goto('/app/music/discover');
    /* Discover -> Radio -> Charts. The destinations are sections in the pane's
       own strip now (MIDDLE ROAD, 2026-09-04) and each one is a real link, so
       this clicks rather than steps.

       Each step is asserted before the next, and that is not tidiness — it is
       the fix for a real flake (seen 2026-08-22: two polls at discover, eleven
       at radio, then a timeout waiting for charts) that the dial had for a
       reason worth remembering. It computed its NEXT station from the `active`
       prop, which arrives from the URL, so two taps landing before the router
       settled both resolved from the same stale index and both went to radio —
       and a member double-tapping the chevron got the same single step. A strip
       cannot have that bug at all: every pill names an absolute destination
       rather than a relative one, so a double tap on Charts goes to Charts
       twice. Waiting for the URL between clicks is kept anyway, because the
       assertion is about the ROUTE settling. */
    const strip = page.getByRole('tablist', { name: /Sections in MUSIC/i });
    await strip.getByRole('tab', { name: 'Radio', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/music\/radio$/);
    await strip.getByRole('tab', { name: 'Charts', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/music\/charts$/);

    // Survives a reload: the lit pill is resolved from the URL, not from state.
    await page.reload();
    await expect(page.getByRole('tab', { name: 'Charts', exact: true })).toHaveAttribute('aria-selected', 'true');

    // And Back walks the destinations, which is why these are links rather
    // than buttons calling replace().
    await page.goBack();
    await expect(page).toHaveURL(/\/app\/music\/radio$/);
  });

  // The requirement is that a typo does not silently render Discover. Asserted on
  // what the page SHOWS, not on the status code: `notFound()` throws after the
  // layout has already flushed (it is async — it awaits auth and a DB read), so
  // Next streams the not-found UI with a 200 and cannot retroactively set 404.
  // Testing the status here would be testing Next's streaming behaviour, not
  // this route's.
  test('an unknown MUSIC tab shows not-found, not a silent fallback to Discover', async ({ page }) => {
    await page.goto('/app/music/nonsense');
    await expect(page.getByRole('heading', { name: /no such tab/i })).toBeVisible();
    /* There used to be a `link named Discover has count 0` assertion here. It
       became VACUOUS when the destinations stopped being links — an assertion
       that a thing is absent passes for free once the thing cannot exist, and
       a test that cannot fail is worse than no test because it reads as
       coverage. The heading above is what actually proves "not a silent
       fallback to Discover"; the pane rendering not-found is the requirement. */
    // And it stays inside MMM — exactly one shell, not the marketing 404 and
    // not two shells stacked (which is what `notFound()` produced here, since
    // the layout has already flushed by the time it throws).
    await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);
  });

  // §9: "No reference to a DJ role anywhere in the UI." The DJ role is still
  // live elsewhere in the product, so this asserts only the new shell's own
  // surfaces — which is the scope the checklist item can honestly cover today.
  test('the shell surfaces never mention a DJ role', async ({ page }) => {
    for (const path of ['/app/map', '/app/music/radio', '/app/me']) {
      await page.goto(path);
      await expect(page.locator('.mmm-frame:visible')).toBeVisible();
      const text = (await page.locator('.mmm-frame:visible').innerText()).toLowerCase();
      expect(text, `${path} mentions a DJ role`).not.toMatch(/\bdj\b/);
    }
  });

  /* The basemap's worker is a module of OURS, not the page.

     MapLibre v6 parses vector tiles in a worker whose URL it derives from
     `import.meta.url`; webpack compiled that to the build machine's file path,
     MapLibre fell back to "", and `new Worker("")` loaded /app/map itself as
     the worker — which died on the first byte of HTML. No error, no `load`,
     and "The map could not load" for every member from the vector switch on.
     Measured with exactly this listener: the worker was created from
     `http://localhost:8787/app/map` and closed at once. Tiles cannot be
     fetched in CI, so the assertion is about the worker, which is spawned by
     the Map constructor before any tile is asked for. */
  test('the basemap worker is served from this origin and stays alive', async ({ page }) => {
    const workerPromise = page.waitForEvent('worker', { timeout: 20_000 });
    await page.goto('/app/map');
    const worker = await workerPromise;
    expect(new URL(worker.url()).pathname).toBe('/vendor/maplibre-gl/maplibre-gl-worker.mjs');
    /* A worker that loaded HTML closes within a frame; one that loaded the
       module is still there two seconds later. */
    await page.waitForTimeout(2000);
    expect(page.workers().map((w) => new URL(w.url()).pathname)).toContain('/vendor/maplibre-gl/maplibre-gl-worker.mjs');
    const response = await page.request.get('/vendor/maplibre-gl/maplibre-gl-worker.mjs');
    expect(response.status()).toBe(200);
    expect(response.headers()['content-type'] ?? '').toMatch(/javascript/);
  });

  // The map is the base layer and must survive a module change, or returning to
  // MAP loses your pan and zoom.
  test('the map element is not remounted when switching modules', async ({ page }) => {
    await page.goto('/app/map');
    await page.locator('.mmm-map-canvas').evaluate((node) => node.setAttribute('data-mmm-probe', 'kept'));
    // The Listen tab leaves MAP; the pane's strip then moves Discover -> Radio.
    // Both controls have changed shape four times now (level-2 arc, pane tab
    // strip, dock dial, pane strip again) and the map's survival is the point
    // of this test through all of it: the layer is mounted in the /app layout
    // and must not be torn down by any of them.
    await page.getByRole('link', { name: 'Listen', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/music\/discover/);
    await page.getByRole('tablist', { name: /Sections in MUSIC/i })
      .getByRole('tab', { name: 'Radio', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/music\/radio$/);
    await expect(page.locator('.mmm-map-canvas')).toHaveAttribute('data-mmm-probe', 'kept');
  });

  /* "Near me" is retired (2026-08-22, "Remove near me (should always start where
     you are)"), and the test that guarded it — that it was reachable on every
     layer, because it was the only control that could request location — is
     this one. What replaced the behaviour is asserted here instead: the map asks
     the browser itself, so there is no control left to be reachable.

     Asserted as the ABSENCE of the button plus the presence of a position
     request. A test that only checked the button was gone would pass just as
     happily if the location code had been deleted with it. */
  test('the map asks for location itself, with no button to press', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });

    /* Counted rather than granted. A headless grant answers from nowhere, and
       the claim under test is that the app ASKS on arrival — and that it asks
       exactly once, because on a phone this call IS the OS prompt.

       The stub never calls back, which also exercises the case that matters
       most: a refusal and a timeout look identical to this component, and both
       have to leave the map usable on its seeded camera. */
    await page.addInitScript(() => {
      Object.assign(window, { __geoAsks: 0 });
      navigator.geolocation.getCurrentPosition = () => {
        (window as unknown as { __geoAsks: number }).__geoAsks += 1;
      };
    });

    await page.goto('/app/map');
    await expect(page.locator('.mmm-map-canvas')).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __geoAsks: number }).__geoAsks))
      .toBe(1);

    await expect(page.getByRole('button', { name: 'Near me', exact: true })).toHaveCount(0);
    // And with no answer ever arriving, the map is still there and still usable.
    await expect(page.getByRole('link', { name: 'Map', exact: true })).toBeVisible();
  });

  /* The layer is mounted under EVERY pane, and the ask used to fire on mount —
     so a deep link to ME asked for location from a screen with no map. It is
     latched on the map being the active surface now (row 513). */
  test('a screen that is not the map does not ask for location', async ({ page }) => {
    await page.addInitScript(() => {
      Object.assign(window, { __geoAsks: 0 });
      navigator.geolocation.getCurrentPosition = () => {
        (window as unknown as { __geoAsks: number }).__geoAsks += 1;
      };
    });
    await page.goto('/app/me');
    await expect(page.locator('h1').first()).toBeAttached();
    // Settled, not polled: the claim is that the count STAYS at zero.
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (window as unknown as { __geoAsks: number }).__geoAsks)).toBe(0);
    // And arriving at the map still asks, once.
    await page.getByRole('link', { name: 'Map', exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __geoAsks: number }).__geoAsks))
      .toBe(1);
  });

  /* No permission SHEET on arrival, which is a different claim from the test
     above and still worth its own name. The map now asks the browser directly,
     and the thing that must never come back is our own scrim: /app/map is
     WORKBENCH_PATH, every sign-in lands here, and an auto-opening primer put a
     scrim over the whole shell before the member had touched anything. The
     map-not-remounted test failed with ".primer-scrim intercepts pointer
     events", which is exactly what a member would have hit. The OS prompt is
     system chrome and covers none of our DOM; a sheet of ours does. */
  test('arriving on the map raises no permission sheet', async ({ page }) => {
    await page.goto('/app/map');
    await expect(page.locator('.mmm-map-canvas')).toBeVisible();
    await expect(page.locator('.primer-scrim')).toHaveCount(0);
    // And the navigation is reachable, which is the thing the scrim broke.
    await expect(page.getByRole('link', { name: 'Map', exact: true })).toBeVisible();
  });

  /* Two tests were here and went with the controls they guarded (2026-08-22).
     The layer-chips-over-the-date-strip test guarded a real iPhone bug — EVENTS
     painted over WED, because the strip was a sibling of the absolutely
     positioned control block rather than a child — and both of its subjects are
     retired: the layer is a station on the dock's dial, and the strip is a
     calendar inside the search bar. There is nothing left over the map but that
     bar, so there is nothing left to overlap. */

  // The search bar belongs to the layer that is showing, and now shows on all
  // three. Asserted on the CONTROL rather than on results: results depend on
  // what is inside the test viewport's bbox, and a test that needs seeded pins
  // to prove a placeholder swapped would fail for reasons that are not this.
  test('map event list offers chronological real shows and honest lookup failure', async ({ page, context }) => {
    const stamp = Date.now().toString(36);
    const member = await applySessionCookie(context, 'e2e-map-list-' + stamp + '@ihype.test');
    const seed = (key:string, hours:number) => seedShowWithTicket({
      buyerUserId: member.user.id, buyerEmail: member.user.email, key,
      startsAt: new Date(Date.now() + hours * 3600000),
    });
    const later = await seed('map-list-later-' + stamp, 48);
    const earlier = await seed('map-list-earlier-' + stamp, 24);
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    try {
      await prisma.profile.updateMany({ where: { slug: { in: [later.venueSlug,earlier.venueSlug] } },
        data: { latitude: 43.6565, longitude: -70.2568, discoverable: true } });
    } finally { await prisma.$disconnect(); }
    // Keep the third-party cartography out of the scratch journey. MapLibre
    // itself and all bounded event API reads remain real.
    await page.route('https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json?*', route => route.fulfill({
      json: { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#eeeeee' } }] },
      headers: { 'access-control-allow-origin': '*' },
    }));
    await page.setViewportSize({ width: 320, height: 600 });
    await page.goto('/app/map');
    const results = page.locator('details.mmm-map-event-results:visible');
    await expect(results).toHaveCount(1);
    await expect(results).not.toHaveAttribute('open','');
    const summary = results.locator('summary');
    const box = await summary.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await summary.click();
    const rows = results.getByRole('button');
    const names = await rows.allTextContents();
    expect(names.findIndex(n => n.includes(earlier.title))).toBeGreaterThanOrEqual(0);
    expect(names.findIndex(n => n.includes(later.title))).toBeGreaterThan(names.findIndex(n => n.includes(earlier.title)));
    const earlyRow = rows.filter({hasText: earlier.title});
    await expect(earlyRow).toHaveCount(1);
    await earlyRow.click();
    await expect(page.getByRole('dialog').getByText(earlier.title,{exact:true})).toBeVisible();
    const close = page.getByRole('dialog').getByRole('button',{name:'Close details'});
    await expect(close).toBeFocused();
    const closeBox = await close.boundingBox();
    expect(closeBox!.width).toBeGreaterThanOrEqual(44);
    expect(closeBox!.height).toBeGreaterThanOrEqual(44);
    await close.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(earlyRow).toBeFocused();
    await page.route('**/api/map/events?*', route => route.fulfill({ status:500, json:{error:'scratch failure'} }));
    await page.reload();
    await expect(page.getByText('Shows could not be loaded in this map area.')).toBeVisible();
    await expect(page.locator('.mmm-map-event-list button')).toHaveCount(0);
  });

  test('private night-out saves from the event map, exports calendar and hides withdrawn shows', async ({ page, context, browser }) => {
    const stamp = Date.now().toString(36);
    const member = await applySessionCookie(context, 'e2e-night-out-' + stamp + '@ihype.test');
    const seed = (key: string, hours: number) => seedShowWithTicket({
      buyerUserId: member.user.id, buyerEmail: member.user.email, key,
      startsAt: new Date(Date.now() + hours * 3600000),
    });
    const later = await seed('night-out-later-' + stamp, 48);
    const earlier = await seed('night-out-earlier-' + stamp, 24);
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    try {
      await prisma.profile.updateMany({ where: { slug: { in: [later.venueSlug, earlier.venueSlug] } }, data: { latitude: 43.6565, longitude: -70.2568, discoverable: true } });
      await page.route('https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json?*', route => route.fulfill({
        json: { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#eeeeee' } }] },
        headers: { 'access-control-allow-origin': '*' },
      }));
      await page.setViewportSize({ width: 320, height: 600 });
      await page.goto('/app/map');
      const results = page.locator('details.mmm-map-event-results:visible');
      await expect(results).toBeVisible();
      await results.locator('summary').click();
      for (const show of [later, earlier]) {
        await results.getByRole('button').filter({ hasText: show.title }).click();
        const dialog = page.getByRole('dialog');
        const save = dialog.getByRole('button', { name: 'Save show', exact: true });
        await expect(save).toBeEnabled();
        const box = await save.boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(44);
        expect(box!.x + box!.width).toBeLessThanOrEqual(320);
        await save.click();
        await expect(dialog.getByRole('button', { name: 'Saved', exact: true })).toHaveAttribute('aria-pressed', 'true');
        if (show.showId === earlier.showId) await dialog.getByRole('link', { name: 'View saved shows' }).click();
        else await dialog.getByRole('button', { name: 'Close details' }).click();
      }
      await expect(page).toHaveURL(/\/app\/tickets#saved-shows$/);
      const planner = page.locator('#saved-shows');
      await expect(planner).toHaveAttribute('open', '');
      await expect(planner.locator('li')).toHaveCount(2);
      await expect(planner.locator('li').first()).toContainText(earlier.title);
      await expect(planner.locator('li').last()).toContainText(later.title);
      expect(await planner.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      const bound = { headers: { 'x-ihype-saved-viewer': member.user.id } };
      const download = page.waitForEvent('download');
      await planner.locator('li').first().getByRole('button', { name: 'Calendar file' }).click();
      expect((await download).suggestedFilename()).toBe('ihype-show.ics');
      const calendar = await page.request.get('/api/saved-shows?calendar=' + earlier.showId, bound);
      expect(calendar.status()).toBe(200);
      expect(calendar.headers()['content-type']).toContain('text/calendar');
      expect(await calendar.text()).toContain('SUMMARY:' + earlier.title);
      expect(await prisma.showRsvp.count({ where: { userId: member.user.id, showId: { in: [earlier.showId, later.showId] } } })).toBe(0);
      const outsider = await browser.newContext({ baseURL: new URL(page.url()).origin });
      try {
        const other = await applySessionCookie(outsider, 'e2e-night-out-outsider-' + stamp + '@ihype.test');
        const otherBound = { headers: { 'x-ihype-saved-viewer': other.user.id } };
        expect((await outsider.request.get('/api/saved-shows?calendar=' + earlier.showId, otherBound)).status()).toBe(404);
        expect((await (await outsider.request.get('/api/saved-shows', otherBound)).json()).shows).toEqual([]);
      } finally { await outsider.close(); }
      const origin = new URL(page.url()).origin;
      await prisma.show.update({ where: { id: earlier.showId }, data: { startsAt: new Date(Date.now() + 72 * 3600000) } });
      await page.reload();
      await expect(planner.locator('li').first()).toContainText(later.title);
      await prisma.show.update({ where: { id: earlier.showId }, data: { status: 'CANCELED' } });
      expect((await page.request.get('/api/saved-shows?calendar=' + earlier.showId, bound)).status()).toBe(404);
      expect((await page.request.put('/api/saved-shows', { headers: { Origin: origin, ...bound.headers }, data: { showId: earlier.showId, saved: true } })).status()).toBe(404);
      await prisma.profile.update({ where: { slug: later.venueSlug }, data: { discoverable: false } });
      expect((await page.request.get('/api/saved-shows?calendar=' + later.showId, bound)).status()).toBe(404);
      await prisma.profile.update({ where: { slug: later.venueSlug }, data: { discoverable: true } });
      await page.reload();
      await expect(planner.locator('li')).toHaveCount(1);
      await planner.getByRole('button', { name: 'Remove' }).click();
      await expect(planner.getByText('Save a show on the map to start your plans.')).toBeVisible();
      // Keep an actual private save in the old page while another tab signs out.
      expect((await page.request.put('/api/saved-shows', { headers: { Origin: origin, ...bound.headers }, data: { showId: later.showId, saved: true } })).status()).toBe(200);
      await page.reload();
      await expect(planner.locator('li')).toHaveCount(1);
      const signout = await context.newPage();
      await signout.goto('/app/me/settings');
      const logout = signout.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/signout');
      await signout.getByRole('link', { name: 'Sign out', exact: true }).click();
      expect((await logout).status()).toBe(307);
      await signout.waitForURL(url => url.pathname === '/');
      await expect(planner).toHaveCount(0);
      const switched = await applySessionCookie(context, 'e2e-night-out-switched-' + stamp + '@ihype.test');
      expect((await page.request.get('/api/saved-shows', bound)).status()).toBe(403);
      expect((await (await page.request.get('/api/saved-shows', { headers: { 'x-ihype-saved-viewer': switched.user.id } })).json()).shows).toEqual([]);
      await signout.close();
    } finally {
      await prisma.savedShow.deleteMany({ where: { userId: member.user.id } });
      await prisma.$disconnect();
    }
  });

  test('map search follows the layer, on every layer', async ({ page }) => {
    await page.goto('/app/map');
    /* Settled, and the settle repeats after each layer switch below: the
       staged copy the streaming shell holds makes a bare locator resolve to 2
       (tenth member of the 2026-08-26 duplication family, surfaced by CI's
       stream timing rather than local runs). Filtering to :visible keeps every
       later assertion on the live control. */
    const field = page.locator('.mmm-map-search .mmm-search-input:visible');
    await expect(field).toHaveCount(1);

    // Events is the landing layer, and it used to have no bar at all — the date
    // picker lives in this one, so skipping events would hide the control.
    await expect(field).toHaveAttribute('placeholder', 'Search shows, venues, cities');
    await showLayer(page, 'venues');
    await expect(field).toHaveAttribute('placeholder', 'Search venues, streets, cities');
    await showLayer(page, 'artists');
    await expect(field).toHaveAttribute('placeholder', 'Search artists, genres, cities');

    // A term typed against one layer must not survive into the next — it would
    // read as "no results" when it is really "different layer".
    await field.fill('anything');
    await showLayer(page, 'venues');
    await expect(field).toHaveValue('');
  });

  /* The date filter. It is on the events layer alone, because only an event has
     a date and the API is never sent `dates` for the other two — the same
     boundary the retired strip kept, now inside the search field.

     The SET semantics are what this really guards: DS8's map document requires a
     Friday and a Sunday with nothing between them to be legal, so the readout
     after two non-adjacent taps must be a COUNT and never a range. A range would
     assert a Saturday nobody picked. */
  test('the date picker opens a calendar, and only on the events layer', async ({ page }) => {
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto('/app/map');

    const trigger = page.locator('.mmm-datepick-trigger');
    await expect(trigger).toHaveText(/Any day/i);

    // Inside the search field, at its right end — not a second bar below it.
    await expect(page.locator('.mmm-search-field .mmm-datepick-trigger')).toHaveCount(1);

    await trigger.click();
    const pop = page.getByRole('dialog', { name: 'Filter by date' });
    await expect(pop).toBeVisible();

    // Six rows of seven, always, so the popover cannot change height as it pages.
    await expect(pop.locator('.mmm-datepick-day')).toHaveCount(42);
    await page.setViewportSize({width:320,height:600});
    for (const cell of await pop.locator('.mmm-datepick-day').all()) {
      const rect = await cell.boundingBox();
      expect(rect!.width).toBeGreaterThanOrEqual(44); expect(rect!.height).toBeGreaterThanOrEqual(44);
      expect(await cell.getAttribute('aria-label')).toMatch(/\w.*\d/);
    }

    // Two selectable days, deliberately not adjacent.
    const selectable = pop.locator('.mmm-datepick-day:not([disabled])');
    await selectable.nth(0).click();
    await selectable.nth(2).click();
    await expect(trigger).toHaveText(/2 days/i);

    /* Clearing does NOT close the popover — you may want to pick again — so the
       assertion is that it is still open, and Escape is pressed on the popover
       that is already up. Re-clicking the trigger here TOGGLED IT SHUT, which
       is what the first version of this test did and why it failed. */
    await pop.getByRole('button', { name: 'Any day' }).click();
    await expect(trigger).toHaveText(/Any day/i);
    await expect(pop).toBeVisible();

    // Escape closes and returns focus to the trigger.
    await page.keyboard.press('Escape');
    await expect(pop).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // And the trigger re-opens it, now that it is closed.
    await trigger.click();
    await expect(pop).toBeVisible();
    await pop.getByRole('button', { name: 'Done' }).click();
    await expect(pop).toHaveCount(0);

    // Not on the layers with no dates.
    for (const layer of ['venues', 'artists'] as const) {
      await showLayer(page, layer);
      await expect(page.locator('.mmm-datepick-trigger'), `the date picker should not be on ${layer}`).toHaveCount(0);
    }
  });

  /* ME's four sections are STATIONS ON THE DIAL, not a fan-out of links and no
     longer a stack of headers (owner, 2026-08-25: "Still showing multi options
     instead of single subnav using thumb wheel"). Legal lives under Info and
     Accessibility under Settings, so neither is a section of its own; their
     retired routes resolve onto the parent card. This asserts the sections that
     exist rather than the navigation that moved. */
  test('the ME surface carries Settings and Info as strip sections, not a fan-out', async ({ page }) => {
    await page.goto('/app/me');
    /* Read the CARDS, by their own aria-label. There is no header row to match
       on any more — the dial's drum is the label — so the section element
       carries the name, and one exact-labelled card is the whole contract.
       Scoped this tightly on purpose: "Settings", "Info" and "Legal" are short
       common words, and a bare text query for them will find something else the
       first time this surface grows a control. */
    const cards = () => page.locator('.mmm-me-section:visible');
    const labels = () => cards().evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label')));

    // Exactly one card, and with nothing chosen it is Profiles.
    await expect.poll(labels).toEqual(['Profiles']);

    // Each section is reachable by its own deep link, alone.
    for (const [param, label] of [
      ['panel=legal', 'Info'],
      ['panel=settings', 'Settings'],
    ] as const) {
      await page.goto(`/app/me?${param}`);
      await expect.poll(labels, `deep link ${param}`).toEqual([label]);
    }
    /* `section=tickets` was in this table and is not any more: the wallet is a
       top-level destination since the middle road (2026-09-04), so the deep
       link FORWARDS rather than opening a card here. Asserted, not deleted —
       the URL is in links members already hold, and silently rendering an ME
       with no card open is the failure this replaces. THE ONLY test that may
       navigate to it: everywhere else goes straight to `/app/tickets`, because
       a `goto` of a redirecting URL races the redirect and the read that
       follows dies with "execution context was destroyed". */
    await page.goto('/app/me?section=tickets');
    await expect(page).toHaveURL(/\/app\/tickets$/);

    // Legal and Accessibility are rows INSIDE those cards, never cards.
    await expect(page.locator('.mmm-me-section[aria-label="Legal"]')).toHaveCount(0);
    await expect(page.locator('.mmm-me-section[aria-label="Accessibility"]')).toHaveCount(0);

    /* The tab navigates on the tap — there is no menu to open and nothing to
       close behind it, which is the whole of what the arc's "no second level"
       rule was protecting, and what the knob's detents kept. */
    await page.getByRole('link', { name: 'Map', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/map$/);
  });

  /* ONE CARD, ALWAYS — the invariant that replaced "one drawer open at a time".
     It cannot be seen by reading either half alone: the two sections are
     component state and the two panels are the URL, so nothing about the types
     stops both being drawn at once.

     This test has been rewritten twice by the same instruction, and the middle
     version is the one worth remembering: it asserted that opening a card HID
     the other three, which was true and still left the four-card index standing
     whenever nothing was open. The index was the resting state, and the resting
     state is what the owner was looking at. There is no index now. */
  test('ME draws exactly one card, and the strip is what picks it', async ({ page }) => {
    const labels = () =>
      page.locator('.mmm-me-section:visible').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label')));

    await page.goto('/app/me');
    await expect.poll(labels).toEqual(['Profiles']);

    // Nothing on the card toggles it: the headers, chevrons and their hit
    // targets are gone with the accordion.
    await expect(page.locator('.mmm-me-accordion')).toHaveCount(0);

    /* The strip changes it, and a panel reaches the URL so it stays
       deep-linkable and Back returns to the card before it. */
    const strip = page.getByRole('tablist', { name: /Sections in ME/i });
    await chooseMeSection(page, 'Info');
    await expect.poll(labels).toEqual(['Info']);
    /* `panel=info`, not `panel=legal`: the strip writes the CANONICAL id, and
       Legal is a row inside Info rather than a panel of its own. `?panel=legal`
       still resolves here — `canonicalMePanelId` maps the retired id — which is
       what keeps the old deep links working. */
    await expect(page).toHaveURL(/panel=info/);

    // The rail moves through Settings on the way from Profiles to Info.
    // Each selection is a history entry, so Back visits Settings first.
    await page.goBack();
    await expect.poll(labels).toEqual(['Settings']);
    await page.goBack();
    await expect.poll(labels).toEqual(['Profiles']);
    await page.goForward();
    await expect.poll(labels).toEqual(['Settings']);
    await page.goForward();
    await expect.poll(labels).toEqual(['Info']);
    await chooseMeSection(page, 'Settings');
    await expect.poll(labels).toEqual(['Settings']);
    await expect(page).toHaveURL(/panel=settings/);
  });

  // Deep-linking a panel shows that panel ALONE — the default index applies
  // only when nothing is open, or the URL's own drawer loads a screen down.
  test('arriving on a panel deep link shows that panel and nothing else', async ({ page }) => {
    await page.goto('/app/me?panel=legal');
    const cards = page.locator('.mmm-me-section:visible');
    await expect.poll(() => cards.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label')))).toEqual(['Info']);
    // And it is the card's CONTENT that is on screen, not a header standing in
    // for it — the legal rows the panel is a menu of.
    await expect(cards.getByRole('link', { name: /Terms|Privacy/i }).first()).toBeVisible();
  });

  /* The strip is ME's subnav and it has to carry EVERY section (owner,
     2026-08-25: "Profiles My Tickets Info Settings for the four subnav options
     in Me"). It used to carry only Info and Settings — `MMM_ME_PANELS`, the two
     with rows — which was survivable while every card was on screen at once and
     stopped being survivable the moment ME began showing one at a time: closing
     the open card became the only route to the other three.

     It is THREE now, because My Tickets was promoted to a top-level tab
     (MIDDLE ROAD, 2026-09-04) rather than dropped. Both halves of that are
     asserted: the strip carries the three that remain, and the wallet is
     reachable in one tap from the bar instead of two turns of a dial. Driven
     rather than read, because the failure mode is a section that exists in a
     list and reaches nothing. */
  test('the ME strip carries every section, each opening its own card', async ({ page }) => {
    await page.goto('/app/me');
    const listed = () =>
      page.locator('.mmm-me-section:visible').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label')));
    const strip = page.getByRole('tablist', { name: /Sections in ME/i });
    await expect(strip).toBeVisible();

    // Arriving on ME lands on the first section.
    await expect.poll(listed).toEqual(['Profiles']);

    /* Each pill must leave exactly one card, and the panels must reach the URL
       so they stay deep-linkable. */
    for (const [pill, expected] of [['Info', ['Info']], ['Settings', ['Settings']], ['Profiles', ['Profiles']]] as const) {
      await chooseMeSection(page, pill);
      await expect.poll(listed).toEqual(expected);
    }

    // My Tickets is no longer here, and that is only acceptable because it is
    // one tap away on the bar. Both directions asserted.
    await expect(strip.getByRole('tab', { name: 'My Tickets' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Tickets', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/tickets$/);
  });

  /**
   * A ME sub-page draws no strip at all.
   *
   * ME's root registers three sections; a panel route resolves to one. Every
   * other route under `/app/me` is a destination reached FROM ME, and until
   * this was measured all of them fell back to the panel list with **Info**
   * lit — a two-pill strip stating the member was in a section they were not
   * in, on eighteen of the twenty-one ME routes, a single ticket at a door
   * among them. The unit test holds every route; this holds the one thing a
   * pure function cannot say, which is that nothing is painted.
   */
  test('FAN notifications show a red unread star, read safely and reveal new vote events', async ({ page, context, browser }) => {
    const stamp = Date.now().toString(36);
    const member = await applySessionCookie(context, `e2e-notifications-${stamp}@ihype.test`);
    const outsider = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000' });
    const other = await applySessionCookie(outsider, `e2e-notification-outsider-${stamp}@ihype.test`);
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    await context.addInitScript(() => {
      localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
    });
    try {
      const first = await prisma.notification.create({
        data: { userId: member.user.id, type: 'SYSTEM', body: 'Scratch system notice' },
      });
      const foreign = await prisma.notification.create({
        data: { userId: other.user.id, type: 'COMMUNITY_VOTE', body: 'Private other account notice' },
      });
      const proposal = await prisma.featureRequest.create({
        data: { userId: member.user.id, title: 'Scratch community change', description: 'Scratch voting proposal', quorumRequired: 1 },
      });
      for (const width of [320, 393]) {
        await page.setViewportSize({ width, height: 852 });
        await page.goto('/app/me?role=fan&panel=profiles');
        const star = page.getByRole('link', { name: 'Notifications · Unread' });
        await expect(star).toBeVisible();
        const bounds = await star.boundingBox();
        expect(bounds!.width).toBeGreaterThanOrEqual(48);
        expect(bounds!.height).toBeGreaterThanOrEqual(48);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
        const center = page.getByRole('navigation', { name: 'Sections in ME' }).locator('[data-carousel-position="center"] button');
        await expect(center).toBeVisible();
        const box = await center.boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(44);
      }
      // Alice cannot read or mark Bob's private rows, even by guessing the ID.
      const wrong = await page.request.post('/api/me/notifications', { data: { ids: [foreign.id], expectedUserId: member.user.id } });
      expect((await wrong.json()).updated).toBe(0);
      expect((await page.request.get(`/api/me/notifications?cursor=${foreign.id}`)).status()).toBe(404);
      await chooseMeSection(page, 'Notifications');
      await expect(page.locator('.mmm-me-section:visible')).toHaveAttribute('aria-label', 'Notifications');
      await page.locator('.mmm-me-section:visible').getByRole('link', { name: 'Notifications', exact: true }).click();
      await expect(page.getByText('Scratch system notice')).toBeVisible();
      await expect(page.getByText('Private other account notice')).toHaveCount(0);
      await page.getByRole('button', { name: 'Mark all read' }).click();
      await expect(page.getByRole('link', { name: 'Notifications · Unread' })).toHaveCount(0);
      expect((await prisma.notification.findUnique({ where: { id: first.id } }))?.read).toBe(true);
      expect((await prisma.notification.findUnique({ where: { id: foreign.id } }))?.read).toBe(false);
      // A real community vote crosses the actual proposal's quorum.
      const vote = await outsider.request.post('/api/feedback', { data: { action: 'vote', id: proposal.id } });
      expect(vote.ok()).toBe(true);
      const newFeed = await page.request.get('/api/me/notifications');
      expect(newFeed.ok()).toBe(true);
      const quorumNotices = (await newFeed.json()).notifications.filter((row: { type: string; body: string }) =>
        row.type === 'COMMUNITY_VOTE' && /Scratch community change.*reached its voting quorum/.test(row.body));
      expect(quorumNotices).toHaveLength(1);
      await page.getByRole('link', { name: 'Me', exact: true }).click();
      await expect(page.getByRole('link', { name: 'Notifications · Unread' })).toBeVisible();
      await page.getByRole('link', { name: 'Notifications · Unread' }).click();
      await expect(page).toHaveURL(/\/app\/me\/notifications$/);
      await expect(page.getByText(/Scratch community change.*reached its voting quorum/)).toBeVisible();
      // Wrong session-bound read-all cannot touch the other account.
      expect((await outsider.request.post('/api/me/notifications', { data: { all: true, expectedUserId: member.user.id } })).status()).toBe(409);
      expect((await prisma.notification.findUnique({ where: { id: foreign.id } }))?.read).toBe(false);
      await prisma.featureRequest.delete({ where: { id: proposal.id } });
    } finally {
      await outsider.close();
      await prisma.$disconnect();
    }
  });

  test('legacy global email opt-outs survive migration and duplicate newsletter addresses stay suppressed', async ({ context, browser }) => {
    const stamp = Date.now().toString(36);
    const creator = await applySessionCookie(context, `e2e-email-owner-${stamp}@ihype.test`, {
      profiles: [{ type: 'ARTIST', name: 'Scratch follower mail', verified: true }],
    });
    const anonymous = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000' });
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    const profileId = creator.profiles[0].id;
    const ids: string[] = [];
    try {
      // Apply the actual migration's statements to a transaction-confined
      // temporary copy of the old column shape, not the real scratch table.
      const migration = readFileSync('prisma/migrations/20261227110000_follower_email_preference/migration.sql', 'utf8')
        .replace(/^--.*$/gm, '').split(';').map(statement => statement.trim()).filter(Boolean);
      expect(migration).toHaveLength(2);
      await prisma.$transaction(async tx => {
        await tx.$executeRawUnsafe('CREATE TEMP TABLE "NotificationPreference" ("id" text PRIMARY KEY, "newShows" boolean NOT NULL, "milestones" boolean NOT NULL, "weeklyDigest" boolean NOT NULL) ON COMMIT DROP');
        await tx.$executeRawUnsafe(`INSERT INTO pg_temp."NotificationPreference" VALUES ('muted', false, false, false), ('partial', false, true, false), ('enabled', true, true, true)`);
        // Because a temporary relation shadows the persistent relation, the
        // unchanged unqualified migration targets only this temp table.
        expect(await tx.$queryRawUnsafe(`SELECT to_regclass('pg_temp."NotificationPreference"') IS NOT NULL AS ready`)).toEqual([{ ready: true }]);
        for (const statement of migration) await tx.$executeRawUnsafe(statement);
        const rows = await tx.$queryRawUnsafe<Array<{ id: string; newShows: boolean; milestones: boolean; weeklyDigest: boolean; followerEmail: boolean }>>('SELECT * FROM pg_temp."NotificationPreference" ORDER BY id');
        expect(rows).toEqual([
          { id: 'enabled', newShows: true, milestones: true, weeklyDigest: true, followerEmail: true },
          { id: 'muted', newShows: false, milestones: false, weeklyDigest: false, followerEmail: false },
          { id: 'partial', newShows: false, milestones: true, weeklyDigest: false, followerEmail: true },
        ]);
      });

      const optedOut = await prisma.user.create({
        data: { username: `e2e-old-uns-${stamp}`, name: 'Scratch one-click unsubscribe', email: `e2e-old-uns-${stamp}@ihype.test`, emailVerified: new Date() },
      });
      ids.push(optedOut.id);
      const bounced = await prisma.user.create({
        data: { username: `e2e-old-bounce-${stamp}`, name: 'Scratch suppressed address', email: `e2e-old-bounce-${stamp}@ihype.test`, emailBounced: true },
      });
      ids.push(bounced.id);
      await prisma.notificationPreference.create({
        data: { userId: optedOut.id, newShows: true, milestones: true, weeklyDigest: true, followerEmail: true },
      });
      const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
      if (!secret) throw new Error('Scratch authentication secret missing');
      // Same HMAC contract as links in emails issued before this release.
      const token = `${optedOut.id}.${createHmac('sha256', secret).update(`${optedOut.id}:email-unsubscribe`).digest('hex')}`;
      const unsub = await anonymous.request.post(`/api/email/unsubscribe?token=${encodeURIComponent(token)}`);
      expect(unsub.status()).toBe(200);
      const preference = await prisma.notificationPreference.findUnique({ where: { userId: optedOut.id } });
      expect(preference).toMatchObject({ followerEmail: false, newShows: true, milestones: true, weeklyDigest: true });
      await prisma.follow.create({ data: { followerId: optedOut.id, followeeProfileId: profileId, notifyShows: true } });
      // These confirmed public subscriptions may predate the account. The
      // bounced account intentionally does NOT follow the creator, exercising
      // the real case-insensitive SQL query across independently stored emails.
      await prisma.newsletterSubscription.createMany({ data: [
        { email: optedOut.email!.toUpperCase(), profileId, confirmedAt: new Date() },
        { email: bounced.email!.toUpperCase(), profileId, confirmedAt: new Date() },
        { email: `unconfirmed-${stamp}@ihype.test`, profileId },
      ] });
      const before = await prisma.profile.findUnique({ where: { id: profileId }, select: { fanMailLastSentAt: true } });
      const send = await context.request.post(`/api/profile/${profileId}/fan-mail`, {
        data: { subject: 'Synthetic suppression test', content: 'No recipient may receive this message.' },
      });
      expect(send.status()).toBe(200);
      expect(await send.json()).toEqual({ ok: true, sent: 0, recipients: 0 });
      expect(await prisma.profile.findUnique({ where: { id: profileId }, select: { fanMailLastSentAt: true } })).toEqual(before);
      // Retired direct cron/admin endpoints cannot deliver even with a stale request.
      for (const path of ['/api/cron/weekly-digest', '/api/cron/welcome-sequence', '/api/cron/artist-earnings']) {
        expect((await anonymous.request.get(path)).status()).toBe(404);
      }
    } finally {
      await prisma.newsletterSubscription.deleteMany({ where: { profileId } });
      await prisma.follow.deleteMany({ where: { followeeProfileId: profileId } });
      await prisma.notificationPreference.deleteMany({ where: { userId: { in: ids } } });
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
      await prisma.profile.deleteMany({ where: { id: profileId, ownerId: creator.user.id } });
      await prisma.user.deleteMany({ where: { id: creator.user.id } });
      await anonymous.close();
      await prisma.$disconnect();
    }
  });

  test('a ME sub-page draws no section strip, and a panel route still does', async ({ page }) => {
    await page.goto('/app/me/notifications');
    await expect(page.locator('.mmm-strip')).toHaveCount(0);

    await page.goto('/app/me/payouts');
    await expect(page.locator('.mmm-strip')).toHaveCount(0);

    /* A sub-page that has real sections of its own registers them and draws
       them, which is the mechanism working rather than an exception to it: the
       profile editor's strip is the EDITOR's, never ME's panel list. Measured
       — the first draft of this test asserted no strip here and failed. */
    await page.goto('/app/me/profiles');
    const own = page.locator('.mmm-profile-loop');
    await expect(own).toBeVisible();
    await expect(page.locator('.mmm-strip')).toHaveCount(0);
    await expect(own.getByRole('tab', { name: 'Settings', exact: true })).toHaveCount(0);

    // The panel routes are sections, and keep theirs.
    await page.goto('/app/me/settings');
    const strip = page.locator('.mmm-profile-loop');
    await expect(strip).toBeVisible();
    await expect(page.locator('.mmm-strip')).toHaveCount(0);
    await expect(strip.locator('[data-carousel-position="center"] button[aria-selected="true"]')).toHaveText('Settings');
    await strip.getByRole('tab', { name: 'Profiles', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/me\?panel=profiles/);
  });

  /**
   * The assertions that were impossible without rows.
   *
   * Every ticket test here used to run against an account with no tickets, so
   * it could only check that a section rendered. Two real bugs shipped through
   * that gap: a list sorted so attended shows sat above upcoming ones, and a
   * buy pane that credited nobody from the 10% promoter pool. Both need data to
   * be visible at all.
   */
  test.describe('with a real ticket', () => {
    let seeded: Awaited<ReturnType<typeof seedShowWithTicket>>;

    test.beforeEach(async ({ context }) => {
      const session = await applySessionCookie(context, EMAIL, { profiles: [] });
      seeded = await seedShowWithTicket({ buyerUserId: session.user.id, buyerEmail: session.user.email });
    });

    test('a held ticket appears in ME and opens its sheet', async ({ page }) => {
      // Deep-linked rather than tuned: the dial is covered by its own test, and
      // this one is about the ticket.
      await page.goto('/app/tickets');

      const row = page.locator('.mmm-ticket-row', { hasText: seeded.title });
      /* Same streaming anchor as the buy pane: count settles, then assert. */
      await expect(row).toHaveCount(1);
      await expect(row).toBeVisible();
      await expect(row).toContainText(seeded.serializedId);

      await row.getByRole('button', { name: 'View ticket' }).click();
      const sheet = page.locator('.mmm-ticket-sheet');
      await expect(sheet).toBeVisible();
      // The QR is a server-generated data URL, which is what lets the sheet
      // open at a door with no signal.
      await expect(sheet.locator('.mmm-ticket-qr img')).toHaveAttribute('src', /^data:image\/svg\+xml/);
      await expect(sheet).toContainText(seeded.serializedId);
      // The money lines: face value and $0 iHYPE. Since 2026-09-25 the buyer
      // pays no processing line — Stripe's fee comes off the top on the venue's
      // side — so an order sold under that model shows none.
      await expect(sheet).toContainText('Face value');
      await expect(sheet).not.toContainText('Stripe processing');
      await expect(sheet).toContainText('$0.00');
      // Sales are final, stated where a holder looks for a way out.
      await expect(sheet).toContainText(/All sales are final/i);
    });

    test('upcoming tickets sort above attended ones', async ({ context, page }) => {
      // The bug this catches: a plain startsAt sort put a July attended ticket
      // above an August upcoming one, and spent the row limit on old history.
      const session = await applySessionCookie(context, EMAIL, { profiles: [] });
      await seedShowWithTicket({
        buyerUserId: session.user.id,
        buyerEmail: session.user.email,
        key: 'past',
        startsAt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000),
      });

      await page.goto('/app/tickets');

      const statuses = await page.locator('.mmm-ticket-status:visible').allInnerTexts();
      const firstAttended = statuses.findIndex((s) => /attended/i.test(s));
      const lastUpcoming = statuses.map((s) => /upcoming/i.test(s)).lastIndexOf(true);
      if (firstAttended !== -1 && lastUpcoming !== -1) {
        expect(lastUpcoming, `attended ticket sorted above an upcoming one: ${statuses.join(', ')}`)
          .toBeLessThan(firstAttended);
      }
    });

    test('the in-shell buy pane states the agreement model and the sale card', async ({ page }) => {
      await page.goto(`/app/shows/${seeded.slug}`);

      /* WHICH HALF OF THE PANE RENDERS DEPENDS ON WHETHER STRIPE IS
         CONFIGURED, and the harness forwards a key only when the caller has
         one — so this spec runs in both states and has to assert whichever it
         is in. The pane offers a purchase form only when payment processing is
         ready; when it is not, it says so instead, because the ticket route
         answers that state 503 and a form that cannot complete is worse than
         an honest notice. Pinning the sale card unconditionally is what made
         this test fail the day that gate was added — it encoded one
         environment rather than the rule. */
      const saleReady = await page.locator('.mmm-show-sale').count() > 0;
      if (!saleReady) {
        /* SETTLE FIRST, for the reason the other branch spells out below and
           this one was written without: the route streams, so mid-flight Next
           holds a copy of the content in a staging node and a locator resolves
           to two nodes that are really one. `toBeVisible` does not poll on
           COUNT, so it fails strict mode outright in that window — which is
           what it did on 2026-09-12, three retries deep, while two other
           specs went flaky with the identical signature. `toHaveCount` polls,
           so it is the anchor; the visibility assertion then runs against a
           finished document, and a GENUINE double render still fails here. */
        const notice = page.getByText('Paid tickets · Coming soon');
        /* AND THE ORDER MATTERS (2026-09-24): with count first, the count can
           read 1 while only the staging copy exists, and the visibility check
           then lands in the window where both copies are present and fails
           strict mode — which it did once more, retry passing, on the row-510
           run. Anchor on the FIRST copy becoming visible (that is the copy Next
           moved into place; the staging node is hidden), then assert the count,
           which polls until the staging copy is gone and still fails a genuine
           double render. */
        await expect(notice.first()).toBeVisible();
        await expect(notice).toHaveCount(1);
        await expect(page.locator('h1.mmm-show-title:visible')).toHaveCount(1);
        await expect(page.locator('h1.mmm-show-title:visible')).toHaveText(seeded.title);
        await expect(page.getByText('Acts paid under signed split agreements')).toBeVisible();
        return;
      }

      // Wait for the pane to SETTLE before counting anything. This route's
      // layout is async and the page streams, so mid-flight Next holds a copy
      // of the content in a hidden staging node and moves it into place with a
      // script — query in that window and a locator resolves to two nodes that
      // are really one. Anchoring on the sale card (the last thing to arrive)
      // means the assertions below run against a finished document.
      await expect(page.locator('.mmm-show-sale:visible')).toBeVisible();
      // Now the count means what it says. Scoped to the pane's own H1 because
      // `TicketSaleCard` repeats the title as an H2 inside itself — and asserted
      // as a COUNT so that a genuine double render fails here rather than being
      // absorbed by a `.first()`.
      await expect(page.locator('h1.mmm-show-title:visible')).toHaveCount(1);
      await expect(page.locator('h1.mmm-show-title:visible')).toHaveText(seeded.title);
      // Since row 528 the pane states the MODEL, not a split: each act's
      // share is set in its own signed agreement, so no fixed percentage may
      // appear, and the sale card says the venue keeps the sale and pays the act.
      await expect(page.getByText('Acts paid under signed split agreements')).toBeVisible();
      const saleCard = page.locator('.mmm-show-sale:visible');
      await expect(saleCard).toContainText('Where your money goes');
      await expect(saleCard).not.toContainText('75%');
      await expect(saleCard).not.toContainText('Promoter');
      // The face-value line survives.
      await expect(page.locator('.mmm-show-fee').first()).toContainText('face value');
      // And the disclosure that changes what the buyer is agreeing to.
      //
      // This assertion is stronger than it looks: the seeded account has no
      // stored payment token, so the card renders its "payment method required"
      // state — which is the state EVERY member is in today, and the one that
      // used to skip the notice entirely because it lived inside the purchase
      // form. Asserting it here is asserting it in the state real users see.
      await expect(page.locator('.ticket-final-notice:visible')).toContainText(/all ticket sales are final/i);
    });

    test('a dead show link keeps the member inside the shell', async ({ page }) => {
      // Without /app/not-found.tsx this rendered the marketing 404 — map gone,
      // player gone, no route back.
      await page.goto('/app/shows/definitely-not-a-real-show');
      // Settle first — counting nodes while the document is still streaming
      // counts Next's hidden staging copy as a second element.
      await expect(page.getByRole('link', { name: /Back to the map/i })).toBeVisible();
      // Exactly one shell. Two means the page threw `notFound()` after the
      // async layout had flushed, which streams a second copy of the whole
      // chain — two maps, two players, two sets of tiles fetched.
      await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);
    });
  });

  /* The wallet is its own destination now (MIDDLE ROAD, 2026-09-04) and the
     old ME deep link still reaches it. Asserted on the surface rather than on
     rows, because a seeded account with no tickets is the normal state for this
     suite — what must not come back is the pair of buttons that left MMM for
     the legacy shell, which is a different header, a different player and no
     route back for the rest of the session. */
  test('the wallet is a destination, and the old ME deep link forwards to it', async ({ page }) => {
    await page.goto('/app/me?section=tickets');
    await expect(page).toHaveURL(/\/app\/tickets$/);
    const body = page.locator('.mmm-pane:visible');
    // Either real ticket rows, or the empty note — never a way out of the shell.
    await expect(body.getByRole('link', { name: /My tickets|Browse shows/ })).toHaveCount(0);
    await expect(body.locator('.mmm-ticket-list, .mmm-me-note')).not.toHaveCount(0);
    // And it is a destination, not a section: the header reports Tickets as current.
    await expect(page.locator('.adaptive-site-header .site-nav-link[aria-current="page"]')).toHaveText('Tickets');
  });

  // An account with no Profile row has no hexId and therefore no HYPE link. The
  // card must be absent, not present-and-blank — and the surface must still
  // render, which is the actual risk.
  test('a profile-less account still renders ME, without a HYPE link card', async ({ page }) => {
    await page.goto('/app/me');
    /* The surface renders — its first card is there — and the HYPE link is not
       present-and-blank, it is absent.

       Settled on a COUNT rather than asserted visible directly: while the route
       streams there are briefly two "Profiles" sections, the live one and the
       staging copy Next moves into place, and `toBeVisible()` on a locator
       matching both fails strict mode ("resolved to 2 elements") rather than
       waiting. Asserting exactly one visible card is both the settle and a
       genuine check that a double render is not shipping. */
    const card = page.locator('.mmm-me-section:visible');
    await expect(card).toHaveCount(1);
    await expect(card).toHaveAttribute('aria-label', 'Profiles');
    /* Anchored on the card's own class, not its words. Matching text made this
       assertion catch an unrelated mention of the HYPE link elsewhere on ME —
       a negative assertion has to name the thing it denies. */
    await expect(page.locator('.mmm-hype-link')).toHaveCount(0);
  });
});

test.describe('ME with a real profile', () => {
  test.beforeEach(async ({ context }) => {
    await signIn(context, ARTIST_EMAIL, [{ type: 'ARTIST', name: 'E2E MMM Artist' }]);
  });

  test('mobile ME uses one infinite section rail and a compact native role switcher', async ({ page, context }, testInfo) => {
    await applySessionCookie(context, 'e2e-compact-me@ihype.test', {
      profiles: [{ type: 'ARTIST', name: 'E2E Compact Artist', verified: true }, { type: 'VENUE', name: 'E2E Compact Venue', verified: true }],
      advertiser: { companyName: 'E2E Compact Advertiser' },
    });
    await context.addInitScript(() => localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 })));
    await page.setViewportSize({ width: 393, height: 600 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/app/me?role=fan&section=profiles');
    const rail = page.getByRole('navigation', { name: 'Sections in ME' });
    const center = rail.locator('[data-carousel-position="center"] button');
    const rolePicker = page.getByRole('combobox', { name: 'View as' });
    await expect(center).toHaveText('Profiles');
    await expect(rolePicker).toHaveValue('fan');
    await expect(rolePicker.locator('option')).toHaveCount(5);
    await expect(page.locator('.mmm-strip')).toHaveCount(0);
    await expect(page.locator('.mmm-hype-link')).toBeVisible();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe('1.4');
    for (const width of [393, 320]) {
      await page.setViewportSize({ width, height: 600 });
      for (const role of ['artist', 'venue', 'advertiser', 'fan']) {
        if (role === 'artist' || role === 'venue') {
          const option = rolePicker.locator('option').filter({ hasText: role === 'artist' ? 'E2E Compact Artist' : 'E2E Compact Venue' });
          const value = await option.getAttribute('value');
          expect(value).toMatch(/^profile:/);
          await rolePicker.selectOption(value!);
          await expect(rolePicker).toHaveValue(value!);
        } else {
          await rolePicker.selectOption(role);
          await expect(rolePicker).toHaveValue(role);
        }
        await expect(page).toHaveURL(new RegExp(`role=${role}`));
        const box = (await rolePicker.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
      }
      await testInfo.attach(`loop-me-${width}x600`, { body: await page.screenshot(), contentType: 'image/png' });
      for (const [key, label] of [['ArrowLeft', 'Settings'], ['ArrowLeft', 'Info']] as const) {
        await center.press(key);
        await expect(center).toHaveText(label);
        await expect(center).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('.mmm-me-section:visible')).toHaveAttribute('aria-label', label);
        await expect(rolePicker).toHaveCount(0);
        const box = (await center.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
      }
      await page.goBack();
      await expect(center).toHaveText('Settings');
      await expect(rolePicker).toHaveCount(0);
      await page.goForward();
      await expect(center).toHaveText('Info');
      await chooseMeSection(page, 'Profiles');
      await expect(rolePicker).toHaveValue('fan');
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  });

  test('ordinary My Pages tabs loop on one rail and preserve deep-link history', async ({ page, context }) => {
    await applySessionCookie(context, 'e2e-ordinary-pages-loop@ihype.test');
    await context.addInitScript(() => localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 })));
    await page.setViewportSize({ width: 320, height: 600 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/app/me/profiles?tab=creator');
    const rail = page.getByRole('navigation', { name: 'Pages sections' });
    const center = rail.locator('[data-carousel-position="center"] button');
    await expect(center).toHaveText('Creator');
    await expect(page.locator('.mmm-strip')).toHaveCount(0);
    for (const [label, id] of [['Search', 'search'], ['My Page', 'mypage'], ['Network', 'network'], ['Creator', 'creator']] as const) {
      await center.press('ArrowRight');
      await expect(center).toHaveText(label);
      await expect(center).toHaveAttribute('aria-selected', 'true');
      await expect(page).toHaveURL(new RegExp(`tab=${id}`));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    }
    await page.goBack();
    await expect(center).toHaveText('Network');
    await page.goForward();
    await expect(center).toHaveText('Creator');
  });

  /* SETTLE BEFORE MATCHING TEXT, and the count assertion is what does it.

     While this route streams, Next holds a copy of the content in a hidden
     staging node and moves it into place with a script — the same behaviour the
     buy-pane test above documents. A bare `getByText` in that window resolves
     to two nodes that are really one and fails on strict mode, which is exactly
     how this pair failed in CI: "Your HYPE link" resolved to 2 elements, one
     inside #main-content and one outside.

     Asserting ONE visible card first is both the settle and a real check: a
     genuine double render is two cards and fails here, so the `.first()` below
     can no longer absorb one. */
  test('the HYPE link card invites friends with optional referral details', async ({ page }) => {
    await page.goto('/app/me');
    await expect(page.locator('.mmm-me-section:visible')).toHaveCount(1);
    const card = page.locator('.mmm-hype-link:visible');
    await expect(card).toHaveCount(1);
    await expect(card.getByRole('button', { name: 'Share: Your HYPE link' })).toBeVisible();
    await expect(card.getByText('Invite friends to iHYPE', {exact:true})).toBeVisible();
    const details = card.getByRole('button', {name:'How this works'});
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    await details.click();
    await expect(card.getByText('Invite friends to iHYPE. Eligible signups can earn you HYPE and eligible ticket referrals are credited to you, with no cash payout.')).toBeVisible();
    await expect(card.getByText(/Referral attribution can last up to 30 days in the same browser/)).toBeVisible();
    await expect(card.getByText(/This is not a playlist or a show-specific link/)).toBeVisible();
  });

  // The fan page creator was removed; Artist and Venue keep theirs. The role
  // switcher only appears once an account holds more than the implicit Fan role.
  test('an artist account gets a page card and a role switcher', async ({ page }) => {
    await page.goto('/app/me?role=artist&section=profiles');
    /* Same settle as the HYPE-link test above, and for the same reason — this
       pair had it and these two did not, which is why they were the flaky ones.
       Matching text before the streamed content is moved out of the staging
       node fails with "element not found", intermittently, depending on how
       fast the route streams. */
    const card = page.locator('.mmm-me-section:visible');
    await expect(card).toHaveCount(1);
    await expect(card.getByText(/Your page/i).first()).toBeVisible();
    const rolePicker = page.getByRole('combobox', { name: 'View as' });
    await expect(rolePicker).toHaveValue(/^profile:/);
    await expect(rolePicker.locator('option')).toContainText(['Fan', 'Artist', 'Venue', 'Advertiser', 'New profile']);
  });

  /* THE SWITCHER IS PROFILES-ONLY, and nothing measured that until an owner
     screenshot showed it sitting over SETTINGS (2026-09-13). It rendered above
     every ME section, so Settings and Info opened under two rows of pills — the
     section strip, then Fan · Artist · Venue — where the second row changed
     nothing either surface reads. Both directions are asserted, because a gate
     that hides a control everywhere is as wrong as one that hides it nowhere. */
  test('the role switcher is on Profiles and on no other ME section', async ({ page }) => {
    await page.goto('/app/me?role=artist&section=profiles');
    await expect(page.locator('.mmm-me-section:visible')).toHaveCount(1);
    await expect(page.getByRole('combobox', { name: 'View as' })).toHaveValue(/^profile:/);

    for (const panel of ['settings', 'info']) {
      await page.goto(`/app/me?role=artist&panel=${panel}`);
      /* Anchored on the HYPE-link card, which this file already asserts sits
         above EVERY ME panel exactly once. Not on a section, because a panel is
         not a `.mmm-me-section` and waiting for one times out rather than
         failing; and not on `.mmm-strip`, which was the first draft and failed
         strict mode against 2 elements — under `loading.tsx` the strip is in
         the document twice for a frame while React swaps the streamed segment
         in, the same trap `e2e/admin-console.spec.ts` records. */
      await expect(page.locator('.mmm-me-section:visible')).toHaveCount(1);
      await expect(page.locator('.mmm-hype-link')).toHaveCount(0);
      await expect(page.getByRole('combobox', { name: 'View as' })).toHaveCount(0);
    }
  });

  /* ONE legal document, reachable by the URL that names its second part.

     The terms and the privacy policy used to be two rows leading to two
     articles with identical furniture, which is why they read as one document
     said twice (DESIGN_SYNC row 407). The fold is a presentation change and
     the privacy TEXT is untouched, so what this guards is the shape: one row,
     one back link, one "last updated", and clause numbers that run straight
     through both parts.

     The anchor assertion is the load-bearing one. `/app/me/info/privacy`
     forwards to `#privacy`, and the browser's own fragment scroll cannot
     reach it — the heading is inside a streamed segment, so the fragment is
     spent before the element exists. `DocumentPartAnchor` does the scroll
     after mount, and without it a member who asked for the privacy policy
     lands on the terms with no sign that anything is missing. Note the
     scroller is `.mmm-pane`, not the document: `window.scrollY` stays 0 here
     whether or not the anchor worked, which is exactly the reading that made
     this look broken when it was not. */
  test('terms and privacy are one document, and the privacy URL lands on its part', async ({ page }) => {
    await page.goto('/app/me?panel=info');
    await expect(page.getByRole('link', { name: /Terms and privacy/ })).toHaveCount(1);
    await expect(page.getByRole('link', { name: /^Privacy policy/ })).toHaveCount(0);

    await page.goto('/app/me/info/privacy');
    await expect(page).toHaveURL(/\/app\/me\/info\/terms#privacy$/);
    /* By ROLE, not `locator('h1')`: while the route streams, Next holds a
       copy of the segment in a hidden staging node, so a bare `h1` locator
       resolves to two elements for a frame and strict mode fails on it —
       measured once on 2026-09-14, passed on retry. `getByRole` excludes the
       hidden copy. Same class as the `.mmm-dock:visible` count and the
       `.admin-tabstrip` `.first()` fixes. */
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Terms and privacy');
    await expect(page.locator('.mmm-charter-back')).toHaveCount(1);
    await expect(page.locator('.mmm-document-part')).toHaveText(['Terms of service', 'Privacy policy']);
    // 11 terms clauses + 8 privacy clauses + contact, numbered as one sequence.
    await expect(page.locator('.mmm-document-section')).toHaveCount(20);
    await expect(page.locator('.mmm-document-section > span').last()).toHaveText('20');
    // Data rights and the named subprocessors are the two clauses the terms
    // do not carry; they are why the privacy policy was kept rather than
    // dropped, so they are asserted by name.
    await expect(page.getByRole('heading', { name: 'Data rights' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Subprocessors' })).toBeVisible();

    await expect
      .poll(async () => Math.round(await page.locator('#privacy').evaluate((el) => el.getBoundingClientRect().top)))
      .toBeLessThan(120);
  });

  /* A profile's own tab set renders in the pane's strip, and there is exactly
     ONE section control on screen.

     That last clause is the durable half and it survived the rule reversing.
     The old contract was "one dial per screen and it is the dock's", because a
     profile drawing its own dial ten pixels above the dock's put two
     identical-looking controls on screen meaning different things — which
     really shipped. The dial is retired (MIDDLE ROAD, 2026-09-04) and the
     sections moved INTO the pane, so the assertion inverts: the strip is in the
     pane, the bar carries no tablist, and the total is still one. The seeded
     artist's own page is the one profile this suite can reach without depending
     on fixture content. */
  test('a profile draws its tabs in the pane, and there is only one of them', async ({ page }) => {
    await page.goto('/app/me?role=artist&section=profiles');
    /* SCOPE THE LINK TO THE SETTLED CARD, and this is a correctness fix rather
       than a timing tweak.

       While the route streams, Next holds a copy of the content in a hidden
       staging node and moves it into place with a script (see the HYPE-link
       test above). An unscoped `a[href^="/app/artists/"]`.first() can therefore
       resolve to the STAGED copy, which is real DOM with no React handler
       attached — so the click lands, reports success, and no navigation ever
       happens. That is exactly how this failed in CI on 2026-08-26, and it
       reads identically to a broken router: the link is visible, the click is
       accepted, the URL never moves. It cost a long investigation into a Next
       minor bump that turned out to be innocent.
    
       Scoping to `.mmm-me-section:visible` after asserting there is exactly one
       makes the staged copy unreachable by construction, rather than waiting
       and hoping the swap has happened. */
    const card = page.locator('.mmm-me-section:visible');
    await expect(card).toHaveCount(1);
    const link = card.locator('a[href^="/app/artists/"]').first();
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(/\/app\/artists\//);

    await expect(page.locator('.mmm-pane [role="tablist"]')).toBeVisible();
    // The header is navigation, never sections — two controls that look alike
    // and mean different things is the failure the old rule was protecting
    // against, and it is still the failure.
    await expect(page.locator('.adaptive-site-header [role="tablist"]')).toHaveCount(0);
    await expect(page.getByRole('tablist')).toHaveCount(1);
  });

  /* The way OUT of a detail page, and nothing tested that until it broke in
     both possible ways at once (2026-08-25): the nameplate's `goModule(0)`
     early-returned because every detail path reports as MAP, so the badge was
     inert, and even once that was fixed a soft `router.push` never committed
     from these routes so the URL did not move. A member who tapped into a
     profile had NO way back — this bar is the app's only navigation.

     **The nameplate is gone** (MIDDLE ROAD, 2026-09-04) and so is the class of
     bug: it guessed a destination from a remembered path, and both failures
     above were failures of that guess. Four labelled links cannot early-return
     on a module they cannot resolve, because each one names an absolute
     destination. The tab row became the header's links on 2026-09-22 and the
     commit rescue moved with it. What still has to be true, and is what this
     asserts, is that the navigation is PRESENT and WORKS from a detail route —
     reached by clicking through rather than by `goto`, so the real navigation
     is exercised. */
  test('the header escapes a detail page — it is the only way out', async ({ page }) => {
    await page.goto('/app/me?role=artist&section=profiles');
    /* SCOPE THE LINK TO THE SETTLED CARD, and this is a correctness fix rather
       than a timing tweak: while the route streams, Next holds a copy of the
       content in a hidden staging node, and an unscoped match can resolve to
       it — real DOM with no React handler attached, so the click lands, reports
       success, and no navigation ever happens. That is how this failed in CI on
       2026-08-26 and it reads identically to a broken router. */
    const card = page.locator('.mmm-me-section:visible');
    await expect(card).toHaveCount(1);
    const link = card.locator('a[href^="/app/artists/"]').first();
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(/\/app\/artists\//);

    // Every destination, from a detail route, in one tap each.
    const nav = page.locator('.adaptive-site-header .site-nav-links');
    await expect(nav).toHaveCount(1);
    await nav.getByRole('link', { name: 'Me', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/me(\?|\/|$)/, { timeout: 15_000 });
  });

  test('the fan role has no page card — the fan page creator was removed', async ({ page }) => {
    await page.goto('/app/me?role=fan');
    // Settled first, same reason as the HYPE-link test above — and the card
    // itself is matched with `:visible` and a COUNT, not asserted visible
    // directly. While the route streams there are two `.mmm-hype-link` nodes,
    // the live one and Next's staging copy, and `toBeVisible()` on a locator
    // matching both fails strict mode ("resolved to 2 elements") rather than
    // waiting. Twelfth member of the duplication family in this file; it went
    // green on retry, which is exactly how a flake hides.
    await expect(page.locator('.mmm-me-section:visible')).toHaveCount(1);
    await expect(page.locator('.mmm-hype-link:visible')).toHaveCount(1);
    await expect(page.getByText(/Your page/i)).toHaveCount(0);
  });
});

test.describe('bounded map queries', () => {
  test.beforeEach(async ({ context }) => { await signIn(context); });

  // BACKEND_REWRITE.md §5: "bbox is required. Reject unbounded requests."
  test('every map layer rejects an unbounded request', async ({ request }) => {
    for (const layer of ['events', 'venues', 'artists']) {
      const response = await request.get(`/api/map/${layer}`);
      expect([400, 503], `${layer} accepted an unbounded request`).toContain(response.status());
      if (response.status() === 400) {
        expect((await response.json()).code).toBe('BBOX_REQUIRED');
      }
    }
  });

  test('a malformed bbox is rejected, not partially parsed', async ({ request }) => {
    const response = await request.get('/api/map/events?bbox=-70.3,43.6,-70.2');
    expect([400, 503]).toContain(response.status());
  });

  test('a bounded request returns a layer payload', async ({ request }) => {
    const response = await request.get('/api/map/events?bbox=-70.4,43.5,-70.1,43.8&zoom=13');
    if (response.status() === 503) return; // maps paused by runtime flag
    expect(response.ok()).toBe(true);
    const payload = await response.json();
    expect(payload.layer).toBe('events');
    expect(typeof payload.total).toBe('number');
  });

  test('venue calendar dates filter real events before result caps and clustering', async ({ request, context }) => {
    const member = await applySessionCookie(context, 'e2e-local-map-days-'+Date.now()+'@ihype.test');
    // Use the same UTC instant on neighboring clocks, near local midnight.
    const day = new Date(Date.now()+14*86400000).toISOString().slice(0,10);
    const next = new Date(Date.parse(day+'T12:00Z')+86400000).toISOString().slice(0,10);
    const at = new Date(next+'T01:00Z');
    const east = await seedShowWithTicket({buyerUserId:member.user.id,buyerEmail:member.user.email,key:'east-day',startsAt:at});
    const london = await seedShowWithTicket({buyerUserId:member.user.id,buyerEmail:member.user.email,key:'london-day',startsAt:at});
    const prisma = new PrismaClient({adapter:new PrismaPg({connectionString:databaseUrl()})});
    try {
      await prisma.profile.updateMany({where:{slug:{in:[east.venueSlug,london.venueSlug]}},data:{latitude:43.6565,longitude:-70.2568,discoverable:true}});
      await prisma.show.update({where:{id:london.showId},data:{timeZone:'Europe/London'}});
      const tag='scratch-local-date-'+member.user.id.slice(-8);
      const original=await prisma.show.findUniqueOrThrow({where:{id:london.showId},select:{creatorId:true,venueProfileId:true}});
      await prisma.show.updateMany({where:{id:{in:[east.showId,london.showId]}},data:{tags:[tag]}});
      const endpoint = '/api/map/events?bbox=-70.4,43.5,-70.1,43.8&zoom=13&dates=';
      const ids = async (dates:string) => {
        const res=await request.get(endpoint+dates);
        expect(res.ok()).toBe(true);
        return (await res.json()).pins.map((pin:{id:string})=>pin.id);
      };
      expect(await ids(day)).toContain(east.showId);
      expect(await ids(day)).not.toContain(london.showId);
      expect(await ids(next)).toContain(london.showId);
      expect(await ids(next)).not.toContain(east.showId);
      expect(await ids(day+','+next)).toEqual(expect.arrayContaining([east.showId,london.showId]));
      // Fill more than the map cap with high-HYPE shows inside the broad UTC
      // candidate window but on the wrong civil day. The actual matching
      // lower-HYPE event must survive, not get filtered after the cap.
      await prisma.show.createMany({data:Array.from({length:241},(_,index)=>({
        slug:`${tag}-cap-${index}`,title:'Wrong-day cap fixture',status:'SCHEDULED' as const,
        creatorId:original.creatorId,venueProfileId:original.venueProfileId,startsAt:at,
        timeZone:'Europe/London',tags:[tag],hypeCount:10000,moderationStatus:'APPROVED',
      }))});
      try { expect(await ids(day)).toContain(east.showId); }
      finally { await prisma.show.deleteMany({where:{slug:{startsWith:tag+'-cap-'}}}); }
      const clustered = await request.get('/api/map/events?bbox=-180,-80,180,80&zoom=2&genre='+tag+'&dates='+day);
      expect(clustered.ok()).toBe(true);
      expect(await clustered.json()).toMatchObject({clustered:true,total:1});
      await prisma.profile.update({where:{slug:east.venueSlug},data:{discoverable:false}});
      expect(await ids(day)).not.toContain(east.showId);
      expect((await request.get(endpoint+'2027-02-30')).status()).toBe(400);
      const tooMany=Array.from({length:32},(_,i)=>new Date(Date.parse(day+'T12:00Z')+i*86400000).toISOString().slice(0,10)).join(',');
      expect((await request.get(endpoint+tooMany)).status()).toBe(400);
    } finally { await prisma.$disconnect(); }
  });

  // A global-zoom request must come back aggregated, not as 10,000 rows.
  test('a global-zoom request is clustered server-side', async ({ request }) => {
    const response = await request.get('/api/map/events?bbox=-180,-80,180,80&zoom=2');
    if (response.status() === 503) return;
    expect(response.ok()).toBe(true);
    const payload = await response.json();
    expect(payload.clustered).toBe(true);
    expect(Array.isArray(payload.clusters)).toBe(true);
    expect(payload.pins).toBeUndefined();
  });
});

test.describe('computed stations', () => {
  test.beforeEach(async ({ context }) => { await signIn(context); });

  test('returns the eight computed stations, none of them DJ-hosted', async ({ request }) => {
    const response = await request.get('/api/stations');
    if (response.status() === 503) return; // radio paused by runtime flag
    expect(response.ok()).toBe(true);
    const { stations } = await response.json();
    expect(stations).toHaveLength(8);
    for (const station of stations) {
      expect(['for_you', 'local', 'new', 'friends', 'genre']).toContain(station.kind);
      expect(station.title).not.toMatch(/dj/i);
      // A count is either a real number or explicitly null — never a fabricated 0.
      expect(station.trackCount === null || typeof station.trackCount === 'number').toBe(true);
    }
  });

  test('an unknown station slug 404s', async ({ request }) => {
    const response = await request.get('/api/stations/not-a-station/tracks');
    expect([404, 503]).toContain(response.status());
  });
});

/**
 * The cookie-consent collision (DESIGN_SYNC row 268, item f).
 *
 * Every other test in this file pre-accepts consent so it can be about the
 * shell. That is exactly why this one must exist: the dialog is pinned to the
 * bottom of the viewport and, at phone width, is `100vw - 32px` wide — the same
 * corner the 76px logo trigger occupies. It swallowed every pointer event aimed
 * at the nav, so a first-time visitor could not open the navigation at all
 * until they dismissed the banner. Playwright burned 55 click retries on
 * "subtree intercepts pointer events" before timing out.
 *
 * The fix does not move, restyle or hide consent — it is a compliance surface.
 * The dialog publishes how much of the bottom edge it occupies as
 * `--consent-inset` and the shell lifts its own chrome by that much. So this
 * signs in WITHOUT pre-accepting, and asserts both halves: consent is really on
 * screen, and the trigger is really clickable anyway.
 */
test.describe('Music · Map · Me shell — first visit, consent pending', () => {
  test('a destination is clickable with the consent dialog on screen', async ({ page, context }) => {
    // Note the absence of the consent-seeding init script the `signIn` helper
    // adds. A first visit is the state under test.
    await applySessionCookie(context, EMAIL, { profiles: [] });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/app/map');

    // Guard the test itself: if consent stopped rendering, everything below
    // would pass while proving nothing.
    const consent = page.getByRole('dialog', { name: /cookie preferences/i });
    await expect(consent).toBeVisible();

    const trigger = page.getByRole('link', { name: 'Listen', exact: true });
    await expect(trigger).toBeVisible();

    /* The real assertion is hit-testing, not visibility: the failure mode was a
       fully visible control sitting underneath a higher z-index dialog. The
       navigation is at the TOP of the screen since 2026-09-22 and the banner at
       the bottom, so this cannot fail the way it did — it is kept because a
       banner that grew to cover the header would fail it, and because EVERY
       destination is checked rather than one. */
    await expect.poll(async () => page.evaluate(() => {
      const tabs = [...document.querySelectorAll('.adaptive-site-header .site-nav-link')];
      if (tabs.length === 0) return 'no destinations rendered';
      for (const tab of tabs) {
        const box = tab.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (!hit) return `nothing at the centre of "${tab.textContent}"`;
        if (!tab.contains(hit) && hit !== tab) return `"${tab.textContent}" covered by ${hit.className || hit.tagName}`;
      }
      return 'ok';
    }), { timeout: 10000 }).toBe('ok');

    // And it actually works, with consent still up.
    await trigger.click();
    await expect(page).toHaveURL(/\/app\/music\/discover/);
    await expect(consent).toBeVisible();
  });

  test('the now-playing pill rides the consent dialog and settles once it is answered', async ({ page, context }) => {
    // The lift must be tied to the dialog being present, not latched — a stale
    // inset would hold the pill up the page with nothing there to avoid. The
    // pill is the one piece of chrome at the bottom edge now (the dock is
    // gone, 2026-09-22), and it exists only with a track loaded, so the test
    // loads one first: a listener whose default station the fixture warmed,
    // started from the deck's own play control.
    const session = await applySessionCookie(context, 'e2e-mmm-consent-listener@ihype.org', { profiles: [] });
    await seedPlayableStation({ fanUserId: session.user.id });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/app/music/discover');

    // Wait for the dialog before measuring: "lifted" is only meaningful once
    // the thing being avoided is actually on screen.
    await expect(page.getByRole('dialog', { name: /cookie preferences/i })).toBeVisible();
    await page.getByRole('button', { name: 'Play the clip' }).first().click();
    const pill = page.locator('.mmm-mini:visible');
    await expect(pill).toHaveCount(1);

    /* Distance from the bottom of the viewport, which is what the CSS controls.
       Measured rather than compared against a constant: the pill's resting
       value is its own 12px gap plus the home-indicator inset (0 in a browser),
       and the lifted value is whatever the banner measured itself to be — which
       depends on locale and on how the copy wraps. */
    const gap = () => page.evaluate(() => {
      const node = [...document.querySelectorAll('.mmm-mini')]
        .find((n) => (n as HTMLElement).offsetParent !== null) ?? document.querySelector('.mmm-mini')!;
      return Math.round(window.innerHeight - node.getBoundingClientRect().bottom);
    });

    const lifted = await gap();
    await page.getByRole('button', { name: /Essential only/i }).click();
    await expect(page.getByRole('dialog', { name: /cookie preferences/i })).toHaveCount(0);

    // Its own gap off the bottom edge once there is nothing to ride on.
    await expect.poll(gap).toBeLessThan(16);
    const resting = await gap();

    // The pill really had been lifted clear of the dialog, so the assertion
    // above is not vacuously true of a control that never moved. A whole
    // banner's height separates the two states — and being covered here would
    // leave the member with no way to stop what is playing.
    expect(lifted).toBeGreaterThan(resting + 80);
  });

});
