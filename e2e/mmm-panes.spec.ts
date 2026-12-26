import { test, expect, type BrowserContext } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PLAYER_NAVIGATION_RESCUE_EVENT, PLAYER_NAVIGATION_RESCUE_KEY } from '../src/lib/player-navigation-recovery';
import { applySessionCookie, canSeedSession, seedShowWithTicket, seedTrackAndPlaylist, seedPlayableStation } from './fixtures/session';

/**
 * The in-shell detail panes actually render.
 *
 * These four routes — artist, venue, track and playlist — were built and
 * merged without a browser ever loading one. Typecheck proves their Prisma
 * selects compile against the schema; nothing proved a pane returns a page.
 * That gap is the reason this file exists, and it is a real one: each pane is
 * an async server component doing several independently-`.catch()`ed queries
 * inside a streaming layout, and every one of those failure paths renders
 * something rather than throwing.
 *
 * What is asserted, deliberately, is the CONTRACT rather than the copy:
 *
 *   1. The pane renders inside the MMM shell — `.mmm-frame` present, and no
 *      82px legacy header. A pane that renders correctly in the WRONG shell is
 *      the exact failure this whole sequence of work exists to prevent, and it
 *      looks fine in a screenshot.
 *   2. Its own identity is on screen (the seeded name/title).
 *   3. It does not 404. `MmmMissing` is a legitimate render, so "the page
 *      loaded" is not sufficient — the not-found surface is checked for
 *      explicitly and must be absent.
 *
 * All four are covered. The track and playlist panes needed a fixture of their
 * own — `seedShowWithTicket` seeds no `ArtistMediaAsset` and no `FanPlaylist`,
 * so there was no id to visit — which is `seedTrackAndPlaylist`.
 *
 * `:visible` throughout for the streaming-duplication reason documented at
 * length in `mmm-shell.spec.ts`.
 *
 * Environment: same as every other authenticated spec — run through
 * `node scripts/e2e-workerd.mjs`, not `next dev`.
 */

const EMAIL = 'e2e-mmm-panes@ihype.org';

test.skip(!canSeedSession(), 'Needs E2E_WORKERD_DATABASE_URL + AUTH_SECRET to seed a session.');

async function signIn(context: BrowserContext) {
  const seeded = await applySessionCookie(context, EMAIL);
  // Same reason as the shell spec: the consent banner sits where the nav does.
  await context.addInitScript(() => {
    try { localStorage.setItem('ihype_cookie_consent', 'accepted'); } catch { /* private mode */ }
  });
  return seeded;
}

/** Every pane must satisfy this, whatever it is showing. */
async function expectInShell(page: import('@playwright/test').Page) {
  await expect(page.locator('.mmm-frame:visible')).toBeVisible();
  // The legacy app shell's header must not be here. Two shells on one page is
  // the regression that matters and it is invisible without asserting it.
  await expect(page.locator('.shell-header')).toHaveCount(0);
  // `MmmMissing` renders a real page, so a 404 would otherwise pass as "loaded".
  await expect(page.getByText(/No such (artist|venue|track|playlist)/i)).toHaveCount(0);
}

test.describe('MMM detail panes', () => {
  test('the artist pane renders the artist inside the shell', async ({ context, page }) => {
    const seeded = await signIn(context);
    const show = await seedShowWithTicket({
      buyerUserId: seeded.user.id,
      buyerEmail: seeded.user.email,
      key: 'panes',
    });

    await page.goto(`/app/artists/${show.artistSlug}`);
    await expectInShell(page);
    // The pane's own eyebrow, which is what distinguishes it from the venue
    // pane — both reuse `.mmm-show-*` for the identity block.
    await expect(page.locator('.mmm-show-eyebrow:visible')).toHaveText(/Artist/i);
    await expect(page.locator('.mmm-show-title:visible')).not.toBeEmpty();
  });

  test('the venue pane renders the venue inside the shell', async ({ context, page }) => {
    const seeded = await signIn(context);
    const show = await seedShowWithTicket({
      buyerUserId: seeded.user.id,
      buyerEmail: seeded.user.email,
      key: 'panes',
    });

    await page.goto(`/app/venues/${show.venueSlug}`);
    await expectInShell(page);
    await expect(page.locator('.mmm-show-eyebrow:visible')).toHaveText(/Venue/i);
  });

  /**
   * A slug that does not exist must render the in-shell not-found surface —
   * NOT a Next.js 404 page, which would drop the member out of the shell, and
   * not a crash. This is the path `MmmMissing` exists for: `notFound()` renders
   * the shell twice here because the layout is async and has already flushed.
   */
  test('an unknown artist renders the in-shell not-found, still inside the shell', async ({ context, page }) => {
    await signIn(context);
    await page.goto('/app/artists/definitely-not-a-real-artist-slug');
    await expect(page.locator('.mmm-frame:visible')).toBeVisible();
    await expect(page.getByText(/No such artist/i)).toBeVisible();
  });

  /**
   * The venue pane must refuse a non-VENUE profile rather than rendering an
   * artist under a "Venue" eyebrow. The two panes take the same shape of slug,
   * so this is a one-character mistake away at every call site.
   */
  test('the venue pane rejects an artist slug', async ({ context, page }) => {
    const seeded = await signIn(context);
    const show = await seedShowWithTicket({
      buyerUserId: seeded.user.id,
      buyerEmail: seeded.user.email,
      key: 'panes',
    });

    await page.goto(`/app/venues/${show.artistSlug}`);
    await expect(page.getByText(/No such venue/i)).toBeVisible();
  });

  test('the track pane renders the track inside the shell', async ({ context, page }) => {
    const seeded = await signIn(context);
    const media = await seedTrackAndPlaylist({ userId: seeded.user.id, key: 'panes' });

    await page.goto(`/app/tracks/${media.hexId}`);
    await expectInShell(page);
    await expect(page.locator('.mmm-show-eyebrow:visible')).toHaveText(/Track/i);
    await expect(page.locator('.mmm-show-title:visible')).toContainText(media.title);
    // The copyright line is the one thing this pane carries that the legacy
    // page would otherwise be the only home for, so it is asserted rather
    // than assumed.
    await expect(page.locator('.mmm-track-copyright:visible')).toBeVisible();
  });

  test('the playlist pane renders its items inside the shell', async ({ context, page }) => {
    const seeded = await signIn(context);
    const media = await seedTrackAndPlaylist({ userId: seeded.user.id, key: 'panes' });

    await page.goto(`/app/playlists/${media.playlistId}`);
    await expectInShell(page);
    /* No eyebrow and no back link, asserted as ABSENT (owner, 2026-08-24:
       "Don't need 2ndary playlist/header — already in the subnav backlit
       screen"): the dial reads out where you are, and a second header saying
       the same thing is the drift the one-dial rule exists to prevent. */
    await expect(page.locator('.mmm-show-eyebrow:visible')).toHaveCount(0);
    await expect(page.locator('.mmm-show-back:visible')).toHaveCount(0);
    await expect(page.locator('.mmm-show-title:visible')).toContainText(media.playlistName);
    // Rows must link INTO the shell — plural `/app/playlists`, and each item
    // at `/app/tracks/<hexId>` rather than the legacy singular route.
    const row = page.locator('.mmm-profile-show:visible').first();
    await expect(row).toContainText(media.title);
    await expect(row).toHaveAttribute('href', `/app/tracks/${media.hexId}`);
  });

  /**
   * MUSIC's Discover tab must apply `?genre=`, and say so.
   *
   * This is the assertion that would have caught the bug the filter shipped
   * with: the chip is what tells a member the deck is narrowed, and a deck
   * that is quietly filtered — or quietly NOT filtered — looks identical to
   * one that has simply run out.
   */
  test('Discover shows an active filter chip and can clear it', async ({ context, page }) => {
    await signIn(context);
    await page.goto('/app/music/discover?genre=Punk');
    await expect(page.locator('.mmm-frame:visible')).toBeVisible();

    const chip = page.locator('.mmm-filter-chip:visible');
    await expect(chip).toContainText(/Punk/i);
    await chip.getByRole('link', { name: /clear/i }).click();
    await expect(page).toHaveURL(/\/app\/music\/discover$/);
    await expect(page.locator('.mmm-filter-chip')).toHaveCount(0);
  });

  test('Discover shows a city filter chip too', async ({ context, page }) => {
    await signIn(context);
    await page.goto('/app/music/discover?city=Portland');
    await expect(page.locator('.mmm-filter-chip:visible')).toContainText(/Portland/i);
  });
});

test('profile quick actions reveal actual shows and real released media', async ({ context, page }) => {
  const seeded = await signIn(context);
  const media = await seedPlayableStation({ fanUserId: seeded.user.id, key: 'profile-quick-actions' });
  await context.addInitScript((accountId) => {
    // Keep the existing short checked-in test chime looping, without enabling
    // autoplay or replacing any persisted queue.
    if (!localStorage.getItem(`ihype-global-media-player:${accountId}`)) {
      localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
    }
  }, seeded.user.id);
  const show = await seedShowWithTicket({ buyerUserId: seeded.user.id, buyerEmail: seeded.user.email, key: 'quick-actions' });
  // Keep media range handling equivalent to the player's dedicated recovery
  // test; the scratch static asset is not the production range endpoint.
  const chime = readFileSync('public/audio/samples/signal-chime.wav');
  await page.route('**/audio/samples/signal-chime.wav', async route => {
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
    await route.fulfill({ status: 206, headers: { ...headers, 'content-range': `bytes ${first}-${last}/${chime.length}`, 'content-length': String(last - first + 1) }, body: chime.subarray(first, last + 1) });
  });
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto(`/app/artists/${media.artistSlug}?tab=merch`);
  const hero = page.locator('.mmm-profile-card:visible');
  const quick = hero.locator('.profile-quick-actions');
  const play = quick.getByRole('button', { name: /^Play E2E Station Track$/ });
  await expect(play).toBeVisible();
  const summary = quick.locator('summary');
  await expect(summary).toHaveText('Upcoming shows');
  await expect(page.locator('.mmm-frame:visible')).toHaveCount(1);
  await summary.click();
  await expect(quick.locator('details')).toHaveAttribute('open', '');
  await expect(quick.getByText('No upcoming shows yet.')).toBeVisible();
  await summary.focus();
  await expect(summary).toBeFocused();
  await summary.press('Enter');
  await expect(quick.locator('details')).not.toHaveAttribute('open', '');
  await expect(quick.getByText('No upcoming shows yet.')).toBeHidden();
  await summary.press('Enter');
  await expect(quick.getByText('No upcoming shows yet.')).toBeVisible();
  await summary.click();
  await expect(quick.getByRole('link', { name: 'Analytics' })).toHaveCount(0);
  expect((await play.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  await play.click();
  await expect(page.locator('.mmm-mini:visible')).toHaveCount(1);
  await expect.poll(() => page.evaluate((id) => {
    const raw = localStorage.getItem(`ihype-global-media-player:${id}`);
    return raw ? JSON.parse(raw).currentTrack?.id : null;
  }, seeded.user.id)).toBe(media.trackHexId);
  // Follow's authenticated read is sent only after client hydration. Wait for
  // it before assessing the new client-routed show link.
  const hydrated = page.waitForResponse(response => response.url().includes('/api/follow?profileId=') && response.request().method() === 'GET');
  await page.goto(`/app/venues/${show.venueSlug}?tab=info`);
  expect((await hydrated).ok()).toBe(true);
  await expect(quick.getByRole('button', { name: /^Play/ })).toHaveCount(0);
  await expect(summary).toBeVisible();
  const pill = page.locator('.mmm-mini:visible');
  await expect(pill.locator('.mmm-mini-title')).toHaveText(media.title);
  const audio = page.locator('audio').first();
  await pill.getByRole('button', { name: 'Play', exact: true }).click();
  let pausedAt = 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    await expect.poll(() => audio.evaluate(element => {
      const a = element as HTMLAudioElement;
      return !a.paused && a.currentTime > 0.15 && a.currentTime < a.duration - 0.12;
    })).toBe(true);
    await pill.getByRole('button', { name: 'Pause', exact: true }).click();
    pausedAt = await audio.evaluate(element => (element as HTMLAudioElement).currentTime);
    if (pausedAt > 0.1) break;
    await pill.getByRole('button', { name: 'Play', exact: true }).click();
  }
  expect(pausedAt).toBeGreaterThan(0.1);
  await audio.evaluate(element => { element.dataset.quickNavigationProbe = 'same-element'; });
  await summary.click();
  const showLink = quick.getByRole('link', { name: new RegExp(show.title) });
  await expect(showLink).toBeVisible();
  await expect(showLink).toHaveAttribute('href', `/app/shows/${show.slug}`);
  expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  // Observe the route, not just the href. The regular path keeps the same
  // audio element; only a stalled soft commit may issue an actual document
  // request, and then the existing recovery event must precede it.
  const target = `/app/shows/${show.slug}`;
  let documentLoads = 0;
  const onRequest = (request: import('@playwright/test').Request) => {
    if (request.isNavigationRequest() && new URL(request.url()).pathname === target) documentLoads++;
  };
  page.on('request', onRequest);
  await page.evaluate(({ eventName, recoveryKey }) => {
    sessionStorage.removeItem('e2e-quick-action-rescue');
    const started = performance.now();
    window.addEventListener(eventName, event => {
      const old = sessionStorage.getItem('e2e-quick-action-rescue');
      const marker = sessionStorage.getItem(recoveryKey);
      sessionStorage.setItem('e2e-quick-action-rescue', JSON.stringify({
        count: old ? JSON.parse(old).count + 1 : 1,
        detail: (event as CustomEvent).detail,
        elapsed: performance.now() - started,
        recoveryWritten: marker !== null,
      }));
    });
  }, { eventName: PLAYER_NAVIGATION_RESCUE_EVENT, recoveryKey: PLAYER_NAVIGATION_RESCUE_KEY });
  await showLink.click();
  await expect(page).toHaveURL(new RegExp(`/app/shows/${show.slug}$`));
  await expect(page.locator('.mmm-show-title:visible')).toContainText(show.title);
  page.off('request', onRequest);
  const rescue = await page.evaluate(() => {
    const raw = sessionStorage.getItem('e2e-quick-action-rescue');
    sessionStorage.removeItem('e2e-quick-action-rescue');
    return raw ? JSON.parse(raw) : null;
  });
  await expect(pill.locator('.mmm-mini-title')).toHaveText(media.title);
  if (documentLoads) {
    expect(documentLoads).toBe(1);
    expect(rescue).toMatchObject({ count: 1, detail: target, recoveryWritten: true });
    expect(rescue.elapsed).toBeGreaterThanOrEqual(1150);
    await expect.poll(() => audio.evaluate(element => (element as HTMLAudioElement).paused)).toBe(true);
    await expect.poll(() => audio.evaluate((element, expected) => Math.abs((element as HTMLAudioElement).currentTime - expected), pausedAt)).toBeLessThan(0.15);
  } else {
    expect(rescue).toBeNull();
    await expect(audio).toHaveAttribute('data-quick-navigation-probe', 'same-element');
    expect(await audio.evaluate(element => (element as HTMLAudioElement).currentTime)).toBeCloseTo(pausedAt, 1);
  }
  await page.goto(`/app/artists/${show.artistSlug}`);
  await expect(quick.getByRole('button', { name: /^Play/ })).toHaveCount(0);
  // Exercise real account switching instead of replacing a cookie while the
  // previous authenticated document is still active. Keep the owner-only
  // Analytics/Edit assertions unchanged and prove the fresh server session.
  await page.goto('/app/me/settings');
  await page.unroute('**/audio/samples/signal-chime.wav');
  const logout = page.waitForResponse(response => response.request().method() === 'GET'
    && response.request().isNavigationRequest() && new URL(response.url()).pathname === '/api/auth/signout');
  await page.getByRole('link', { name: 'Sign out', exact: true }).click();
  const logoutResponse = await logout;
  if (logoutResponse.status() === 307) {
    expect(new URL(logoutResponse.headers().location, logoutResponse.url()).pathname).toBe('/');
  } else {
    // Chromium/Workerd can expose the followed home document on the original
    // navigation request (the CI trace has status 200 and x-pathname: /).
    expect(logoutResponse.status()).toBe(200);
    expect(logoutResponse.headers()['x-pathname']).toBe('/');
  }
  await page.waitForURL(url => url.pathname === '/', { timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Account', exact: true })).toBeVisible();
  const signedOut = await page.request.get('/api/auth/session');
  expect(signedOut.ok()).toBe(true);
  expect((await signedOut.json())?.user?.id ?? null).toBeNull();
  const own = await applySessionCookie(context, 'e2e-profile-quick-owner@ihype.test', { profiles: [{ type: 'ARTIST', name: 'Quick owner', verified: true }] });
  expect(own.user.id).not.toBe(seeded.user.id);
  const signedIn = await page.request.get('/api/auth/session');
  expect(signedIn.ok()).toBe(true);
  expect((await signedIn.json())?.user?.id).toBe(own.user.id);
  await page.goto(`/app/artists/${own.profiles[0].slug}`);
  await expect(quick.getByRole('link', { name: 'Analytics' })).toHaveAttribute('href', `/app/me/artists/${own.profiles[0].slug}/analytics`);
  await expect(quick.getByRole('link', { name: 'Edit page' })).toHaveAttribute('href', `/app/me/profiles?profile=${own.profiles[0].id}`);
});
