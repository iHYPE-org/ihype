import { test, expect } from '@playwright/test';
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
