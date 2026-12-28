import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

import { canSeedSession, databaseUrl, seedSessionCookie, sessionCookieName } from './fixtures/session';
import {
  generateDeviceToken,
  getDeviceCookieName,
  hashDeviceToken,
  signDeviceCookieValue,
} from '../src/lib/admin-device';

/**
 * The admin console, driven for the first time.
 *
 * Nothing had ever rendered a single `/admin` page in a browser, and the
 * reason was the harness rather than the console: the layout's device gate
 * reads `ADMIN_DEVICE_SECRET` through `readRuntimeEnv`, `e2e-workerd.mjs` did
 * not forward it, so every admin URL redirected to `/admin/device-register`
 * and any spec would have measured the redirect. It is forwarded now, and this
 * is what makes that forwarding load-bearing rather than a capability nothing
 * uses.
 *
 * Two gates have to be satisfied and BOTH are real controls, so the spec
 * satisfies them the way the product does rather than working around them:
 *
 *   1. `isAdminSession()` reads the session role, and `auth()`'s jwt callback
 *      clamps that role to ADMIN only for an address in `DEFAULT_ADMIN_EMAILS`.
 *      A freshly seeded `admin-probe@example.com` with `role: 'ADMIN'` is
 *      clamped straight back down and lands on the map — measured, and it is
 *      the correct behaviour. So the fixture seeds the real admin address
 *      against the scratch database.
 *   2. The device gate wants a registered `AdminDevice` row whose `tokenHash`
 *      matches the signed cookie.
 *
 * What is asserted is the CONTRACT of the tab split, not its contents: every
 * tab answers, each marks itself current, an unknown tab falls back rather
 * than rendering an empty console, and the feature board leads the overview.
 * Asserting particular panels would break on every legitimate move of one.
 */

const ADMIN_EMAIL = 'admin@ihype.org';
const TABS = ['overview', 'activity', 'support', 'finance', 'system'] as const;

function canReachConsole(): boolean {
  return canSeedSession() && Boolean(process.env.ADMIN_DEVICE_SECRET);
}

test.describe('admin console', () => {
  test.skip(
    !canReachConsole(),
    'needs a seeded database, AUTH_SECRET and ADMIN_DEVICE_SECRET (forwarded by scripts/e2e-workerd.mjs)',
  );

  test('all application tables preserve default-deny RLS after applying the reconciliation migration to scratch', async () => {
    expect(['localhost', '127.0.0.1', '[::1]']).toContain(new URL(databaseUrl()).hostname);
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    try {
      // Workerd CI builds its scratch schema with prisma db push, which
      // intentionally does NOT execute SQL migrations (including RLS).
      // Apply the exact checked-in migration to the guarded loopback scratch
      // database to test the actual DDL, rather than assert a db-push side effect.
      const sql = readFileSync('prisma/migrations/20261228210200_reconcile_public_table_rls/migration.sql', 'utf8');
      await prisma.$executeRawUnsafe(sql);
      await prisma.$executeRawUnsafe(sql); // idempotent on a repaired database.
      const unprotected = await prisma.$queryRaw<{ table_name: string }[]>`
        SELECT c.relname::text AS table_name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND c.relname <> '_prisma_migrations' AND NOT c.relrowsecurity
        ORDER BY c.relname
      `;
      expect(unprotected).toEqual([]);
    } finally {
      await prisma.$disconnect();
    }
  });

  test('every domain tab renders, and an unknown one falls back to Overview', async ({ browser }) => {
    const seeded = await seedSessionCookie(ADMIN_EMAIL, { role: 'ADMIN', adminSession: true });

    /* `databaseUrl()`, not `DATABASE_URL`: CI deliberately points that variable
       at a placeholder (the worker reaches Postgres through Hyperdrive, seeded
       from E2E_WORKERD_DATABASE_URL), so reading it directly could never have
       connected. This spec had never executed — it is not in
       `e2e-workerd.mjs`'s shard allowlist — which is how the divergence
       survived. Every other spec resolves the URL through the fixture. */
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: databaseUrl() }),
    });
    const deviceToken = generateDeviceToken();
    try {
      /* Own the state this asserts on: a device row left by an earlier run
         belongs to a token this run does not hold. */
      await prisma.adminDevice.deleteMany({ where: { userId: seeded.user.id } });
      await prisma.adminDevice.create({
        data: { userId: seeded.user.id, tokenHash: hashDeviceToken(deviceToken), label: 'e2e' },
      });
      // Synthetic aggregate-only fixtures in CI's scratch database; no email sends.
      const { emailReceiptDay } = await import('../src/lib/resend-outcomes');
      const day = emailReceiptDay(new Date());
      for (const [outcome, count] of [['delivered', 8], ['transient', 3], ['unknownBounce', 2]] as const) {
        await prisma.emailWebhookDaily.upsert({ where: { day_outcome: { day, outcome } },
          create: { day, outcome, count }, update: { count } });
      }
    } finally {
      await prisma.$disconnect();
    }

    const context = await browser.newContext();
    const secure = process.env.PLAYWRIGHT_AUTH_COOKIE_SECURE === 'true';
    const domain = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000').hostname;
    await context.addCookies([
      { name: sessionCookieName(true), value: seeded.cookie, domain, path: '/', secure },
      {
        name: getDeviceCookieName(),
        value: signDeviceCookieValue(deviceToken),
        domain,
        path: '/',
        secure,
      },
    ]);
    const page = await context.newPage();

    const failures: string[] = [];
    page.on('pageerror', (error) => failures.push(String(error)));

    for (const tab of TABS) {
      /* Never `networkidle` here: AdminPulse polls, so the network never goes
         idle and the wait can only time out. */
      await page.goto(`/admin?tab=${tab}`, { waitUntil: 'domcontentloaded' });
      /* `.first()`: the page streams under `loading.tsx`, and for a frame the
         strip can be in the document twice while React swaps the streamed
         segment in — measured (a 1,2,1 sequence sampled at 50ms). Strict mode
         fails on that frame; the count assertion below is what proves there is
         exactly one once the page has settled. */
      await expect(page.locator('.admin-tabstrip').first()).toBeVisible();
      /* The gate redirects rather than 403s, so a URL check is what proves we
         are actually on the console and not looking at the map. */
      expect(new URL(page.url()).pathname, `${tab} redirected away`).toBe('/admin');
      await expect(page.locator('.admin-tabstrip a[aria-current="page"]')).toHaveCount(1);
      /* Each domain owns at least one panel; an empty tab is a move that lost
         its contents. */
      expect(await page.locator('h2').count(), `${tab} rendered no panels`).toBeGreaterThan(0);
    }

    await page.goto('/admin?tab=not-a-tab', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.admin-tabstrip a[aria-current="page"]')).toHaveText('Overview');

    /* The board leads the overview, and every capability in the catalogue is
       on it — a board that silently renders a subset is the failure mode the
       lib's own header is about. */
    await page.goto('/admin?tab=overview', { waitUntil: 'domcontentloaded' });
    const { FEATURE_CATALOGUE } = await import('../src/lib/admin-feature-board');
    await expect(page.locator('.admin-feature-card')).toHaveCount(FEATURE_CATALOGUE.length);
    await expect(page.getByRole('link', { name: 'Nightly QA results' })).toHaveAttribute('href', /actions\/workflows\/nightly\.yml$/);
    const oversight = page.getByTestId('admin-oversight');
    await expect(oversight).toBeVisible();
    await expect(oversight.getByRole('heading', { name: 'Operations command center' })).toBeVisible();
    await expect(oversight.getByRole('list', { name: 'Prioritized review queues' }).getByRole('listitem')).toHaveCount(5);
    await expect(oversight.getByRole('link', { name: 'Privacy requests' })).toHaveAttribute('href', '/admin/tickets/support?status=OPEN&queue=privacy');
    await expect(oversight.getByText('Projected additional track payload (60 days)')).toBeVisible();
    await expect(oversight.getByText('Vendor spending, quota headroom and 60-day funding risk: unverified.')).toBeVisible();
    const pulse = page.getByRole('region', { name: 'Platform pulse' });
    await pulse.getByRole('tab', { name: /Comms/ }).click();
    await expect(pulse.getByText('Delivery events', { exact: true })).toBeVisible();
    const providerResponse = await context.request.get('/api/admin/pulse');
    expect(providerResponse.status()).toBe(200);
    const payload = await providerResponse.json();
    const stats = payload.sections.find((section: { id: string }) => section.id === 'comms').stats;
    expect(stats).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'provider_delivered', value: 8 }),
      expect.objectContaining({ id: 'provider_transient', value: 3 }),
      expect.objectContaining({ id: 'provider_unknown', value: 2 }),
      expect.objectContaining({ id: 'provider_permanent', value: null }),
    ]));

    await expect(page.locator('.admin-feature-card').filter({ hasText: 'Website video uploads' })).toHaveCount(1);
    /* The fold: rows that need a decision are open, the rest are one summary
       line under a closed <details>. Every card is still in the document — a
       fold hides, it does not remove — so the count above holds whether the
       fold is open or shut, and this checks the shut half is really shut. */
    const rest = page.locator('.admin-feature-rest');
    if (await rest.count()) {
      await expect(rest).not.toHaveAttribute('open', /.*/);
      await expect(rest.locator('.admin-feature-card').first()).toBeHidden();
    }
    /* The routine board: four cadences behind one strip, one panel showing. */
    const routine = page.getByTestId('admin-routine');
    await expect(routine).toBeVisible();
    /* The tabs by NAME, not by full text — a tab with work in it carries a
       count badge, and "Monthly1" is what a due restore drill reads as. */
    await expect(routine.locator('[role="tab"] .routine-tab-label')).toHaveText(['Daily', 'Weekly', 'Monthly', 'Automated']);
    await expect(routine.locator('[role="tabpanel"]')).toHaveCount(1);
    await routine.getByRole('tab', { name: 'Automated' }).click();
    await expect(routine.locator('.routine-row[data-kind="job"]').first()).toBeVisible();
    /* Worst first: whatever the environment, the top card must not be an OK
       one while a blocked one exists further down. */
    const states = await page.locator('.admin-feature-card').evaluateAll((cards) =>
      cards.map((card) => card.className.replace(/.*admin-feature-(\w+).*/, '$1')),
    );
    const rank = ['blocked', 'attention', 'unknown', 'off', 'idle', 'ok'];
    const ranks = states.map((state) => rank.indexOf(state));
    expect(ranks, 'the board is not ordered worst-first').toEqual([...ranks].sort((a, b) => a - b));

    // Even a verified admin with a registered device cannot mint old admission codes.
    const oldAdmission = await context.request.post('/api/admin/invite-codes', {
      headers: { Origin: new URL(page.url()).origin },
      data: {},
    });
    expect(oldAdmission.status()).toBe(410);

    // Deliberate synthetic returning-listener record: old creation, new completion.
    // Query only scratch aggregate counts; no media fetch or user playback.
    const returning = await seedSessionCookie('admin-insights-returning@example.test');
    const insightPrisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    const fixtureMediaId = 'admin-insights-returning-qualifying';
    try {
      const now = new Date();
      await insightPrisma.mediaListen.upsert({
        where: { userId_mediaId: { userId: returning.user.id, mediaId: fixtureMediaId } },
        create: { userId: returning.user.id, mediaId: fixtureMediaId, title: 'Scratch qualified record', mediaUrl: '/scratch-only', artistName: 'Synthetic fixture', createdAt: new Date(now.getTime() - 21 * 86400000), completedAt: now },
        update: { completedAt: now },
      });
      const { demoUserEmails } = await import('../src/lib/runtime-flags');
      const excluded = await insightPrisma.user.findMany({ where: { email: { in: demoUserEmails } }, select: { id: true } });
      const expected = await insightPrisma.mediaListen.count({ where: { completedAt: { gte: new Date(now.getTime() - 7 * 86400000) }, userId: { notIn: excluded.map((u) => u.id) } } });
      await page.reload({ waitUntil: 'domcontentloaded' });
      const insights = page.getByTestId('admin-oversight');
      await expect(insights.getByText('Qualified member-track / member-show records (7 days)')).toBeVisible();
      const trackCount = insights.locator('.admin-list-row').filter({ hasText: 'Qualified member-track / member-show records' }).locator('strong');
      await expect(trackCount).toHaveText(new RegExp('^' + expected + ' / '));
      await expect(insights.getByText('Unknown — no attempt/start/failure totals')).toBeVisible();
      await expect(insights.getByText('Unknown until verified closed-month actual costs', { exact: false })).toBeVisible();
    } finally {
      await insightPrisma.mediaListen.deleteMany({ where: { userId: returning.user.id, mediaId: fixtureMediaId } });
      await insightPrisma.$disconnect();
    }

    const desktop = page.viewportSize();
    await page.setViewportSize({ width: 393, height: 852 });
    try {
      await expect.poll(async () => oversight.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    } catch (error) {
      // Keep the actual overflow gate. Record offending descendants rather
      // than leaving a false result without the element or dimensions.
      console.error('Command center width diagnostics', await oversight.evaluate((panel) => {
        const bounds = panel.getBoundingClientRect();
        return {
          clientWidth: panel.clientWidth,
          scrollWidth: panel.scrollWidth,
          descendants: [...panel.querySelectorAll('*')].flatMap((element) => {
            const rect = element.getBoundingClientRect();
            if (rect.right <= bounds.right + 1 && rect.left >= bounds.left - 1 && element.scrollWidth <= element.clientWidth + 1) return [];
            return [{ tag: element.tagName, className: element.className, clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, left: rect.left, right: rect.right }];
          }).slice(0, 30),
        };
      }));
      throw error;
    }
    expect((await oversight.getByRole('link', { name: 'Privacy requests' }).boundingBox())?.height).toBeGreaterThanOrEqual(44);
    if (desktop) await page.setViewportSize(desktop);

    // The deep link must reach the full oldest-first queue, not only the six
    // recent support records on the console. No real action is executed.
    const queuePrisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    const fixtureIds: string[] = [];
    try {
      const privacyFixture = await queuePrisma.supportRequest.create({
        data: { type: 'PRIVACY_DELETION', subject: 'Synthetic deletion review', details: 'QA fixture only', status: 'OPEN', priority: 'HIGH', createdAt: new Date('2000-01-01T00:00:00Z') },
      });
      fixtureIds.push(privacyFixture.id);
      const supportFixture = await queuePrisma.supportRequest.create({
        data: { type: 'GENERAL', subject: 'Synthetic general support', details: 'QA fixture only', status: 'OPEN', priority: 'NORMAL', createdAt: new Date('2000-01-01T00:00:00Z') },
      });
      fixtureIds.push(supportFixture.id);
      await page.getByTestId('admin-oversight').getByRole('link', { name: 'Privacy requests' }).click();
      await expect(page.getByRole('navigation', { name: 'Support queue categories' }).getByRole('link', { name: 'Privacy requests' })).toHaveAttribute('aria-current', 'page');
      await expect(page.getByText('Synthetic deletion review')).toBeVisible();
      await expect(page.getByText('Synthetic general support')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Execute erasure' }).first()).toBeVisible();
      await page.getByRole('navigation', { name: 'Support queue categories' }).getByRole('link', { name: 'Other support' }).click();
      await expect(page.getByText('Synthetic general support')).toBeVisible();
      await expect(page.getByText('Synthetic deletion review')).toHaveCount(0);
    } finally {
      try {
        await queuePrisma.supportRequest.deleteMany({ where: { id: { in: fixtureIds } } });
      } finally {
        await queuePrisma.$disconnect();
      }
    }

    // Existing verified admin/device session; read-only campaign triage on scratch.
    const advertiser = await seedSessionCookie(`e2e-admin-ad-review-${Date.now().toString(36)}@ihype.org`, { advertiser: {
      companyName: 'Synthetic campaign review', campaigns: [
        { title: 'QA ad awaiting review', status: 'PENDING', pricingModel: 'SPONSORSHIP', budgetCents: 2500, createdAt: new Date() },
        { title: 'QA ad awaiting payment', status: 'AWAITING_PAYMENT', pricingModel: 'SPONSORSHIP', budgetCents: 6000, createdAt: new Date() },
      ],
    } });
    const adPrisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    try {
      await page.setViewportSize({ width: 320, height: 600 });
      await page.goto('/admin/ads?status=PENDING&q=QA%20ad%20awaiting');
      const adminAds = page.locator('.admin-ad-readiness:visible');
      await expect(adminAds).toHaveCount(1);
      const review = adminAds.locator('.panel').filter({ hasText: 'QA ad awaiting review' });
      await expect(review).toContainText('Maximum quoted charge: $25.00');
      await expect(review.getByRole('button', { name: /Approve.*for payment/ })).toBeVisible();
      await expect(review).not.toContainText('budget remaining');
      await expect(adminAds.getByText('QA ad awaiting payment')).toHaveCount(0);
      const select = adminAds.getByRole('combobox', { name: 'All statuses' });
      await select.selectOption('AWAITING_PAYMENT');
      await expect(adminAds.getByText('QA ad awaiting payment')).toBeVisible();
      await expect(adminAds.getByText('QA ad awaiting review')).toHaveCount(0);
      await expect(adminAds.getByRole('button', { name: /Approve/ })).toHaveCount(0);
      for (const width of [320, 393]) {
        await page.setViewportSize({ width, height: 600 });
        await expect.poll(() => adminAds.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      }
      await page.evaluate(() => { document.documentElement.style.fontSize = '150%'; });
      await expect.poll(() => adminAds.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      // Never invoke approval/rejection or checkout.
    } finally {
      await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
      await adPrisma.ad.deleteMany({ where: { advertiserId: advertiser.user.id } });
      await adPrisma.$disconnect();
    }

    expect(failures, 'the console threw in the browser').toEqual([]);
    await context.close();
  });
});

/**
 * ONE PASSKEY OPENS THE CONSOLE (2026-09-27; owner: "When I log into the admin
 * account on my iOS device, it takes me on a long run around to authenticate
 * and ultimately doesn't let me in. I want to be able to use a passkey").
 *
 * Driven with Chromium's CDP virtual authenticator, the mechanism
 * `passkey.spec.ts` uses. Two roads, both ending on the console:
 *   1. signed in, device never seen → the register page asks for the passkey
 *      once, with no error on screen;
 *   2. signed out → `/admin` → sign in with the passkey → the console, with no
 *      register page in between, because the sign-in bound the device.
 */
test.describe('admin console — passkey only', () => {
  test.skip(
    !canReachConsole(),
    'needs a seeded database, AUTH_SECRET and ADMIN_DEVICE_SECRET (forwarded by scripts/e2e-workerd.mjs)',
  );

  test('a member session cannot open admin and a staff passkey opens it directly', async ({ browser }) => {
    const seeded = await seedSessionCookie(ADMIN_EMAIL, { role: 'ADMIN' });
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    try {
      // Own the state: no devices, and no passkeys the virtual authenticator does not hold.
      await prisma.adminDevice.deleteMany({ where: { userId: seeded.user.id } });
      await prisma.passkey.deleteMany({ where: { userId: seeded.user.id } });
    } finally {
      await prisma.$disconnect();
    }

    const context = await browser.newContext();
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
      },
    });
    const secure = process.env.PLAYWRIGHT_AUTH_COOKIE_SECURE === 'true';
    const domain = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000').hostname;
    await context.addCookies([{ name: sessionCookieName(), value: seeded.cookie, domain, path: '/', secure }]);

    const staffSeed = await seedSessionCookie(ADMIN_EMAIL, { role: 'ADMIN', adminSession: true });
    await context.addCookies([{ name: sessionCookieName(true), value: staffSeed.cookie, domain, path: '/', secure }]);
    await page.goto('/app/me/settings');
    await page.getByRole('button', { name: /add a passkey/i }).click();
    await expect(page.getByText(/passkey added/i)).toBeVisible({ timeout: 10000 });

    await context.clearCookies({ name: sessionCookieName(true) });
    expect((await context.request.get('/api/auth/passkey/register')).status()).toBe(403);
    const api = await context.request.get('/api/admin/pulse');
    expect(api.status()).toBe(403);
    await page.goto('/admin', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/admin\/login\?callbackUrl=%2Fadmin/);
    const visited: string[] = [];
    page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname); });
    await page.getByRole('button', { name: /sign in with staff passkey/i }).click();
    await expect(page.locator('.admin-tabstrip').first()).toBeVisible({ timeout: 15000 });
    expect(new URL(page.url()).pathname).toBe('/admin');
    expect(visited, 'the sign-in should have bound the device').not.toContain('/admin/device-register');

    await context.close();
  });
});
