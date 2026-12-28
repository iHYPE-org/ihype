import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { parseRangeHeader } from '../src/lib/http-range';
import { createAdPlayToken } from '../src/lib/ad-play-token';
import { applySessionCookie, canSeedSession, databaseUrl, seedPlayableStation } from './fixtures/session';

// All audio bytes are the existing authorized signal chime. The campaign,
// agreement and account identifiers are synthetic scratch data, and no
// provider payment or external media request is made.
test.skip(!canSeedSession(), 'Needs isolated Workerd database and session fixture.');
test.use({ serviceWorkers: 'block' });

const chime = readFileSync('public/audio/samples/signal-chime.wav');
const base = process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:8787';
test.beforeEach(() => {
  // These tests deliberately create approved campaign fixtures. Fail closed
  // on a non-loopback worker/database, even if a developer has real secrets.
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(new URL(databaseUrl()).hostname);
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(new URL(base).hostname);
});
const fixtureUrl = (id: string) => new URL(`/audio/samples/signal-chime.wav?ad-integrity=${id}`, base).href;

async function serveChime(page: Page, decide: (tag: string) => Promise<boolean>) {
  await page.route(/\/audio\/samples\/signal-chime\.wav(?:\?.*)?$/, async route => {
    const tag = new URL(route.request().url()).searchParams.get('ad-integrity') ?? '';
    if (!(await decide(tag))) { await route.abort().catch(() => undefined); return; }
    const request = parseRangeHeader(route.request().headers().range ?? null, chime.length);
    const headers = { 'content-type': 'audio/wav', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
    if (request.kind === 'unsatisfiable') await route.fulfill({ status: 416, headers: { ...headers, 'content-range': `bytes */${chime.length}` } }).catch(() => undefined);
    else if (request.kind === 'partial') await route.fulfill({ status: 206, headers: { ...headers, 'content-range': `bytes ${request.start}-${request.end}/${chime.length}`, 'content-length': String(request.end - request.start + 1) }, body: chime.subarray(request.start, request.end + 1) }).catch(() => undefined);
    else await route.fulfill({ status: 200, headers: { ...headers, 'content-length': String(chime.length) }, body: chime }).catch(() => undefined);
  });
}
function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

test('radio ad waits for real playback, skips failure, labels the ad and never stores it as a song', async ({ page, context }) => {
  test.setTimeout(90_000);
  const stamp = Date.now().toString(36);
  const viewer = await applySessionCookie(context, `e2e-ad-play-${stamp}@ihype.test`);
  const seeded = await seedPlayableStation({ fanUserId: viewer.user.id, key: `adplay-${stamp}`, includeNeighbour: true });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const fail = gate(), play = gate();
  let fixtureSlotId: string | undefined;
  try {
    const city = `Scratch Ad Scene ${stamp}`;
    const artists = await prisma.profile.findMany({ where: { slug: { in: [seeded.artistSlug, seeded.artistSlug.replace(/-artist$/, '-neighbour')] } }, select: { id: true, slug: true } });
    expect(artists).toHaveLength(2);
    const titles = [`Ad test first ${stamp}`, `Ad test next ${stamp}`];
    for (const artist of artists) {
      const first = artist.slug === seeded.artistSlug;
      await prisma.profile.update({ where: { id: artist.id }, data: { city, hypeCount: first ? 20 : 10, verificationStatus: 'VERIFIED' } });
      await prisma.artistMediaAsset.updateMany({ where: { profileId: artist.id }, data: { title: titles[first ? 0 : 1] } });
    }
    await prisma.profile.updateMany({ where: { ownerId: viewer.user.id, type: 'LISTENER' }, data: { city } });
    const slot = await prisma.adSlot.create({ data: { name: `Scratch fixture ${stamp}` } });
    fixtureSlotId = slot.id;
    const createAd = (tag: string) => prisma.ad.create({ data: {
      advertiserId: viewer.user.id, slotId: slot.id, title: `Scratch ad ${tag} ${stamp}`, scope: 'LOCAL',
      status: 'APPROVED', pricingModel: 'SPONSORSHIP', budgetCents: 2500, audioUrl: fixtureUrl(tag), audioDurationSecs: 1,
      authorizedAt: new Date(), startsAt: new Date(Date.now() - 60_000), endsAt: new Date(Date.now() + 3600_000),
    } });
    const campaigns = await Promise.all([createAd('one'), createAd('two')]);
    await context.addInitScript((accountId) => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      localStorage.setItem('ihype-data-saving-playback', '1');
      localStorage.setItem(`ihype-global-media-player:${accountId}`, JSON.stringify({ repeatMode: 'off', isAutoplay: false }));
    }, viewer.user.id);
    await page.setViewportSize({ width: 320, height: 640 });
    let firstTag = '', secondTag = '';
    let firstId = '', secondId = '';
    let firstToken = '';
    let stationServed = false;
    let requests = 0;
    const actionRequests: string[] = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/ads/impression') requests++;
      if (/\/api\/(fan-favorites|hype|media-listens|fan-playlists|media\/)/.test(path)) actionRequests.push(request.url());
    });
    // Keep the actual server response, including its real signed receipts.
    await page.route('**/api/stations/local/tracks', async route => {
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      const body = await response.json() as { tracks: { title: string; adClipId?: string; adPlayToken?: string; mediaUrl: string }[] };
      const ads = body.tracks.filter(row => row.adClipId && campaigns.some(ad => row.adClipId === `mkt_${ad.id}`));
      expect(ads).toHaveLength(2);
      expect(body.tracks.map(row => row.title)).toEqual([titles[0], ads[0].title, ads[1].title, titles[1]]);
      firstTag = new URL(ads[0].mediaUrl).searchParams.get('ad-integrity')!;
      secondTag = new URL(ads[1].mediaUrl).searchParams.get('ad-integrity')!;
      firstId = ads[0].adClipId!.slice(4);
      secondId = ads[1].adClipId!.slice(4);
      firstToken = ads[0].adPlayToken!;
      expect(firstToken).toBeTruthy();
      expect(ads[1].adPlayToken).toBeTruthy();
      stationServed = true;
      await route.fulfill({ response });
    });
    await serveChime(page, async tag => {
      if (tag === firstTag && tag) { await fail.wait; return false; }
      if (tag === secondTag && tag) { await play.wait; return true; }
      return true;
    });
    await page.goto('/app/music/discover');
    await page.getByRole('region', { name: 'Your local scene' }).getByRole('button', { name: 'Play local music' }).click();
    await expect.poll(() => stationServed).toBe(true);
    const mini = page.locator('.mmm-mini:visible');
    await expect(mini.locator('.mmm-mini-title')).toContainText(`Advertisement: ${campaigns.find(ad => ad.id === firstId)!.title}`);
    expect(requests).toBe(0); // blocked network, no playback advancement
    await mini.locator('.mmm-mini-open').click();
    const full = page.getByRole('dialog', { name: 'Now playing' });
    await expect(full.locator('.mmm-full-titles')).toContainText('Advertisement');
    await expect(full.locator('.mmm-full-acts')).toHaveCount(0);
    await expect(full.getByRole('tab', { name: 'Artist videos' })).toHaveCount(0);
    await full.getByRole('tab', { name: 'Lyrics' }).click();
    const beforeFailed = actionRequests.length;
    await expect(full.getByRole('tabpanel', { name: 'Lyrics' })).toContainText('Advertisement');
    expect(requests).toBe(0);
    fail.release();
    await expect(mini.locator('.mmm-mini-title')).toContainText(`Advertisement: ${campaigns.find(ad => ad.id === secondId)!.title}`);
    expect(requests).toBe(0); // failure skipped, second still blocked
    expect(actionRequests.slice(beforeFailed).some(url => url.includes('mkt_'))).toBe(false);
    const impression = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ads/impression');
    play.release();
    const reported = await impression;
    expect(reported.ok()).toBe(true);
    expect(await reported.json()).toEqual({ ok: true });
    await expect.poll(() => prisma.adImpression.count({ where: { adId: secondId, userId: viewer.user.id } })).toBe(1);
    expect(await prisma.adImpression.count({ where: { adId: firstId } })).toBe(0);
    expect(await prisma.ad.findUnique({ where: { id: secondId }, select: { impressions: true, spentCents: true } })).toEqual({ impressions: 1, spentCents: 0 });
    await expect(mini.locator('.mmm-mini-title')).toHaveText(titles[1]);
    // No ad history, no mis-filed media actions or persisted reusable receipt.
    await full.getByRole('tab', { name: /Up next/ }).click();
    const played = full.locator('.mmm-full-list[data-played]');
    await expect(played).toContainText(titles[0]);
    await expect(played).not.toContainText('Scratch ad');
    await expect.poll(() => page.evaluate((id) => {
      const saved = JSON.parse(localStorage.getItem(`ihype-global-media-player:${id}`) || '{}');
      return saved.queue?.length === 2 && !JSON.stringify(saved).includes('mkt_') && !JSON.stringify(saved).includes('adPlayToken');
    }, viewer.user.id)).toBe(true);
    expect(requests).toBe(1);

    // The same actually served test receipt, submitted concurrently while no
    // impression row exists. The serializable transaction allows one winner.
    const replies = await Promise.all(Array.from({ length: 5 }, () => context.request.post('/api/ads/impression', { data: { playToken: firstToken } })));
    expect(replies.every(reply => [200, 503].includes(reply.status()))).toBe(true);
    expect(await prisma.adImpression.count({ where: { adId: firstId, userId: viewer.user.id } })).toBe(1);
    expect(await prisma.ad.findUnique({ where: { id: firstId }, select: { impressions: true, spentCents: true } })).toEqual({ impressions: 1, spentCents: 0 });

    const low = await prisma.ad.create({ data: {
      advertiserId: viewer.user.id, slotId: slot.id, title: 'Legacy budget fixture', status: 'APPROVED',
      pricingModel: 'METERED', budgetCents: 100, spentCents: 92, audioUrl: fixtureUrl('legacy'), audioDurationSecs: 1,
    } });
    const lowReceipt = createAdPlayToken(low.id, viewer.user.id);
    expect(lowReceipt).toBeTruthy();
    const denied = await context.request.post('/api/ads/impression', { data: { playToken: lowReceipt } });
    expect(await denied.json()).toEqual({ ok: true, skipped: true, reason: 'budget_exhausted' });
    expect(await prisma.ad.findUnique({ where: { id: low.id }, select: { spentCents: true, impressions: true } })).toEqual({ spentCents: 92, impressions: 0 });

    // Force the actual insert to fail after the counter update. This trigger
    // is restricted to one generated scratch campaign ID and dropped even on
    // a failing assertion. The loopback-only beforeEach rejects live databases.
    const rollback = await prisma.ad.create({ data: {
      advertiserId: viewer.user.id, slotId: slot.id, title: 'Rollback fixture', status: 'APPROVED',
      pricingModel: 'METERED', budgetCents: 100, spentCents: 0, audioUrl: fixtureUrl('rollback'), audioDurationSecs: 1,
    } });
    const receipt = createAdPlayToken(rollback.id, viewer.user.id);
    expect(receipt).toBeTruthy();
    expect(rollback.id).toMatch(/^[a-zA-Z0-9]+$/);
    expect(stamp).toMatch(/^[a-z0-9]+$/);
    const trigger = `e2e_ad_rollback_${stamp}`;
    try {
      await prisma.$executeRawUnsafe(`CREATE FUNCTION "${trigger}"() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'scratch insert failure'; END; $$`);
      await prisma.$executeRawUnsafe(`CREATE TRIGGER "${trigger}" BEFORE INSERT ON "AdImpression" FOR EACH ROW WHEN (NEW."adId" = '${rollback.id}') EXECUTE FUNCTION "${trigger}"()`);
      expect((await context.request.post('/api/ads/impression', { data: { playToken: receipt } })).status()).toBe(503);
      expect(await prisma.ad.findUnique({ where: { id: rollback.id }, select: { spentCents: true, impressions: true } })).toEqual({ spentCents: 0, impressions: 0 });
      expect(await prisma.adImpression.count({ where: { adId: rollback.id } })).toBe(0);
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${trigger}" ON "AdImpression"`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS "${trigger}"()`);
    }
    expect(await (await context.request.post('/api/ads/impression', { data: { playToken: receipt } })).json()).toEqual({ ok: true });
    expect(await prisma.ad.findUnique({ where: { id: rollback.id }, select: { spentCents: true, impressions: true } })).toEqual({ spentCents: 9, impressions: 1 });
  } finally {
    fail.release();
    play.release();
    if (fixtureSlotId) {
      const ids = (await prisma.ad.findMany({ where: { slotId: fixtureSlotId }, select: { id: true } })).map(ad => ad.id);
      await prisma.adImpression.deleteMany({ where: { adId: { in: ids } } });
      await prisma.ad.deleteMany({ where: { slotId: fixtureSlotId } });
      await prisma.adSlot.delete({ where: { id: fixtureSlotId } });
    }
    await prisma.$disconnect();
  }
});

test('legacy show confirms native audio progress before reporting a purchased spot', async ({ page, context }) => {
  test.setTimeout(90_000);
  const stamp = Date.now().toString(36);
  const viewer = await applySessionCookie(context, `e2e-show-ad-${stamp}@ihype.test`);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  let fixtureSlotId: string | undefined, fixtureShowId: string | undefined;
  try {
    const slot = await prisma.adSlot.create({ data: { name: `Scratch show slot ${stamp}` } });
    fixtureSlotId = slot.id;
    const createAd = (tag: string) => prisma.ad.create({ data: {
      advertiserId: viewer.user.id, slotId: slot.id, title: `Scratch sequence ${tag}`, status: 'APPROVED',
      pricingModel: 'SPONSORSHIP', budgetCents: 2500, audioUrl: fixtureUrl(tag), audioDurationSecs: 1,
    } });
    const ads = await Promise.all([createAd('blocked'), createAd('sequence-live')]);
    const show = await prisma.show.create({ data: {
      slug: `e2e-ad-sequence-${stamp}`, title: 'Scratch sequence ad playback', creatorId: viewer.user.id, status: 'SCHEDULED',
      startsAt: new Date(Date.now() + 86400_000), tags: [], isTicketed: false,
      productionPlan: {
        mediaItems: [], voiceOvers: [], samplePads: [],
        advertising: { enabled: true, scope: 'local', frequency: 3, clips: ads.map(ad => ({ clipId: `mkt_${ad.id}`, title: ad.title, url: ad.audioUrl!, scope: 'local', mimeType: 'audio/wav', durationSeconds: 1 })) },
        sequence: ads.map((ad, index) => ({ id: `spot-${index}`, kind: 'AD', refId: `mkt_${ad.id}`, label: ad.title })),
      },
    } });
    fixtureShowId = show.id;
    await page.addInitScript(() => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      // Simulate only a browser policy rejection on the first fixture; other
      // media still use real native play, progress, and ended events.
      const realPlay = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        if (this.src.includes('ad-integrity=blocked')) {
          this.dataset.blockedFixture = 'true';
          return Promise.reject(new DOMException('Test autoplay policy refusal', 'NotAllowedError'));
        }
        return realPlay.call(this);
      };
    });
    await serveChime(page, async () => true);
    const reports: string[] = [];
    page.on('request', request => { if (new URL(request.url()).pathname === '/api/ads/impression') reports.push(request.url()); });
    await page.goto(`/shows/${show.slug}`);
    const sequence = page.locator('.show-sequence-player:visible');
    await expect(sequence.locator('h3')).toContainText('Advertisement');
    await sequence.getByRole('button', { name: 'Play', exact: true }).click();
    await expect(sequence.locator('audio')).toHaveAttribute('data-blocked-fixture', 'true');
    await expect(sequence.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    expect(reports).toHaveLength(0);
    expect(await prisma.adImpression.count({ where: { adId: ads[0].id } })).toBe(0);
    await sequence.getByRole('button', { name: 'Next', exact: true }).click();
    await expect(sequence.locator('h3')).toContainText(ads[1].title);
    const report = page.waitForResponse(response => new URL(response.url()).pathname === '/api/ads/impression');
    await sequence.getByRole('button', { name: 'Play', exact: true }).click();
    expect(await (await report).json()).toEqual({ ok: true });
    await expect.poll(() => prisma.adImpression.count({ where: { adId: ads[1].id, userId: viewer.user.id } })).toBe(1);
    expect(reports).toHaveLength(1);
  } finally {
    if (fixtureShowId) await prisma.show.delete({ where: { id: fixtureShowId } });
    if (fixtureSlotId) {
      const ids = (await prisma.ad.findMany({ where: { slotId: fixtureSlotId }, select: { id: true } })).map(ad => ad.id);
      await prisma.adImpression.deleteMany({ where: { adId: { in: ids } } });
      await prisma.ad.deleteMany({ where: { slotId: fixtureSlotId } });
      await prisma.adSlot.delete({ where: { id: fixtureSlotId } });
    }
    await prisma.$disconnect();
  }
});
