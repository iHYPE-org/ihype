import { expect, test } from '@playwright/test';
import { applySessionCookie, canSeedSession } from './fixtures/session';

/**
 * The public header's search bar posted to `/search` until 2026-09-14 — a
 * redirects() alias onto `/app/music/discover?focus=search` whose destination
 * DROPS the query: a member typed a name, pressed Enter, and arrived at an
 * empty field with nothing to say why (DESIGN_SYNC row 415). The bar posts to
 * the discover tab directly now, with `focus=search` as a hidden field, and
 * the tab prefills its own field from `q`.
 *
 * Signed in on purpose: the header shows the bar to members only (the landing
 * page's own smoke test asserts it is absent signed out), and the discover tab
 * is behind the auth gate.
 */
test.skip(!canSeedSession(), 'Needs E2E_WORKERD_DATABASE_URL + AUTH_SECRET to seed a session.');

test('the header search carries the query into the discover tab', async ({ page, context }) => {
  await applySessionCookie(context, 'search-probe@example.com');
  await page.goto('/info');
  await expect(page.locator('.adaptive-site-header.has-nav')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.fan-entry-header')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Explore iHYPE' })).toBeVisible();
  /* Two controls, one destination. Desktop shows the inline form (a plain GET,
     so the hidden `focus` field is what carries the mode); a phone shows an
     icon that opens an overlay whose submit goes through `router.push`. Each
     path built its own URL, and each used to build the alias. */
  const desktop = page.locator('.search-bar-desktop input[name="q"]:visible');
  const trigger = page.locator('.search-bar-mobile-trigger:visible');
  // The header draws the bar only once `useSession()` has resolved — wait for
  // whichever control this viewport shows rather than reading visibility at t=0.
  await expect(desktop.or(trigger)).toHaveCount(1, { timeout: 15_000 });
  if (await desktop.isVisible()) {
    await desktop.fill('neon');
    await desktop.press('Enter');
  } else {
    await trigger.click();
    const overlay = page.locator('.search-bar-overlay-input');
    await expect(overlay).toBeVisible();
    await overlay.fill('neon');
    await overlay.press('Enter');
  }
  await expect(page).toHaveURL(/\/app\/music\/discover\?(?:[^#]*&)?focus=search(?:&|$)/);
  await expect(page).toHaveURL(/[?&]q=neon(?:&|$)/);
  /* The search field on the destination carries the words the member typed.
     By ROLE, not by class: while the route streams, Next holds a second copy
     of the pane in a hidden container, and a class locator matches both and
     fails strict mode on that frame (seen once in the 2026-09-24 final scan,
     retry passing). A role locator excludes the hidden copy, so it asserts
     the one field a member can see. */
  await expect(page.getByRole('searchbox', { name: /Search artists, tracks, venues/ })).toHaveValue('neon');
});

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { readFileSync } from 'node:fs';
import { databaseUrl } from './fixtures/session';
import { newProfileSite } from '../src/lib/profile-site';

test('signed-out and member search group verified catalog results, retain keyboard playback and never leak private rows', async ({ browser, page, context }) => {
  test.setTimeout(90_000);
  const run = Date.now().toString(36);
  const needle = `Searchscope ${run}`;
  const seeded = await applySessionCookie(context, `e2e-unified-search-${run}@example.test`, {
    profiles: [{ type: 'ARTIST', name: `${needle} artist`, verified: true }, { type: 'VENUE', name: `${needle} venue`, verified: true }],
  });
  const [artist, venue] = seeded.profiles;
  const trackTitle = `${needle} track`;
  const trackHex = `0x${Buffer.from('search-track-' + run).toString('hex')}`;
  const bytes = readFileSync('public/audio/samples/signal-chime.wav');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const visitorContext = await browser.newContext({ baseURL: test.info().project.use.baseURL, viewport: { width: 320, height: 600 } });
  try {
    const artistSite = newProfileSite('ARTIST'), venueSite = newProfileSite('VENUE');
    await prisma.profile.update({ where: { id: artist.id }, data: { discoverable: true, siteConfig: { ...artistSite, published: true } } });
    await prisma.profile.update({ where: { id: venue.id }, data: { discoverable: true, siteConfig: { ...venueSite, published: true } } });
    const hidden = await prisma.profile.create({ data: { slug: `hidden-search-${run}`, hexId: `0x${Buffer.from('hidden-' + run).toString('hex')}`, name: `${needle} hidden venue`, type: 'VENUE', ownerId: seeded.user.id, discoverable: false, verificationStatus: 'VERIFIED', genres: [] } });
    await prisma.profile.create({ data: { slug: `unverified-search-${run}`, hexId: `0x${Buffer.from('unverified-' + run).toString('hex')}`, name: `${needle} unverified artist`, type: 'ARTIST', ownerId: seeded.user.id, discoverable: true, verificationStatus: 'UNVERIFIED', genres: [] } });
    const memberOnly = await prisma.profile.create({ data: { slug: `member-only-search-${run}`, hexId: `0x${Buffer.from('member-only-' + run).toString('hex')}`, name: `${needle} unpublished website artist`, type: 'ARTIST', ownerId: seeded.user.id, discoverable: true, verificationStatus: 'VERIFIED', genres: [] } });
    const musicDisabled = await prisma.profile.create({ data: { slug: `music-disabled-search-${run}`, hexId: `0x${Buffer.from('music-disabled-' + run).toString('hex')}`, name: `${needle} music-disabled artist`, type: 'ARTIST', ownerId: seeded.user.id, discoverable: true, verificationStatus: 'VERIFIED', genres: [], siteConfig: { ...artistSite, published: true, sections: { ...artistSite.sections, music: false } } } });
    for (const [profile, title] of [[memberOnly, `${needle} member-only track`], [musicDisabled, `${needle} disabled music track`]] as const) await prisma.artistMediaAsset.create({ data: {
      hexId: `0x${Buffer.from((profile.id === memberOnly.id ? 'member-track-' : 'disabled-track-') + run).toString('hex')}`, profileId: profile.id, title, originalFileName: 'signal-chime.wav', mimeType: 'audio/wav', fileSizeBytes: bytes.length, isPublished: true, fileDataBase64: bytes.toString('base64'),
    } });
    for (const [index, title, published, playable, publishAt] of [
      [0, trackTitle, true, true, null], [1, `${needle} unreleased`, false, true, null],
      [2, `${needle} no audio`, true, false, null], [3, `${needle} future track`, true, true, new Date(Date.now() + 86400000)],
    ] as const) await prisma.artistMediaAsset.create({ data: {
      hexId: index === 0 ? trackHex : `0x${Buffer.from('search-track-' + run + '-' + index).toString('hex')}`, profileId: artist.id, title, originalFileName: 'signal-chime.wav', mimeType: 'audio/wav', fileSizeBytes: bytes.length, isPublished: published, publishAt,
      ...(playable ? { fileDataBase64: bytes.toString('base64') } : {}),
    } });
    for (const [suffix, status, moderationStatus, venueProfileId] of [
      ['approved event', 'SCHEDULED', 'APPROVED', venue.id], ['held event', 'SCHEDULED', 'PENDING', venue.id],
      ['draft event', 'DRAFT', 'APPROVED', venue.id], ['hidden venue event', 'SCHEDULED', 'APPROVED', hidden.id],
    ] as const) await prisma.show.create({ data: { slug: `search-${suffix.replaceAll(' ', '-')}-${run}`, title: `${needle} ${suffix}`, creatorId: seeded.user.id, headlinerProfileId: artist.id, venueProfileId, status, moderationStatus, startsAt: new Date(Date.now() + 172800000), timeZone: 'America/New_York' } });
    await prisma.fanPlaylist.create({ data: { userId: seeded.user.id, name: `${needle} private playlist`, isPublic: false } });
    for (const ctx of [context, visitorContext]) await ctx.addInitScript((accountId) => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
      localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
    }, seeded.user.id);

    const guest = await visitorContext.newPage();
    await guest.goto('/mission');
    await guest.getByRole('link', { name: 'Find local music' }).click();
    await expect(guest).toHaveURL(/\/find-music$/);
    const publicField = guest.getByRole('searchbox', { name: 'Search tracks, artists, venues and events' });
    await publicField.fill(needle);
    const publicResults = guest.getByRole('region', { name: 'Search results' });
    const names = [trackTitle, artist.name, venue.name, `${needle} approved event`];
    for (const [i, group] of ['Tracks', 'Artists', 'Venues', 'Events'].entries()) await expect(publicResults.getByRole('region', { name: group })).toContainText(names[i]);
    expect(await publicResults.innerText()).not.toMatch(/hidden venue|unverified artist|unreleased|no audio|future track|held event|draft event|private playlist|unpublished website artist|member-only track|disabled music track/i);
    await expect(publicResults.getByRole('link', { name: `Artist: ${artist.name}` })).toHaveAttribute('href', `/site/${artist.slug}`);
    await expect(publicResults.getByRole('link', { name: `Show: ${needle} approved event` })).toHaveAttribute('href', `/shows/search-approved-event-${run}`);
    await expect(publicResults.getByRole('link', { name: `Track: ${trackTitle}` })).toHaveAttribute('href', `/listen-first?track=${trackHex}`);
    await expect(publicResults.getByRole('button', { name: /^Play / })).toHaveCount(0);
    expect(await guest.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    // Follow the actual result into the canonical public landing. Merely
    // opening search or the selected listening context may not fetch audio.
    const publicMediaRequests: string[] = [];
    guest.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/public-media/')) publicMediaRequests.push(req.url()); });
    const scratchOrigin = new URL(guest.url()).origin;
    await guest.route('**/*', route => new URL(route.request().url()).origin === scratchOrigin ? route.continue() : route.abort());
    await publicResults.getByRole('link', { name: `Track: ${trackTitle}` }).click();
    await expect(guest).toHaveURL(new RegExp(`/listen-first\\?track=${trackHex}$`));
    const targetTrack = guest.locator('#main-content .public-listen-tracks li').first();
    await expect(targetTrack).toContainText(trackTitle);
    const publicAudio = guest.locator('#main-content .public-listen-player audio');
    await expect(publicAudio).toHaveCount(1);
    await expect(publicAudio).not.toHaveAttribute('src', /.+/);
    expect(publicMediaRequests).toHaveLength(0);
    const publicPlay = targetTrack.getByRole('button', { name: `Play ${trackTitle} · ${artist.name}` });
    await expect(publicPlay).toBeEnabled();
    expect((await publicPlay.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const stream = guest.waitForResponse(r => new URL(r.url()).pathname === `/api/public-media/${trackHex}`);
    await publicPlay.click();
    const streamed = await stream;
    expect([200, 206]).toContain(streamed.status());
    expect(streamed.headers()['cache-control']).toContain('no-store');
    expect(new URL(streamed.url()).searchParams.get('source')).toBe('listen');
    await expect.poll(() => publicAudio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0);
    expect(publicMediaRequests.every(url => new URL(url).pathname === `/api/public-media/${trackHex}`)).toBe(true);
    await guest.getByRole('link', { name: 'Find local music' }).click();
    await expect(guest).toHaveURL(/\/find-music$/);
    await expect(guest.getByRole('searchbox', { name: 'Search tracks, artists, venues and events' })).toBeVisible();

    const bookingURL = (type: string) => `/api/shows/profile-picker?type=${type}&q=${encodeURIComponent(needle)}`;
    expect((await visitorContext.request.get(bookingURL('ARTIST'))).status()).toBe(401);
    const outsiderContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    try {
      await applySessionCookie(outsiderContext, `e2e-search-outsider-${run}@example.test`);
      expect((await outsiderContext.request.get(bookingURL('ARTIST'))).status()).toBe(403);
    } finally { await outsiderContext.close(); }
    const booking = await context.request.get(bookingURL('ARTIST'));
    expect(booking.headers()['cache-control']).toContain('no-store');
    const candidates = (await booking.json()).results;
    expect(candidates.map((row: { name: string }) => row.name)).toEqual(expect.arrayContaining([artist.name, `${needle} unverified artist`, memberOnly.name, musicDisabled.name]));
    expect(Object.keys(candidates[0]).sort()).toEqual(['id', 'name', 'slug', 'type']);
    expect((await (await context.request.get(bookingURL('VENUE'))).json()).results.map((row: { name: string }) => row.name)).toEqual([venue.name]);
    const guestPrivate = await visitorContext.request.get(`/api/search?type=playlist&q=${encodeURIComponent(needle)}`);
    expect(guestPrivate.headers()['cache-control']).toContain('no-store');
    expect((await guestPrivate.json()).results).toEqual([]);
    const guestAll = await visitorContext.request.get(`/api/search?audience=public-catalog&q=${encodeURIComponent(needle)}`);
    const body = JSON.stringify(await guestAll.json());
    expect(body).not.toContain('storageUrl');
    expect(body).not.toContain('fileDataBase64');
    expect(body).not.toContain('ownerId');
    expect(body).not.toContain('private playlist');
    expect(body).not.toContain('member-only track');
    expect(body).not.toContain('disabled music track');

    await page.setViewportSize({ width: 393, height: 600 });
    await page.goto('/app/music/discover');
    const search = page.getByRole('button', { name: /Search artists, tracks, venues, events/ });
    await search.click();
    const field = page.getByRole('searchbox', { name: /Search artists, tracks, venues, events/ });
    await field.fill(needle);
    const results = page.getByRole('region', { name: 'Search results' });
    await expect(results.getByRole('region', { name: 'Tracks' })).toContainText(trackTitle);
    await expect(results.getByRole('region', { name: 'Tracks' })).toContainText(`${needle} member-only track`);
    await expect(results.getByRole('region', { name: 'Tracks' })).toContainText(`${needle} disabled music track`);
    await expect(results.getByRole('region', { name: 'Events' })).toContainText(`${needle} approved event`);
    await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
    const play = results.getByRole('button', { name: `Play ${trackTitle}` });
    expect((await play.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await play.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await play.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.mmm-mini:visible')).toContainText(trackTitle);
    await expect.poll(() => page.locator('audio').first().evaluate((el: HTMLAudioElement) => el.readyState)).toBeGreaterThanOrEqual(2);

    // Deliberately slow the first real backend response, then enter a
    // different query. An aborted old fetch must never revive stale links.
    await search.click();
    await page.route('**/api/search?*', async route => {
      if (new URL(route.request().url()).searchParams.get('q') === needle) {
        const response = await route.fetch();
        await new Promise(resolve => setTimeout(resolve, 900));
        await route.fulfill({ response }).catch(() => {});
      } else await route.continue();
    });
    await field.fill('different no-match marker');
    await expect(results).toContainText('Nothing matched');
    const first = page.waitForRequest(req => req.url().includes('/api/search?') && new URL(req.url()).searchParams.get('q') === needle);
    await field.fill(needle);
    await first;
    await field.fill('a unique missing marker');
    await expect(results).toContainText('Nothing matched');
    await page.waitForTimeout(1000);
    await expect(results).not.toContainText(trackTitle);
    await field.fill(needle);
    const filter = page.getByRole('combobox', { name: 'Filter results' });
    await filter.selectOption('playlists');
    await expect(results.getByRole('region', { name: 'Playlists' })).toContainText(`${needle} private playlist`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
  } finally {
    await visitorContext.close();
    await prisma.$disconnect();
  }
});
