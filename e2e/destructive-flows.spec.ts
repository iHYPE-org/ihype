import { test, expect, type BrowserContext } from '@playwright/test';
import { applySessionCookie, canSeedSession, seedPlayableStation } from './fixtures/session';

/**
 * THE DESTRUCTIVE FLOWS — rename and delete, the paths where a silent bug
 * costs a member their data rather than a retry.
 *
 * Playlist delete is deliberately two-tap in the UI (Delete → confirm Delete),
 * and that choreography is part of what these tests pin: a regression that
 * collapses it to one tap would still "work" — it would just make destruction
 * accidental, which is worse than broken.
 *
 * The playlist under test is CREATED through the API with the page's own
 * session, then destroyed through the real controls. Creation-through-UI lives
 * in the full player's add-to-playlist flow and needs a playing track; setting
 * that stage here would test playback, not deletion. What must be real here is
 * the destructive half, so that is the half driven by clicks.
 *
 * Runs in its own shard — see DEFAULT_TEST_SHARDS in scripts/e2e-workerd.mjs;
 * that list is an allowlist, and a spec not on it silently never runs.
 */

const EMAIL = 'e2e-destructive@ihype.org';

async function signIn(context: BrowserContext, email = EMAIL) {
  test.skip(!canSeedSession(), 'AUTH_SECRET and a scratch DATABASE_URL are required.');
  await applySessionCookie(context, email, {});
}

test.describe('playlist rename and delete', () => {
  test('mobile playlist actions and automatic stations stay readable at 320/393 and 140% text', async ({ context, page }, testInfo) => {
    test.skip(!canSeedSession(), 'AUTH_SECRET and a scratch DATABASE_URL are required.');
    const stamp = Date.now().toString(36);
    const viewer = await applySessionCookie(context, `e2e-playlist-space-${stamp}@ihype.org`);
    const warmed = await seedPlayableStation({ fanUserId: viewer.user.id, key: `playlist-space-${stamp}`, includeNeighbour: true });
    const playlistPath = `/api/fan-playlists/${warmed.playlistId}`;
    const longName = 'Long local scene collection for late shows and weekend listening';
    expect((await page.request.patch(playlistPath, { data: { name: longName, isPublic: true } })).ok()).toBe(true);
    await context.addInitScript(() => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
    });
    await page.setViewportSize({ width: 320, height: 600 });
    await page.goto('/app/music/playlists');
    const row = page.locator('.mmm-own-playlist').filter({ has: page.getByText(longName, { exact: true }) });
    const title = row.locator('.mmm-row-title');
    const count = row.locator('.mmm-row-sub');
    const trigger = row.getByRole('button', { name: `Actions for ${longName}` });
    const stations = page.getByRole('region', { name: 'Automatically assembled' });
    await expect(title).toHaveText(longName);
    await expect(count).toHaveText('2 tracks');
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(row.getByRole('button')).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe('1.4');

    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 600 });
      await title.scrollIntoViewIfNeeded();
      const textBox = await title.boundingBox(), subBox = await count.boundingBox(), actionBox = await trigger.boundingBox();
      expect(actionBox!.width).toBeGreaterThanOrEqual(48);
      expect(actionBox!.height).toBeGreaterThanOrEqual(48);
      expect(textBox!.x + textBox!.width).toBeLessThanOrEqual(actionBox!.x);
      expect(subBox!.x + subBox!.width).toBeLessThanOrEqual(actionBox!.x);
      for (const text of [title, count]) {
        const fit = await text.evaluate(el => ({ x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight }));
        expect(fit.x).toBeLessThanOrEqual(1);
        expect(fit.y).toBeLessThanOrEqual(1);
      }
      await testInfo.attach(`playlist-closed-${width}x600-140pct`, { body: await page.screenshot(), contentType: 'image/png' });
      await expect(stations.getByRole('heading')).toContainText('Auto stations');
      await expect(stations.getByRole('heading')).toContainText('8');
      await expect(stations.getByRole('button')).toHaveCount(8);
      const radioBox = await stations.getByRole('link', { name: 'Radio', exact: true }).boundingBox();
      expect(radioBox!.width).toBeGreaterThanOrEqual(48);
      expect(radioBox!.height).toBeGreaterThanOrEqual(48);
      for (const station of await stations.getByRole('button').all()) {
        await station.scrollIntoViewIfNeeded();
        const box = await station.boundingBox();
        expect(box!.width).toBeGreaterThanOrEqual(48);
        expect(box!.height).toBeGreaterThanOrEqual(48);
        expect(box!.x).toBeGreaterThanOrEqual(0);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width);
        for (const label of await station.locator('.mmm-auto-station-main > *').all()) {
          expect(await label.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
          expect(await label.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }

    // The compact menu does not replace any of the real actions. Keyboard
    // focus enters it by Tab, Escape closes it, and a failed write must not
    // rename the playlist or hide the error.
    await trigger.scrollIntoViewIfNeeded();
    await trigger.focus();
    await page.keyboard.press('Space');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    for (const action of await row.locator('.mmm-own-playlist-controls button').all()) {
      const box = await action.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(48);
      expect(box!.height).toBeGreaterThanOrEqual(48);
    }
    await testInfo.attach('playlist-open-393x600-140pct', { body: await page.screenshot(), contentType: 'image/png' });
    await page.keyboard.press('Tab');
    const rename = row.getByRole('button', { name: `Rename ${longName}` });
    await expect(rename).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Space');
    await rename.click();
    const field = row.getByRole('textbox', { name: `Rename ${longName}` });
    await expect(field).toBeFocused();
    const renamed = 'Weekend collection renamed from the compact mobile editor';
    await field.fill(renamed);
    await page.route(`**${playlistPath}`, route => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.continue());
    await row.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(row.getByRole('status')).toHaveText('That name could not be saved.');
    await expect(row.locator('.mmm-row-link .mmm-row-title')).toHaveText(longName);
    await page.unroute(`**${playlistPath}`);
    const write = page.waitForResponse(r => new URL(r.url()).pathname === playlistPath && r.request().method() === 'PATCH');
    await row.getByRole('button', { name: 'Save', exact: true }).click();
    expect((await write).ok()).toBe(true);
    const renamedRow = page.locator('.mmm-own-playlist').filter({ has: page.getByText(renamed, { exact: true }) });
    const renamedTrigger = renamedRow.getByRole('button', { name: `Actions for ${renamed}` });
    await expect(renamedTrigger).toBeFocused();
    await expect(renamedTrigger).toHaveAttribute('aria-expanded', 'false');

    await renamedTrigger.click();
    await page.route(`**${playlistPath}`, route => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.continue());
    await renamedRow.getByRole('button', { name: `Make private ${renamed}` }).click();
    await expect(renamedRow.getByRole('status')).toHaveText('That setting could not be saved.');
    await expect(renamedRow.locator('.mmm-row-sub')).toHaveText('2 tracks');
    await expect(renamedRow.getByRole('button', { name: `Make private ${renamed}` })).toBeFocused();
    await page.unroute(`**${playlistPath}`);
    const privacy = page.waitForResponse(r => new URL(r.url()).pathname === playlistPath && r.request().method() === 'PATCH');
    await renamedRow.getByRole('button', { name: `Make private ${renamed}` }).click();
    expect((await privacy).ok()).toBe(true);
    await page.reload();
    await expect(renamedRow.locator('.mmm-row-sub')).toHaveText('2 tracks · Private');
    await renamedTrigger.click();
    const publicWrite = page.waitForResponse(r => new URL(r.url()).pathname === playlistPath && r.request().method() === 'PATCH');
    await renamedRow.getByRole('button', { name: `Make public ${renamed}` }).click();
    expect((await publicWrite).ok()).toBe(true);
    await expect(renamedRow.locator('.mmm-row-sub')).toHaveText('2 tracks');

    // Play the real seeded For you station; the compact row uses the same
    // authorized endpoint and the independently mounted mini player.
    const summary = await page.request.get('/api/stations');
    expect(summary.ok()).toBe(true);
    const catalog = (await summary.json()).stations as { slug: string; trackCount: number | null }[];
    expect(catalog.find(station => station.slug === 'friends')?.trackCount).toBe(0);
    const disabled = stations.getByRole('button', { name: /Recommended by friends/ });
    await expect(disabled).toBeDisabled();
    await expect(disabled).toContainText('no playable tracks yet');
    await expect(disabled.locator('.mmm-auto-station-icon')).toHaveText('–');
    await expect(disabled.locator('.mmm-auto-station-icon svg')).toHaveCount(0);
    let emptyRequests = 0;
    const recordEmpty = (request: import('@playwright/test').Request) => {
      if (new URL(request.url()).pathname === '/api/stations/friends/tracks') emptyRequests++;
    };
    page.on('request', recordEmpty);
    await disabled.evaluate((element: HTMLButtonElement) => element.click());
    expect(emptyRequests).toBe(0);
    await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
    // Simulate an unavailable summary count only; the actual track endpoint
    // still answers from scratch data, including the honest empty result.
    await page.route('**/api/stations', async route => {
      const response = await route.fetch();
      const body = await response.json();
      body.stations = body.stations.map((station: { slug: string; trackCount: number | null }) =>
        station.slug === 'friends' ? { ...station, trackCount: null } : station);
      await route.fulfill({ response, json: body });
    });
    // The real server embeds the first summary in the document. Age that
    // payload through the real browser cache-expiry branch to exercise the
    // subsequent browser read, not a mocked server-rendered HTML fixture.
    await page.clock.setFixedTime(new Date(Date.now() + 90_000));
    const refreshed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/stations');
    await page.reload();
    expect((await refreshed).ok()).toBe(true);
    const unknown = stations.getByRole('button', { name: /Play Recommended by friends/ });
    await expect(unknown).toBeEnabled();
    const emptyStation = page.waitForResponse(r => new URL(r.url()).pathname === '/api/stations/friends/tracks');
    await unknown.click();
    const emptyResponse = await emptyStation;
    expect(emptyResponse.ok()).toBe(true);
    expect((await emptyResponse.json()).tracks).toEqual([]);
    await expect(stations.getByRole('status')).toContainText('no playable tracks yet');
    await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
    expect(emptyRequests).toBe(1);
    page.off('request', recordEmpty);
    await page.unroute('**/api/stations');
    await page.clock.setFixedTime(new Date());
    const playback = page.waitForResponse(r => new URL(r.url()).pathname === '/api/stations/for-you/tracks');
    await stations.getByRole('button', { name: /Play For you/ }).click();
    expect((await playback).ok()).toBe(true);
    await expect(page.locator('.mmm-mini:visible')).toHaveCount(1);
    await page.route('**/api/stations/local/tracks?*', route => route.fulfill({ status: 500, body: '{}' }));
    await stations.getByRole('button', { name: /Play Local/ }).click();
    await expect(stations.getByRole('status')).toContainText('could not be loaded');
    await expect(page.locator('.mmm-mini:visible')).toHaveCount(1);
    await page.unroute('**/api/stations/local/tracks?*');

    // First destructive tap only arms. Cancel is safe and focused; a second
    // explicit Delete must be the only request that removes server data.
    await renamedTrigger.scrollIntoViewIfNeeded();
    await renamedTrigger.click();
    await renamedRow.getByRole('button', { name: `Delete ${renamed}` }).click();
    await expect(renamedRow.getByText('Delete this playlist? This cannot be undone.')).toBeVisible();
    await expect(renamedRow.getByRole('button', { name: 'Keep', exact: true })).toBeFocused();
    const saved = await page.request.get('/api/fan-playlists');
    const before = (await saved.json()).playlists;
    expect(before.some((p: { id: string; isPublic: boolean }) => p.id === warmed.playlistId && p.isPublic)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(renamedTrigger).toBeFocused();
    await renamedTrigger.click();
    await renamedRow.getByRole('button', { name: `Delete ${renamed}` }).click();
    await page.route(`**${playlistPath}`, route => route.request().method() === 'DELETE'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: '{}' }) : route.continue());
    await renamedRow.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(renamedRow.getByRole('status')).toHaveText('That playlist could not be deleted.');
    await expect(renamedRow.getByRole('button', { name: 'Keep', exact: true })).toBeFocused();
    await page.unroute(`**${playlistPath}`);
    const deletion = page.waitForResponse(r => new URL(r.url()).pathname === playlistPath && r.request().method() === 'DELETE');
    await renamedRow.getByRole('button', { name: 'Delete', exact: true }).click();
    expect((await deletion).ok()).toBe(true);
    await expect(renamedRow).toHaveCount(0);
    const after = (await (await page.request.get('/api/fan-playlists')).json()).playlists;
    expect(after.some((p: { id: string }) => p.id === warmed.playlistId)).toBe(false);
  });

  test('renaming a playlist persists across a reload', async ({ context, page }) => {
    /* Run-unique, so a rerun against the same database does not find last
       run's "Renamed For Good" rows and pass the first check below before
       this run's rename has landed (2026-09-24, DESIGN_SYNC row 513). */
    await signIn(context, `e2e-destructive-rename-${Date.now().toString(36)}@ihype.org`);
    await page.goto('/app/music/playlists');

    const created = await page.request.post('/api/fan-playlists', {
      data: { name: 'Rename Me' },
    });
    expect(created.ok()).toBeTruthy();
    await page.reload();

    await expect(page.getByText('Rename Me').first()).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Rename Rename Me' }).click();
    const field = page.getByLabel('Rename Rename Me');
    await field.fill('Renamed For Good');
    const saved = page.waitForResponse(
      (response) => /\/api\/fan-playlists\/[^/]+$/.test(new URL(response.url()).pathname) && response.request().method() === 'PATCH',
      { timeout: 15_000 },
    );
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    expect((await saved).ok(), 'the rename must be accepted').toBe(true);
    await expect(page.getByText('Renamed For Good').first()).toBeVisible();

    // The reload is the assertion that matters: an optimistic UI that never
    // persisted would pass everything above and fail only here.
    await page.reload();
    await expect(page.getByText('Renamed For Good').first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Rename Me', { exact: true })).toHaveCount(0);
  });

  test('deleting a playlist takes two taps, and the second one is final', async ({ context, page }) => {
    await signIn(context, `e2e-destructive-delete-${Date.now().toString(36)}@ihype.org`); // run-unique, as above
    await page.goto('/app/music/playlists');

    const created = await page.request.post('/api/fan-playlists', {
      data: { name: 'Doomed Playlist' },
    });
    expect(created.ok()).toBeTruthy();
    await page.reload();
    await expect(page.getByText('Doomed Playlist').first()).toBeVisible({ timeout: 15_000 });

    /* First tap arms; it must NOT delete. The row flips to its confirm state,
       which is asserted by the playlist still existing after tap one. */
    await page.getByRole('button', { name: 'Delete Doomed Playlist' }).click();
    await expect(page.getByText('Doomed Playlist').first()).toBeVisible();

    // Second tap — the confirm Delete inside the armed row.
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByText('Doomed Playlist')).toHaveCount(0, { timeout: 15_000 });

    // Gone from the server, not just the screen.
    await page.reload();
    await expect(page.getByText('Doomed Playlist')).toHaveCount(0, { timeout: 15_000 });
  });

  test('a playlist cannot be deleted by someone who does not own it', async ({ browser, context, page }) => {
    await signIn(context, 'e2e-destructive-owner@ihype.org');
    await page.goto('/app/music/playlists');
    const created = await page.request.post('/api/fan-playlists', {
      data: { name: 'Not Yours' },
    });
    expect(created.ok()).toBeTruthy();
    const playlist = (await created.json()) as { id?: string; playlist?: { id: string } };
    const id = playlist.id ?? playlist.playlist?.id;
    expect(id).toBeTruthy();

    /* A different member aims the DELETE at the first member's playlist. The
       ownership boundary is the API's, so the API is the right layer to
       attack it at.

       In its OWN browser context, never by re-seeding this one: the owner's
       page still has reads in flight after `goto`, and the middleware
       refreshes the session cookie on each response, so a late response
       re-set the OWNER's cookie over the thief's and the DELETE went out as
       the owner — a 200 that read like a broken ownership check (the
       2026-09-24 final scan, retry passing). The route deletes only
       `where: { id, userId: session.user.id }`; a jar of the thief's own is
       what makes the request the thief's. */
    const thief = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000' });
    try {
      await signIn(thief, 'e2e-destructive-thief@ihype.org');
      const stolen = await thief.request.delete(`/api/fan-playlists/${id}`);
      expect([403, 404]).toContain(stolen.status());
    } finally {
      await thief.close();
    }
    // And the owner still has it.
    const mine = await page.request.get('/api/fan-playlists');
    expect(JSON.stringify(await mine.json())).toContain(id!);
  });
});
