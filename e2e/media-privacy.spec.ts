import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { applySessionCookie, canSeedSession, databaseUrl } from './fixtures/session';

test.skip(!canSeedSession(), 'Needs isolated Workerd scratch database.');
test.use({ serviceWorkers: 'block' });

test('legacy R2 audio is revocable and saved media uses current catalog identity', async ({ browser, request }) => {
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(new URL(databaseUrl()).hostname);
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:8787').hostname);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const ownerContext = await browser.newContext();
  const fanContext = await browser.newContext();
  const stamp = Date.now().toString(36);
  const bytes = readFileSync('public/audio/samples/signal-chime.wav');
  let playlistId: string | undefined;
  let assetHex: string | undefined;
  let ownerId: string | undefined;
  let fanId: string | undefined;
  try {
    const owner = await applySessionCookie(ownerContext, `media-privacy-owner-${stamp}@ihype.test`, { profiles: [{ type: 'ARTIST', name: 'Scratch Media Owner', verified: true }] });
    ownerId = owner.user.id;
    const fan = await applySessionCookie(fanContext, `media-privacy-fan-${stamp}@ihype.test`);
    fanId = fan.user.id;
    const profileId = owner.profiles[0].id;
    const genre = `PrivacyQA-${stamp}`;
    await prisma.profile.update({ where: { id: profileId }, data: { discoverable: true, genres: [genre, 'Electronic'] } });
    const seedCards = async (context: typeof fanContext) => {
      const response = await context.request.get('/api/discover/seeds?genres=' + encodeURIComponent(genre));
      expect(response.status()).toBe(200);
      const body = await response.json() as { seeds: { hexId: string; url: string }[] };
      expect(JSON.stringify(body)).not.toContain('ihype.test');
      return body.seeds;
    };
    const radioTracks = async (context: typeof fanContext) => {
      const response = await context.request.get('/api/stations/electronic/tracks?limit=50');
      expect(response.status()).toBe(200);
      const body = await response.json() as { tracks: { hexId?: string }[] };
      return body.tracks.map(row => row.hexId);
    };
    const upload = await ownerContext.request.post('/api/artist-media', { multipart: {
      profileId, title: 'Scratch Audio Privacy', publishAt: new Date(Date.now() + 86400000).toISOString(),
      file: { name: 'privacy-chime.wav', mimeType: 'audio/wav', buffer: bytes },
    } });
    expect(upload.status(), await upload.text()).toBe(200);
    assetHex = (await upload.json()).asset.hexId;
    const asset = await prisma.artistMediaAsset.findUniqueOrThrow({ where: { hexId: assetHex } });
    expect(asset.storageKey).toBeTruthy();
    expect(asset.storageUrl).toBeTruthy();
    // Never contact a production hostname: the same object key belongs to the
    // actual scratch Workerd R2 binding and is accessed via its local route.
    const raw = new URL(asset.storageUrl!).pathname;
    const proxy = '/api/media/' + asset.hexId;
    const range = { headers: { Range: 'bytes=0-7' } };
    expect((await request.get(raw, range)).status()).toBe(404);
    expect((await fanContext.request.get(proxy, range)).status()).toBe(404);
    expect((await ownerContext.request.get(raw, range)).status()).toBe(206);
    expect((await ownerContext.request.get(proxy, range)).status()).toBe(206);
    expect(await seedCards(fanContext)).toEqual([]);
    expect(await radioTracks(fanContext)).not.toContain(asset.hexId);

    // Scratch-only release decision; no live corpus, customer or external
    // media is accessed. Reuse the very same URL after each state change.
    await prisma.artistMediaAsset.update({ where: { id: asset.id }, data: { isPublished: true, publishAt: null } });
    const released = await request.get(raw, range);
    expect(released.status()).toBe(206);
    expect(released.headers()['cache-control']).toContain('no-store');
    expect(await released.body()).toEqual(bytes.subarray(0, 8));
    const head = await request.head(raw);
    expect(head.status()).toBe(200);
    expect(head.headers()['cache-control']).toContain('no-store');
    expect((await fanContext.request.get(proxy, range)).status()).toBe(206);
    expect(await seedCards(fanContext)).toEqual([expect.objectContaining({ hexId: asset.hexId, url: proxy })]);
    expect(await radioTracks(fanContext)).toContain(asset.hexId);

    // A metadata-only row cannot become a playable Discover card.
    await prisma.artistMediaAsset.update({ where: { id: asset.id }, data: { storageUrl: '', fileDataBase64: null } });
    expect(await seedCards(fanContext)).toEqual([]);
    await prisma.artistMediaAsset.update({ where: { id: asset.id }, data: { storageUrl: asset.storageUrl, fileDataBase64: asset.fileDataBase64 } });

    const playlist = await fanContext.request.post('/api/fan-playlists', { data: { name: 'Scratch Media Privacy' } });
    expect(playlist.status()).toBe(201);
    playlistId = (await playlist.json()).id;
    const items = '/api/fan-playlists/' + playlistId + '/items';
    const payload = { mediaId: asset.id, title: 'Wrong title', artistName: 'Wrong artist', url: '/api/health', artworkUrl: 'https://example.invalid/pixel.png' };
    const added = await fanContext.request.post(items, { data: payload });
    expect(added.status(), await added.text()).toBe(201);
    expect(await added.json()).toMatchObject({ mediaId: asset.hexId, title: asset.title, url: proxy, artworkUrl: null });
    const favorite = await fanContext.request.post('/api/fan-favorites', { data: payload });
    expect(favorite.status()).toBe(201);
    expect(await favorite.json()).toMatchObject({ mediaId: asset.hexId, title: asset.title, url: proxy, artworkUrl: null });
    expect((await fanContext.request.post(items, { data: { ...payload, mediaId: 'missing' } })).status()).toBe(404);
    expect((await fanContext.request.post('/api/fan-favorites', { data: { ...payload, mediaId: 'missing' } })).status()).toBe(404);
    expect(await prisma.fanPlaylistItem.count({ where: { playlistId } })).toBe(1);
    expect(await prisma.fanFavoriteMedia.count({ where: { userId: fanId } })).toBe(1);

    // Historical denormalized copies cannot reintroduce arbitrary URLs.
    await prisma.fanPlaylistItem.updateMany({ where: { playlistId }, data: { mediaId: asset.id, url: '/api/health', title: 'Stale title', artworkUrl: 'https://example.invalid/pixel.png' } });
    await prisma.fanFavoriteMedia.updateMany({ where: { userId: fanId }, data: { url: '/api/health', title: 'Stale title' } });
    const read = async () => (await (await fanContext.request.get('/api/fan-playlists?include=favorites')).json());
    let rows = await read();
    expect(rows.playlists.find((p: { id: string }) => p.id === playlistId).items).toEqual([expect.objectContaining({ title: asset.title, mediaId: asset.hexId, url: proxy, artworkUrl: null })]);
    expect(rows.favorites).toEqual([expect.objectContaining({ title: asset.title, url: proxy })]);

    await prisma.artistMediaAsset.update({ where: { id: asset.id }, data: { isPublished: false } });
    expect(await seedCards(fanContext)).toEqual([]);
    const denied = await request.get(raw, range);
    expect(denied.status()).toBe(404);
    expect(denied.headers()['cache-control']).toContain('no-store');
    expect((await request.head(raw)).status()).toBe(404);
    expect((await fanContext.request.get(proxy, range)).status()).toBe(404);
    expect((await ownerContext.request.get(raw, range)).status()).toBe(206);
    rows = await read();
    expect(rows.playlists.find((p: { id: string }) => p.id === playlistId).items).toEqual([]);
    expect(rows.favorites).toEqual([]);
    expect(await prisma.fanPlaylistItem.count({ where: { playlistId } })).toBe(1);
    expect(await prisma.fanFavoriteMedia.count({ where: { userId: fanId } })).toBe(1);

    await prisma.artistMediaAsset.update({ where: { id: asset.id }, data: { isPublished: true } });
    await prisma.profile.update({ where: { id: profileId }, data: { verificationStatus: 'PENDING' } });
    expect(await seedCards(fanContext)).toEqual([]);
    expect(await seedCards(ownerContext)).toEqual([]); // Owner preview is not a public recommendation.
    expect(await radioTracks(fanContext)).not.toContain(asset.hexId);
    expect(await radioTracks(ownerContext)).not.toContain(asset.hexId);
    expect((await request.get(raw, range)).status()).toBe(404);
    expect((await fanContext.request.get(proxy, range)).status()).toBe(404);
    await prisma.profile.update({ where: { id: profileId }, data: { verificationStatus: 'VERIFIED', discoverable: false } });
    expect(await seedCards(fanContext)).toEqual([]);
    expect(await radioTracks(fanContext)).not.toContain(asset.hexId);
    expect((await request.get(raw, range)).status()).toBe(404);
    expect((await ownerContext.request.get(proxy, range)).status()).toBe(206);
    await prisma.profile.update({ where: { id: profileId }, data: { discoverable: true } });
    expect((await ownerContext.request.delete('/api/artist-media/' + asset.hexId)).status()).toBe(200);
    assetHex = undefined;
    expect((await request.get(raw, range)).status()).toBe(404);
  } finally {
    if (assetHex) await ownerContext.request.delete('/api/artist-media/' + assetHex).catch(() => undefined);
    if (playlistId) await prisma.fanPlaylist.deleteMany({ where: { id: playlistId } });
    if (fanId) await prisma.fanFavoriteMedia.deleteMany({ where: { userId: fanId } });
    if (ownerId) await prisma.profile.deleteMany({ where: { ownerId } });
    await ownerContext.close();
    await fanContext.close();
    await prisma.$disconnect();
  }
});
