import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { applySessionCookie, canSeedSession, databaseUrl, seedPlayableStation, seedSessionCookie } from './fixtures/session';

test.skip(!canSeedSession(), 'Needs Workerd scratch DB and auth secret.');

test('nearby public city anchors expand Local, without disclosing coordinates', async ({ context, page }) => {
  const viewer = await applySessionCookie(context, 'e2e-local-scene-fan@ihype.test');
  const seeded = await seedPlayableStation({ fanUserId: viewer.user.id, key: 'local-scene' });
  const venue = await seedSessionCookie('e2e-local-scene-venue@ihype.test', { profiles: [{ type: 'VENUE', name: 'E2E Neighbor Venue', verified: true }] });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  try {
    await prisma.profile.update({ where: { slug: seeded.artistSlug }, data: { city: 'South Portland', stateRegion: 'ME', country: 'US', verificationStatus: 'VERIFIED' } });
    await prisma.profile.update({ where: { id: venue.profiles[0].id }, data: { city: 'South Portland', stateRegion: 'ME', country: 'US', latitude: 43.63, longitude: -70.26, discoverable: true } });
    await prisma.artistMediaAsset.update({ where: { hexId: seeded.trackHexId }, data: { createdAt: new Date() } });
  } finally { await prisma.$disconnect(); }
  await context.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
  await page.setViewportSize({ width: 320, height: 852 });
  await page.setExtraHTTPHeaders({ 'cf-ipcity': 'Portland', 'cf-region-code': 'ME', 'cf-ipcountry': 'US', 'cf-iplatitude': '43.66', 'cf-iplongitude': '-70.25' });
  await page.goto('/app/music/discover');
  const feed = page.getByRole('region', { name: 'Your local scene' });
  await expect(feed.getByText(/approximate 40-mile area/)).toBeVisible();
  await expect(feed.getByRole('link', { name: /E2E Neighbor Venue/ })).toBeVisible();
  await expect(feed.getByRole('link', { name: /E2E Station Artist/ }).first()).toBeVisible();
  await expect(feed.getByRole('link', { name: 'Explore the map' })).toHaveAttribute('href', '/app/map');
  await expect(feed.getByRole('link', { name: 'Explore wider radio' })).toHaveCount(0);
  await expect(feed.getByRole('button', { name: 'Invite a band or venue' })).toHaveCount(0);
  const hype = feed.getByRole('button', { name: /Hype this E2E Neighbor Venue/i });
  await expect(hype).toBeVisible();
  const box = await hype.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const data = await page.evaluate(async () => {
    const [list, tracks] = await Promise.all([fetch('/api/stations').then(r => r.json()), fetch('/api/stations/local/tracks?limit=50').then(r => r.json())]);
    return { list, tracks };
  });
  expect(data.list.stations.find((station: { slug: string }) => station.slug === 'local').trackCount).toBeGreaterThan(0);
  expect(data.tracks.tracks.some((track: { hexId: string }) => track.hexId === seeded.trackHexId)).toBe(true);
  expect(JSON.stringify(data)).not.toMatch(/latitude|longitude/);
  // No edge geography and no broad profile: the fan gets an honest empty
  // state, never an arbitrary Portland default.
  await applySessionCookie(context, 'e2e-local-scene-without-location@ihype.test');
  await page.setExtraHTTPHeaders({});
  await page.goto('/app/music/discover');
  await expect(feed.getByText(/Local area unavailable/)).toBeVisible();
  await expect(feed.getByRole('button', { name: 'Play local music' })).toHaveCount(0);
  await expect(feed.getByText('No eligible public content in this area yet.')).toHaveCount(0);
  await expect(feed.getByRole('link', { name: 'Explore wider radio' })).toHaveAttribute('href', '/app/music/radio');
  await expect(feed.getByRole('link', { name: 'Find shows on the map' })).toHaveAttribute('href', '/app/map?layer=events');
  await expect(feed.getByRole('button', { name: 'Invite a band or venue' })).toBeVisible();
});

test('station summaries and paginated music exclude released null and empty storage URLs', async ({ context }) => {
  const stamp = Date.now().toString(36);
  const viewer = await applySessionCookie(context, `e2e-station-url-${stamp}@ihype.test`);
  // This is the checked-in signal-chime fixture already used by the playback
  // journeys. The two extra records below contain metadata only, never audio.
  const seeded = await seedPlayableStation({ fanUserId: viewer.user.id, key: `station-url-${stamp}` });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const metadataHexIds = ['null', 'empty'].map((kind) =>
    `0x${createHash('sha256').update(`station-url-${stamp}-${kind}`).digest('hex').slice(0, 32)}`);
  const slugs = ['for-you', 'friends', 'local', 'new', 'dream-pop'];
  type Summary = { slug: string; trackCount: number | null };
  type Track = { hexId: string; id: string; mediaUrl: string | null; adClipId?: string; radioSource?: { kind: string; slug: string; nextCursor: string | null } };
  type TrackPage = { tracks: Track[]; nextCursor: string | null };

  async function summaries(): Promise<Summary[]> {
    const response = await context.request.get('/api/stations');
    expect(response.ok()).toBe(true);
    return (await response.json()).stations;
  }

  async function trackPage(slug: string, limit: number, cursor?: string): Promise<TrackPage> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    const response = await context.request.get(`/api/stations/${slug}/tracks?${params}`);
    expect(response.ok()).toBe(true);
    return response.json();
  }

  try {
    const source = await prisma.artistMediaAsset.findUniqueOrThrow({
      where: { hexId: seeded.trackHexId },
      select: { profileId: true, storageUrl: true },
    });
    expect(source.storageUrl).toContain('/audio/samples/signal-chime.wav');
    // seedPlayableStation already gives the first artist a HYPE and gives the
    // listener the same authored city. Follow that artist too, so the same
    // otherwise-eligible rows qualify for every computed station kind.
    await prisma.follow.upsert({
      where: { followerId_followeeProfileId: { followerId: viewer.user.id, followeeProfileId: source.profileId } },
      create: { followerId: viewer.user.id, followeeProfileId: source.profileId },
      update: {},
    });
    await prisma.artistMediaAsset.update({
      where: { hexId: seeded.trackHexId },
      data: { createdAt: new Date(Date.now() - 60_000) },
    });
    const before = await summaries();

    await prisma.artistMediaAsset.createMany({
      data: metadataHexIds.map((hexId, index) => ({
        hexId, title: `E2E metadata only ${index}`, originalFileName: 'not-stored.wav',
        mimeType: 'audio/wav', fileSizeBytes: 0, isPublished: true, publishAt: null,
        storageUrl: index === 0 ? null : '', storageKey: null, fileDataBase64: null,
        profileId: source.profileId, createdAt: new Date(),
      })),
    });

    const after = await summaries();
    for (const slug of slugs) {
      const count = after.find((row) => row.slug === slug)?.trackCount;
      if (count == null) throw new Error(`Unknown station count: ${slug}`);
      expect(count, `${slug} has its playable fixture`).toBeGreaterThan(0);
      expect(count, `${slug} must not count unavailable metadata`).toBe(before.find((row) => row.slug === slug)?.trackCount);

      // Walk the public API's actual cursor pages, not another Prisma query.
      // Paid ad slots aren't music rows and must never affect the summary or
      // cursor, so remove only those explicit ad entries before counting.
      const music: Track[] = [];
      const seenCursors = new Set<string>();
      let cursor: string | undefined;
      do {
        const result = await trackPage(slug, 50, cursor);
        expect(result.tracks.every(track => track.radioSource?.kind === 'station' && track.radioSource.slug === slug && track.radioSource.nextCursor === result.nextCursor)).toBe(true);
        music.push(...result.tracks.filter((track) => !track.adClipId));
        cursor = result.nextCursor ?? undefined;
        if (cursor) {
          expect(seenCursors.has(cursor), `${slug} repeated a music cursor`).toBe(false);
          seenCursors.add(cursor);
          expect(seenCursors.size).toBeLessThan(50);
        }
      } while (cursor);
      expect(music).toHaveLength(count);
      expect(new Set(music.map((track) => track.id)).size).toBe(music.length);
      expect(music.every((track) => Boolean(track.mediaUrl))).toBe(true);
      expect(music.map((track) => track.hexId)).toContain(seeded.trackHexId);
      for (const missing of metadataHexIds) expect(music.map((track) => track.hexId)).not.toContain(missing);
    }

    // The new account only follows/hypes this artist. Two unavailable rows
    // must not consume a single-track page or falsely advertise another page.
    for (const slug of ['for-you', 'friends']) {
      const result = await trackPage(slug, 1);
      expect(result.tracks).toHaveLength(1);
      expect(result.tracks[0]).toMatchObject({ hexId: seeded.trackHexId, mediaUrl: source.storageUrl });
      expect(result.nextCursor).toBeNull();
    }
  } finally {
    await prisma.artistMediaAsset.deleteMany({ where: { hexId: { in: metadataHexIds } } });
    await prisma.$disconnect();
  }
});

test('cold radio offers the known playable station without silently choosing an empty filter', async ({ context, page }) => {
  const key = Date.now().toString(36);
  const seedFan = await applySessionCookie(context, `e2e-radio-seed-${key}@ihype.test`);
  await seedPlayableStation({ fanUserId: seedFan.user.id, key: `cold-radio-${key}` });
  await applySessionCookie(context, `e2e-radio-cold-${key}@ihype.test`, { profiles: [] });
  await context.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
  await page.setViewportSize({ width: 320, height: 600 });
  const response = await page.request.get('/api/stations');
  expect(response.ok()).toBe(true);
  const { stations } = await response.json() as { stations: { slug: string; trackCount: number | null }[] };
  expect(stations.find(station => station.slug === 'for-you')?.trackCount).toBe(0);
  const first = stations.find(station => station.trackCount !== null && station.trackCount > 0);
  expect(first).toBeDefined();
  const requests: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/stations\/[^/]+\/tracks$/.test(path)) requests.push(path);
  });
  await page.goto('/app/music/radio');
  const category = page.getByRole('combobox', { name: 'Station category' });
  await category.selectOption('history');
  await expect(category).toHaveValue('history');
  await expect(page.locator('.mmm-station:visible')).toHaveCount(0);
  await expect(page.getByText(/For you fills as local artists upload/)).toBeVisible();
  const start = page.getByRole('button', { name: 'Play available radio', exact: true });
  await expect(start).toBeEnabled();
  const box = await start.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(requests).toEqual([]);
  await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
  const tracks = page.waitForResponse(result => new URL(result.url()).pathname === `/api/stations/${first!.slug}/tracks`);
  await start.click();
  const read = await tracks;
  expect(read.ok()).toBe(true);
  const body = await read.json() as { tracks: { title: string; mediaUrl: string | null; adClipId?: string }[] };
  const track = body.tracks.find(row => row.mediaUrl);
  expect(track).toBeDefined();
  expect(track!.adClipId).toBeFalsy();
  await expect(page.locator('.mmm-mini:visible .mmm-mini-title')).toHaveText(track!.title);
  expect(requests).toEqual([`/api/stations/${first!.slug}/tracks`]);
  await expect(category).toHaveValue('history');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('charts and recommendations omit metadata-only tracks while saved membership stays readable', async ({ context, page }) => {
  const stamp = Date.now().toString(36);
  const viewer = await applySessionCookie(context, `e2e-playable-catalog-${stamp}@ihype.test`);
  const key = `playable-catalog-${stamp}`;
  const seeded = await seedPlayableStation({ fanUserId: viewer.user.id, key });
  const neighbourSlug = `e2e-station-${key}-neighbour`;
  const genre = `E2E catalog ${stamp}`;
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  try {
    const artist = await prisma.profile.update({ where: { slug: seeded.artistSlug }, data: { genres: [genre] } });
    const neighbour = await prisma.profile.update({ where: { slug: neighbourSlug }, data: { genres: [genre] } });
    const blankTitle = `E2E unavailable audio ${stamp}`;
    const rows = await Promise.all([null, ''].map((storageUrl, index) => prisma.artistMediaAsset.create({
      data: {
        hexId: `0x-playable-catalog-${stamp}-${index}`,
        profileId: artist.id, title: `${blankTitle} ${index}`,
        originalFileName: 'metadata-only.wav', mimeType: 'audio/wav',
        fileSizeBytes: 0, storageUrl, isPublished: true,
      },
    })));
    await prisma.seed.createMany({ data: rows.map(row => ({ userId: viewer.user.id, mediaId: row.id, action: 'hype' })) });
    // Metadata-only newer row must never mask this neighbour's genuine earlier release.
    await prisma.artistMediaAsset.create({
      data: {
        hexId: `0x-playable-neighbour-${stamp}`, profileId: neighbour.id,
        title: `E2E neighbour unavailable ${stamp}`, originalFileName: 'metadata-only.wav',
        mimeType: 'audio/wav', fileSizeBytes: 0, storageUrl: '', isPublished: true,
        createdAt: new Date(Date.now() + 1000),
      },
    });
    await prisma.fanFavoriteMedia.create({ data: {
      userId: viewer.user.id, mediaId: rows[1].hexId, title: blankTitle, artistName: artist.name, url: '',
    } });
    await prisma.fanPlaylistItem.create({ data: {
      playlistId: seeded.playlistId, mediaId: rows[1].hexId, title: blankTitle, artistName: artist.name, url: '', position: 1,
    } });
    const chartRead = await page.request.get(`/api/charts?dataset=genre&genre=${encodeURIComponent(genre)}`);
    expect(chartRead.ok()).toBe(true);
    const chart = await chartRead.json();
    expect(chart.genres).toContain(genre);
    expect(chart.rows).toEqual([expect.objectContaining({ title: seeded.title })]);
    const recommendRead = await page.request.get('/api/recommend');
    expect(recommendRead.ok()).toBe(true);
    const recommended = await recommendRead.json();
    expect(recommended.ready).toBe(true);
    expect(recommended.tracks).toContainEqual(expect.objectContaining({ artistSlug: neighbourSlug, title: seeded.neighbourTitle }));
    expect(recommended.tracks.every((row: { mediaUrl: string | null }) => Boolean(row.mediaUrl))).toBe(true);
    await context.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
    await page.setViewportSize({ width: 320, height: 600 });
    await page.goto('/app/music/playlists');
    const liked = page.locator('.mmm-row:visible').filter({ hasText: blankTitle });
    await expect(liked).toHaveCount(1);
    await expect(liked).toContainText('Audio unavailable');
    await expect(liked).not.toHaveRole('button');
    await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
    await page.goto(`/app/playlists/${seeded.playlistId}`);
    // Wait for the real committed pane, not Next's hidden S:0 stream staging
    // copy (the failed trace showed one visible row and one staged duplicate).
    const pane = page.locator('.mmm-show:visible');
    await expect(pane).toHaveCount(1);
    const savedRows = pane.locator('.profile-release-entry:visible');
    await expect(savedRows).toHaveCount(2);
    const unavailable = savedRows.filter({ hasText: blankTitle });
    await expect(unavailable).toHaveCount(1);
    await expect(unavailable.getByText('Audio unavailable', { exact: true })).toBeVisible();
    await expect(unavailable.getByRole('button', { name: new RegExp('Play ' + blankTitle) })).toHaveCount(0);
    await pane.getByRole('button', { name: new RegExp('Play ' + seeded.title) }).click();
    await expect(page.locator('.mmm-mini:visible .mmm-mini-title')).toHaveText(seeded.title);
    await expect(page.locator('.mmm-playlist-items li')).toHaveCount(2);
  } finally {
    await prisma.$disconnect();
  }
});

test('an empty known scene offers deliberate wider listening and a public invitation without interrupting playback', async ({ context, page }) => {
  const stamp = Date.now().toString(36);
  const seedFan = await applySessionCookie(context, `e2e-empty-scene-seed-${stamp}@ihype.test`);
  await seedPlayableStation({ fanUserId: seedFan.user.id, key: `empty-scene-${stamp}` });
  const emptyFan = await applySessionCookie(context, `e2e-empty-scene-fan-${stamp}@ihype.test`, { profiles: [] });
  await context.addInitScript((accountId) => {
    localStorage.setItem('ihype_cookie_consent', 'accepted');
    localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
    localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
    // Capture only the OS boundary: no external recipient, message, or
    // clipboard write is made by this test.
    Object.defineProperty(navigator, 'share', {
      configurable: true,
      value: async (value: ShareData) => { (window as Window & { sceneShare?: ShareData }).sceneShare = value; },
    });
  }, emptyFan.user.id);
  const city = `Scratch Empty ${stamp}`;
  // A genuine city-only area with no eligible public fixture in that city.
  // No GPS or geocoding is requested or provided.
  await page.setExtraHTTPHeaders({ 'cf-ipcity': city, 'cf-region-code': 'ME', 'cf-ipcountry': 'US' });
  await page.setViewportSize({ width: 320, height: 600 });
  const requests: string[] = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (/^\/api\/stations\/[^/]+\/tracks$/.test(path) || path === '/api/referral') requests.push(path);
  });
  await page.goto('/app/music/discover');
  const scene = page.getByRole('region', { name: 'Your local scene' });
  await expect(scene.getByText(`Around ${city}, ME · city only, wider location unavailable.`)).toBeVisible();
  await expect(scene.getByText('No eligible public content in this area yet.')).toBeVisible();
  await expect(scene.locator('.local-scene-card')).toHaveCount(0);
  await expect(scene.getByText(/Local area unavailable|could not be loaded/)).toHaveCount(0);
  const radio = scene.getByRole('link', { name: 'Explore wider radio' });
  const shows = scene.getByRole('link', { name: 'Find shows on the map' });
  const invite = scene.getByRole('button', { name: 'Invite a band or venue' });
  for (const target of [radio, shows, invite]) {
    await target.scrollIntoViewIfNeeded();
    const rect = await target.boundingBox();
    expect(rect!.width).toBeGreaterThanOrEqual(44);
    expect(rect!.height).toBeGreaterThanOrEqual(44);
    expect(rect!.x).toBeGreaterThanOrEqual(0);
    expect(rect!.x + rect!.width).toBeLessThanOrEqual(320);
    const fit = await target.evaluate(element => ({ x: element.scrollWidth - element.clientWidth, y: element.scrollHeight - element.clientHeight }));
    expect(fit.x).toBeLessThanOrEqual(1);
    expect(fit.y).toBeLessThanOrEqual(1);
  }
  await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
  expect(requests).toEqual([]);
  await invite.click();
  await expect.poll(() => page.evaluate(() => (window as Window & { sceneShare?: ShareData }).sceneShare)).toEqual({
    title: 'Join iHYPE and grow your local music scene', url: 'https://ihype.org/register',
  });
  expect(requests).toEqual([]);
  await expect(page).toHaveURL(/\/app\/music\/discover$/);
  await scene.getByRole('button', { name: 'Play local music' }).click();
  await expect(scene.getByText('No playable local tracks yet.')).toBeVisible();
  await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
  expect(requests).toEqual(['/api/stations/local/tracks']);
  await radio.click();
  await expect(page).toHaveURL(/\/app\/music\/radio$/);
  expect(requests).toEqual(['/api/stations/local/tracks']);
  await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
  const category = page.getByRole('combobox', { name: 'Station category' });
  await category.selectOption('new');
  const read = page.waitForResponse(result => new URL(result.url()).pathname === '/api/stations/new/tracks');
  await page.locator('.mmm-station:visible').getByText('New this week', { exact: true }).click();
  expect((await read).ok()).toBe(true);
  const mini = page.locator('.mmm-mini:visible');
  await expect(mini).toHaveCount(1);
  const audio = page.locator('audio').first();
  await expect.poll(() => audio.evaluate(el => !(el as HTMLAudioElement).paused && (el as HTMLAudioElement).readyState >= 2)).toBe(true);
  await audio.evaluate(el => { (el as HTMLAudioElement).dataset.emptySceneProbe = 'same-audio'; });
  const playingTitle = await mini.locator('.mmm-mini-title').innerText();
  const section = page.getByRole('button', { name: /Sections in MUSIC:/i });
  await section.click();
  await page.getByRole('tab', { name: 'Discover', exact: true }).click();
  await expect(scene.getByText('No eligible public content in this area yet.')).toBeVisible();
  await expect(mini.locator('.mmm-mini-title')).toHaveText(playingTitle);
  await expect(audio).toHaveAttribute('data-empty-scene-probe', 'same-audio');
  await shows.click();
  await expect(page).toHaveURL(/\/app\/map\?layer=events$/);
  await expect(mini.locator('.mmm-mini-title')).toHaveText(playingTitle);
  await expect(audio).toHaveAttribute('data-empty-scene-probe', 'same-audio');
  await expect.poll(() => audio.evaluate(el => !(el as HTMLAudioElement).paused && (el as HTMLAudioElement).readyState >= 2)).toBe(true);
  expect(requests).toEqual(['/api/stations/local/tracks', '/api/stations/new/tracks']);
});

// One tap directly at the first unfiltered Listen entry, using actual local
// records and the existing checked-in signal chime, not a mocked station.
test('instant local listening plays the actual queue and leaves existing playback alone', async ({ context, page }) => {
  const stamp = Date.now().toString(36);
  const viewer = await applySessionCookie(context, `e2e-instant-local-${stamp}@ihype.test`);
  const seeded = await seedPlayableStation({ fanUserId: viewer.user.id, key: `instant-${stamp}`, includeNeighbour: true });
  const city = `Scratch Local ${stamp}`;
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const titles = [`Instant first ${stamp}`, `Instant next ${stamp}`];
  try {
    const artists = await prisma.profile.findMany({ where: { slug: { in: [seeded.artistSlug, seeded.artistSlug.replace(/-artist$/, '-neighbour')] } }, select: { id: true, slug: true } });
    expect(artists).toHaveLength(2);
    for (const artist of artists) {
      const first = artist.slug === seeded.artistSlug;
      await prisma.profile.update({ where: { id: artist.id }, data: { city, hypeCount: first ? 20 : 10, verificationStatus: 'VERIFIED' } });
      await prisma.artistMediaAsset.updateMany({ where: { profileId: artist.id }, data: { title: titles[first ? 0 : 1] } });
    }
    await prisma.profile.updateMany({ where: { ownerId: viewer.user.id, type: 'LISTENER' }, data: { city } });
  } finally { await prisma.$disconnect(); }
  await context.addInitScript((accountId) => {
    localStorage.setItem('ihype_cookie_consent', 'accepted');
    localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'off', isAutoplay: false }));
  }, viewer.user.id);
  await page.setViewportSize({ width: 320, height: 600 });
  const requests: string[] = [];
  page.on('request', req => { const path = new URL(req.url()).pathname; if (/^\/api\/stations\/[^/]+\/tracks$/.test(path)) requests.push(path); });
  await page.goto('/app/music/discover');
  const scene = page.getByRole('region', { name: 'Your local scene' });
  const play = scene.getByRole('button', { name: 'Play local music' });
  await expect(play).toBeVisible();
  const box = await play.boundingBox();
  expect(box!.height).toBeGreaterThanOrEqual(44);
  expect(box!.width).toBeGreaterThanOrEqual(44);
  await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
  expect(requests).toEqual([]);
  // Hold a real eligible station response at the network boundary, then
  // leave the pane. A late answer must not start music on the map.
  let releaseResponse!: () => void;
  const release = new Promise<void>(resolve => { releaseResponse = resolve; });
  let responseReady!: () => void;
  const ready = new Promise<void>(resolve => { responseReady = resolve; });
  await page.route('**/api/stations/local/tracks', async route => {
    const response = await route.fetch();
    responseReady();
    await release;
    await route.fulfill({ response }).catch(() => undefined); // caller canceled on navigation
  });
  await play.click();
  await ready;
  await expect(scene.getByRole('button', { name: 'Loading…' })).toBeDisabled();
  await scene.getByRole('link', { name: 'Explore the map' }).click();
  await expect(page).toHaveURL(/\/app\/map$/);
  releaseResponse();
  await page.unroute('**/api/stations/local/tracks');
  await page.getByRole('link', { name: 'Listen', exact: true }).click();
  await expect(page).toHaveURL(/\/app\/music\/discover$/);
  await expect(play).toBeVisible();
  await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
  // A fault does not silently broaden the search or claim an empty station.
  await page.route('**/api/stations/local/tracks', route => route.fulfill({ status: 503, body: '{}' }));
  await play.click();
  await expect(scene.getByText('Local radio could not be loaded. Try again.')).toBeVisible();
  await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
  await page.unroute('**/api/stations/local/tracks');
  const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/stations/local/tracks');
  await play.click();
  const actual = await response;
  expect(actual.ok()).toBe(true);
  const tracks = (await actual.json()).tracks.filter((row: { adClipId?: string }) => !row.adClipId);
  expect(tracks.map((row: { title: string }) => row.title)).toEqual(titles);
  const mini = page.locator('.mmm-mini:visible');
  await expect(mini.locator('.mmm-mini-title')).toHaveText(titles[0]);
  const audio = page.locator('audio').first();
  await expect.poll(() => audio.evaluate(el => !(el as HTMLAudioElement).paused && (el as HTMLAudioElement).readyState >= 2)).toBe(true);
  await expect(play).toHaveCount(0);
  // The real HTML audio reaches ended and the existing queue advances. No
  // synthetic event, no other station lookup, no setting change.
  await audio.evaluate(el => { const a = el as HTMLAudioElement; a.currentTime = Math.max(0, a.duration - 0.15); });
  await expect(mini.locator('.mmm-mini-title')).toHaveText(titles[1]);
  await expect.poll(() => audio.evaluate(el => !(el as HTMLAudioElement).paused && (el as HTMLAudioElement).readyState >= 2)).toBe(true);
  expect(requests).toEqual(['/api/stations/local/tracks', '/api/stations/local/tracks', '/api/stations/local/tracks']);
});


test('Tonight’s shows shows only upcoming same-local-date eligible events, without extra feed requests', async ({ context, page }) => {
  const stamp = Date.now().toString(36);
  const viewer = await applySessionCookie(context, `e2e-tonight-${stamp}@ihype.test`);
  const host = await seedSessionCookie(`e2e-tonight-host-${stamp}@ihype.test`, { profiles: [{ type: 'VENUE', name: 'Tonight scratch venue', verified: true }] });
  const city = `Tonight Scratch ${stamp}`;
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const now = new Date();
  const starts = new Date(now.getTime() + 30 * 60_000);
  const zone = ['America/New_York', 'America/Los_Angeles', 'Europe/Paris', 'Asia/Tokyo'].find(timeZone => {
    const date = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' });
    return date.format(now) === date.format(starts);
  })!;
  try {
    await db.profile.update({ where: { id: host.profiles[0].id }, data: { city, stateRegion: 'ME', country: 'US', discoverable: true } });
    const common = { creatorId: host.user.id, venueProfileId: host.profiles[0].id, timeZone: zone, status: 'SCHEDULED' as const, moderationStatus: 'APPROVED' as const, isTicketed: false, tags: [] };
    await db.show.createMany({ data: [
      { ...common, slug: `tonight-${stamp}`, title: `Tonight show ${stamp}`, startsAt: starts },
      { ...common, slug: `tomorrow-${stamp}`, title: `Tomorrow show ${stamp}`, startsAt: new Date(now.getTime() + 48 * 3600_000) },
      { ...common, slug: `canceled-${stamp}`, title: `Canceled show ${stamp}`, startsAt: starts, canceledAt: now },
      { ...common, slug: `held-${stamp}`, title: `Held show ${stamp}`, startsAt: starts, moderationStatus: 'PENDING' },
    ] });
    await context.addInitScript(() => { localStorage.setItem('ihype_cookie_consent', 'accepted'); localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 })); });
    await page.setExtraHTTPHeaders({ 'cf-ipcity': city, 'cf-region-code': 'ME', 'cf-ipcountry': 'US' });
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 600 });
      await page.goto('/app/music/discover');
      const scene = page.getByRole('region', { name: 'Your local scene' });
      await expect(scene.getByText(`Tonight show ${stamp}`)).toBeVisible();
      await expect(scene.getByText(`Tomorrow show ${stamp}`)).toBeVisible();
      await expect(scene.getByText(`Canceled show ${stamp}`)).toHaveCount(0);
      await expect(scene.getByText(`Held show ${stamp}`)).toHaveCount(0);
      const toggle = scene.getByRole('button', { name: 'Tonight’s shows' });
      const rect = (await toggle.boundingBox())!;
      expect(rect.height).toBeGreaterThanOrEqual(44);
      expect(rect.width).toBeGreaterThanOrEqual(44);
      const requested: string[] = [];
      const listener = (request: import('@playwright/test').Request) => { if (request.resourceType() === 'fetch') requested.push(new URL(request.url()).pathname); };
      page.on('request', listener);
      await toggle.click();
      await expect(scene.getByRole('region', { name: 'Tonight’s shows' }).getByText(`Tonight show ${stamp}`)).toBeVisible();
      await expect(scene.getByText(`Tomorrow show ${stamp}`)).toHaveCount(0);
      await expect(scene.getByRole('button', { name: 'Upcoming shows' })).toHaveAttribute('aria-pressed', 'true');
      await scene.getByRole('button', { name: 'Upcoming shows' }).click();
      await expect(scene.getByText(`Tomorrow show ${stamp}`)).toBeVisible();
      page.off('request', listener);
      expect(requested.filter(path => /local-scene|\/api\/stations/.test(path))).toEqual([]);
    }
    expect(viewer.user.id).not.toBe(host.user.id);
  } finally { await db.$disconnect(); }
});


test('Discover combines local and explicitly followed released music, nearby shows and private account-scoped follows in one pane', async ({ context, page }) => {
  test.setTimeout(90_000);
  const stamp = Date.now().toString(36);
  const email = `e2e-personal-discovery-${stamp}@ihype.test`;
  const first = await applySessionCookie(context, email);
  const other = await seedSessionCookie(`e2e-personal-other-${stamp}@ihype.test`);
  const labels = ['Local artist', 'Followed distant artist', 'Unrelated artist', 'Private held artist', 'Hidden followed artist', 'Unverified followed artist', 'Nearby venue'];
  const owners = await Promise.all(labels.map((name, i) => seedSessionCookie(`e2e-personal-${stamp}-${i}@ihype.test`, { profiles: [{ type: i === 6 ? 'VENUE' : 'ARTIST', name: `${name} ${stamp}`, verified: i !== 5 }] })));
  const ids = owners.map(owner => owner.profiles[0].id);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const city = `Personal Scratch ${stamp}`;
  const hex = (tag: string) => '0x' + createHash('sha256').update(`personal-${stamp}-${tag}`).digest('hex').slice(0,32);
  const now = Date.now();
  const scratch = readFileSync('public/audio/samples/signal-chime.wav');
  const makeMedia = (index: number, title: string, more: { isPublished?: boolean; publishAt?: Date; mimeType?: string; fileDataBase64?: string | null } = {}) => ({
    hexId: hex(title), profileId: ids[index], title: `${title} ${stamp}`, isPublished: true, createdAt: new Date(now - index*1000), originalFileName: 'signal-chime.wav', mimeType: 'audio/wav', fileSizeBytes: scratch.length, fileDataBase64: scratch.toString('base64'), ...more,
  });
  try {
    for (const [i,id] of ids.entries()) await db.profile.update({ where: { id }, data: { discoverable: i !== 4, city: [0,3,6].includes(i) ? city : `Distant ${stamp}`, stateRegion: 'ME', country: 'US' } });
    await db.follow.createMany({ data: [1,4,5].map(i => ({ followerId: first.user.id, followeeProfileId: ids[i] })) });
    await db.follow.create({ data: { followerId: other.user.id, followeeProfileId: ids[2] } });
    await db.artistMediaAsset.createMany({ data: [
      makeMedia(0,'Local release'), makeMedia(1,'Followed release'), makeMedia(2,'Other-account release'),
      makeMedia(3,'Held audio',{isPublished:false}), makeMedia(4,'Hidden followed audio'), makeMedia(5,'Unverified followed audio'),
      makeMedia(1,'Future followed audio',{publishAt:new Date(now+86400000)}), makeMedia(1,'Followed video',{mimeType:'video/mp4'}), makeMedia(1,'No stored audio',{fileDataBase64:null}),
    ] });
    await db.show.create({ data: { slug:`personal-show-${stamp}`,title:`Nearby show ${stamp}`,creatorId:owners[6].user.id,venueProfileId:ids[6],startsAt:new Date(now+3600_000), status:'SCHEDULED', moderationStatus:'APPROVED', isTicketed:false, timeZone:'America/New_York', tags:[] } });
    await context.addInitScript((accountId) => { localStorage.setItem('ihype_cookie_consent','accepted'); localStorage.setItem('ihype-accessibility-settings', JSON.stringify({textScale:1.4})); if (!localStorage.getItem(`ihype-global-media-player:${accountId}`)) localStorage.setItem(`ihype-global-media-player:${accountId}`,JSON.stringify({repeatMode:'one',isAutoplay:false})); },first.user.id);
    await page.setExtraHTTPHeaders({'cf-ipcity':city,'cf-region-code':'ME','cf-ipcountry':'US'});
    const scene = page.getByRole('region',{name:'Your local scene'});
    for(const width of [320,393]) {
      await page.setViewportSize({width,height:600});
      const requests:string[]=[];
      const record=(request:import('@playwright/test').Request)=>{if(request.resourceType()==='fetch')requests.push(new URL(request.url()).pathname);};
      page.on('request',record);
      await page.goto('/app/music/discover');
      const releases=scene.getByRole('region',{name:'New releases'});
      await expect(releases.getByText(`Local release ${stamp}`,{exact:true})).toBeVisible();
      await expect(releases.getByText(`Followed release ${stamp}`,{exact:true})).toBeVisible();
      await expect(scene.getByRole('region',{name:'Followed artists'}).getByText(`Followed distant artist ${stamp}`,{exact:true})).toBeVisible();
      await expect(scene.getByRole('link',{name:new RegExp(`Nearby show ${stamp}`)})).toHaveAttribute('href',`/app/shows/personal-show-${stamp}`);
      for(const title of ['Other-account release','Held audio','Hidden followed audio','Unverified followed audio','Future followed audio','Followed video','No stored audio']) await expect(scene.getByText(`${title} ${stamp}`,{exact:true})).toHaveCount(0);
      await expect(scene.getByText(`Hidden followed artist ${stamp}`,{exact:true})).toHaveCount(0);
      await expect(scene.getByText(`Unverified followed artist ${stamp}`,{exact:true})).toHaveCount(0);
      const play=releases.getByRole('button',{name:`Play Followed release ${stamp}`});
      if(width===320){
        await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
        const rect=(await play.boundingBox())!;expect(rect.height).toBeGreaterThanOrEqual(44);expect(rect.width).toBeGreaterThanOrEqual(44);
        const started=performance.now();const request=page.waitForResponse(r=>new URL(r.url()).pathname===`/api/public-media/${hex('Followed release')}`);
        await play.click();expect((await request).ok()).toBe(true);
        const audio=page.locator('audio').first();await expect.poll(()=>audio.evaluate(a=>!(a as HTMLAudioElement).paused && (a as HTMLAudioElement).readyState>=2)).toBe(true);
        console.log(`[personalized-discover] ${width}px one-tap decoded release ${Math.round(performance.now()-started)}ms`);
        await expect(page.locator('.mmm-mini-title:visible')).toHaveText(`Followed release ${stamp}`);
        await expect(page).toHaveURL(/\/app\/music\/discover$/);
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      expect(requests.filter(path=>/local-scene|follow\/library/.test(path))).toEqual([]);
      expect(requests.filter(path=>path.includes('public-media')).length).toBeLessThanOrEqual(1);
      page.off('request',record);
    }
    await page.setExtraHTTPHeaders({});
    await page.goto('/app/music/discover');
    await expect(scene.getByText(/Local area unavailable/)).toBeVisible();
    await expect(scene.getByRole('region',{name:'Followed artists'}).getByText(`Followed distant artist ${stamp}`,{exact:true})).toBeVisible();
    await expect(scene.getByText(`Followed release ${stamp}`,{exact:true})).toBeVisible();
    await expect(scene.getByText(`Local release ${stamp}`,{exact:true})).toHaveCount(0);
    await applySessionCookie(context,other.user.email);
    await page.goto('/app/music/discover');
    await expect(scene.getByText(`Other-account release ${stamp}`,{exact:true})).toBeVisible();
    await expect(scene.getByRole('region',{name:'Followed artists'}).getByText(`Unrelated artist ${stamp}`,{exact:true})).toBeVisible();
    await expect(scene.getByText(`Followed release ${stamp}`,{exact:true})).toHaveCount(0);
    await expect(scene.getByText(`Followed distant artist ${stamp}`,{exact:true})).toHaveCount(0);
    await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
  } finally { await db.$disconnect(); }
});
