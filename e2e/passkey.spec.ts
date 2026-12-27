import { test, expect } from '@playwright/test';
import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { canSeedSession, databaseUrl, seedPlayableStation, seedSessionCookie, sessionCookieName } from './fixtures/session';

// Passkey registration + discoverable-credential sign-in, using Chromium's
// built-in CDP WebAuthn virtual authenticator (no real hardware key or
// platform authenticator needed — this is Chromium's own supported testing
// mechanism for WebAuthn: https://developer.chrome.com/docs/devtools/webauthn).
//
// Seeds its own signed session to reach /settings without a magic-link/OTP
// round trip. The seeded test account should have zero passkeys registered at
// test start (matches
// scripts/reset-test-logins.mjs's role in CI) — if it already has one from
// a prior run, the "Add a passkey" step's assertion for the new entry
// showing up will still pass (it just becomes a 2nd entry), but the
// sign-in step further down authenticates with whichever discoverable
// credential the browser offers, so a stale leftover credential from an
// earlier failed run could make this flaky. Safe to leave — it's small dev
// hygiene, not a masking issue: a genuinely broken passkey flow still fails
// loudly rather than silently passing.
//
// Verified: the actual register+sign-in flow this test exercises works
// correctly end to end against a real `wrangler dev` (workerd) instance,
// including a real WebAuthn ceremony via Chromium's CDP virtual
// authenticator. Run via `node scripts/e2e-workerd.mjs` (see the
// environment note at the top of auth.spec.ts) — it cannot pass against
// this repo's default `npm run dev` webServer, same wasm-engine limitation.
// Sign-in may land on /welcome instead of /listen for a
// freshly-registered-passkey account (onboarding-incomplete redirect) —
// this test only asserts the user is no longer on the login screen, not a
// specific destination.
test.describe('Passkey registration and sign-in', () => {
  test('register a passkey in Settings, then sign in with it', async ({ page, context }) => {
    if (!canSeedSession()) {
      test.skip(true, 'Needs E2E_WORKERD_DATABASE_URL + AUTH_SECRET to seed a session.');
      return;
    }
    const { cookie: sessionCookie } = await seedSessionCookie('e2e-passkey@ihype.org');

    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });

    await context.addCookies([{
      name: sessionCookieName(),
      value: sessionCookie,
      domain: new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000').hostname,
      path: '/',
      secure: process.env.PLAYWRIGHT_AUTH_COOKIE_SECURE === 'true',
    }]);

    // 1. Register a new passkey from Settings.
    await page.goto('/settings');
    await expect(page.locator('body')).not.toContainText('Internal Server Error');

    const addButton = page.getByRole('button', { name: /add a passkey/i });
    await expect(addButton).toBeVisible({ timeout: 8000 });
    await addButton.click();
    await expect(page.getByText(/passkey added/i)).toBeVisible({ timeout: 10000 });

    // 2. Sign out (drop the session cookie) and authenticate with the
    // just-registered passkey via the login page's discoverable-credential
    // flow — no username entry, matching /api/auth/passkey/auth's GET
    // handler, which issues discoverable-credential options.
    await context.clearCookies();
    await page.goto('/login');
    // The button must exist and be visible — that assertion is the point of
    // keeping it against the .dc.html (conditional mediation is browser chrome
    // and Playwright cannot click it, so without this button there is no
    // sign-in coverage at all). Keep it strict.
    const passkeyButton = page.getByRole('button', { name: /sign in with passkey/i });
    await expect(passkeyButton).toBeVisible();

    // The click, though, is best-effort. The conditional ceremony is armed on
    // mount against the same discoverable credentials, and the CDP virtual
    // authenticator approves without a user gesture — so on a fast machine it
    // can complete, navigate away and detach this button before the click
    // lands. That is a success, not a failure, and pinning it as one made this
    // test fail for the app working correctly. What actually has to be true is
    // asserted immediately below: the session exists and we left /login.
    await passkeyButton.click({ timeout: 5000 }).catch(() => { /* ceremony won the race */ });

    // Destination varies (WORKBENCH_PATH — now /app/map — for an onboarded
    // account, /welcome for a freshly-registered-passkey one) — assert the
    // sign-in actually succeeded (left /login) rather than pin an exact route.
    await expect(page).not.toHaveURL(/\/login/, { timeout: 15000 });
    await expect(page.locator('body')).not.toContainText('Internal Server Error');

    await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
  });
});


/** New member, not a minted session: exercise the actual first-passkey signup
 * before using the real cookie for discovery, playback, HYPE and show details.
 * Chromium/CDP is a synthetic authenticator; the phone rehearsal is separate.
 * The other fixture account owns the scene, never the newly registered fan.
 */
test('a fresh passkey member can discover, play, HYPE, find a show and sign back in', async ({ page, context }, testInfo) => {
  test.skip(!canSeedSession(), 'Needs an isolated Workerd scratch database and auth secret.');
  test.setTimeout(120_000);

  // Fail closed before creating anything. The existing Workerd runner supplies
  // the localhost URL and documented always-pass TEST Turnstile key.
  const base = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://invalid.invalid');
  const scratch = new URL(process.env.E2E_WORKERD_DATABASE_URL ?? 'postgresql://invalid.invalid');
  const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
  expect(base.protocol).toBe('http:');
  expect(loopback.has(base.hostname) && loopback.has(scratch.hostname)).toBe(true);
  expect(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY).toBe('1x00000000000000000000AA');
  for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_TEST_SECRET_KEY', 'RESEND_API_KEY', 'MUX_TOKEN_ID', 'MUX_TOKEN_SECRET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'ACRCLOUD_ACCESS_KEY', 'OPENAI_API_KEY']) {
    expect(Boolean(process.env[name]), 'Provider credential must be absent: ' + name).toBe(false);
  }

  const stamp = Date.now().toString(36) + '-' + testInfo.retry;
  const city = 'QA Scene ' + stamp;
  const showTitle = 'QA launch show ' + stamp;
  const showSlug = 'qa-launch-show-' + stamp;
  const nextTitle = 'QA queue chime ' + stamp;
  const fixture = await seedSessionCookie('qa-scene-' + stamp + '@ihype.test', {
    profiles: [{ type: 'VENUE', name: 'QA launch venue ' + stamp, verified: true }],
  });
  const music = await seedPlayableStation({ fanUserId: fixture.user.id, key: 'launch-' + stamp });
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  let artistId: string;
  try {
    const artist = await db.profile.update({
      where: { slug: music.artistSlug },
      data: { city, stateRegion: 'ME', country: 'US', discoverable: true, verificationStatus: 'VERIFIED' },
      select: { id: true },
    });
    artistId = artist.id;
    await db.profile.update({
      where: { id: fixture.profiles[0].id },
      data: { city, stateRegion: 'ME', country: 'US', discoverable: true },
    });
    const track = await db.artistMediaAsset.update({
      where: { hexId: music.trackHexId },
      data: { sortOrder: 0, createdAt: new Date() },
      select: { storageUrl: true },
    });
    // The checked-in one-second signal chime, not a new upload or vendor asset.
    expect(track.storageUrl).toBe(new URL('/audio/samples/signal-chime.wav', base).href);
    await db.artistMediaAsset.create({
      data: {
        hexId: '0x' + createHash('sha256').update('qa-launch-next-' + stamp).digest('hex').slice(0, 32),
        title: nextTitle, originalFileName: 'signal-chime.wav', mimeType: 'audio/wav',
        fileSizeBytes: 1024, storageUrl: track.storageUrl, isPublished: true,
        sortOrder: 1, profileId: artistId,
      },
    });
    await db.show.create({
      data: {
        slug: showSlug, title: showTitle, startsAt: new Date(Date.now() + 3_600_000),
        timeZone: 'America/New_York', status: 'SCHEDULED', isTicketed: false,
        creatorId: fixture.user.id, venueProfileId: fixture.profiles[0].id,
        headlinerProfileId: artistId, moderationStatus: 'APPROVED', tags: [],
      },
    });
  } finally {
    await db.$disconnect();
  }

  // Only the loopback app and the already-configured TEST Turnstile widget
  // may receive browser traffic. No remote assets or payment/email flows.
  // Supply the synthetic broad city on same-origin scratch requests from the
  // start (including Next Link prefetch), never to the Turnstile frame. No
  // fake GPS or persisted location on the new member. Existing radius tests
  // separately prove neighboring towns and missing geography.
  await context.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === base.origin) {
      return route.continue({ headers: {
        ...request.headers(), 'cf-ipcity': city, 'cf-region-code': 'ME', 'cf-ipcountry': 'US',
      } });
    }
    return url.origin === 'https://challenges.cloudflare.com' ? route.continue() : route.abort();
  });
  await context.addInitScript(() => {
    localStorage.setItem('ihype_cookie_consent', 'accepted');
    // Existing short scratch chime naturally ends quickly; repeat is a
    // test-only preference so the real audio/queue assertions are not races.
    localStorage.setItem('ihype-global-media-player', JSON.stringify({ repeatMode: 'one', isAutoplay: false }));
  });
  await page.setViewportSize({ width: 393, height: 852 });
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true,
      hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    },
  });
  try {
    await page.goto('/');
    const entry = page.locator('.fan-entry:visible');
    await entry.getByRole('button', { name: 'Account', exact: true }).click();
    await entry.getByRole('link', { name: 'Sign Up to Join', exact: true }).click();
    await expect(page).toHaveURL(/\/register(?:[?#]|$)/);
    await page.getByRole('button', { name: /^Passkey/ }).click();
    await page.getByRole('checkbox', { name: /13 years/ }).check();
    // Wait for the real test widget's form token, without writing one or
    // intercepting a verification response. No repeated registration.
    await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 25_000 });
    const registered = page.waitForResponse(r => new URL(r.url()).pathname === '/api/register' && r.request().method() === 'POST');
    const verified = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/passkey/register-first' && r.request().method() === 'POST');
    await page.getByRole('button', { name: 'Create account with passkey' }).click();
    const account = await registered;
    expect(account.ok()).toBe(true);
    const registeredId: string = (await account.json()).id;
    expect(registeredId).toBeTruthy();
    expect((await verified).ok()).toBe(true);
    await page.waitForURL(url => url.pathname === '/app/map' || url.pathname === '/welcome', { timeout: 20_000 });
    const session = await page.request.get('/api/auth/session');
    expect(session.ok()).toBe(true);
    expect((await session.json()).user.id).toBe(registeredId);
    expect(registeredId).not.toBe(fixture.user.id);

    // The passkey route currently returns the map; if the product presents
    // Welcome instead, exit through the actual fan CTA rather than bypassing
    // first-run UI. In both cases the real header Listen link opens Discover.
    if (new URL(page.url()).pathname === '/welcome') {
      await page.getByRole('link', { name: /Start listening/ }).click();
      await expect(page).toHaveURL(/\/app\/map(?:[?#]|$)/);
    }
    const nav = page.locator('.adaptive-site-header .site-nav-links');
    await nav.getByRole('link', { name: 'Listen', exact: true }).click();
    await expect(page).toHaveURL(/\/app\/music\/discover(?:[?#]|$)/);
    const scene = page.getByRole('region', { name: 'Your local scene' });
    await expect(scene.getByText(/city only, wider location unavailable/)).toBeVisible();
    const localArtist = scene.locator('a[href="/app/artists/' + music.artistSlug + '"]');
    await expect(localArtist).toBeVisible();
    await localArtist.click();
    await expect(page).toHaveURL(new RegExp('/app/artists/' + music.artistSlug + '$'));
    const actions = page.locator('.profile-quick-actions:visible');
    await expect(page.locator('.mmm-mini:visible')).toHaveCount(0);
    await actions.getByRole('button', { name: 'Play ' + music.title, exact: true }).click();
    const mini = page.locator('.mmm-mini:visible');
    await expect(mini.locator('.mmm-mini-title')).toHaveText(music.title);
    const audio = page.locator('audio').first();
    await expect.poll(() => audio.evaluate(el => !(el as HTMLAudioElement).paused && (el as HTMLAudioElement).readyState >= 2)).toBe(true);
    await mini.locator('.mmm-mini-open').click();
    const full = page.getByRole('dialog', { name: 'Now playing' });
    await expect(full).toBeVisible();
    await full.getByRole('tab', { name: /Up next/ }).click();
    await expect(full.getByRole('region', { name: 'Up next' }).getByText(nextTitle, { exact: true })).toBeVisible();

    const hype = full.locator('.mmm-full-hype');
    await expect(hype).toHaveAttribute('aria-pressed', 'false');
    await expect(hype).toBeEnabled();
    const spent = page.waitForResponse(r => new URL(r.url()).pathname === '/api/hype' && r.request().method() === 'POST');
    await hype.click();
    expect((await spent).ok()).toBe(true);
    await expect(hype).toHaveAttribute('aria-pressed', 'true');
    await expect(hype).toBeDisabled();
    await full.getByRole('button', { name: 'Shrink back to the mini player' }).click();
    await expect(full).toBeHidden();
    await expect(mini.locator('.mmm-mini-title')).toHaveText(music.title);
    await actions.getByText('Upcoming shows', { exact: true }).click();
    await actions.getByRole('link', { name: new RegExp(showTitle) }).click();
    await expect(page).toHaveURL(new RegExp('/app/shows/' + showSlug + '$'));
    await expect(page.getByRole('heading', { name: showTitle, exact: true })).toBeVisible();
    // Stop at show details. No checkout, RSVP, ad, ticket or provider write.
    await page.goto('/app/me/settings');
    const logout = page.waitForResponse(r => {
      const request = r.request();
      if (request.method() !== 'GET' || !request.isNavigationRequest()) return false;
      const path = new URL(request.url()).pathname;
      const previous = request.redirectedFrom();
      // With browser routing enabled Chromium can report the followed
      // document instead of the original 307; accept only this signout's GET.
      return path === '/api/auth/signout'
        || (path === '/' && previous?.method() === 'GET'
          && new URL(previous.url()).pathname === '/api/auth/signout');
    });
    await page.getByRole('link', { name: 'Sign out', exact: true }).click();
    const signedOutNavigation = await logout;
    const location = signedOutNavigation.headers().location;
    const exactRedirect = signedOutNavigation.status() === 307 && Boolean(location)
      && new URL(location!, base).href === new URL('/', base).href;
    const followedDocument = signedOutNavigation.status() === 200 && signedOutNavigation.headers()['x-pathname'] === '/';
    expect(exactRedirect || followedDocument, 'signout GET must redirect to or render the actual homepage').toBe(true);
    await page.waitForURL(url => url.pathname === '/');
    const landing = page.locator('.fan-entry:visible');
    await landing.getByRole('button', { name: 'Account', exact: true }).click();
    const signIn = landing.getByRole('link', { name: 'Sign In', exact: true });
    await expect(signIn).toBeVisible();
    await expect(landing.getByRole('link', { name: 'Sign Up to Join', exact: true })).toBeVisible();
    const signedOut = await page.request.get('/api/auth/session');
    expect(signedOut.ok()).toBe(true);
    expect((await signedOut.json())?.user?.id ?? null).toBeNull();

    // The same real first-passkey credential can recover the same account.
    // Chromium may complete the conditional ceremony before a click lands;
    // success is the same user ID from the real session endpoint.
    await signIn.click();
    await page.waitForURL(url => url.pathname === '/login' || url.pathname.startsWith('/app/') || url.pathname === '/welcome');
    if (new URL(page.url()).pathname === '/login') {
      await page.getByRole('button', { name: 'Sign in with passkey' }).click({ timeout: 5_000 }).catch(() => { /* conditional ceremony may already have won */ });
    }
    await expect.poll(async () => {
      const response = await page.request.get('/api/auth/session');
      return (await response.json())?.user?.id ?? null;
    }, { timeout: 20_000 }).toBe(registeredId);
  } finally {
    await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
    await cdp.detach();
  }
});

test('signup fallback waits for a fresh bot challenge after the passkey prompt fails', async ({ page, context }) => {
  test.skip(!canSeedSession(), 'Needs isolated Workerd scratch database and auth secret.');
  const base = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000');
  const email = `fallback-${Date.now()}@example.test`;
  await context.route('**/*', route => {
    const origin = new URL(route.request().url()).origin;
    return origin === base.origin || origin === 'https://challenges.cloudflare.com' ? route.continue() : route.abort();
  });
  // Interrupt only the device-prompt setup, not either registration request
  // or the server bot check. The real configured test widget supplies both
  // challenge callbacks.
  await page.route('**/api/auth/passkey/register-first?*', route => route.fulfill({ status: 503, body: '{}' }));
  await page.goto('/register');
  const passkey = page.getByRole('button', { name: /^Passkey/ });
  await passkey.focus();
  await page.keyboard.press('Enter');
  await expect(passkey).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('checkbox', { name: /13 years/ }).check();
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 25_000 });
  // Hold the next widget's *real* callback until the fallback tap. The old
  // token is consumed, and the test deliberately does not fake a fresh one.
  await page.evaluate(() => {
    const widget = window.turnstile!;
    const original = widget.render.bind(widget);
    const state = window as Window & { releaseFallbackChallenge?: () => void };
    widget.render = (container, options) => original(container, {
      ...options,
      callback: (token: string) => {
        state.releaseFallbackChallenge = () => (options.callback as (token: string) => void)(token);
      },
    });
  });
  const registrations: Array<{ passkeyFlow?: boolean, email?: string, turnstileToken?: string }> = [];
  page.on('request', req => {
    if (new URL(req.url()).pathname === '/api/register' && req.method() === 'POST') registrations.push(req.postDataJSON());
  });
  const first = page.waitForResponse(r => new URL(r.url()).pathname === '/api/register' && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Create account with passkey' }).click();
  expect((await first).ok()).toBe(true);
  await expect(page.locator('.authcard-status-error[role=alert]')).toContainText('Could not start passkey setup');
  await page.getByLabel('Finish with a magic link').fill(email);
  await expect.poll(() => page.evaluate(() => Boolean((window as Window & { releaseFallbackChallenge?: () => void }).releaseFallbackChallenge)), { timeout: 25_000 }).toBe(true);
  const retry = page.getByRole('button', { name: 'Email me a link instead' });
  await retry.click();
  await expect(page.locator('.authcard-status-error[role=alert]')).toContainText('Still verifying');
  expect(registrations).toHaveLength(1);
  await page.evaluate(() => (window as Window & { releaseFallbackChallenge?: () => void }).releaseFallbackChallenge!());
  const second = page.waitForResponse(r => new URL(r.url()).pathname === '/api/register' && r.request().method() === 'POST');
  const mail = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/magic-link' && r.request().method() === 'POST');
  await retry.click();
  expect((await second).ok()).toBe(true);
  expect(registrations).toHaveLength(2);
  expect(registrations[0]).toMatchObject({ passkeyFlow: true, turnstileToken: expect.any(String) });
  expect(registrations[0].email).toBeUndefined();
  expect(registrations[1]).toMatchObject({ passkeyFlow: false, email, turnstileToken: expect.any(String) });
  const result = await mail;
  expect([200, 500]).toContain(result.status()); // scratch does not normally configure delivery
  if (!result.ok()) {
    await expect(page.locator('.authcard-status-error[role=alert]')).toBeVisible();
    await expect(retry).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Try passkey again' })).toHaveCount(0);
    const retried = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/magic-link' && r.request().method() === 'POST');
    await retry.click();
    await retried;
    expect(registrations).toHaveLength(2);
  }
});

test('advertiser registration is recoverable and same-company accounts remain distinct', async ({ page }) => {
  test.skip(!canSeedSession(), 'Needs isolated Workerd scratch database and auth secret.');
  const stamp = Date.now();
  const company = `Scratch Music ${stamp}`;
  const firstEmail = `advertiser-first-${stamp}@example.test`;
  const secondEmail = `advertiser-second-${stamp}@example.test`;
  async function register(email: string) {
    await page.goto('/advertise/register');
    await page.getByLabel('Company name').fill(company);
    await page.getByLabel('Email', { exact: true }).fill(email);
    const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/advertise/register' && r.request().method() === 'POST');
    await page.getByRole('button', { name: /Create advertiser account/ }).click();
    expect((await response).status()).toBe(200);
    await expect(page.getByText(/You do not need to register again/)).toBeVisible();
    await expect(page.locator('.aar-done').getByRole('link', { name: 'Sign in', exact: true })).toHaveAttribute('href', '/login?callbackUrl=/app/me/advertising');
  }
  await register(firstEmail);
  await register(secondEmail);
  await register(firstEmail);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  try {
    const members = await db.user.findMany({
      where: { email: { in: [firstEmail, secondEmail] } },
      select: { id: true, username: true, role: true, advertiserAccount: { select: { companyName: true } } },
    });
    expect(members).toHaveLength(2);
    expect(new Set(members.map(member => member.username)).size).toBe(2);
    for (const member of members) {
      expect(member.role).toBe('ADVERTISER');
      expect(member.advertiserAccount?.companyName).toBe(company);
    }
  } finally {
    await db.$disconnect();
  }
});
