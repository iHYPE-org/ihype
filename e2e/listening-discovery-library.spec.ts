import { newProfileSite } from '../src/lib/profile-site';
import { expect, test, type Locator } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { applySessionCookie, canSeedSession, databaseUrl, seedPlayableStation } from './fixtures/session';

test.skip(!canSeedSession(), 'Requires authenticated Workerd scratch database.');
test.use({ hasTouch: true });

test('listen, swipe views, follow and discover approved shows without leaving player; library retains private history', async ({ page, context, browser, request }) => {
  test.setTimeout(90_000);
  const run = Date.now().toString(36);
  const member = await applySessionCookie(context, `e2e-player-scene-${run}@example.test`);
  const seed = await seedPlayableStation({ fanUserId: member.user.id, key: `player-scene-${run}` });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const baseSite = newProfileSite('ARTIST');
  const artist = await prisma.profile.update({ where: { slug: seed.artistSlug }, data: { verificationStatus: 'VERIFIED', siteConfig: { ...baseSite, published: true, sections: { ...baseSite.sections, videos: true } } } });
  const venue = await prisma.profile.create({ data: { name: 'Public scratch venue', slug: `scene-venue-${run}`, hexId: `0x${Buffer.from('public-' + run).toString('hex')}`, type: 'VENUE', ownerId: artist.ownerId, verificationStatus: 'VERIFIED', discoverable: true, genres: [] } });
  const privateVenue = await prisma.profile.create({ data: { name: 'Private scratch venue', slug: `scene-private-venue-${run}`, hexId: `0x${Buffer.from('private-' + run).toString('hex')}`, type: 'VENUE', ownerId: artist.ownerId, verificationStatus: 'VERIFIED', discoverable: false, genres: [] } });
  try {
    for (const [title, status, moderationStatus] of [['Approved scratch show', 'SCHEDULED', 'APPROVED'], ['Held scratch show', 'SCHEDULED', 'PENDING'], ['Draft scratch show', 'DRAFT', 'APPROVED'], ['Hidden venue show', 'SCHEDULED', 'APPROVED']] as const) {
      await prisma.show.create({ data: { slug: `player-scene-${title.split(' ')[0].toLowerCase()}-${run}`, title, status, moderationStatus, creatorId: artist.ownerId, headlinerProfileId: artist.id, venueProfileId: title === 'Hidden venue show' ? privateVenue.id : venue.id, startsAt: new Date(Date.now() + 86400000), timeZone: 'America/New_York' } });
    }
    const asset = await prisma.artistMediaAsset.update({ where: { hexId: seed.trackHexId }, data: { lyrics: 'First verse\n\nSecond verse' } });
    await prisma.profileVideo.create({ data: { profileId: artist.id, title: 'Synthetic scratch artist video', status: 'READY', isPublished: true, muxPlaybackId: `qa-scene-${run}`, muxUploadId: `qa-scene-upload-${run}` } });
    await prisma.mediaListen.create({ data: { userId: member.user.id, mediaId: seed.trackHexId, title: seed.title, artistName: seed.artistName, mediaUrl: asset.storageUrl!, completedAt: new Date() } });
    await prisma.mediaListen.create({ data: { userId: member.user.id, mediaId: '0xdeadb33f', title: 'Unavailable historical track', artistName: 'Former artist', mediaUrl: '/audio/samples/signal-chime.wav', completedAt: new Date() } });
    expect((await request.get(`/api/media/${seed.trackHexId}/player-scene`)).status()).toBe(401);
    expect((await request.get('/api/follow/library')).status()).toBe(401);
    await context.addInitScript((accountId) => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
      localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
    }, member.user.id);
    await page.setViewportSize({ width: 393, height: 600 });
    const sceneRequests: string[] = [];
    page.on('request', req => { if (req.url().endsWith('/player-scene')) sceneRequests.push(req.url()); });
    await page.goto(`/app/playlists/${seed.playlistId}`);
    await page.getByRole('button', { name: `Play ${seed.title}`, exact: true }).click();
    await page.locator('.mmm-mini-open').click();
    const player = page.getByRole('dialog', { name: 'Now playing' });
    await expect(player.getByRole('tab', { name: 'Cover' })).toHaveAttribute('aria-selected', 'true');
    expect(sceneRequests).toHaveLength(0);
    const audio = page.locator('audio').first();
    await audio.evaluate(el => { el.dataset.sceneProbe = 'same'; });
    const cdp = await context.newCDPSession(page);
    const swipe = async (target: Locator, direction: -1 | 1) => {
      await target.scrollIntoViewIfNeeded();
      const box = (await target.boundingBox())!;
      const start = { x: box.x + box.width * (direction < 0 ? .75 : .25), y: box.y + box.height * .5 };
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
      for (let i = 1; i <= 6; i++) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + direction * box.width * .5 * i / 6, y: start.y }] });
        await page.waitForTimeout(35);
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await expect(player.getByRole('tab', { name: 'Artist videos' })).toBeVisible();
    await swipe(player.locator('.mmm-full-art'), -1);
    await expect(player.getByRole('tab', { name: 'Lyrics' })).toHaveAttribute('aria-selected', 'true');
    await expect(player.locator('.track-lyrics-immersive')).toContainText('First verse');
    await swipe(player.locator('.track-lyrics-immersive'), 1);
    await expect(player.getByRole('tab', { name: 'Cover' })).toHaveAttribute('aria-selected', 'true');
    await swipe(player.locator('.mmm-full-art'), 1);
    await expect(player.getByRole('tab', { name: 'Artist videos' })).toHaveAttribute('aria-selected', 'true');
    await expect(player.getByRole('button', { name: 'Synthetic scratch artist video' })).toBeVisible();
    await expect(player.locator('iframe')).toHaveCount(0);
    await swipe(player.locator('[role="tabpanel"]:visible .mmm-full-meta').first(), -1);
    await expect(player.getByRole('tab', { name: 'Cover' })).toHaveAttribute('aria-selected', 'true');
    await expect(audio).toHaveAttribute('data-scene-probe', 'same');
    const scene = player.locator('.mmm-player-scene');
    await scene.locator('summary').click();
    await expect(scene.getByText('Approved scratch show')).toBeVisible();
    expect(await scene.innerText()).not.toContain('Held scratch show');
    expect(await scene.innerText()).not.toContain('Draft scratch show');
    expect(await scene.innerText()).not.toContain('Hidden venue show');
    expect(await scene.innerText()).not.toContain('Private scratch venue');
    await expect(scene.getByRole('link', { name: /Approved scratch show/ })).toHaveAttribute('href', `/shows/player-scene-approved-${run}`);
    const follow = scene.getByRole('button', { name: 'Follow', exact: true });
    await follow.click();
    await expect(scene.getByRole('button', { name: 'Unfollow', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => prisma.follow.count({ where: { followerId: member.user.id, followeeProfileId: artist.id } })).toBe(1);
    expect(sceneRequests).toHaveLength(1);
    await page.setViewportSize({ width: 320, height: 600 });
    expect(await player.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect((await scene.locator('summary').boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await player.getByRole('button', { name: 'Shrink back to the mini player' }).click();
    await page.goto('/app/music/playlists');
    // Workerd's Next stream can retain a hidden S: transport copy briefly.
    // Require exactly one visible live library and no other visible copy.
    const extras = page.locator('#main-content .mmm-library-extras:visible');
    await expect(extras).toHaveCount(1);
    await expect(extras).toBeVisible();
    const duplicateCheck = await extras.evaluate(el => {
      const all = [...document.querySelectorAll('.mmm-library-extras')];
      return { visible: all.filter(node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden').length,
        onlyHiddenStaging: all.every(node => node === el || Boolean(node.closest('div[hidden][id^="S:"]'))) };
    });
    expect(duplicateCheck).toEqual({ visible: 1, onlyHiddenStaging: true });
    await extras.locator('summary').click();
    await expect(extras.getByRole('region', { name: 'Followed artists' })).toContainText(seed.artistName);
    await expect(extras.getByRole('region', { name: 'Recently played' })).toContainText(seed.title);
    await expect(extras.getByText('Unavailable historical track · Audio unavailable')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    const outsider = await browser.newContext({ baseURL: new URL(page.url()).origin });
    try {
      await applySessionCookie(outsider, `e2e-player-scene-other-${run}@example.test`);
      expect((await (await outsider.request.get('/api/follow/library')).json()).artists).toEqual([]);
      expect((await (await outsider.request.get('/api/media-listens')).json()).recents).toEqual([]);
    } finally { await outsider.close(); }
    await prisma.profile.update({ where: { id: artist.id }, data: { discoverable: false } });
    expect((await (await page.request.get(`/api/media/${seed.trackHexId}/player-scene`)).json()).artist).toBeNull();
    expect((await (await page.request.get('/api/follow/library')).json()).artists).toEqual([]);
    expect((await (await page.request.get('/api/media-listens')).json()).recents.find((row: { id: string }) => row.id === seed.trackHexId).mediaUrl).toBeNull();
  } finally { await prisma.$disconnect(); }
});
