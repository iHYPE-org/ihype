import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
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
    await prisma.profile.update({ where: { slug: seeded.artistSlug }, data: { city: 'South Portland', stateRegion: 'ME', country: 'US' } });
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
  type Track = { hexId: string; id: string; mediaUrl: string | null; adClipId?: string };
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
