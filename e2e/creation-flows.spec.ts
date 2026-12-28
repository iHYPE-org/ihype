import { test, expect, type BrowserContext } from '@playwright/test';
import { applySessionCookie, canSeedSession, databaseUrl, seedSessionCookie } from './fixtures/session';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';

/**
 * THE CREATION FLOWS — the alpha acceptance list's untested middle.
 *
 * Every surface here existed before it had a test, and one of them is the
 * cautionary tale: TrackUploadPanel was the only client of /api/artist-media
 * and was MOUNTED NOWHERE from the legacy artist page's retirement until
 * 2026-08-26 — no artist could upload a track at all, and nothing red said so.
 * A flow that exists but cannot be reached is exactly what an end-to-end walk
 * catches and a unit test structurally cannot.
 *
 * These tests drive the real UI (the create card, the file input, the publish
 * button), not the API. Where a flow ends in an async server judgement (the
 * upload scan), the assertion is the surface's own settled state, not a
 * network response.
 *
 * Runs in ITS OWN SHARD (see DEFAULT_TEST_SHARDS in scripts/e2e-workerd.mjs —
 * an allowlist: a spec not listed there silently never runs). A fresh workerd
 * per shard also keeps this suite clear of the known per-request PrismaClient
 * memory growth in long-lived dev servers.
 */

const EMAIL = 'e2e-creation@ihype.org';

/* Run-unique address suffix. These flows CREATE state (a profile, an
 * advertiser account), and a rerun against last run's rows tests a different
 * thing — the advertiser test regressed exactly this way: the account already
 * existed, the route redirected before the form ever rendered, and the fill
 * timed out. Fresh rows per run keep every run the first run. The scratch DB
 * is recreated per CI job, so the rows do not accumulate anywhere real. */
const RUN = Date.now().toString(36);

/** Exactly one visible match, then that match — the settle this repo's
 * streaming shells require. While a route streams, Next holds a staged copy of
 * the content and an unscoped locator resolves to BOTH nodes: strict mode
 * fails, and `.first()` would be worse (it can pick the staged copy, whose
 * handlers are not attached — a click that "works" and does nothing). Same
 * pattern as mmm-shell.spec.ts, learned there the expensive way. */
async function settled(page: import('@playwright/test').Page, selector: string) {
  const one = page.locator(`${selector}:visible`);
  await expect(one).toHaveCount(1);
  return one;
}

async function signIn(
  context: BrowserContext,
  email = EMAIL,
  profiles: { type: 'ARTIST' | 'VENUE'; name: string; verified?: boolean }[] = [],
) {
  test.skip(!canSeedSession(), 'AUTH_SECRET and a scratch DATABASE_URL are required.');
  return applySessionCookie(context, email, { profiles });
}

test('Arabic event selectors have separate labels, keyboard selection, and explicit lookup states', async ({page,context,baseURL}) => {
  await signIn(context,`e2e-picker-${RUN}@ihype.org`,[
    {type:'ARTIST',name:'Scratch Keyboard Artist',verified:true},
    {type:'VENUE',name:'Scratch Keyboard Venue',verified:true}
  ]);
  await context.addCookies([{name:'ihype_locale',value:'ar',url:baseURL!}]);
  await page.setViewportSize({width:320,height:600});
  await page.addInitScript(()=>localStorage.setItem('ihype-accessibility-settings',JSON.stringify({textScale:1.4})));
  await page.goto('/app/me/events/new');
  await expect(page.locator('html')).toHaveAttribute('dir','rtl');
  const venue=page.getByRole('combobox',{name:'المكان',exact:true});
  const artist=page.getByRole('combobox',{name:'الفنان/الفنانون',exact:true});
  await expect(venue).toHaveCount(1); await expect(artist).toHaveCount(1);
  expect(await venue.getAttribute('id')).not.toBe(await artist.getAttribute('id'));
  await venue.fill('No real matching profile '+RUN);
  await expect(page.getByText('لا توجد ملفات شخصية مطابقة.',{exact:true})).toBeVisible();
  await venue.press('Escape');
  await expect(page.getByText('لا توجد ملفات شخصية مطابقة.',{exact:true})).toBeHidden();
  await artist.fill('Scratch Keyboard Artist');
  const option=page.getByRole('option',{name:'Scratch Keyboard Artist',exact:true});
  await expect(option).toBeVisible();
  await artist.press('Escape');
  await expect(artist).toHaveAttribute('aria-expanded','false');
  await artist.press('ArrowDown');
  await expect(artist).toHaveAttribute('aria-activedescendant', (await option.getAttribute('id'))!);
  await artist.press('Enter');
  const remove=page.getByRole('button',{name:'إزالة Scratch Keyboard Artist'});
  await expect(remove).toBeFocused();
  const box=(await remove.boundingBox())!;
  expect(box.width).toBeGreaterThanOrEqual(44); expect(box.height).toBeGreaterThanOrEqual(44);
  await remove.press('Enter');
  await expect(artist).toBeFocused();
  await page.route('**/api/shows/profile-picker?*',route=>route.fulfill({status:503,json:{error:'scratch failure'}}));
  await artist.fill('Scratch unavailable');
  await expect(page.locator('.field').filter({has:artist}).getByRole('status')).not.toHaveText('');
  await expect(page.locator('.field').filter({has:artist}).getByRole('status')).not.toHaveText('جارٍ البحث…');
  await expect(artist).toHaveAttribute('aria-expanded','false');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test.describe('profile permission boundaries', () => {
  test('signed-out users cannot list artist uploads or complete onboarding', async ({ request }) => {
    const media = await request.get('/api/artist-media?profileId=missing');
    expect(media.status()).toBe(401);
    const onboarding = await request.post('/api/profile/onboarding-complete', {
      data: { profileId: 'missing' },
    });
    expect(onboarding.status()).toBe(401);
  });

  test('a different signed-in member cannot read uploads or finish another artist onboarding', async ({ browser }) => {
    test.skip(!canSeedSession(), 'Requires isolated Workerd scratch database');
    const ownerContext = await browser.newContext();
    const visitorContext = await browser.newContext();
    try {
      const owner = await applySessionCookie(ownerContext, `e2e-permission-owner-${RUN}@ihype.org`, {
        profiles: [{ type: 'ARTIST', name: 'Permission Boundary Artist', verified: true }],
      });
      await applySessionCookie(visitorContext, `e2e-permission-visitor-${RUN}@ihype.org`);
      const profileId = owner.profiles[0].id;
      const ownerRead = await ownerContext.request.get(`/api/artist-media?profileId=${profileId}`);
      expect(ownerRead.status()).toBe(200);

      const visitorRead = await visitorContext.request.get(`/api/artist-media?profileId=${profileId}`);
      expect(visitorRead.status()).toBe(403);

      const visitorWrite = await visitorContext.request.post('/api/profile/onboarding-complete', {
        data: { profileId },
      });
      expect(visitorWrite.status()).toBe(403);

      const ownerWrite = await ownerContext.request.post('/api/profile/onboarding-complete', {
        data: { profileId },
      });
      expect(ownerWrite.status()).toBe(200);
      expect((await ownerWrite.json()).ok).toBe(true);
      const repeated = await ownerContext.request.post('/api/profile/onboarding-complete', {
        data: { profileId },
      });
      expect(repeated.status()).toBe(200);
      expect((await repeated.json()).alreadyOnboarded).toBe(true);
    } finally {
      await ownerContext.close();
      await visitorContext.close();
    }
  });
});

test.describe('creating pages', () => {
  test('a fan creates an artist page through the page creator', async ({ context, page }) => {
    // A fresh address per concern: this user must START with no profiles, or
    // the creator renders "add another" state and the assertions drift.
    await signIn(context, `e2e-create-artist-${RUN}@ihype.org`);
    await page.goto('/app/me/profiles');

    /* A member with NO pages lands on the empty state, and the creator grid is
       behind its CTA. `cta.count()` sampled immediately races the stream — it
       reads 0 before hydration and skips a click that was needed (measured:
       both page tests timed out that way). Wait for EITHER surface to exist,
       then click through the one that did. */
    const cta = page.getByRole('button', { name: /Create your first page/i });
    const artistCard = page.getByRole('button', { name: /Artist Page/i });
    await expect(cta.or(artistCard).first()).toBeVisible({ timeout: 15_000 });
    if (await cta.count()) await cta.first().click();
    await artistCard.first().click();
    await page.getByPlaceholder(/Artist Page name/i).fill('Creation Flow Artist');
    /* The attestation is artist-only and load-bearing: the Create button is
       disabled until it is ticked, which is itself worth asserting — an artist
       page without the upload-rights attestation is a policy hole. */
    const create = page.getByRole('button', { name: 'Create', exact: true });
    await expect(create).toBeDisabled();
    await page.getByRole('checkbox').check();
    await create.click();

    // The page appears in the member's own list — the outcome, not the POST.
    await expect(page.getByText('Creation Flow Artist').first()).toBeVisible({ timeout: 15_000 });
  });

  test('a fan creates a venue page, which needs no attestation', async ({ context, page }) => {
    await signIn(context, `e2e-create-venue-${RUN}@ihype.org`);
    await page.goto('/app/me/profiles');

    const cta = page.getByRole('button', { name: /Create your first page/i });
    const venueCard = page.getByRole('button', { name: /Venue Page/i });
    await expect(cta.or(venueCard).first()).toBeVisible({ timeout: 15_000 });
    if (await cta.count()) await cta.first().click();
    await venueCard.first().click();
    await page.getByPlaceholder(/Venue Page name/i).fill('Creation Flow Venue');
    // No checkbox for venues — the Create button arms on the name alone.
    const create = page.getByRole('button', { name: 'Create', exact: true });
    await expect(create).toBeEnabled();
    await create.click();

    await expect(page.getByText('Creation Flow Venue').first()).toBeVisible({ timeout: 15_000 });
  });
});

test.describe('advertiser signup', () => {
  test('a member becomes an advertiser from the in-shell form', async ({ context, page }) => {
    await signIn(context, `e2e-create-advertiser-${RUN}@ihype.org`);
    await page.goto('/app/me/advertising/start');

    /* Settled to the one visible form first — CI's stream timing surfaces the
       staged duplicate here where local runs never did (strict mode: "resolved
       to 2 elements"), which is exactly why every fill in this file scopes to
       a settled container. */
    const form = page.locator('form.adv-signup:visible');
    await expect(form).toHaveCount(1, { timeout: 15_000 });
    await form.getByLabel(/Company or brand name/i).fill('Creation Flow Sound Co');
    await form.getByRole('button', { name: /create|start|open/i }).first().click();

    /* Success is a REDIRECT to the advertising dashboard — the route's own
       contract: an existing profile redirects to /app/me/advertising, so
       landing there is the one observable outcome either way. */
    await expect(page).toHaveURL(/\/app\/me\/advertising(\?|$)/, { timeout: 15_000 });
  });
});

test.describe('profile verification navigation', () => {
  test('artist and venue profiles can be selected and verification can be exited', async ({ context, page }) => {
    await signIn(context, `e2e-verify-navigation-${RUN}@ihype.org`, [
      { type: 'ARTIST', name: 'E2E Verify Artist' },
      { type: 'VENUE', name: 'E2E Verify Venue' },
    ]);
    await page.goto('/verify');
    const navigation = page.getByRole('navigation', { name: 'Verification navigation' });
    await navigation.getByRole('link', { name: 'E2E Verify Venue · Venue' }).click();
    await expect(page.getByRole('heading', { name: /Verify your Venue page/i })).toBeVisible();
    await expect(page.locator('#verify-name')).toHaveValue('E2E Verify Venue');
    await navigation.getByRole('link', { name: 'E2E Verify Artist · Artist' }).click();
    await expect(page.getByRole('heading', { name: /Verify your Artist page/i })).toBeVisible();
    await expect(page.locator('#verify-name')).toHaveValue('E2E Verify Artist');
    await navigation.getByRole('link', { name: /Back to my pages/i }).click();
    await expect(page).toHaveURL(/\/app\/me\/profiles/);
  });
});

test.describe('uploading a track', () => {
  test('an unverified artist can leave the upload gate or start verification', async ({ context, page }) => {
    await signIn(context, `e2e-create-unverified-${RUN}@ihype.org`, [
      { type: 'ARTIST', name: 'E2E Unverified Artist' },
    ]);
    await page.goto('/app/me?role=artist&section=profiles');
    const href = await page.locator('.mmm-me-section:visible a[href^="/app/artists/"]').first().getAttribute('href');
    expect(href).toBeTruthy();
    await page.goto(`${href}?tab=albums`);
    const panel = page.locator('.artist-media-upload-panel:visible');
    await expect(panel.getByText(/Submit identity evidence before uploading/i)).toBeVisible();
    await expect(panel.getByRole('link', { name: /Back to my pages/i })).toHaveAttribute('href', '/app/me/profiles');
    await panel.getByRole('link', { name: /Go to verification/i }).click();
    await expect(page).toHaveURL(/\/verify\?profileId=/);
    await expect(page.getByRole('heading', { name: /Verify your Artist page/i })).toBeVisible();
  });

  test('a temporary non-JSON upload failure leaves the form usable', async ({ context, page }) => {
    await signIn(context, `e2e-upload-gateway-${RUN}@ihype.org`, [
      { type: 'ARTIST', name: 'E2E Upload Gateway Artist', verified: true },
    ]);
    await page.goto('/app/me?role=artist&section=profiles');
    const href = await page.locator('.mmm-me-section:visible a[href^="/app/artists/"]').first().getAttribute('href');
    expect(href).toBeTruthy();
    await page.goto(`${href}?tab=albums`);
    const panel = page.locator('.artist-media-upload-panel:visible');
    await expect(panel).toHaveCount(1, { timeout: 15_000 });

    await page.route('**/api/artist-media', async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({ status: 502, contentType: 'text/html', body: '<h1>Bad Gateway</h1>' });
      } else {
        await route.continue();
      }
    });
    await panel.locator('input[type="file"][accept*="audio/"]').setInputFiles({
      name: 'gateway-test.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from([0xff, 0xf3, 0x90, 0x64]),
    });
    await panel.getByPlaceholder(/Track title/i).fill('Gateway retry');
    await panel.getByRole('button', { name: /Upload track/i }).click();
    await expect(panel.getByRole('alert')).toContainText(/Could not upload this track/i);
    await expect(panel.getByRole('button', { name: /Upload track/i })).toBeEnabled();
    await expect(panel.getByPlaceholder(/Track title/i)).toHaveValue('Gateway retry');
  });

  test('an artist uploads a track from their own page and sees the scan verdict', async ({ context, page }) => {
    /* VERIFIED, because the gate is real: POST /api/artist-media 403s an
       UNVERIFIED profile ("Verify this page before uploading") — the run that
       found this sat waiting for a verdict from an upload the server had
       already refused. The test seeds a profile that has passed the gate the
       product enforces, rather than weakening the gate. */
    await signIn(context, `e2e-create-uploader-${RUN}@ihype.org`, [
      { type: 'ARTIST', name: 'E2E Upload Artist', verified: true },
    ]);

    // Reach the artist's own page via ME — the same path a member walks, which
    // is the point: this panel's failure mode was being unreachable, not broken.
    await page.goto('/app/me?role=artist&section=profiles');
    const card = page.locator('.mmm-me-section:visible');
    await expect(card).toHaveCount(1);
    const link = card.locator('a[href^="/app/artists/"]').first();
    await expect(link).toBeVisible();
    const href = await link.getAttribute('href');
    await page.goto(`${href}?tab=albums`);

    const panel = page.locator('.artist-media-upload-panel:visible');
    await expect(panel).toHaveCount(1, { timeout: 15_000 });

    /* A real, valid MP3 header followed by silence — magic-byte validation on
       the server rejects a fake, so the fixture must genuinely be audio.
       0xFFF3 is an MPEG-1 layer-3 frame sync; 400 frames ≈ 10s of silence. */
    const frame = Buffer.alloc(417, 0);
    frame[0] = 0xff; frame[1] = 0xf3; frame[2] = 0x90; frame[3] = 0x64;
    const mp3 = Buffer.concat(Array.from({ length: 400 }, () => frame));

    await panel.locator('input[type="file"][accept*="audio/"]').setInputFiles({
      name: 'creation-flow.mp3', mimeType: 'audio/mpeg', buffer: mp3,
    });
    await panel.getByPlaceholder(/Track title/i).fill('Creation Flow Anthem');
    await panel.getByRole('button', { name: /Upload track/i }).click();

    /* The panel reveals the four scan layers, then a verdict. Either verdict is
       a PASS for this flow — "cleared" and "held for review" are both the
       system working; what must not happen is an error or silence. The scan
       reveal is staggered client-side, so the timeout is generous. */
    /* Watch the failure texts too, so a refused upload names itself instead
       of burning the whole timeout looking like silence. */
    const verdict = page.getByText(/Upload saved|Held for review|Could not upload|Verify this page/i).first();
    await expect(verdict).toBeVisible({ timeout: 60_000 });
    await expect(verdict).toHaveText(/Upload saved|Held for review/i);
    await expect(panel.getByText('Not configured', { exact: true }).first()).toBeVisible();
    await expect(panel.getByText(/All checks cleared|live now/i)).toHaveCount(0);
  });
});

test.describe('creating an event', () => {
  test('independent venue and artist review, sign and download a ticketed event agreement', async ({ context, page, browser }) => {
    const seeded = await signIn(context, `e2e-create-event-${RUN}@ihype.org`, [
      { type: 'ARTIST', name: 'E2E Event Artist' },
      { type: 'VENUE', name: 'E2E Event Venue' },
    ]);
    await page.setViewportSize({ width: 393, height: 600 });
    const artistContext = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000', viewport: { width: 393, height: 600 } });
    const artist = await signIn(artistContext, `e2e-agreement-artist-${RUN}@ihype.test`, [{ type: 'ARTIST', name: 'E2E Independent Agreement Act' }]);
    const artistProfile = artist.profiles[0];
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    try {
    await db.profile.update({ where: { id: artistProfile.id }, data: { payoutMethodKind: 'PAYMENT_APP', payoutMethodDetails: 'Scratch payment handle' } });
    await page.goto('/app/me/events/new');

    const title = await settled(page, 'input#event-title');
    await title.fill('Creation Flow Showcase');

    /* The artist and venue pickers are typeahead searches over live rows —
       which is why the fixture seeds the venue and an independently owned act:
       the search must FIND something this test controls. */
    const artistSearch = page.getByPlaceholder(/^Search artist/i).locator('visible=true');
    await expect(artistSearch).toHaveCount(1);
    await artistSearch.fill('E2E Independent Agreement Act');
    await page.getByText('E2E Independent Agreement Act').last().click();
    const venueSearch = page.getByPlaceholder(/^Search venue/i).locator('visible=true');
    await expect(venueSearch).toHaveCount(1);
    await venueSearch.fill('E2E Event Venue');
    await page.getByText('E2E Event Venue').last().click();

    /* Step 0 also gates Continue on date and doors time; price and capacity on
       the later steps carry defaults ('18' / '300'), so the walk to the review
       step is Continue × the steps between. The loop stops when Publish
       appears rather than assuming the step count, so an added step moves the
       walk instead of breaking it. */
    const localDate = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    await page.locator('#event-date:visible').fill(localDate);
    await page.locator('#event-time:visible').fill('20:00');
    await page.locator('#event-zone:visible').fill('America/New_York');
    await expect(page.getByRole('button',{name:/Continue/}).first()).toBeDisabled();
    await page.locator('#event-zone-confirmed:visible').check();
    const invalidClock = await page.request.post('/api/shows', {data:{title:'Invalid clock scratch',startsAt:`${localDate}T19:00:00Z`,timeZone:'America/New_York',wallClock:`${localDate}T19:00`}});
    expect(invalidClock.status()).toBe(400);
    expect((await invalidClock.json()).code).toBe('INVALID_WALL_CLOCK');

    const publish = page.getByRole('button', { name: /Create event & send the lineup offer/i });
    for (let hop = 0; hop < 5 && !(await publish.count()); hop += 1) {
      const next = page.getByRole('button', { name: /Continue/ }).first();
      await expect(next).toBeEnabled();
      await next.click();
    }
    await publish.click();

    /* A ticketed show is created DRAFT since row 528: it goes on sale only
       once every act has signed the Show Revenue Split Agreement, so the page
       flips to its saved-as-draft state and points at the lineup offer. */
    const offerLink = page.getByRole('link', { name: /lineup offer/i }).first();
    await expect(offerLink).toBeVisible({ timeout: 20_000 });

    /* The Artist Performance Agreement (DESIGN_SYNC row 530): the offer
       carries Part A's performance terms, and the server's preview renders
       them ahead of the split agreement as Part B. */
    await offerLink.click();
    await page.waitForURL(/\/lineup$/);
    // 8 PM New York is on the following UTC date year-round. The signed
    // agreement workspace must identify the same night as event creation.
    const venueDate = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(localDate + 'T20:00:00-04:00'));
    await expect(page.locator('.lsp-sub')).toContainText(venueDate);
    const artistSlug = artistProfile.slug;
    const slugField = await settled(page, 'input.vlc-input-slug');
    await slugField.fill(artistSlug);
    await page.locator('input.vlc-input-pct').fill('70');
    await page.getByLabel('Purchaser’s contact (email or phone)').fill('booking@example.com');
    await page.getByLabel('Doors').fill('20:00');
    await page.getByLabel('Load-in').fill('16:00');
    await page.getByLabel('Soundcheck', { exact: true }).fill('17:00');
    await page.getByLabel('Set start').fill('21:00');
    await page.getByLabel('Set length (minutes)').fill('60');
    await page.getByRole('button', { name: /Review the agreements/i }).click();
    const text = page.locator('.vlc-agreement-text').first();
    await expect(text).toContainText('ARTIST PERFORMANCE AGREEMENT', { timeout: 20_000 });
    await expect(text).toContainText('PART B. SHOW REVENUE SPLIT AGREEMENT');
    const offeredText = await text.textContent();
    await page.getByLabel('Your full legal name').fill('Venue Signer');
    const send = page.getByRole('button', { name: 'Send offer' });
    await expect(send).toBeDisabled();
    await page.getByLabel(/I have read these agreements/).check();
    await send.click();
    await expect(page.getByText('E2E Independent Agreement Act', { exact: true }).first()).toBeVisible();
    const lineupUrl = page.url();
    const slug = new URL(lineupUrl).pathname.split('/').at(-2)!;
    const show = await db.show.findUniqueOrThrow({ where: { slug }, select: { id: true, status: true, timeZone:true, startsAt:true } });
    expect(show.timeZone).toBe('America/New_York');
    expect(new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(show.startsAt)).toBe(localDate);
    expect(new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(show.startsAt)).toBe('20:00');
    await expect.poll(async () => Boolean((await db.showLineupSlot.findFirst({ where: { showId: show.id } }))?.venueConsentAt)).toBe(true);
    expect(show.status).toBe('DRAFT');
    const actPage = await artistContext.newPage();
    await actPage.goto(lineupUrl);
    const read = actPage.locator('.lsr-text:visible');
    await expect(read).toHaveText(offeredText!);
    const accept = actPage.getByRole('button', { name: /accept and sign/i });
    await expect(accept).toBeDisabled();
    await expect(actPage.getByLabel('Your full legal name')).toBeEnabled();
    await actPage.getByLabel('Your full legal name').fill('演奏者 Sam');
    await actPage.getByLabel(/I have read this agreement/).check();
    await expect(accept).toBeEnabled();
    await accept.click();
    const exact = actPage.getByRole('link', { name: 'Exact signed text (UTF-8)' });
    await expect(exact).toBeVisible();
    const copy = await artistContext.request.get(await exact.getAttribute('href') ?? '');
    expect(copy.status()).toBe(200);
    expect(await copy.text()).toContain('演奏者 Sam');
    expect(copy.headers()['cache-control']).toContain('no-store');
    const signed = await db.showSplitAgreement.findFirstOrThrow({ where: { showId: show.id } });
    expect(signed.venueSignerUserId).toBe(seeded.user.id);
    expect(signed.artistSignerUserId).toBe(artist.user.id);
    expect(signed.venueConsentAt).toBeTruthy();
    expect(signed.artistConsentAt).toBeTruthy();
    expect(signed.text).toBe(offeredText);
    expect((await db.show.findUniqueOrThrow({ where: { id: show.id } })).status).toBe('SCHEDULED');
    const jobs = await db.notificationJob.findMany({ where: { type: 'SIGNED_AGREEMENT_COPY', entityId: signed.id }, select: { recipientEmail: true, status: true } });
    expect(jobs.map(job => job.recipientEmail).sort()).toEqual(['admin@ihype.org', seeded.user.email.toLowerCase(), artist.user.email.toLowerCase()].sort());
    expect(jobs.every(job => job.status === 'PENDING')).toBe(true);
    await page.reload();
    await expect(page.getByRole('link', { name: 'Exact signed text (UTF-8)' })).toBeVisible();
    // Replay cannot create another signature or delivery job.
    const replay = await artistContext.request.patch(`/api/shows/${show.id}/lineup/respond`, { headers: { Origin: new URL(lineupUrl).origin }, data: { status: 'ACCEPTED', profileId: artistProfile.id, electronicConsent: true, signerName: '演奏者 Sam', agreementHash: signed.textHash } });
    expect(replay.ok()).toBe(false);
    expect(await db.notificationJob.count({ where: { type: 'SIGNED_AGREEMENT_COPY', entityId: signed.id } })).toBe(3);
    const outsider = await browser.newContext({ baseURL: process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:3000' });
    try {
      await signIn(outsider, `e2e-agreement-outsider-${RUN}@ihype.test`);
      expect((await outsider.request.get(await exact.getAttribute('href') ?? '')).status()).toBe(404);
    } finally { await outsider.close(); }
    for (const agreementPage of [page, actPage]) {
      expect(await agreementPage.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
    }
    } finally { await db.$disconnect(); await artistContext.close(); }
  });
});

/* ADVERTISING INSIDE THE iOS AND ANDROID APPS (DESIGN_SYNC row 514).
 *
 * The store apps are a WebView on this site, and Apple requires in-app
 * purchase for ads that play in the same app — so inside the app an advertiser
 * signs up and reads pricing, and builds and pays for a campaign on the web.
 * The next store build appends `iHYPEApp/1` to its user agent; a build that
 * predates it is recognised by `window.Capacitor`. Both are driven here, and a
 * plain browser is driven too, because the failure worth fearing is the web
 * losing its checkout, not only the app keeping one. */
const APP_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 iHYPEApp/1';

async function signInAdvertiser(context: BrowserContext, email: string) {
  test.skip(!canSeedSession(), 'AUTH_SECRET and a scratch DATABASE_URL are required.');
  await applySessionCookie(context, email, {
    advertiser: {
      companyName: 'Web Only Sound Co',
      campaigns: [{
        title: 'Unpaid spot',
        status: 'AWAITING_PAYMENT',
        pricingModel: 'SPONSORSHIP',
        budgetCents: 2500,
        createdAt: new Date('2026-09-01T12:00:00Z'),
      }],
    },
  });
}

test.describe('advertising inside the app (user-agent token)', () => {
  test.use({ userAgent: APP_UA });

  test('the app shows pricing and sends building and paying to the web', async ({ context, page }) => {
    await signInAdvertiser(context, `e2e-adweb-app-${RUN}@ihype.org`);

    await page.goto('/app/me/advertising/new');
    await settled(page, '[data-web-only="campaigns"]');
    await expect(page.locator('.adv-compact')).toHaveCount(0);
    await expect(page.locator('.mmm-ad-pricing-table:visible tbody tr')).toHaveCount(4);

    await page.goto('/app/me/advertising');
    await settled(page, '[data-web-only="new-campaign"]');
    await expect(page.locator('a.mmm-advertiser-new')).toHaveCount(0);
    // The unpaid campaign offers the web, never a checkout, inside the app.
    await settled(page, '[data-web-only="pay"]');
    await expect(page.getByRole('button', { name: /Pay now/ })).toHaveCount(0);

    const create = await page.request.post('/api/advertise/campaigns', {
      data: { title: 'From the app' },
      headers: { 'user-agent': APP_UA },
    });
    expect(create.status()).toBe(403);
    expect((await create.json()).code).toBe('CAMPAIGNS_WEB_ONLY');

    await page.goto('/advertise');
    await settled(page, '[data-web-only="landing-note"]');
    await expect(page.locator('.mmm-ad-pricing-table:visible tbody tr')).toHaveCount(4);
  });
});

test.describe('advertising inside an app build that predates the token', () => {
  test('the native bridge alone, with no user-agent token, still swaps the builder for the web page', async ({ context, page }) => {
    await signInAdvertiser(context, `e2e-adweb-oldapp-${RUN}@ihype.org`);
    /* What the iOS native bridge provides at document start: its own
       `window.Capacitor`, and the message handler behind it. The first alone
       is not enough: @capacitor/core, loaded by the
       root layout, rebuilds that object and decides "native" from the BRIDGE
       it can see (`webkit.messageHandlers.bridge` on iOS, `androidBridge` on
       Android), which is exactly what a real older build has. The no-op
       postMessage means a plugin call never resolves, which is harmless here. */
    await context.addInitScript(() => {
      (window as unknown as { webkit: unknown }).webkit = { messageHandlers: { bridge: { postMessage: () => undefined } } };
      (window as unknown as { Capacitor: unknown }).Capacitor = { isNativePlatform: () => true, getPlatform: () => 'ios' };
    });

    await page.goto('/app/me/advertising/new');
    await settled(page, '[data-web-only="campaigns"]');
    await expect(page.locator('.adv-compact')).toHaveCount(0);
  });
});

test.describe('advertising in a browser', () => {
  test('a browser keeps the builder and the checkout, with no in-app note', async ({ context, page }) => {
    await signInAdvertiser(context, `e2e-adweb-browser-${RUN}@ihype.org`);

    await page.goto('/app/me/advertising/new');
    await settled(page, '.adv-compact');
    await expect(page.locator('[data-web-only]')).toHaveCount(0);

    await page.goto('/app/me/advertising');
    await settled(page, 'a.mmm-advertiser-new');
    await expect(page.getByRole('button', { name: /Pay now/ }).first()).toBeVisible();

    await page.goto('/advertise');
    await expect(page.locator('.mmm-ad-pricing-table:visible tbody tr')).toHaveCount(4);
    await expect(page.locator('[data-web-only="landing-note"]')).toHaveCount(0);
  });
});

test('advertiser readiness separates fixed and legacy money, unknown settlements and owned delivery on a phone', async ({ context, page }) => {
  test.skip(!canSeedSession(), 'AUTH_SECRET and scratch DATABASE_URL required');
  const now = new Date();
  const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const end = new Date(now.getTime() + 29 * 24 * 60 * 60 * 1000);
  const owner = await applySessionCookie(context, `e2e-ad-readiness-${RUN}@ihype.org`, { advertiser: {
    companyName: 'Synthetic advertiser reporting',
    campaigns: [
      { title: 'Fixed paid spot', status: 'APPROVED', pricingModel: 'SPONSORSHIP', budgetCents: 2500, impressions: 7, createdAt: yesterday, startsAt: yesterday, endsAt: end, authorizedAt: yesterday },
      { title: 'Unpaid quoted spot', status: 'AWAITING_PAYMENT', pricingModel: 'SPONSORSHIP', budgetCents: 6000, createdAt: now },
      { title: 'Legacy metered spot', status: 'APPROVED', pricingModel: 'METERED', budgetCents: 1000, spentCents: 18, impressions: 2, createdAt: yesterday, authorizedAt: yesterday },
      { title: 'Unknown historical settlement', status: 'CANCELLED', pricingModel: 'SPONSORSHIP', budgetCents: 3000, createdAt: yesterday, authorizedAt: yesterday, settledAt: now },
    ],
  } });
  const other = await seedSessionCookie(`e2e-ad-foreign-${RUN}@ihype.org`, { advertiser: {
    companyName: 'Other synthetic advertiser', campaigns: [{ title: 'Foreign delivery private', status: 'PENDING', pricingModel: 'SPONSORSHIP', budgetCents: 2500, createdAt: now }],
  } });
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  try {
    const fixed = await prisma.ad.findFirstOrThrow({ where: { advertiserId: owner.user.id, title: 'Fixed paid spot' } });
    const foreign = await prisma.ad.findFirstOrThrow({ where: { advertiserId: other.user.id, title: 'Foreign delivery private' } });
    await prisma.ad.update({ where: { id: fixed.id }, data: { runDays: 30 } });
    // No media or payment operation: these are synthetic recorded report rows.
    // Deliberately use distinct owned/foreign counts to prove aggregation scope.
    const reportDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    await prisma.adImpression.createMany({ data: [
      { adId: fixed.id, createdAt: reportDay }, { adId: fixed.id, createdAt: reportDay },
      { adId: foreign.id, createdAt: reportDay }, { adId: foreign.id, createdAt: reportDay }, { adId: foreign.id, createdAt: reportDay },
    ] });
    await page.setViewportSize({ width: 320, height: 600 });
    await page.goto('/app/me/advertising');
    const dashboard = await settled(page, '.mmm-advertiser');
    await expect(dashboard.locator('.ad-dash-stat-card').filter({ hasText: 'Fixed sponsorship' }).first()).toContainText('$55.00');
    await expect(dashboard.locator('.ad-dash-stat-card').filter({ hasText: 'Effective CPM' })).toContainText('$90.00');
    await expect(dashboard.locator('.ad-dash-stat-card').filter({ hasText: 'Lifetime' })).toContainText('9');
    const quoted = dashboard.locator('.ad-dash-campaign').filter({ hasText: 'Unpaid quoted spot' });
    await expect(quoted).toContainText('$60.00');
    await expect(quoted).not.toContainText('Refund if cancelled');
    await expect(quoted.getByRole('button', { name: /Pay now/ })).toBeVisible();
    const historical = dashboard.locator('.ad-dash-campaign').filter({ hasText: 'Unknown historical settlement' });
    await expect(historical).toContainText('Refunded: Unknown');
    await expect(historical).toContainText('Settled amount retained: Unknown');
    await expect(dashboard.getByText('Foreign delivery private')).toHaveCount(0);
    await dashboard.getByRole('link', { name: 'Delivery report' }).click();
    await dashboard.locator('.ad-readiness-report-data summary').click();
    await expect(dashboard.locator('.ad-readiness-report-data dl > div').filter({ hasText: reportDay.toISOString().slice(0, 10) }).locator('dd')).toHaveText('2');
    await expect(dashboard.getByRole('link', { name: 'Delivery report' })).toHaveAttribute('href', '#campaign-delivery-report');
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 600 });
      await expect.poll(() => dashboard.evaluate(el => Math.max(el.scrollWidth - el.clientWidth, ...Array.from(el.querySelectorAll('.ad-dash-campaign,.ad-dash-chart,.ad-dash-stat-card')).map(c => c.scrollWidth - c.clientWidth)))).toBeLessThanOrEqual(1);
      expect((await quoted.getByRole('button', { name: /Pay now/ }).boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '150%'; });
    await expect.poll(() => dashboard.evaluate(el => Math.max(el.scrollWidth - el.clientWidth, ...Array.from(el.querySelectorAll('.ad-dash-campaign,.ad-dash-chart,.ad-dash-stat-card')).map(c => c.scrollWidth - c.clientWidth)))).toBeLessThanOrEqual(1);
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });

    await page.goto('/app/me/advertising/new');
    const builder = await settled(page, '.adv-compact');
    await expect(builder.getByRole('button', { name: '1 month', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await builder.getByRole('button', { name: /^Local/ }).click();
    await expect(builder.getByText('Maximum quoted charge', { exact: false })).toBeVisible();
    await expect(builder.getByText('Coverage is the rotation tier; city is not a listener-location filter.')).toBeVisible();
    await expect(builder.getByText('Complete the campaign details and upload audio before submitting.')).toBeVisible();
    for (const width of [320, 393]) {
      await page.setViewportSize({ width, height: 600 });
      await expect.poll(() => builder.evaluate(el => Math.max(el.scrollWidth - el.clientWidth, ...Array.from(el.querySelectorAll('.adbuild-card,.adbuild-cardbody')).map(c => c.scrollWidth - c.clientWidth)))).toBeLessThanOrEqual(1);
      expect((await builder.getByRole('button', { name: /Submit campaign/ }).boundingBox())?.height).toBeGreaterThanOrEqual(44);
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = '150%'; });
    await expect.poll(() => builder.evaluate(el => Math.max(el.scrollWidth - el.clientWidth, ...Array.from(el.querySelectorAll('.adbuild-card,.adbuild-cardbody')).map(c => c.scrollWidth - c.clientWidth)))).toBeLessThanOrEqual(1);
    // Never upload, submit, pay, cancel or approve.
  } finally {
    await prisma.adImpression.deleteMany({ where: { ad: { advertiserId: { in: [owner.user.id, other.user.id] } } } });
    await prisma.ad.deleteMany({ where: { advertiserId: { in: [owner.user.id, other.user.id] } } });
    await prisma.$disconnect();
  }
});
