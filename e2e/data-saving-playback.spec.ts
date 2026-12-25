import { test, expect } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { applySessionCookie, canSeedSession, databaseUrl, seedPlayableStation } from './fixtures/session';

// No new audio or video. The existing authorized signal-chime fixture is used
// for both queue entries; distinct query tags distinguish actual network loads.
// Video metadata and the external frame are intercepted synthetic fixtures.
test.skip(!canSeedSession(), 'Needs the isolated Workerd database and session fixture.');
test.use({ serviceWorkers: 'block' });

test('data-saving playback is optional, prevents speculative requests and keeps deliberate playback working', async ({ page, context }) => {
  test.setTimeout(90_000);
  const member = await applySessionCookie(context, 'e2e-data-saving@ihype.org', { profiles: [] });
  const seeded = await seedPlayableStation({ fanUserId: member.user.id, key: 'data-saving', includeNeighbour: true });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const items = await prisma.fanPlaylistItem.findMany({ where: { playlistId: seeded.playlistId }, orderBy: { position: 'asc' } });
  const artwork = '/icons/icon-512.png?playback-data-saver=cover';
  let settingsTab: Awaited<ReturnType<typeof context.newPage>> | undefined;
  const mediaRequests: string[] = [];
  const artworkRequests: string[] = [];
  const metadataRequests: string[] = [];
  const videoRequests: string[] = [];
  try {
    expect(items).toHaveLength(2);
    for (const [index, item] of items.entries()) {
      const url = new URL(item.url);
      url.searchParams.set('playback-data-saver', index === 0 ? 'current' : 'next');
      await prisma.fanPlaylistItem.update({ where: { id: item.id }, data: { url: url.toString(), artworkUrl: index === 0 ? artwork : null } });
    }
    await context.addInitScript(() => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      if (!localStorage.getItem('ihype-global-media-player')) localStorage.setItem('ihype-global-media-player', JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
    });
    await page.setViewportSize({ width: 393, height: 720 });
    await page.route(/\/audio\/samples\/signal-chime\.wav\?.*playback-data-saver=/, async route => {
      mediaRequests.push(new URL(route.request().url()).searchParams.get('playback-data-saver') ?? '');
      await route.continue();
    });
    await page.route(/\/icons\/icon-512\.png\?playback-data-saver=cover/, async route => {
      artworkRequests.push(route.request().url());
      await route.continue();
    });
    await page.route(`**/api/media/${seeded.trackHexId}/player-videos`, async route => {
      metadataRequests.push(route.request().url());
      await route.fulfill({ json: { videos: [{ id: 'fixture', title: 'Synthetic artist video', muxPlaybackId: 'qa-data-saving-video' }] } });
    });
    await page.route('https://player.mux.com/**', async route => {
      videoRequests.push(route.request().url());
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<html><body>QA fixture only</body></html>' });
    });
    await page.goto('/app/me/settings');
    const toggle = page.getByRole('switch', { name: 'Data-saving playback' });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(toggle).toBeEnabled();
    const box = await toggle.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(44);
    expect(box?.width).toBeGreaterThanOrEqual(44);
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await page.goto(`/app/playlists/${seeded.playlistId}`);
    await page.getByRole('button', { name: `Play ${seeded.title}`, exact: true }).click();
    const audio = page.locator('audio').first();
    const preload = page.locator('audio').nth(1);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused)).toBe(true);
    await expect.poll(() => mediaRequests.includes('current')).toBe(true);
    await expect(preload).toHaveAttribute('preload', 'none');
    await expect(preload).not.toHaveAttribute('src', /./);
    expect(mediaRequests).not.toContain('next');
    await audio.evaluate(el => {
      (el as HTMLElement).dataset.dataSavingProbe = 'same';
      (el as HTMLElement).dataset.dataSavingLoads = '0';
      el.addEventListener('loadstart', () => { (el as HTMLElement).dataset.dataSavingLoads = String(Number((el as HTMLElement).dataset.dataSavingLoads) + 1); });
    });
    const pill = page.locator('.mmm-mini:visible');
    await expect(pill.locator('.mmm-mini-art img')).toHaveCount(0);
    await pill.locator('.mmm-mini-open').click();
    const full = page.getByRole('dialog', { name: 'Now playing' });
    await expect(full).toBeVisible();
    await expect(full.locator('.mmm-full-art img')).toHaveCount(0);
    expect(artworkRequests).toEqual([]);
    expect(metadataRequests).toEqual([]);
    expect(videoRequests).toEqual([]);
    await full.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);
    const duration = await audio.evaluate((el: HTMLAudioElement) => el.duration);
    expect(duration).toBeGreaterThan(0);
    await full.getByRole('slider', { name: 'Seek', exact: true }).fill('50');
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeCloseTo(duration / 2, 1);
    await full.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused)).toBe(true);
    await full.getByRole('button', { name: 'Load cover artwork' }).click();
    await expect(full.locator('.mmm-full-art img')).toBeVisible();
    await expect.poll(() => artworkRequests.length).toBeGreaterThan(0);
    await full.getByRole('button', { name: 'Hide cover artwork' }).click();
    await expect(full.locator('.mmm-full-art img')).toHaveCount(0);
    await full.getByRole('tab', { name: 'Artist videos' }).click();
    await expect(full.getByRole('button', { name: 'Synthetic artist video' })).toBeVisible();
    expect(metadataRequests).toHaveLength(1);
    expect(videoRequests).toEqual([]);
    await full.getByRole('tab', { name: 'Cover' }).click();
    await full.getByRole('tab', { name: 'Artist videos' }).click();
    await expect(full.getByRole('button', { name: 'Synthetic artist video' })).toBeVisible();
    expect(metadataRequests).toHaveLength(1);
    await full.getByRole('button', { name: 'Synthetic artist video' }).click();
    await expect(full.locator('iframe')).toHaveAttribute('src', /qa-data-saving-video\?autoplay=false$/);
    await expect.poll(() => videoRequests.length).toBeGreaterThan(0);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);
    await full.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(full).toHaveCount(0);
    expect(mediaRequests).not.toContain('next');

    // A settings toggle in another same-browser tab updates the live player
    // via the storage event, without remounting or reloading current audio.
    settingsTab = await context.newPage();
    await settingsTab.goto('/app/me/settings');
    const otherToggle = settingsTab.getByRole('switch', { name: 'Data-saving playback' });
    await expect(otherToggle).toHaveAttribute('aria-checked', 'true');
    await otherToggle.click();
    await expect(otherToggle).toHaveAttribute('aria-checked', 'false');
    await page.bringToFront();
    await expect(preload).toHaveAttribute('src', /playback-data-saver=next/);
    await expect.poll(() => mediaRequests.includes('next')).toBe(true);
    await settingsTab.bringToFront();
    await otherToggle.click();
    await expect(otherToggle).toHaveAttribute('aria-checked', 'true');
    await page.bringToFront();
    await expect(preload).not.toHaveAttribute('src', /./);
    await expect(audio).toHaveAttribute('data-data-saving-probe', 'same');
    await expect(audio).toHaveAttribute('data-data-saving-loads', '0');
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused)).toBe(true);
    await settingsTab.close();
    settingsTab = undefined;
    await pill.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(pill).toContainText(seeded.neighbourTitle);
    await expect(audio).toHaveAttribute('src', /playback-data-saver=next/);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused)).toBe(true);
  } finally {
    await settingsTab?.close();
    for (const item of items) await prisma.fanPlaylistItem.update({ where: { id: item.id }, data: { url: item.url, artworkUrl: item.artworkUrl } });
    await prisma.$disconnect();
  }
});
