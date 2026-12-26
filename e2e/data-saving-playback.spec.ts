import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { parseRangeHeader } from '../src/lib/http-range';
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
    await context.addInitScript((accountId) => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      if (!localStorage.getItem(`ihype-global-media-player:${accountId}`)) localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
    }, member.user.id);
    await page.setViewportSize({ width: 393, height: 720 });
    // The Workerd static fixture answers a Range request with plain 200 and
    // no Accept-Ranges, unlike the real /cdn media endpoint. As in the
    // retained-player browser regression, serve the exact checked-in fixture
    // bytes with production's single-range parser and real 200/206/416 semantics.
    // No media element, setter, clock, or transport is mocked.
    const chime = readFileSync('public/audio/samples/signal-chime.wav');
    await page.route(/\/audio\/samples\/signal-chime\.wav\?.*playback-data-saver=/, async route => {
      mediaRequests.push(new URL(route.request().url()).searchParams.get('playback-data-saver') ?? '');
      const requested = parseRangeHeader(route.request().headers().range ?? null, chime.length);
      const headers = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
      if (requested.kind === 'unsatisfiable') {
        await route.fulfill({ status: 416, headers: { ...headers, 'content-range': `bytes */${chime.length}` } });
      } else if (requested.kind === 'partial') {
        const { start, end } = requested;
        await route.fulfill({ status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${chime.length}`, 'content-length': String(end - start + 1) }, body: chime.subarray(start, end + 1) });
      } else {
        await route.fulfill({ status: 200, headers: { ...headers, 'content-length': String(chime.length) }, body: chime });
      }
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
    expect(await toggle.evaluate(el => parseFloat(getComputedStyle(el).minHeight))).toBeGreaterThanOrEqual(48);
    expect(await toggle.evaluate(el => parseFloat(getComputedStyle(el).minWidth))).toBeGreaterThanOrEqual(48);
    await toggle.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await page.goto(`/app/playlists/${seeded.playlistId}`);
    await page.getByRole('button', { name: `Play ${seeded.title}`, exact: true }).click();
    const audio = page.locator('audio').first();
    const preload = page.locator('audio').nth(1);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused && el.readyState >= 2)).toBe(true);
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
    expect(Number.isFinite(duration)).toBe(true);
    const currentUrl = await audio.getAttribute('src');
    expect(currentUrl).toMatch(/playback-data-saver=current/);
    const seek = full.getByRole('slider', { name: 'Seek', exact: true });
    // Drive two distinct real seeks while paused so a naturally paused
    // midpoint cannot accidentally satisfy the check. The native decoder
    // must actually offer the requested range before using the control.
    for (const percent of [20, 50]) {
      const seconds = duration * percent / 100;
      await expect.poll(() => audio.evaluate((el: HTMLAudioElement, target) =>
        el.readyState >= 2 && [...Array(el.seekable.length).keys()].some(i => el.seekable.start(i) <= target && el.seekable.end(i) >= target), seconds)).toBe(true);
      await seek.fill(String(percent));
      await expect.poll(() => audio.evaluate((el: HTMLAudioElement, target) => !el.seeking && el.paused && Math.abs(el.currentTime - target) < 0.05, seconds)).toBe(true);
    }
    await expect(audio).toHaveAttribute('src', currentUrl!);
    await expect(audio).toHaveAttribute('data-data-saving-probe', 'same');
    await expect(audio).toHaveAttribute('data-data-saving-loads', '0');
    await full.getByRole('tab', { name: /Up next/ }).click();
    await expect(full.getByRole('region', { name: 'Up next' }).getByText(seeded.neighbourTitle)).toBeVisible();
    await full.getByRole('tab', { name: 'Cover' }).click();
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

// A targeted transport interruption, not a claim of a physical handset
// radio outage: keep the app and its authorized scratch API available while
// the selected audio request fails, then restore it for an explicit retry.
test('an interrupted audio request advances to available music and explicit replay recovers', async ({ page, context }) => {
  const stamp = Date.now().toString(36);
  const member = await applySessionCookie(context, `e2e-network-walk-${stamp}@ihype.test`, { profiles: [] });
  const seeded = await seedPlayableStation({ fanUserId: member.user.id, key: `network-walk-${stamp}`, includeNeighbour: true });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const items = await prisma.fanPlaylistItem.findMany({ where: { playlistId: seeded.playlistId }, orderBy: { position: 'asc' } });
  const chime = readFileSync('public/audio/samples/signal-chime.wav');
  let interrupted = true;
  const attempted: string[] = [];
  try {
    expect(items).toHaveLength(2);
    for (const [index, item] of items.entries()) {
      const url = new URL(item.url);
      url.searchParams.set('qa-network-walk', index === 0 ? 'first' : 'next');
      await prisma.fanPlaylistItem.update({ where: { id: item.id }, data: { url: url.toString() } });
    }
    await context.addInitScript((accountId) => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      localStorage.setItem('ihype-data-saving-playback', '1');
      if (!localStorage.getItem(`ihype-global-media-player:${accountId}`)) localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
    }, member.user.id);
    await page.route(/\/audio\/samples\/signal-chime\.wav\?.*qa-network-walk=/, async route => {
      const tag = new URL(route.request().url()).searchParams.get('qa-network-walk') ?? '';
      attempted.push(tag);
      if (tag === 'first' && interrupted) return route.abort('internetdisconnected');
      const range = parseRangeHeader(route.request().headers().range ?? null, chime.length);
      const headers = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
      if (range.kind === 'unsatisfiable') return route.fulfill({ status: 416, headers: { ...headers, 'content-range': `bytes */${chime.length}` } });
      if (range.kind === 'partial') return route.fulfill({ status: 206, headers: { ...headers, 'content-range': `bytes ${range.start}-${range.end}/${chime.length}`, 'content-length': String(range.end - range.start + 1) }, body: chime.subarray(range.start, range.end + 1) });
      return route.fulfill({ status: 200, headers: { ...headers, 'content-length': String(chime.length) }, body: chime });
    });
    await page.setViewportSize({ width: 393, height: 720 });
    await page.goto(`/app/playlists/${seeded.playlistId}`);
    const first = page.getByRole('button', { name: `Play ${seeded.title}`, exact: true });
    await expect(first).toBeVisible();
    const audio = page.locator('audio').first();
    const mini = page.locator('.mmm-mini:visible');
    await expect(mini).toHaveCount(0);
    expect(attempted).toEqual([]);
    // No speculative loads, then an actual user selection and network failure.
    await first.click();
    await expect(mini).toContainText(seeded.neighbourTitle);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused && el.readyState >= 2 && el.currentTime > 0.05)).toBe(true);
    expect(attempted[0]).toBe('first');
    expect(attempted).toContain('next');
    await audio.evaluate(el => { (el as HTMLElement).dataset.networkWalkProbe = 'same'; });
    interrupted = false;
    const firstRequests = attempted.filter(tag => tag === 'first').length;
    await first.click();
    await expect(mini).toContainText(seeded.title);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused && el.readyState >= 2 && el.currentTime > 0.05)).toBe(true);
    expect(attempted.filter(tag => tag === 'first').length).toBeGreaterThan(firstRequests);
    await expect(audio).toHaveAttribute('data-network-walk-probe', 'same');
    await expect(audio).toHaveAttribute('src', /qa-network-walk=first/);
    await mini.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);
    await mini.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused)).toBe(true);
  } finally {
    for (const item of items) await prisma.fanPlaylistItem.update({ where: { id: item.id }, data: { url: item.url } });
    await prisma.$disconnect();
  }
});

// Chromium exposes Media Session but not an OS lock screen or a Bluetooth
// headset. Forward every registration to its native API and retain only the
// callback so the test can emulate a platform action at that boundary.
test('keyboard transport and Media Session actions operate on the same real queue', async ({ page, context }) => {
  const stamp = Date.now().toString(36);
  const member = await applySessionCookie(context, `e2e-media-session-${stamp}@ihype.test`, { profiles: [] });
  const seeded = await seedPlayableStation({ fanUserId: member.user.id, key: `media-session-${stamp}`, includeNeighbour: true });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const items = await prisma.fanPlaylistItem.findMany({ where: { playlistId: seeded.playlistId }, orderBy: { position: 'asc' } });
  const chime = readFileSync('public/audio/samples/signal-chime.wav');
  const requests: string[] = [];
  try {
    expect(items).toHaveLength(2);
    for (const [index, item] of items.entries()) {
      const url = new URL(item.url);
      url.searchParams.set('qa-session', index === 0 ? 'first' : 'next');
      await prisma.fanPlaylistItem.update({ where: { id: item.id }, data: { url: url.toString() } });
    }
    await context.addInitScript((accountId) => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      localStorage.setItem('ihype-data-saving-playback', '1');
      if (!localStorage.getItem(`ihype-global-media-player:${accountId}`)) localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
      const session = navigator.mediaSession;
      if (!session) return;
      const nativeRegister = session.setActionHandler.bind(session);
      const handlers = new Map<MediaSessionAction, MediaSessionActionHandler>();
      session.setActionHandler = (action, handler) => {
        nativeRegister(action, handler);
        if (handler) handlers.set(action, handler);
        else handlers.delete(action);
      };
      Object.defineProperty(window, '__qaInvokeMediaAction', {
        value: (details: MediaSessionActionDetails) => {
          const handler = handlers.get(details.action);
          if (!handler) throw new Error(`Media Session action not registered: ${details.action}`);
          handler(details);
        },
      });
    }, member.user.id);
    await page.route(/\/audio\/samples\/signal-chime\.wav\?.*qa-session=/, async route => {
      requests.push(new URL(route.request().url()).searchParams.get('qa-session') ?? '');
      const range = parseRangeHeader(route.request().headers().range ?? null, chime.length);
      const headers = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
      if (range.kind === 'unsatisfiable') return route.fulfill({ status: 416, headers: { ...headers, 'content-range': `bytes */${chime.length}` } });
      if (range.kind === 'partial') return route.fulfill({ status: 206, headers: { ...headers, 'content-range': `bytes ${range.start}-${range.end}/${chime.length}`, 'content-length': String(range.end - range.start + 1) }, body: chime.subarray(range.start, range.end + 1) });
      return route.fulfill({ status: 200, headers: { ...headers, 'content-length': String(chime.length) }, body: chime });
    });
    await page.setViewportSize({ width: 393, height: 600 });
    await page.goto(`/app/playlists/${seeded.playlistId}`);
    const first = page.getByRole('button', { name: `Play ${seeded.title}`, exact: true });
    const mini = page.locator('.mmm-mini:visible');
    const audio = page.locator('audio').first();
    await expect(first).toBeVisible();
    await expect(mini).toHaveCount(0);
    expect(await page.evaluate(() => navigator.mediaSession.metadata)).toBeNull();
    expect(requests).toEqual([]);
    await first.focus();
    await expect(first).toBeFocused();
    await page.keyboard.press('Space');
    await expect(mini).toContainText(seeded.title);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused && el.readyState >= 2)).toBe(true);
    await expect.poll(() => page.evaluate(() => ({ title: navigator.mediaSession.metadata?.title, state: navigator.mediaSession.playbackState }))).toEqual({ title: seeded.title, state: 'playing' });
    expect(requests).not.toContain('next');
    await audio.evaluate(el => { (el as HTMLElement).dataset.mediaSessionProbe = 'same'; });
    const invoke = (details: MediaSessionActionDetails) => page.evaluate(d => {
      (window as unknown as Window & { __qaInvokeMediaAction: (value: MediaSessionActionDetails) => void }).__qaInvokeMediaAction(d);
    }, details);
    await invoke({ action: 'pause' });
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => el.paused)).toBe(true);
    await expect.poll(() => page.evaluate(() => navigator.mediaSession.playbackState)).toBe('paused');
    const duration = await audio.evaluate((el: HTMLAudioElement) => el.duration);
    expect(duration).toBeGreaterThan(0);
    const target = duration / 2;
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement, seconds) => el.seekable.length > 0 && el.seekable.end(0) >= seconds, target)).toBe(true);
    await invoke({ action: 'seekto', seekTime: target });
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement, seconds) => el.paused && !el.seeking && Math.abs(el.currentTime - seconds) < 0.05, target)).toBe(true);
    await invoke({ action: 'play' });
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused)).toBe(true);
    await invoke({ action: 'nexttrack' });
    await expect(mini).toContainText(seeded.neighbourTitle);
    await expect(audio).toHaveAttribute('src', /qa-session=next/);
    await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.title)).toBe(seeded.neighbourTitle);
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused && el.readyState >= 2)).toBe(true);
    await invoke({ action: 'previoustrack' });
    await expect(mini).toContainText(seeded.title);
    await expect(audio).toHaveAttribute('src', /qa-session=first/);
    await expect.poll(() => page.evaluate(() => navigator.mediaSession.metadata?.title)).toBe(seeded.title);
    await expect(audio).toHaveAttribute('data-media-session-probe', 'same');
    await expect.poll(() => audio.evaluate((el: HTMLAudioElement) => !el.paused && el.readyState >= 2)).toBe(true);
    // Keyboard activation of the normal visible control remains independent
    // of the emulated platform action and updates the native session state.
    const pause = mini.getByRole('button', { name: 'Pause', exact: true });
    await pause.focus();
    await page.keyboard.press('Space');
    await expect.poll(() => page.evaluate(() => navigator.mediaSession.playbackState)).toBe('paused');
    await expect(mini.getByRole('button', { name: 'Play', exact: true })).toBeFocused();
  } finally {
    for (const item of items) await prisma.fanPlaylistItem.update({ where: { id: item.id }, data: { url: item.url } });
    await prisma.$disconnect();
  }
});
