import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { applySessionCookie, canSeedSession, databaseUrl, seedPlayableStation, seedSessionCookie } from './fixtures/session';

test.skip(!canSeedSession(), 'Needs Workerd scratch database and auth secret.');

test('artist radio plays its chosen track, extends only related eligible music with real ad breaks', async ({ context, page }) => {
  const stamp = Date.now().toString(36);
  const viewer = await applySessionCookie(context, `e2e-artist-radio-${stamp}@ihype.test`);
  const seed = await seedPlayableStation({ fanUserId: viewer.user.id, key: `artist-radio-${stamp}` });
  // seedSessionCookie uses one slug per owner/type, so three same-type
  // profiles on a single owner collapse to one upsert. Separate scratch
  // owners ensure these truly distinct eligibility boundaries.
  const excludedOwners = await Promise.all([0, 1, 2].map(i => seedSessionCookie(`e2e-artist-radio-other-${stamp}-${i}@ihype.test`)));
  const advertiser = await seedSessionCookie(`e2e-artist-radio-ad-${stamp}@ihype.test`, { advertiser: { companyName: 'Scratch Radio Sponsor', campaigns: [{
    title: `Scratch radio spot ${stamp}`, status: 'APPROVED', pricingModel: 'SPONSORSHIP', budgetCents: 2500, createdAt: new Date(), startsAt: new Date(Date.now()-1000), endsAt: new Date(Date.now()+86400000), authorizedAt: new Date(),
  }] } });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const hex = (value: string) => `0x${createHash('sha256').update(`${stamp}-${value}`).digest('hex').slice(0,32)}`;
  const city = `Radio City ${stamp}`;
  const spotTitle = `Scratch radio spot ${stamp}`;
  let adId = '';
  const titles = new Set<string>();
  const chosenTitle = `Selected radio track ${stamp}`;
  try {
    const seedAsset = await prisma.artistMediaAsset.findUniqueOrThrow({ where: { hexId: seed.trackHexId }, select: { profileId: true, storageUrl: true } });
    const related = await prisma.profile.findUniqueOrThrow({ where: { slug: seed.artistSlug.replace(/-artist$/, '-neighbour') }, select: { id: true } });
    expect(seedAsset.storageUrl).toContain('/audio/samples/signal-chime.wav');
    await prisma.profile.updateMany({ where: { id: { in: [seedAsset.profileId, related.id] } }, data: { city, stateRegion: 'ME', country: 'US', genres: ['Dream-pop'], verificationStatus: 'VERIFIED', discoverable: true } });
    await prisma.artistMediaAsset.update({ where: { hexId: seed.trackHexId }, data: { title: chosenTitle } });
    await prisma.artistMediaAsset.updateMany({ where: { profileId: related.id }, data: { title: `Related radio fixture ${stamp}` } });
    titles.add(chosenTitle); titles.add(`Related radio fixture ${stamp}`);
    // Same checked-in chime bytes, distinct approved scratch metadata rows.
    const more = Array.from({ length: 22 }, (_, i) => {
      const title = `Radio fixture ${stamp}-${i}`;
      titles.add(title);
      return { hexId: hex(`music-${i}`), title, originalFileName: 'signal-chime.wav', mimeType: 'audio/wav', fileSizeBytes: 1024,
        storageUrl: seedAsset.storageUrl, durationSecs: 120, profileId: i % 2 ? related.id : seedAsset.profileId, isPublished: true, publishAt: null,
        createdAt: new Date(Date.now()-i*1000) };
    });
    await prisma.artistMediaAsset.createMany({ data: more });
    // Use explicit unique fixture slugs instead of the helper's short
    // timestamp-like owner-ID prefix, which can collide across fast seeds.
    const excludedProfiles = await Promise.all(excludedOwners.map((owner, i) => prisma.profile.create({ data: {
      slug: `e2e-radio-excluded-${stamp}-${i}`, hexId: hex(`excluded-profile-${i}`), name: ['Unrelated distant act','Unrelated genre act','Unverified act'][i],
      type: 'ARTIST', ownerId: owner.user.id, discoverable: true, verificationStatus: i === 2 ? 'UNVERIFIED' : 'VERIFIED',
      city: i === 0 ? 'Other city' : city, stateRegion: 'ME', country: 'US', genres: i === 1 ? ['Country'] : ['Dream-pop'],
    }, select: { id: true, slug: true, verificationStatus: true, city: true, genres: true } })));
    expect(new Set(excludedProfiles.map(profile => profile.id)).size).toBe(3);
    for (let i = 0; i < excludedProfiles.length; i++) {
      const profile = excludedProfiles[i];
      expect(profile.verificationStatus).toBe(i === 2 ? 'UNVERIFIED' : 'VERIFIED');
      expect(profile.city).toBe(i === 0 ? 'Other city' : city);
      expect(profile.genres).toEqual(i === 1 ? ['Country'] : ['Dream-pop']);
      await prisma.artistMediaAsset.create({ data: { ...more[0], hexId: hex(`other-${i}`), profileId: profile.id, title: `Excluded radio fixture ${i}` } });
    }
    await prisma.artistMediaAsset.createMany({ data: [
      { ...more[0], hexId: hex('held'), title: 'Unreleased radio fixture', isPublished: false },
      { ...more[0], hexId: hex('future'), title: 'Future radio fixture', publishAt: new Date(Date.now()+86400000) },
      { ...more[0], hexId: hex('missing'), title: 'Missing radio audio', storageUrl: null },
    ] });
    const ad = await prisma.ad.findFirstOrThrow({ where: { advertiserId: advertiser.user.id, title: spotTitle } });
    adId = ad.id;
    await prisma.ad.update({ where: { id: ad.id }, data: { audioUrl: seedAsset.storageUrl, audioDurationSecs: 15, scope: 'LOCAL' } });
    await context.addInitScript((accountId) => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      const radioStage = sessionStorage.getItem('artistRadioTestStage') === 'radio';
      localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: radioStage ? 'off' : 'one', isAutoplay: radioStage }));
      // Exercise the actual callback registered with the native Media Session,
      // not a simulated platform lock-screen or a mocked audio element.
      const session = navigator.mediaSession;
      if (!session) return;
      const nativeRegister = session.setActionHandler.bind(session);
      const handlers = new Map<MediaSessionAction, MediaSessionActionHandler>();
      session.setActionHandler = (action, handler) => {
        nativeRegister(action, handler);
        if (handler) handlers.set(action, handler);
        else handlers.delete(action);
      };
      Object.defineProperty(window, '__qaRadioMediaAction', {
        value: (details: MediaSessionActionDetails) => {
          const handler = handlers.get(details.action);
          if (!handler) throw new Error(`Media Session action not registered: ${details.action}`);
          handler(details);
        },
      });
    }, viewer.user.id);
    await page.setViewportSize({ width: 393, height: 852 });
    await page.goto(`/app/tracks/${seed.trackHexId}`);
    const start = page.getByRole('button', { name: 'Artist radio', exact: true });
    await expect(start).toBeVisible();
    const rect = await start.boundingBox();
    expect(rect!.height).toBeGreaterThanOrEqual(44);
    expect(rect!.width).toBeGreaterThanOrEqual(44);
    await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
    const requested: string[] = [];
    page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/radio')) requested.push(new URL(request.url()).pathname); });
    // Direct playback is still separate, and a failed radio request must
    // not interrupt the audible song or replace its queue.
    await page.getByRole('button', { name: `Play ${chosenTitle}`, exact: true }).click();
    const mini = page.locator('.mmm-mini:visible');
    const audio = page.locator('audio').first();
    await expect(mini.locator('.mmm-mini-title')).toHaveText(chosenTitle);
    await expect.poll(() => audio.evaluate(el => !(el as HTMLAudioElement).paused && (el as HTMLAudioElement).readyState >= 2)).toBe(true);
    const radioPath = (url: URL) => url.pathname === '/api/radio/artist';
    await page.route(radioPath, route => route.fulfill({ status: 503, body: '{}' }));
    await start.click();
    await expect(page.getByText('Artist radio could not be loaded. Try again.')).toBeVisible();
    await expect(mini.locator('.mmm-mini-title')).toHaveText(chosenTitle);
    await expect.poll(() => audio.evaluate(el => !(el as HTMLAudioElement).paused)).toBe(true);
    await page.unroute(radioPath);
    // Separate real cold radio journey from the repeating direct-track probe;
    // the short signal-chime is only 0.95s, not a fabricated long recording.
    await page.evaluate(() => sessionStorage.setItem('artistRadioTestStage', 'radio'));
    await page.reload();
    await expect(start).toBeVisible();
    await expect(mini).toHaveCount(0);
    const firstRead = page.waitForResponse(response => new URL(response.url()).pathname === '/api/radio/artist');
    await start.click();
    const first = await firstRead;
    expect(first.ok()).toBe(true);
    const firstRows = (await first.json()).tracks as { id: string; hexId: string; title: string; adClipId?: string; adPlayToken?: string }[];
    const firstMusic = firstRows.filter(row => !row.adClipId);
    expect(firstMusic).toHaveLength(20);
    expect(firstMusic[0].hexId).toBe(seed.trackHexId);
    expect(firstMusic.every(row => titles.has(row.title))).toBe(true);
    expect(firstRows[0].adClipId).toBeFalsy(); expect(firstRows.at(-1)?.adClipId).toBeFalsy();
    expect(firstRows.some(row => row.adClipId === `mkt_${adId}` && !!row.adPlayToken)).toBe(true);
    expect(new Set(firstRows.map(row => row.hexId)).size).toBe(firstRows.length);
    await expect(mini.locator('.mmm-mini-title')).toHaveText(chosenTitle);
    await expect.poll(() => audio.evaluate(el => !(el as HTMLAudioElement).paused && (el as HTMLAudioElement).readyState >= 2)).toBe(true);
    // Select the last real music item then reach its natural end; extension
    // must use the same artist, not general radio, and carry real interior ads.
    await mini.locator('.mmm-mini-open').click();
    const full = page.getByRole('dialog', { name: 'Now playing' });
    await full.getByRole('tab', { name: /Up next/ }).click();
    // Hold an actual eligible tail page after the server responds. Native
    // pause on an already-ended track must still cancel the outstanding
    // request, not silently replace the paused track when that page arrives.
    let releaseTail!: () => void;
    const tailRelease = new Promise<void>(resolve => { releaseTail = resolve; });
    let tailReady!: () => void;
    const heldTail = new Promise<void>(resolve => { tailReady = resolve; });
    const isTail = (url: URL) => url.pathname === '/api/radio/artist' && url.searchParams.has('exclude');
    await page.route(isTail, async route => {
      const upstream = await route.fetch();
      expect(upstream.ok()).toBe(true);
      const eligible = (await upstream.json()).tracks.filter((row: { adClipId?: string }) => !row.adClipId);
      expect(eligible).toHaveLength(4);
      tailReady();
      await tailRelease;
      await route.fulfill({ response: upstream }).catch(() => undefined);
    });
    await full.getByRole('region', { name: 'Up next' }).getByRole('button').filter({ has: page.getByText(firstMusic.at(-1)!.title, { exact: true }) }).click();
    await expect(full.getByRole('heading', { name: firstMusic.at(-1)!.title })).toBeVisible();
    await expect.poll(() => audio.evaluate(el => !(el as HTMLAudioElement).paused && (el as HTMLAudioElement).readyState >= 2)).toBe(true);
    await audio.evaluate(el => { const a = el as HTMLAudioElement; a.currentTime = Math.max(0,a.duration-0.15); });
    await heldTail;
    await expect.poll(() => audio.evaluate(el => (el as HTMLAudioElement).paused)).toBe(true);
    try {
      const cancelled = page.waitForEvent('requestfailed', { predicate: request => isTail(new URL(request.url())) });
      await page.evaluate(() => (window as unknown as Window & { __qaRadioMediaAction: (details: MediaSessionActionDetails) => void }).__qaRadioMediaAction({ action: 'pause' }));
      // Release the intercepted upstream after the cancellation call. Some
      // browsers settle requestfailed only when their route handler unwinds.
      releaseTail();
      await cancelled;
      await expect(full.getByRole('heading', { name: firstMusic.at(-1)!.title })).toBeVisible();
      await expect(full.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    } finally {
      releaseTail();
      await page.unroute(isTail);
    }
    // A deliberate replay can still finish naturally and extend the same
    // radio source, retaining the original real-ad and eligibility proof.
    const extendedRead = page.waitForResponse(response => isTail(new URL(response.url())));
    await full.getByRole('button', { name: 'Play', exact: true }).click();
    const extended = await extendedRead;
    expect(extended.ok()).toBe(true);
    const rest = (await extended.json()).tracks as typeof firstRows;
    const restMusic = rest.filter(row => !row.adClipId);
    expect(restMusic).toHaveLength(4);
    expect(restMusic.every(row => titles.has(row.title) && !firstMusic.some(old => old.hexId === row.hexId))).toBe(true);
    expect(rest[0].adClipId).toBeFalsy(); expect(rest.at(-1)?.adClipId).toBeFalsy();
    expect(rest.some(row => row.adClipId === `mkt_${adId}` && !!row.adPlayToken)).toBe(true);
    await expect(full.getByRole('heading', { name: restMusic[0].title })).toBeVisible();
    expect(requested).toEqual(['/api/radio/artist','/api/radio/artist','/api/radio/artist','/api/radio/artist']);
    // The actual artist pane exposes the same deliberate action; direct Play
    // is unchanged, and no radio is started merely by opening the page.
    await page.goto(`/app/artists/${seed.artistSlug}`);
    await expect(page.getByRole('button', { name: 'Artist radio', exact: true })).toBeVisible();
    expect((await context.request.get(`/api/radio/artist?artist=${excludedProfiles[2].slug}`)).status()).toBe(404);
    expect(requested).toEqual(['/api/radio/artist','/api/radio/artist','/api/radio/artist','/api/radio/artist']);
  } finally {
    if (adId) {
      await prisma.adImpression.deleteMany({ where: { adId } });
      await prisma.ad.delete({ where: { id: adId } });
    }
    await prisma.$disconnect();
  }
});
