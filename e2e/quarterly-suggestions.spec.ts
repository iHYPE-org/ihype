import { expect, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { applySessionCookie, canSeedSession, databaseUrl, seedSessionCookie, sessionCookieName } from './fixtures/session';
import { generateDeviceToken, getDeviceCookieName, hashDeviceToken, signDeviceCookieValue } from '../src/lib/admin-device';
import { communityQuarter } from '../src/lib/community-quarter';

test.skip(!canSeedSession() || !process.env.ADMIN_DEVICE_SECRET, 'Needs isolated Workerd scratch auth and admin device.');

test('private recommendations are moderated into quarterly options without exposing source text', async ({ browser }) => {
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(new URL(databaseUrl()).hostname);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const fan = await browser.newContext();
  const admin = await browser.newContext();
  const outsider = await browser.newContext();
  const stamp = Date.now().toString();
  const title = 'Private suggestion ' + stamp;
  const publicTitle = 'Reviewed music theme ' + stamp;
  const legacyPrefix = 'Quarterly history fixture ' + stamp;
  let rawId: string | undefined;
  let ballotId: string | undefined;
  let deviceId: string | undefined;
  try {
    const author = await applySessionCookie(fan, 'quarterly-qa-' + stamp + '@example.com');
    await fan.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
    await outsider.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
    const page = await fan.newPage();
    await page.goto('/feedback');
    await expect(page).toHaveURL(/\/app\/me\/info\/community$/);
    await expect(page.getByText(/aggregated into shared themes for a quarterly community vote/i).first()).toBeVisible();
    await page.getByRole('textbox', { name: 'Short title for your idea' }).fill(title);
    await page.getByRole('textbox', { name: "Describe what you'd want built." }).fill('Synthetic private details, not for public display.');
    await page.getByRole('button', { name: 'Submit idea' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Submitted privately' })).toBeVisible();
    const raw = await prisma.featureRequest.findFirstOrThrow({ where: { title, userId: author.user.id } });
    rawId = raw.id;
    expect(raw.status).toBe('pending_review');
    expect((await outsider.request.get('/api/feedback')).status()).toBe(200);
    expect(await (await outsider.request.get('/api/feedback')).text()).not.toContain(title);
    expect(await (await fan.request.get('/api/feedback')).text()).not.toContain(title);
    expect((await fan.request.post('/api/feedback', { data: { action: 'vote', id: raw.id } })).status()).toBe(409);
    const data = { sourceIds: [raw.id], title: publicTitle, description: 'A neutral community summary for this quarterly vote.' };
    expect((await fan.request.post('/api/admin/feedback/aggregate', { data })).status()).toBe(403);

    const seeded = await seedSessionCookie('admin@ihype.org', { role: 'ADMIN', adminSession: true });
    const device = generateDeviceToken();
    deviceId = (await prisma.adminDevice.create({ data: { userId: seeded.user.id, tokenHash: hashDeviceToken(device), label: 'quarterly-e2e' } })).id;
    const secure = process.env.PLAYWRIGHT_AUTH_COOKIE_SECURE === 'true';
    const domain = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000').hostname;
    await admin.addCookies([
      { name: sessionCookieName(true), value: seeded.cookie, domain, path: '/', secure },
      { name: getDeviceCookieName(), value: signDeviceCookieValue(device), domain, path: '/', secure },
    ]);
    expect((await admin.request.post('/api/admin/feedback/aggregate', { data })).status()).toBe(409);
    await prisma.featureRequest.createMany({ data: Array.from({ length: 55 }, (_, index) => ({
      title: legacyPrefix + ' ' + index, description: 'Synthetic reviewed history.',
      status: 'shipped', votes: 99999, createdAt: new Date('2025-01-01T00:00:00Z'),
    })) });
    await prisma.featureRequest.update({ where: { id: raw.id }, data: { createdAt: new Date(communityQuarter(new Date()).start.getTime() - 1000) } });
    const published = await admin.request.post('/api/admin/feedback/aggregate', { data });
    expect(published.status(), await published.text()).toBe(201);
    ballotId = (await published.json()).id;
    if (!ballotId) throw new Error('Missing ballot ID');
    expect((await prisma.featureRequest.findUniqueOrThrow({ where: { id: raw.id } })).status).toBe('aggregated');
    const ballot = await prisma.featureRequest.findUniqueOrThrow({ where: { id: ballotId } });
    expect(ballot.votingClosesAt?.toISOString()).toBe(communityQuarter(new Date()).end.toISOString());
    const board = await (await outsider.request.get('/api/feedback')).json();
    const old = board.requests.filter((row: { title: string }) => row.title.startsWith(legacyPrefix));
    expect(old.length).toBeLessThanOrEqual(20);
    expect(board.hasMoreHistory).toBe(true);
    const optionIndex = board.requests.findIndex((row: { id: string }) => row.id === ballot.id);
    expect(optionIndex).toBeGreaterThanOrEqual(0);
    expect(board.requests[optionIndex].votingOpen).toBe(true);
    expect(optionIndex).toBeLessThan(board.requests.findIndex((row: { votingOpen: boolean }) => !row.votingOpen));
    expect(JSON.stringify(board)).not.toContain(title);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: ballot.id, action: 'community_suggestions_aggregated' } });
    expect(audit.metadata).toMatchObject({ sourceIds: [raw.id] });
    expect((await admin.request.post('/api/admin/feedback/aggregate', { data })).status()).toBe(409);
    expect((await fan.request.post('/api/feedback', { data: { action: 'vote', id: ballot.id } })).status()).toBe(200);
    expect((await fan.request.post('/api/feedback', { data: { action: 'vote', id: ballot.id } })).status()).toBe(409);
    const notice = await prisma.notification.findUniqueOrThrow({ where: { id: 'community-ballot:' + ballot.id + ':' + author.user.id } });
    expect(notice.userId).toBe(author.user.id);
    expect(notice.link).toBe('/app/me/info/community');
  } finally {
    if (ballotId) {
      await prisma.notification.deleteMany({ where: { id: { startsWith: 'community-ballot:' + ballotId + ':' } } });
      await prisma.featureVote.deleteMany({ where: { featureRequestId: ballotId } });
      await prisma.featureRequest.deleteMany({ where: { id: ballotId } });
    }
    if (rawId) await prisma.featureRequest.deleteMany({ where: { id: rawId } });
    await prisma.featureRequest.deleteMany({ where: { title: { startsWith: legacyPrefix } } });
    if (deviceId) await prisma.adminDevice.deleteMany({ where: { id: deviceId } });
    await fan.close(); await admin.close(); await outsider.close(); await prisma.$disconnect();
  }
});
