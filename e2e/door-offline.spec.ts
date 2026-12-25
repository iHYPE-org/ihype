import { test, expect } from '@playwright/test';
import { applySessionCookie, canSeedSession, databaseUrl, seedShowWithTicket } from './fixtures/session';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

/**
 * The venue's side of the basement: a door phone that downloaded the guest
 * list, lost the network, admitted a fan by code, and told the server once the
 * network came back.
 *
 * Walk item 43 proves the route halves (the list carries hashes only, the
 * venue may scan, a synced scan keeps the door's time). What no walk item can
 * prove is the phone: that the page opens with no signal, that the list read
 * from storage admits the right code, and that the queue drains on `online`.
 * That needs a browser with a registered worker and a network that can be
 * cut, which is what this spec is — the same shape as offline-ticket.spec.ts.
 *
 * The seed makes the buyer the show's CREATOR (`creatorId: buyerUserId`), so
 * the one seeded account can both hold the ticket and work the door.
 */
const EMAIL = 'e2e-door-organiser@ihype.org';
const TICKETS_CACHE = 'ihype-tickets';

test.describe('the door with no signal', () => {
  test.skip(!canSeedSession(), 'needs a seeded database and AUTH_SECRET');
  // Download, cut, admit, refuse, reconnect, drain: six network states in one
  // test, and the drain waits on a 15 s retry because this Chromium never
  // fires `online` (see below). The default 30 s is not enough for all of it.
  test.setTimeout(180_000);

  test('a downloaded list admits a code offline and syncs it when the network returns', async ({ page, context }) => {
    const session = await applySessionCookie(context, EMAIL, { profiles: [] });
    const seeded = await seedShowWithTicket({ buyerUserId: session.user.id, buyerEmail: session.user.email, key: 'door' });
    const doorPath = `/app/me/shows/${seeded.slug}/scan`;

    await page.goto(doorPath);
    await expect(page.getByRole('heading', { level: 1, name: seeded.title })).toBeVisible();
    await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: 30_000 });

    // Download the list. The button waits for the worker's registration
    // rather than the controller, so a first load can warm the page.
    await page.getByRole('button', { name: /download for the door/i }).click();
    await expect(page.getByText(/1 ticket on the list/)).toBeVisible();
    await expect(page.getByText(/this page is saved for offline/)).toBeVisible();

    // The list on the phone holds a hash of the code, never the code.
    const stored = await page.evaluate(({ showId, userId }) => window.localStorage.getItem(`ihype-door:v2:${userId}:${showId}:manifest`), { showId: seeded.showId, userId: session.user.id });
    expect(stored).toBeTruthy();
    expect(stored!.includes(seeded.serializedId)).toBe(false);
    expect(stored!.includes(seeded.serializedId.slice(2))).toBe(false);

    /* `expect.poll` over `page.evaluate`, not `waitForFunction` with an async
       predicate — see offline-ticket.spec.ts for why. Two things have to be
       stored before the network is cut: the document, and EVERY static asset
       this page loaded — the download button hands the worker that list
       (WARM_ASSETS), because on a first visit the page's own scripts were
       fetched before the worker controlled it. Cutting the network mid-warm
       measured as the error boundary, not the door. */
    await expect.poll(
      () => page.evaluate(async ({ path, cacheName }) => {
        const cache = await caches.open(cacheName);
        if (!(await cache.match(path))) return 'no document';
        const needed = performance.getEntriesByType('resource')
          .map((entry) => new URL(entry.name).pathname)
          .filter((pathname) => pathname.startsWith('/_next/static/'));
        for (const asset of needed) {
          if (!(await caches.match(asset))) return `missing ${asset}`;
        }
        return 'ready';
      }, { path: doorPath, cacheName: TICKETS_CACHE }),
      { timeout: 30_000, message: 'the door page and its assets never reached the caches' },
    ).toBe('ready');

    await context.setOffline(true);
    try {
      await page.goto(doorPath);
      await expect(page.getByRole('heading', { level: 1, name: seeded.title })).toBeVisible();
      await expect(page.getByText(/you.re offline/i)).toHaveCount(0);
      /* Hydrated, and the list read back from storage. Not asserted: the
         "Offline" word — Playwright's offline emulation leaves
         `navigator.onLine` TRUE in this Chromium (measured), so the door
         reaches its list the other way, by the server fetch failing. A real
         phone flips the flag; the product handles both. */
      await expect(page.getByText(/1 on the list/)).toBeVisible({ timeout: 20_000 });

      // The fan shows their code; the door types it (no camera in a headless run).
      await page.getByLabel(/ticket code/i).fill(seeded.serializedId);
      await page.getByRole('button', { name: /^check$/i }).click();
      const verdict = page.getByRole('status').filter({ hasText: /admit/i });
      await expect(verdict).toBeVisible();
      await expect(verdict).toContainText(/Provisional offline admission/i);
      await expect(page.getByText(/1 waiting to sync/)).toBeVisible();

      // The same code again is a duplicate on THIS phone, with no server asked.
      await page.getByLabel(/ticket code/i).fill(seeded.serializedId);
      await page.getByRole('button', { name: /^check$/i }).click();
      await expect(page.getByRole('status').filter({ hasText: /already checked in here/i })).toBeVisible();
    } finally {
      await context.setOffline(false);
    }

    // Back online: the queue drains and the row reads synced. No `online`
    // event fires here (the flag never went false), so this is the periodic
    // retry doing the work — which is also what saves a phone whose WebView
    // never flips the flag.
    await expect(page.getByText(/1 waiting to sync/)).toHaveCount(0, { timeout: 45_000 });
    await expect(page.locator('.mmm-door-log-row[data-sync="synced"]')).toHaveCount(1, { timeout: 30_000 });

    // And the server agrees: the same code presented online is refused as used.
    await page.getByLabel(/ticket code/i).fill(seeded.serializedId);
    await page.getByRole('button', { name: /^check$/i }).click();
    await expect(page.getByRole('status').filter({ hasText: /already/i }).first()).toBeVisible();
  });

  test('a fan cannot open the door for a show they merely hold a ticket to', async ({ page, context }) => {
    const organiser = await applySessionCookie(context, EMAIL, { profiles: [] });
    const seeded = await seedShowWithTicket({ buyerUserId: organiser.user.id, buyerEmail: organiser.user.email, key: 'door-stranger' });
    // A different account: no profile, not the creator.
    await applySessionCookie(context, 'e2e-door-stranger@ihype.org', { profiles: [] });
    await page.goto(`/app/me/shows/${seeded.slug}/scan`);
    /* Asserted on the DOCUMENT, not the status: under the root `loading.tsx`
       boundary a `notFound()` streams a 200 carrying the not-found UI (the
       same shape CLAUDE.md records for `redirect()`), so the status code says
       nothing about what the stranger was shown. */
    await expect(page.getByRole('heading', { level: 1, name: seeded.title })).toHaveCount(0);
    await expect(page.locator('.mmm-door')).toHaveCount(0);
    await expect(page.getByLabel(/ticket code/i)).toHaveCount(0);
  });
});

test('venue owner grants and revokes only one event scanner; disconnected staff must reconcile', async ({ browser, page, context }) => {
  test.skip(!canSeedSession(), 'needs scratch database and AUTH_SECRET');
  test.setTimeout(180_000);
  const stamp = Date.now().toString(36);
  const owner = await applySessionCookie(context, `e2e-door-owner-${stamp}@ihype.org`, { profiles: [] });
  const seeded = await seedShowWithTicket({ buyerUserId: owner.user.id, buyerEmail: owner.user.email, key: 'delegated-door' });
  const other = await seedShowWithTicket({ buyerUserId: owner.user.id, buyerEmail: owner.user.email, key: 'other-door' });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const staffContext = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000', serviceWorkers: 'block' });
  try {
    const show = await prisma.show.findUniqueOrThrow({ where: { id: seeded.showId }, select: { venueProfileId: true } });
    await prisma.profile.update({ where: { id: show.venueProfileId! }, data: { ownerId: owner.user.id } });
    const staff = await applySessionCookie(staffContext, `e2e-door-staff-${stamp}@ihype.org`, { profiles: [] });
    const bound = { headers: { 'x-ihype-door-viewer': staff.user.id } };
    const member = await prisma.user.findUniqueOrThrow({ where: { id: staff.user.id }, select: { username: true } });
    const staffPage = await staffContext.newPage();
    const scanner = `/app/me/shows/${seeded.slug}/scan`;
    const api = `/api/shows/${seeded.showId}`;
    expect((await staffContext.request.get(`${api}/door-manifest`, bound)).status()).toBe(403);
    await page.goto(scanner);
    await page.getByRole('link', { name: 'Manage scanner access' }).click();
    await expect(page.getByLabel('Staff username')).toBeEnabled();
    await page.getByLabel('Staff username').fill(member.username);
    await expect(page.getByRole('button', { name: 'Grant access' })).toBeEnabled();
    await page.getByRole('button', { name: 'Grant access' }).click({ timeout: 10_000 });
    await expect(page.getByText(member.username, { exact: true })).toBeVisible();
    await staffPage.goto(scanner);
    await expect(staffPage.getByRole('heading', { name: seeded.title })).toBeVisible();
    await expect(staffPage.getByRole('link', { name: 'Manage scanner access' })).toHaveCount(0);
    expect((await staffContext.request.get(`/api/shows/${other.showId}/door-manifest`, bound)).status()).toBe(403);
    const manifest = await staffContext.request.get(`${api}/door-manifest`, bound);
    expect(manifest.status()).toBe(200);
    const data = await manifest.json();
    expect(data.valid).toHaveLength(1);
    expect(Object.keys(data.valid[0])).toEqual(['h']);
    expect(JSON.stringify(data)).not.toContain(owner.user.email);
    await staffPage.getByRole('button', { name: 'Download for the door' }).click();
    await expect(staffPage.getByText(/1 ticket on the list/)).toBeVisible();
    await expect(staffPage.getByText(/this page could not be saved for offline in this browser/)).toBeVisible();
    await staffContext.setOffline(true);
    await page.getByRole('button', { name: 'Revoke access' }).click();
    await expect(page.getByText(member.username, { exact: true })).toHaveCount(0);
    await staffPage.getByLabel('Ticket code').fill(seeded.serializedId);
    await staffPage.getByRole('button', { name: /^check$/i }).click();
    await expect(staffPage.getByText(/Provisional offline admission/)).toBeVisible();
    await staffContext.setOffline(false);
    await expect(staffPage.locator('.mmm-door-log-row[data-sync="refused"]')).toHaveCount(1, { timeout: 45_000 });
    expect((await prisma.ticket.findUniqueOrThrow({ where: { serializedId: seeded.serializedId } })).status).toBe('VALID');
    expect((await staffContext.request.get(`${api}/door-manifest`, bound)).status()).toBe(403);
    await expect(page.getByLabel('Staff username')).toBeEnabled();
    await page.getByLabel('Staff username').fill(member.username);
    await expect(page.getByRole('button', { name: 'Grant access' })).toBeEnabled();
    await page.getByRole('button', { name: 'Grant access' }).click({ timeout: 10_000 });
    await expect(page.getByText(member.username, { exact: true })).toBeVisible();
    const origin = new URL(page.url()).origin;
    const scan = () => staffContext.request.post(`${api}/scan`, { headers: { Origin: origin, 'x-ihype-door-viewer': staff.user.id }, data: { ticketId: seeded.serializedId } });
    const accepted = await scan();
    expect(accepted.status()).toBe(200);
    expect((await accepted.json()).ticket).not.toHaveProperty('holderName');
    expect((await scan()).status()).toBe(409);
    // Refund/void is represented by the existing secure status, no payment.
    await prisma.ticket.update({ where: { serializedId: seeded.serializedId }, data: { status: 'VOID' } });
    expect((await scan()).status()).toBe(410);

    // A second tab signs out while the first still holds a locally admitted
    // ticket. The old tab must not resurrect that bearer or post it using
    // a subsequent authorized owner's session.
    await prisma.ticket.update({ where: { serializedId: seeded.serializedId }, data: { status: 'VALID', scannedAt: null, scannedByUserId: null } });
    await staffPage.getByRole('button', { name: /download for the door|refresh the list/i }).click();
    await expect(staffPage.getByText(/1 ticket on the list/)).toBeVisible();
    await expect(staffPage.getByText(/this page could not be saved for offline in this browser/)).toBeVisible();
    await staffPage.route(`**/api/shows/${seeded.showId}/scan`, route => route.abort());
    await staffPage.getByLabel('Ticket code').fill(seeded.serializedId);
    await staffPage.getByRole('button', { name: /^check$/i }).click();
    await expect(staffPage.getByText(/Provisional offline admission/)).toBeVisible();
    const settingsTab = await staffContext.newPage();
    await settingsTab.goto('/app/me/settings');
    settingsTab.once('dialog', dialog => dialog.accept());
    const logout = settingsTab.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/signout');
    await settingsTab.getByRole('link', { name: 'Sign out', exact: true }).click();
    expect((await logout).status()).toBe(307);
    await settingsTab.waitForURL(url => url.pathname === '/');
    await expect(staffPage.getByRole('button', { name: /download for the door|refresh the list/i })).toBeDisabled();
    await expect(staffPage.getByRole('button', { name: /^check$/i })).toBeDisabled();
    await expect(staffPage.locator('.mmm-door-log-row')).toHaveCount(0);
    const evidence = await settingsTab.evaluate(id => localStorage.getItem(`ihype-door-quarantine:${id}`), seeded.showId);
    expect(evidence).toContain('evidenceOnly');
    expect(evidence).not.toContain(seeded.serializedId);
    await applySessionCookie(staffContext, owner.user.email, { profiles: [] });
    expect((await staffContext.request.get(`${api}/door-manifest`, bound)).status()).toBe(403);
    expect((await scan()).status()).toBe(403);
    expect((await prisma.ticket.findUniqueOrThrow({ where: { serializedId: seeded.serializedId } })).status).toBe('VALID');
    await settingsTab.close();
  } finally {
    await staffContext.setOffline(false);
    await prisma.doorScannerGrant.deleteMany({ where: { showId: seeded.showId } });
    await prisma.$disconnect();
    await staffContext.close();
  }
});
