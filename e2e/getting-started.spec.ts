import AxeBuilder from '@axe-core/playwright';
import { createHash } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { test, expect, type BrowserContext } from '@playwright/test';
import { applySessionCookie, canSeedSession, databaseUrl, seedSessionCookie } from './fixtures/session';

/**
 * The quick-start guide (`MmmGettingStarted`).
 *
 * It opens by itself once per browser session for a real member, and NOT in
 * an automated browser (every other spec starts as a fresh account and would
 * otherwise be testing a dialog). So this spec opens it the way a member does
 * after dismissing it: `?guide=1`, the link behind ME → Info → "How to use
 * iHYPE". Environment: through `node scripts/e2e-workerd.mjs`.
 */

test.skip(!canSeedSession(), 'Needs E2E_WORKERD_DATABASE_URL + AUTH_SECRET to seed a session.');

async function signIn(context: BrowserContext, email: string, profiles?: { type: 'ARTIST' | 'VENUE'; name: string }[]) {
  await applySessionCookie(context, email, { profiles });
  await context.addInitScript(() => {
    try { localStorage.setItem('ihype_cookie_consent', 'accepted'); } catch { /* private mode */ }
  });
}

test('an artist gets their setup steps, including their owned page verification', async ({ context, page }) => {
  await signIn(context, `e2e-guide-artist-${Date.now()}@ihype.org`, [{ type: 'ARTIST', name: 'Guide Test Band' }]);
  /* The dialog exists only once /api/me/getting-started has answered, and
     this test is the first request a cold worker serves: the pane's render,
     hydration, the route module's first load and its Prisma reads all land
     inside the same 5 s the assertion below allows. Wait for the read itself
     and assert it was OK — a 503 opens the dialog under the fan heading, which
     the locator would report as "not found" (flaked once, 2026-09-28). */
  const guideRead = page.waitForResponse((r) => r.url().includes('/api/me/getting-started'));
  await page.goto('/app/me?guide=1');
  expect((await guideRead).ok()).toBe(true);

  const dialog = page.getByRole('dialog', { name: 'Get your artist page ready' });
  await expect(dialog).toBeVisible();
  const steps = dialog.locator('.mmm-guide-step');
  await expect(steps).toHaveCount(6);
  await expect(steps.first()).toHaveAttribute('href', /\/app\/me\/profiles\?profile=.+&editor=about/);
  await expect(steps.nth(1)).toHaveAttribute('href', /\/verify\?profileId=.+/);
  await expect(steps.nth(2)).toHaveAttribute('href', /editor=media/);
  await expect(dialog.getByText('0 of 5 done')).toBeVisible();
  // An artist who has not finished the wizard is offered it.
  await expect(dialog.getByRole('link', { name: 'Or do it all in the guided setup' })).toHaveAttribute('href', /\/app\/me\/artists\/.+\/onboarding/);

  const axe = await new AxeBuilder({ page }).include('.mmm-guide').analyze();
  const serious = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(serious.map((v) => v.id)).toEqual([]);

  // "Don't show this again" is remembered, and closing clears the query.
  await dialog.getByLabel("Don't show this again").check();
  await dialog.getByRole('button', { name: 'Got it' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).not.toHaveURL(/guide=1/);
  const hidden = await page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith('ihype:getting-started:hidden:')));
  expect(hidden).toBe(true);

  // Forced reopen still works after dismissal and the verification link
  // actually enters the owner-scoped verification form, without a write.
  await page.goto('/app/me?guide=1');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Don't show this again")).toBeChecked();
  await dialog.getByRole('link', { name: /Verify your page/ }).click();
  await expect(page).toHaveURL(/\/verify\?profileId=.+/);
  await expect(page.getByRole('heading', { name: /Verify your Artist page/i })).toBeVisible();
});

test('a venue gets its own steps, Stripe among them', async ({ context, page }) => {
  await signIn(context, `e2e-guide-venue-${Date.now()}@ihype.org`, [{ type: 'VENUE', name: 'Guide Test Room' }]);
  await page.goto('/app/map?guide=1');
  const dialog = page.getByRole('dialog', { name: 'Get your venue ready' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.mmm-guide-step')).toHaveCount(7);
  await expect(dialog.getByRole('link', { name: /Set up Stripe/ })).toHaveAttribute('href', '/app/me/payouts?tab=settings');
  await expect(dialog.getByRole('link', { name: /Publish your first event/ })).toContainText('assign door staff for that event');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('a fan gets the tour, and ME → Info reopens it', async ({ context, page }) => {
  await signIn(context, `e2e-guide-fan-${Date.now()}@ihype.org`);
  await page.goto('/app/me?panel=info');
  const row = page.getByRole('link', { name: /How to use iHYPE/ });
  await expect(row).toHaveAttribute('href', '/app/me?guide=1');
  await row.click();
  const dialog = page.getByRole('dialog', { name: 'How iHYPE works' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.mmm-guide-step')).toHaveCount(7);
  await expect(dialog.getByRole('link', { name: /Find music/ })).toContainText('Data-saving');
  await expect(dialog.getByRole('link', { name: /Find music/ })).toContainText('Up next');
  await expect(dialog.getByRole('link', { name: /Invite friends with your HYPE link/ })).toContainText('not a content link');
  await expect(dialog.getByRole('link', { name: /Find shows near you/ })).toContainText('location is optional');
  await expect(dialog.getByRole('link', { name: /Keep your tickets here/ })).toContainText('download your ticket while online');
});

test('an advertiser without a creator page gets their own guide from the account row', async ({ context, page }) => {
  // Adding an advertiser profile does not change the user's role enum.
  await applySessionCookie(context, `e2e-guide-advertiser-${Date.now()}@ihype.org`, {
    role: 'FAN', advertiser: { companyName: 'Guide Test Sponsor' },
  });
  await context.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
  await page.goto('/app/me?guide=1');
  const dialog = page.getByRole('dialog', { name: 'Your advertiser guide' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.mmm-guide-step')).toHaveCount(2);
  await expect(dialog.getByRole('link', { name: /Read the terms and privacy policy/ })).toHaveAttribute('href', '/info?tab=terms');
  // Neither step purchases a campaign or bypasses the dashboard's native gate.
  await expect(dialog.getByRole('link', { name: /Manage your campaigns/ })).toHaveAttribute('href', '/app/me/advertising');
  await expect(dialog.getByRole('link', { name: /Manage your campaigns/ })).toContainText('Radio ads are labeled');
  await dialog.getByRole('link', { name: /Manage your campaigns/ }).click();
  await expect(page).toHaveURL(/\/app\/me\/advertising$/);
  await expect(page.getByRole('heading', { name: 'Guide Test Sponsor' })).toBeVisible();
});

test('mixed roles share one mobile guide and each verification points to the owned profile', async ({ context, page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const seeded = await applySessionCookie(context, `e2e-guide-multi-${Date.now()}@ihype.org`, {
    profiles: [{ type: 'ARTIST', name: 'Guide Test Verified Act', verified: true }, { type: 'VENUE', name: 'Guide Test Unverified Room' }],
    advertiser: { companyName: 'Guide Multi Sponsor' },
  });
  await context.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
  await page.goto('/app/me?guide=1');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const chooser = dialog.getByLabel('Guide for');
  await expect(chooser.locator('option')).toHaveCount(4);
  await chooser.selectOption('ARTIST');
  await expect(dialog.getByRole('heading', { name: 'Get your artist page ready' })).toBeVisible();
  const verified = dialog.getByRole('link', { name: /Verify your page/ });
  await expect(verified).toHaveAttribute('data-done', 'true');
  await expect(verified).toHaveAttribute('href', `/verify?profileId=${seeded.profiles.find((p) => p.type === 'ARTIST')!.id}`);
  await chooser.selectOption('VENUE');
  await expect(dialog.getByRole('heading', { name: 'Get your venue ready' })).toBeVisible();
  await expect(verified).not.toHaveAttribute('data-done', 'true');
  await expect(verified).toHaveAttribute('href', `/verify?profileId=${seeded.profiles.find((p) => p.type === 'VENUE')!.id}`);
  await chooser.selectOption('ADVERTISER');
  await expect(dialog.getByRole('heading', { name: 'Your advertiser guide' })).toBeVisible();
  await expect(dialog.locator('.mmm-guide-step')).toHaveCount(2);
  await chooser.selectOption('FAN');
  await expect(dialog.getByRole('heading', { name: 'How iHYPE works' })).toBeVisible();
  const fit = await dialog.evaluate((el) => ({
    overflow: el.scrollWidth - el.clientWidth,
    selectHeight: el.querySelector('select')?.getBoundingClientRect().height ?? 0,
  }));
  expect(fit.overflow).toBeLessThanOrEqual(1);
  expect(fit.selectHeight).toBeGreaterThanOrEqual(44);
  const close = dialog.getByRole('button', { name: 'Close the guide' });
  await close.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Got it' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('updated role guide keeps real workspace, draft and invite destinations at phone text sizes', async ({ context, page }) => {
  const seeded = await applySessionCookie(context, `e2e-guide-current-${Date.now()}@ihype.org`, {
    profiles: [{ type: 'ARTIST', name: 'Guide Current Artist', verified: true }, { type: 'VENUE', name: 'Guide Current Venue', verified: true }],
    advertiser: { companyName: 'Guide Current Advertiser' },
  });
  await context.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
  for (const width of [320, 393]) {
    await page.setViewportSize({ width, height: 852 });
    await page.goto('/app/me?guide=1');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await page.evaluate(() => document.documentElement.classList.add('a11y-large-text'));
    const chooser = dialog.getByLabel('Guide for');
    for (const role of ['ARTIST', 'VENUE', 'ADVERTISER', 'FAN']) {
      await chooser.selectOption(role);
      const steps = dialog.locator('.mmm-guide-step');
      const fit = await dialog.evaluate(el => ({ overflow: el.scrollWidth - el.clientWidth, width: el.getBoundingClientRect().width }));
      expect(fit.overflow).toBeLessThanOrEqual(1);
      expect(fit.width).toBeLessThanOrEqual(width);
      for (const step of await steps.all()) {
        const box = await step.boundingBox();
        expect(box!.height).toBeGreaterThanOrEqual(44);
        expect(box!.width).toBeGreaterThanOrEqual(44);
      }
      if (role === 'ARTIST' || role === 'VENUE') {
        const profile = seeded.profiles.find(p => p.type === role)!;
        const workspace = dialog.getByRole('link', { name: /Explore your profile workspace/ });
        await expect(workspace).toContainText('Dashboard');
        await expect(workspace).toContainText('Page creator');
        await expect(workspace).toHaveAttribute('href', `/app/me/profiles?profile=${profile.id}&workspace=dashboard`);
        if (role === 'ARTIST') await expect(workspace).toContainText('Press kit');
        else await expect(workspace).not.toContainText('Press kit');
        const event = dialog.getByRole('link', { name: role === 'ARTIST' ? /Add a show/ : /Publish your first event/ });
        await expect(event).toContainText('Private drafts stay separate.');
        await expect(event).toHaveAttribute('href', `/app/me/events/new?${role.toLowerCase()}=${profile.id}`);
        await expect(dialog.getByRole('link', { name: /Add a photo|Add your logo/ })).toContainText('explicitly publish');
        if (role === 'VENUE') await expect(event).toContainText('offline list');
      } else if (role === 'FAN') {
        await expect(dialog.getByRole('link', { name: /Find music/ })).toContainText('restored playback stays paused');
        await expect(dialog.getByRole('link', { name: /Find shows near you/ })).toContainText('Tonight’s shows');
        await expect(dialog.getByRole('link', { name: /Invite friends with your HYPE link/ })).toHaveAttribute('href', '/app/me?section=profiles');
      } else await expect(dialog.getByRole('link', { name: /Manage your campaigns/ })).toContainText('Buying a campaign is optional.');
    }
    await chooser.selectOption('VENUE');
    await dialog.getByRole('link', { name: /Explore your profile workspace/ }).click();
    const venue = seeded.profiles.find(p => p.type === 'VENUE')!;
    await expect(page).toHaveURL(new RegExp(`/app/me/profiles\\?profile=${venue.id}&workspace=dashboard`));
    await expect(page.locator(`.creator-workspace-panel[data-profile-id="${venue.id}"][data-workspace="dashboard"]`)).toBeVisible();
  }
});

test('automatic display and dismissal are scoped to each account on a shared browser', async ({ context, page }) => {
  // Only this spec exercises first-run automatic behavior; other specs use
  // explicit reopen so the guide cannot cover their independent test surfaces.
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false });
    localStorage.setItem('ihype_cookie_consent', 'accepted');
  });
  const first = await applySessionCookie(context, `e2e-guide-first-${Date.now()}@ihype.org`);
  const firstGuideRead = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/me/getting-started');
  await page.goto('/app/me');
  expect((await firstGuideRead).ok()).toBe(true);
  const dialog = page.getByRole('dialog', { name: 'How iHYPE works' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Got it' }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate((id) => sessionStorage.getItem(`ihype:getting-started:seen:${id}`), first.user.id)).toBe('1');

  // Use the actual sign-out lifecycle. Directly replacing the auth cookie
  // while the old signed-in document is live can race its session/provider
  // refresh and isn't how two members share this browser. Keep the same tab
  // and storage: the old account's marker MUST still exist after signing out.
  await page.goto('/app/me/settings');
  const logout = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/auth/signout');
  await page.getByRole('link', { name: 'Sign out', exact: true }).click();
  expect((await logout).status()).toBe(307);
  await page.waitForURL((url) => url.pathname === '/', { timeout: 15_000 });
  const signedOut = await page.request.get('/api/auth/session');
  expect(signedOut.ok()).toBe(true);
  expect((await signedOut.json())?.user?.id ?? null).toBeNull();
  expect(await page.evaluate((id) => sessionStorage.getItem(`ihype:getting-started:seen:${id}`), first.user.id)).toBe('1');

  const second = await applySessionCookie(context, `e2e-guide-second-${Date.now()}@ihype.org`);
  expect(second.user.id).not.toBe(first.user.id);
  // Scratch sign-in uses the same signed cookie the app's login emits. Assert
  // the new server session before asking the hydrated guide to show itself.
  const signedIn = await page.request.get('/api/auth/session');
  expect(signedIn.ok()).toBe(true);
  expect((await signedIn.json())?.user?.id).toBe(second.user.id);
  const secondGuideRead = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/me/getting-started');
  await page.goto('/app/me');
  expect((await secondGuideRead).ok()).toBe(true);
  await expect(dialog).toBeVisible();
  // This proves not just the server cookie but the hydrated provider identity:
  // the auto popup wrote the SECOND user's marker without losing the first.
  expect(await page.evaluate(({ firstId, secondId }) => ({
    first: sessionStorage.getItem(`ihype:getting-started:seen:${firstId}`),
    second: sessionStorage.getItem(`ihype:getting-started:seen:${secondId}`),
  }), { firstId: first.user.id, secondId: second.user.id })).toEqual({ first: '1', second: '1' });
  await dialog.getByLabel("Don't show this again").check();
  await dialog.getByRole('button', { name: 'Got it' }).click();
  await expect(dialog).toBeHidden();
  expect(await page.evaluate((id) => localStorage.getItem(`ihype:getting-started:hidden:${id}`), second.user.id)).toBe('1');
  expect(await page.evaluate((id) => localStorage.getItem(`ihype:getting-started:hidden:${id}`), first.user.id)).toBeNull();
  await page.goto('/app/me?guide=1');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("Don't show this again")).toBeChecked();
});

// The public walkthrough is an illustrative deck, not a real concert or a
// shortcut around signed agreements. Pin the current explanation via its
// existing navigation rather than asserting source strings alone.
test('the public walkthrough explains current HYPE, agreements and offline admission', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  await page.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
  await page.goto('/walkthrough');
  const next = page.getByRole('button', { name: 'Next slide' });
  await expect(next).toBeVisible();
  await next.click();
  await next.click();
  await expect(page.getByText(/illustrative show, Midnight Echo/)).toBeVisible();
  await next.click();
  await expect(page.getByText('One HYPE per target per 24 hours')).toBeVisible();
  await next.click();
  await next.click();
  await expect(page.getByText(/every act sign the split before ticket sales/)).toBeVisible();
  await next.click();
  await expect(page.getByText(/Payment processing costs still apply to the venue/)).toBeVisible();
  await expect(page.getByText(/iHYPE platform fee: \$0/)).toBeVisible();
  await next.click();
  await expect(page.getByText(/personal HYPE link to invite someone/)).toBeVisible();
  await expect(page.getByText(/not a playlist or event link/)).toBeVisible();
  await expect(page.getByText(/signup HYPE credit is capped daily/)).toBeVisible();
  await next.click();
  await expect(page.getByText(/admission is provisional until synced/)).toBeVisible();
  await next.click();
  await expect(page.getByText('Mobile web and installed app: Listen, Map, Tickets and Me.')).toBeVisible();
});

test('Welcome opens the real owned first tasks without a second guide overlay', async ({ context, page }) => {
  const stamp = Date.now();
  const foreign = await seedSessionCookie(`welcome-foreign-${stamp}@example.test`, { profiles: [{ type: 'ARTIST', name: 'Foreign Welcome Artist', verified: true }] });
  const member = await applySessionCookie(context, `welcome-mixed-${stamp}@example.test`, {
    profiles: [
      { type: 'ARTIST', name: 'Welcome Verified Artist', verified: true },
      { type: 'VENUE', name: 'Welcome Venue', verified: true },
    ], advertiser: { companyName: 'Welcome Advertiser' },
  });
  await context.addInitScript(() => {
    localStorage.setItem('ihype_cookie_consent', 'accepted');
    // Exercise the real first-run popup path rather than the bot convenience.
    Object.defineProperty(navigator, 'webdriver', { get: () => false });
  });
  const artist = member.profiles.find(p => p.name === 'Welcome Verified Artist')!;
  // The shared fixture upserts one page per role; create a genuinely distinct
  // second artist page so the test cannot accidentally reuse its verified row.
  const scratch = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const extraSlug = `welcome-unverified-${member.user.id}`;
  const unverified = await scratch.profile.create({
    data: { slug: extraSlug, hexId: '0x' + createHash('sha256').update(extraSlug).digest('hex').slice(0, 32), name: 'Welcome Unverified Artist', type: 'ARTIST', ownerId: member.user.id, genres: [], verificationStatus: 'UNVERIFIED' },
    select: { id: true },
  });
  await scratch.$disconnect();
  expect(unverified.id).not.toBe(artist.id);
  const venue = member.profiles.find(p => p.type === 'VENUE')!;
  for (const width of [320, 393]) {
    await page.setViewportSize({ width, height: 852 });
    await page.goto('/welcome?profile=' + foreign.profiles[0].id);
    const card = page.locator('.welcome-card:visible');
    await expect(card.getByRole('heading', { name: "You're in." })).toBeVisible();
    await expect(card.getByText('Foreign Welcome Artist')).toHaveCount(0);
    await expect(card.getByRole('link', { name: 'Manage your campaigns' })).toBeVisible();
    const unverifiedCard = card.getByRole('region', { name: 'Welcome Unverified Artist' });
    await expect(unverifiedCard.getByRole('link', { name: 'Verify your page' })).toHaveAttribute('href', '/verify?profileId=' + unverified.id);
    await expect(unverifiedCard.getByRole('link', { name: 'Upload a track' })).toHaveCount(0);
    const artistCard = card.getByRole('region', { name: 'Welcome Verified Artist' });
    await expect(artistCard.getByText('Your page ownership is verified.')).toBeVisible();
    await expect(artistCard.getByRole('link', { name: 'Upload a track' })).toHaveAttribute('href', `/app/me/profiles?profile=${artist.id}&editor=media&fromWelcome=1`);
    const venueCard = card.getByRole('region', { name: 'Welcome Venue' });
    await expect(venueCard.getByRole('link', { name: /Create an event/ })).toHaveAttribute('href', `/app/me/events/new?venue=${venue.id}&fromWelcome=1`);
    await page.evaluate(() => document.documentElement.classList.add('a11y-large-text'));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    for (const link of await card.getByRole('link').all()) expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  await page.getByRole('region', { name: 'Welcome Verified Artist' }).getByRole('link', { name: 'Upload a track' }).click();
  await expect(page.locator(`.creator-workspace-panel[data-profile-id="${artist.id}"][data-workspace="media"]`)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Upload track' })).toBeVisible();
  await expect.poll(() => page.evaluate(id => sessionStorage.getItem('ihype:getting-started:seen:' + id), member.user.id)).toBe('1');
  await expect(page.locator('.mmm-guide')).toHaveCount(0);
  await page.goto('/welcome');
  await page.getByRole('region', { name: 'Welcome Venue' }).getByRole('link', { name: /Create an event/ }).click();
  await expect(page.getByText('Welcome Venue', { exact: true })).toBeVisible();
  await expect(page.locator('.mmm-guide')).toHaveCount(0);
  // A deliberate private draft, never publish, send, or issue tickets.
  const title = `Welcome first draft ${stamp}`;
  await page.locator('#event-title:visible').fill(title);
  const localDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  await page.locator('#event-date:visible').fill(localDate);
  await page.locator('#event-time:visible').fill('19:00');
  await page.locator('#event-zone:visible').fill('America/New_York');
  const next = page.getByRole('button', { name: /Continue/ }).first();
  // Reliability now requires the organiser to confirm the actual venue clock.
  // The Welcome task must exercise that same explicit consent, not bypass it.
  await expect(next).toBeDisabled();
  await page.locator('#event-zone-confirmed:visible').check();
  await expect(next).toBeEnabled();
  const save = page.getByRole('button', { name: 'Save as draft' });
  for (let step = 0; step < 5 && !(await save.count()); step++) await page.getByRole('button', { name: /Continue/ }).first().click();
  const posted = page.waitForResponse(r => new URL(r.url()).pathname === '/api/shows' && r.request().method() === 'POST');
  await save.click();
  expect((await posted).ok()).toBe(true);
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  try {
    const draft = await db.show.findFirstOrThrow({ where: { creatorId: member.user.id, title }, select: { status: true, venueProfileId: true, isTicketed: true, startsAt: true, timeZone: true } });
    expect(draft).toMatchObject({ status: 'DRAFT', venueProfileId: venue.id, isTicketed: false, timeZone: 'America/New_York' });
    expect(new Intl.DateTimeFormat('en-CA', { timeZone: draft.timeZone!, year: 'numeric', month: '2-digit', day: '2-digit' }).format(draft.startsAt)).toBe(localDate);
    expect(new Intl.DateTimeFormat('en-GB', { timeZone: draft.timeZone!, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(draft.startsAt)).toBe('19:00');
  } finally { await db.$disconnect(); }
  await page.goto('/welcome');
  await page.getByRole('link', { name: 'Getting started', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});
