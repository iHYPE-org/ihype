import { chooseCreatorWorkspace } from './fixtures/creator-workspace';
import { openBuilderMode } from './fixtures/builder-modes';
import AxeBuilder from '@axe-core/playwright';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { newProfileSite } from '../src/lib/profile-site';
import { expect, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { applySessionCookie, canSeedSession, databaseUrl } from './fixtures/session';

/**
 * End-to-end contract for the actual website-builder navigation, publishing,
 * and privacy boundaries. Uses the Workerd scratch DB and an Auth.js session,
 * NEVER real Mux credentials or chargeable video assets.
 */
const RUN = Date.now().toString(36);
test.skip(!canSeedSession(), 'Site builder requires scratch Postgres and workerd Auth.js');

async function setProfileFields(
  profileId: string,
  fields: { contactInfo?: string; discoverable?: boolean; capacity?: number; roomType?: string; addressLine1?: string; hoursText?: string },
) {
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl() }),
  });
  try {
    await prisma.profile.update({ where: { id: profileId }, data: fields });
  } finally {
    await prisma.$disconnect();
  }
}

async function signedIn(
  context: import('@playwright/test').BrowserContext,
  name: string,
  type: 'ARTIST' | 'VENUE',
  verified: boolean,
) {
  const seeded = await applySessionCookie(context,
    `e2e-microsite-${name}-${RUN}@example.test`, {
      profiles: [{ type, verified, name: `${name} profile` }],
    });
  await context.addInitScript(() => {
    try { localStorage.setItem('ihype_cookie_consent', 'accepted'); } catch { /* fine */ }
  });
  return seeded.profiles[0];
}

async function openAdvanced(page: import('@playwright/test').Page) {
  await openBuilderMode(page, 'Advanced');
  await expect(page.locator('.ih-builder-grid')).toBeVisible();
}

async function publishWebsite(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Publish changes', exact: true }).click();
  const review = page.getByRole('region', { name: 'Pre-publish check' });
  await review.getByRole('button', { name: /^Publish (website|anyway)$/ }).click();
  await expect(page.getByText('Website changes published.', { exact: true })).toBeVisible();
}

async function unpublishWebsite(page: import('@playwright/test').Page) {
  await openBuilderMode(page, 'Publication');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Unpublish website', exact: true }).click();
  await expect(page.getByText(/^Website unpublished\./, { exact: true })).toBeVisible();
}

test.describe('One-page site navigation and privacy', () => {
  test('anonymous visitors cannot read a site draft, library or change video settings', async ({ request }) => {
    expect((await request.get('/api/site-builder?profileId=missing')).status()).toBe(401);
    expect((await request.get('/api/site-videos?profileId=missing')).status()).toBe(401);
    expect((await request.patch('/api/site-builder', { data: {} })).status()).toBe(401);
    expect((await request.delete('/api/site-videos/not-mine')).status()).toBe(401);
  });

  test('switches between separate artist and venue drafts and visitor view', async ({ page, context }) => {
    const seeded = await applySessionCookie(context, `e2e-microsite-modes-${RUN}@example.test`, {
      profiles: [
        { type: 'ARTIST', verified: true, name: 'Mode artist' },
        { type: 'VENUE', verified: true, name: 'Mode venue' },
      ],
    });
    await context.addInitScript(() => { localStorage.setItem('ihype_cookie_consent', 'accepted'); });
    const [artist, venue] = seeded.profiles;
    await page.goto(`/app/me/sites/${artist.id}`);
    await openAdvanced(page);
    await expect(page.getByLabel('Choose profile')).toHaveValue(artist.id);
    const canvas = page.getByRole('region', { name: 'Page canvas' });
    await canvas.getByRole('button', { name: 'Phone', exact: true }).click();
    await expect(canvas.locator('.ih-builder-canvas')).toHaveAttribute('data-canvas-size', 'phone');
    await canvas.getByRole('button', { name: 'Desktop', exact: true }).click();
    await expect(canvas.locator('.ih-builder-canvas')).toHaveAttribute('data-canvas-size', 'desktop');
    await canvas.locator('details.ih-builder-organizer > summary').click();
    const addContact = canvas.getByRole('button', { name: 'Add section: Contact us' });
    await expect(addContact).toBeVisible();
    await addContact.click();
    const hideContact = canvas.getByRole('button', { name: 'Hide section: Contact us' });
    await expect(hideContact).toHaveAttribute('aria-pressed', 'true');
    await hideContact.click();
    await expect(canvas.getByRole('button', { name: 'Add section: Contact us' })).toHaveAttribute('aria-pressed', 'false');
    await openBuilderMode(page, 'Appearance');
    await page.getByLabel('Headline or tagline').fill('Artist draft headline');
    await expect(page.getByLabel('Choose profile')).toBeDisabled();
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page.getByText('Private draft saved.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.frameLocator('iframe[title="Visitor preview"]').locator('.ih-site:visible')).toContainText('Artist draft headline');
    await page.getByRole('button', { name: 'Close preview', exact: true }).click();
    await page.getByLabel('Choose profile').selectOption(venue.id);
    await expect(page).toHaveURL(new RegExp(`/app/me/sites/${venue.id}$`));
    await openAdvanced(page);
    await openBuilderMode(page, 'Appearance');
    await expect(page.getByLabel('Headline or tagline')).not.toHaveValue('Artist draft headline');
    await page.getByLabel('Choose profile').selectOption(artist.id);
    await expect(page).toHaveURL(new RegExp(`/app/me/sites/${artist.id}$`));
    await openAdvanced(page);
    await openBuilderMode(page, 'Appearance');
    await expect(page.getByLabel('Headline or tagline')).toHaveValue('Artist draft headline');
  });

  test('venue creator links to the real scanner for an upcoming ticketed show', async ({ page, context }) => {
    const venue = await signedIn(context, 'creator-scan', 'VENUE', true);
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    const showSlug = `e2e-creator-scan-${RUN}`;
    try {
      const { ownerId } = await prisma.profile.findUniqueOrThrow({ where: { id: venue.id }, select: { ownerId: true } });
      await prisma.show.create({ data: {
        slug: showSlug, title: 'Creator scan show', startsAt: new Date(Date.now() + 86_400_000),
        timeZone: 'America/New_York', creatorId: ownerId, venueProfileId: venue.id,
        status: 'SCHEDULED', moderationStatus: 'APPROVED', isTicketed: true,
        ticketingOpensAt: new Date(Date.now() - 60_000),
      } });
    } finally {
      await prisma.$disconnect();
    }
    await page.goto(`/app/me/sites/${venue.id}`);
    await openAdvanced(page);
    await openBuilderMode(page, 'Manage');
    const scanner = page.getByRole('link', { name: /Scan tickets/ });
    await expect(scanner).toHaveAttribute('href', `/app/me/shows/${showSlug}/scan`);
    await expect(scanner).toHaveAttribute('target', '_blank');
    await expect(scanner).toHaveAttribute('rel', 'noopener noreferrer');
    await page.getByRole('button', { name: 'Preview' }).click();
    await expect(scanner).toBeHidden();
  });

  test('verified artist navigates from My Page to editor, previews, publishes and returns', async ({ page, context, browser }) => {
    test.setTimeout(60_000);
    const artist = await signedIn(context, 'artist-owner', 'ARTIST', true);
    const privateEmail = `private-booking-${RUN}@example.test`;
    await setProfileFields(artist.id, { contactInfo: privateEmail });

    await page.goto(`/app/me/profiles?tab=mypage&profile=${artist.id}`);
    await chooseCreatorWorkspace(page, 'Page creator', 'page');
    const siteLink = page.locator(`a[href="/app/me/sites/${artist.id}"]:visible`);
    await expect(siteLink).toHaveCount(1, { timeout: 20_000 });
    await expect(siteLink).toBeVisible();
    await siteLink.click();
    await expect(page).toHaveURL(new RegExp(`/app/me/sites/${artist.id}$`));
    await openAdvanced(page);
    await expect(page.locator('.ih-builder-head h1')).toBeVisible();
    await expect(page.getByRole('link', { name: /Back to profiles/i })).toBeVisible();
    await openBuilderMode(page, 'Followers');
    const fanMail = page.getByRole('region', { name: 'Email my followers' });
    await fanMail.getByRole('button', { name: 'Email my followers', exact: true }).click();
    await expect(fanMail.getByText(/Follower email addresses are private\./)).toBeVisible();
    await fanMail.getByRole('button', { name: 'Cancel', exact: true }).click();
    // The workspace backstop must not add a conflicting second back link.
    await expect(page.locator('.mmm-me-route-back')).toHaveCount(0);
    await openBuilderMode(page, 'Manage');
    await expect(page.getByRole('link', { name: /Booking inbox/ })).toHaveAttribute('href', `/app/me/artists/${artist.slug}/booking-inbox`);
    await expect(page.getByRole('link', { name: /Scan tickets/ })).toHaveCount(0);
    await openAdvanced(page);
    await page.getByRole('button', { name: 'Add or restore section' }).click();
    await expect(page.locator('.ih-builder-organizer')).toHaveAttribute('open', '');
    const contactSection = page.locator('#edit-site-contact');
    await expect(contactSection.getByRole('checkbox', { name: 'Show section: Contact us' })).not.toBeChecked();

    await openBuilderMode(page, 'Appearance');
    await page.getByRole('button', { name: 'Paper', exact: true }).click();
    await page.getByLabel('Headline or tagline').fill('A new sound. Every night.');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page.getByText('Private draft saved.', { exact: true })).toBeVisible();
    await page.reload();
    await openAdvanced(page);
    await openBuilderMode(page, 'Appearance');
    await expect(page.getByRole('button', { name: 'Paper', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('Headline or tagline')).toHaveValue('A new sound. Every night.');

    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = page.frameLocator('iframe[title="Visitor preview"]');
    await expect(preview.getByRole('heading', { level: 1 })).toHaveText(artist.name);
    await expect(preview.locator('.ih-site:visible')).toContainText('A new sound. Every night.');
    await expect(preview.locator('#contact')).toHaveCount(0);
    await expect(preview.getByRole('button', { name: 'Email my followers', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Close preview', exact: true }).click();
    await publishWebsite(page);
    await expect(page.locator(`.ih-builder-live a[href="/site/${artist.slug}"]:visible`)).toBeVisible();
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.getByRole('button', { name: 'Copy link' }).click();
    const sharedUrl = await page.evaluate(() => navigator.clipboard.readText());
    const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    try {
      const phone = await guest.newPage();
      const connection = await guest.newCDPSession(phone);
      await connection.send('Network.emulateNetworkConditions', {
        offline: false, latency: 150, downloadThroughput: 200_000, uploadThroughput: 90_000,
      });
      await phone.goto(sharedUrl, { waitUntil: 'domcontentloaded' });
      await expect(phone.locator('.ih-site h1:visible')).toHaveText(artist.name);
      await expect(phone.locator('#contact')).toHaveCount(0);
      await expect(phone.getByRole('button', { name: 'Email my followers', exact: true })).toHaveCount(0);
      await phone.waitForFunction(() => performance.getEntriesByName('first-contentful-paint').length > 0);
    } finally {
      await guest.close();
    }
    await page.goto(`/site/${artist.slug}`);
    await expect(page.locator('.ih-site h1:visible')).toHaveText(artist.name);
    await expect(page.locator('.ih-site:visible')).toContainText('A new sound. Every night.');
    await expect(page.locator('#contact:visible')).toHaveCount(0);
    await expect(page.locator('.ih-site:visible')).not.toContainText(privateEmail);

    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
      .analyze();
    expect(axe.violations.filter(v => v.impact === 'serious' || v.impact === 'critical')
      .map(v => v.id)).toEqual([]);

    await page.goto(`/app/me/sites/${artist.id}`);

    await openAdvanced(page);
    await contactSection.getByRole('checkbox', { name: 'Show section: Contact us' }).check();
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();
    await expect(page.getByText('Private draft saved.', { exact: true })).toBeVisible();
    // From a distinct panel, pre-publish findings must reveal the actual
    // offending canvas section rather than focus a hidden or unmounted input.
    await openBuilderMode(page, 'Publication');
    await page.getByRole('button', { name: 'Publish changes', exact: true }).click();
    const contactFinding = page.getByRole('region', { name: 'Pre-publish check' }).locator('li').filter({ hasText: 'Contact us needs a valid external address' });
    await expect(page.locator('[data-builder-panel]')).toHaveCount(0);
    await contactFinding.getByRole('button', { name: 'Review setting' }).click();
    await expect(page.locator('[data-builder-panel="advanced"]')).toBeVisible();
    await expect(contactSection).toBeFocused();
    await contactSection.getByLabel(/External contact address/).fill(`mailto:${privateEmail}`);
    await publishWebsite(page);
    await page.goto(`/site/${artist.slug}`);
    await expect(page.locator('#contact:visible').getByRole('link')).toHaveAttribute('href', `mailto:${privateEmail}`);
    await page.goto(`/app/me/sites/${artist.id}`);
    await openAdvanced(page);
    await unpublishWebsite(page);
    await page.goto(`/site/${artist.slug}`);
    await expect(page.locator('.ih-site:visible')).toHaveCount(0);

    await page.goto(`/app/me/sites/${artist.id}`);

    await openAdvanced(page);
    await page.getByRole('link', { name: /Back to profiles/i }).click();
    await expect(page).toHaveURL(/\/app\/me\/profiles/);
  });

  test('unverified venue can save a draft but cannot publish; another owner cannot edit', async ({ browser }) => {
    const venueContext = await browser.newContext();
    const visitorContext = await browser.newContext();
    try {
      const venue = await signedIn(venueContext, 'venue-pending', 'VENUE', false);
      await applySessionCookie(visitorContext, `e2e-microsite-visitor-${RUN}@example.test`);
      const page = await venueContext.newPage();
      await page.goto(`/app/me/sites/${venue.id}`);
      await openAdvanced(page);
      await expect(page.locator('.ih-builder-head h1')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Publish changes', exact: true })).toBeDisabled();
      await openBuilderMode(page, 'Appearance');
      await page.getByLabel('Headline or tagline').fill('Private venue draft');
      await page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await expect(page.getByText('Private draft saved.', { exact: true })).toBeVisible();

      const visitorRead = await visitorContext.request.get(`/api/site-builder?profileId=${venue.id}`);
      expect(visitorRead.status()).toBe(403);
      const visitorVideos = await visitorContext.request.get(`/api/site-videos?profileId=${venue.id}`);
      expect(visitorVideos.status()).toBe(404);
      // Next.js may stream a not-found page with a 200 HTTP status. The
      // security assertion must inspect the rendered surface, not status alone.
      const visitorPage = await visitorContext.newPage();
      await visitorPage.goto(`/app/me/sites/${venue.id}`);
      await expect(visitorPage.locator('.ih-builder-editor')).toHaveCount(0);
      await visitorPage.close();
      const visitorWrite = await visitorContext.request.patch('/api/site-builder', {
        data: {
          profileId: venue.id,
          site: {
            published: true, theme: 'spotlight', tagline: 'Hacked',
            sections: { about: true, shows: true, music: false, videos: false, merch: false, contact: true },
          },
        },
      });
      expect(visitorWrite.status()).toBe(403);
      const unverifiedPublicPage = await venueContext.newPage();
      await unverifiedPublicPage.goto(`/site/${venue.slug}`);
      await expect(unverifiedPublicPage.locator('.ih-site')).toHaveCount(0);
      await unverifiedPublicPage.close();
    } finally {
      await venueContext.close();
      await visitorContext.close();
    }
  });

  test('venue house playlist respects current playlist privacy', async ({ browser }) => {
    const ownerContext = await browser.newContext();
    const guestContext = await browser.newContext();
    try {
      const venue = await signedIn(ownerContext, 'house-playlist', 'VENUE', true);
      const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
      try {
        const { ownerId } = await prisma.profile.findUniqueOrThrow({ where: { id: venue.id }, select: { ownerId: true } });
        const playlist = await prisma.fanPlaylist.create({ data: { userId: ownerId, name: 'House set', isPublic: false }, select: { id: true } });
        const owner = await ownerContext.newPage();
        await owner.goto(`/app/me/sites/${venue.id}`);
        await openAdvanced(owner);
        await owner.getByRole('checkbox', { name: 'Show section: House playlist' }).check();
        await owner.getByLabel('Playlist address').fill(`/app/playlists/${playlist.id}`);
        await publishWebsite(owner);
        const guest = await guestContext.newPage();
        await guest.goto(`/site/${venue.slug}`);
        await expect(guest.locator('#housePlaylist')).toHaveCount(0);
        await prisma.fanPlaylist.update({ where: { id: playlist.id }, data: { isPublic: true } });
        await guest.reload();
        await expect(guest.locator('#housePlaylist').getByRole('link', { name: /Open playlist \(iHYPE account required\)/ })).toHaveAttribute('href', `/app/playlists/${playlist.id}`);
        // The public microsite must not promise anonymous playback inside the
        // protected MMM shell. Follow the destination without signing up.
        await guest.goto(`/app/playlists/${playlist.id}`);
        await expect(guest).toHaveURL(/\/login(?:\?|$)/);
        await guest.goto(`/site/${venue.slug}`);
        await prisma.fanPlaylist.update({ where: { id: playlist.id }, data: { isPublic: false } });
        await guest.reload();
        await expect(guest.locator('#housePlaylist')).toHaveCount(0);
      } finally {
        await prisma.$disconnect();
      }
    } finally {
      await ownerContext.close();
      await guestContext.close();
    }
  });

  test('venue house playlist cannot expose another owner’s playlist', async ({ browser }) => {
    const venueContext = await browser.newContext();
    const otherContext = await browser.newContext();
    try {
      const venue = await signedIn(venueContext, 'house-owner', 'VENUE', true);
      const other = await signedIn(otherContext, 'house-other', 'ARTIST', true);
      const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
      let playlistId: string;
      try {
        const { ownerId } = await prisma.profile.findUniqueOrThrow({ where: { id: other.id }, select: { ownerId: true } });
        playlistId = (await prisma.fanPlaylist.create({ data: { userId: ownerId, name: 'Other playlist', isPublic: true }, select: { id: true } })).id;
      } finally {
        await prisma.$disconnect();
      }
      const owner = await venueContext.newPage();
      await owner.goto(`/app/me/sites/${venue.id}`);
      await openAdvanced(owner);
      await owner.getByRole('checkbox', { name: 'Show section: House playlist' }).check();
      await owner.getByLabel('Playlist address').fill(`/app/playlists/${playlistId}`);
      await publishWebsite(owner);
      const visitor = await otherContext.newPage();
      await visitor.goto(`/site/${venue.slug}`);
      await expect(visitor.locator('#housePlaylist')).toHaveCount(0);
    } finally {
      await venueContext.close();
      await otherContext.close();
    }
  });

  test('venue details remain hidden until the owner enables and publishes them', async ({ browser }) => {
    const ownerContext = await browser.newContext();
    const guestContext = await browser.newContext();
    try {
      const venue = await signedIn(ownerContext, 'details-venue', 'VENUE', true);
      await setProfileFields(venue.id, { capacity: 250, roomType: 'Listening room', addressLine1: '10 Music Street', hoursText: 'Doors at 7' });
      const owner = await ownerContext.newPage();
      await owner.goto(`/app/me/sites/${venue.id}`);
      await openAdvanced(owner);
      await owner.getByRole('checkbox', { name: 'Show section: Venue details' }).uncheck();
      await publishWebsite(owner);
      const guest = await guestContext.newPage();
      await guest.goto(`/site/${venue.slug}`);
      await expect(guest.locator('#venueSpecs')).toHaveCount(0);
      await owner.getByRole('checkbox', { name: 'Show section: Venue details' }).check();
      await publishWebsite(owner);
      await guest.reload();
      // Workerd's streamed response may temporarily contain a hidden
      // transport copy outside the main document. Assert exactly one
      // visible section, then verify its published details. The unpublished
      // count above still checks the entire DOM for any leaked section.
      const details = guest.locator('#venueSpecs:visible');
      await expect(details).toHaveCount(1);
      await expect(details).toContainText('250');
      await expect(details).toContainText('Listening room');
      await expect(details).toContainText('10 Music Street');
      await expect(details.getByRole('link', { name: /Find on map/ })).toHaveAttribute('href', /openstreetmap\.org/);
    } finally {
      await ownerContext.close();
      await guestContext.close();
    }
  });

  test('venue opts into show pitches and receives a visitor proposal', async ({ browser }) => {
    const venueContext = await browser.newContext();
    const artistContext = await browser.newContext();
    try {
      const venue = await signedIn(venueContext, 'pitch-venue', 'VENUE', true);
      await signedIn(artistContext, 'pitch-artist', 'ARTIST', true);
      const owner = await venueContext.newPage();
      await owner.goto(`/app/me/sites/${venue.id}`);
      await openAdvanced(owner);
      await owner.getByRole('checkbox', { name: 'Show section: Pitch a show' }).check();
      await publishWebsite(owner);
      const artist = await artistContext.newPage();
      await artist.goto(`/site/${venue.slug}`);
      await artist.getByLabel('Your show proposal').fill('A local show, Saturday, expected draw 75.');
      await artist.getByRole('button', { name: 'Send proposal' }).click();
      await expect(artist.locator('#pitch').getByRole('status')).toContainText('Your proposal was sent to the venue.');
      await owner.goto(`/app/me/venues/${venue.slug}/booking-inbox`);
      await expect(owner.getByText('A local show, Saturday, expected draw 75.')).toBeVisible();
    } finally {
      await venueContext.close();
      await artistContext.close();
    }
  });

  test('mobile quick actions only show sections available to visitors', async ({ browser }) => {
    const ownerContext = await browser.newContext();
    const guestContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    try {
      const artist = await signedIn(ownerContext, 'quick-dock', 'ARTIST', true);
      const owner = await ownerContext.newPage();
      await owner.goto(`/app/me/sites/${artist.id}`);
      await openAdvanced(owner);
      await owner.getByRole('checkbox', { name: 'Show section: Hype' }).check();
      await publishWebsite(owner);
      const guest = await guestContext.newPage();
      await guest.goto(`/site/${artist.slug}`);
      const dock = guest.getByRole('navigation', { name: 'Quick actions' });
      await expect(dock.getByRole('link', { name: 'Hype' })).toHaveAttribute('href', '#hype');
      await expect(dock.getByRole('link', { name: /Shows/ })).toHaveCount(0);
      await expect(dock.getByRole('link', { name: 'Contact' })).toHaveCount(0);
    } finally {
      await ownerContext.close();
      await guestContext.close();
    }
  });

  test('verified artist and venue publish a shared show and the artist plays public-domain audio', async ({ page, context, browser }) => {
    test.setTimeout(90_000);
    const venueContext = await browser.newContext();
    const guest = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true });
    try {
      const artist = await signedIn(context, 'open-media-artist', 'ARTIST', true);
      const venue = await signedIn(venueContext, 'open-media-venue', 'VENUE', true);
      const trackTitle = 'Waveform by Wyatt915 (public domain)';
      const showTitle = 'QA Soundcheck';
      const showSlug = `e2e-open-media-${RUN}`;
      // Source and public-domain dedication: https://commons.wikimedia.org/wiki/File:Waveform.ogg
      const media = await fetch('https://upload.wikimedia.org/wikipedia/commons/2/2d/Waveform.ogg', {
        headers: { 'User-Agent': 'iHYPE-creator-QA/1.0 (https://ihype.org/)' },
        signal: AbortSignal.timeout(20_000),
      });
      expect(media.ok, `Public-domain fixture request returned ${media.status}`).toBe(true);
      const bytes = Buffer.from(await media.arrayBuffer());
      expect(bytes.subarray(0, 4).toString('ascii')).toBe('OggS');

      const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
      try {
        const { ownerId } = await prisma.profile.findUniqueOrThrow({
          where: { id: venue.id }, select: { ownerId: true },
        });
        await prisma.show.create({ data: {
          slug: showSlug, title: showTitle, startsAt: new Date(Date.now() + 86_400_000),
          timeZone: 'America/New_York', creatorId: ownerId, venueProfileId: venue.id,
          headlinerProfileId: artist.id, status: 'SCHEDULED', moderationStatus: 'APPROVED',
        } });
        await prisma.artistMediaAsset.create({ data: {
          hexId: `0x${Buffer.from(RUN).toString('hex')}`, profileId: artist.id, title: trackTitle,
          originalFileName: 'Waveform.ogg', mimeType: 'audio/ogg', fileSizeBytes: bytes.length,
          fileDataBase64: bytes.toString('base64'), isPublished: true,
        } });
      } finally {
        await prisma.$disconnect();
      }

      const venuePage = await venueContext.newPage();
      const visitor = await guest.newPage();
      for (const { ownerPage, profile } of [{ ownerPage: page, profile: artist }, { ownerPage: venuePage, profile: venue }]) {
        await ownerPage.goto(`/app/me/sites/${profile.id}`);
        await openAdvanced(ownerPage);
        if (profile.type === 'ARTIST') {
          await openBuilderMode(ownerPage, 'Content');
          await ownerPage.getByLabel('Keep the latest published track in a bottom player').check();
        }
        await publishWebsite(ownerPage);
        await visitor.goto(`/site/${profile.slug}`);
        const site = visitor.locator('.ih-site:visible');
        await expect(site.getByRole('heading', { level: 1, name: profile.name })).toBeVisible();
        // The first-time guest is still unauthenticated, but must be able to
        // decline nonessential cookies through the visible consent control.
        if (profile.type === 'ARTIST') {
          const consent = visitor.getByRole('dialog', { name: 'Cookie preferences' });
          await expect(consent).toBeVisible();
          await consent.getByRole('button', { name: 'Essential only' }).click();
          await expect(consent).toHaveCount(0);
        }
        const tour = site.locator('#shows details');
        if (await tour.getAttribute('open') !== null) await tour.locator('summary').click();
        await site.getByRole('navigation', { name: 'Quick actions' }).getByRole('link', { name: 'Shows' }).click();
        await expect(tour).toHaveAttribute('open', '');
        await expect(site.locator('#shows').getByRole('link', { name: new RegExp(showTitle) }))
          .toHaveAttribute('href', `/shows/${showSlug}`);
        await expect(site.locator('#contact')).toHaveCount(0);

        if (profile.type === 'ARTIST') {
          const audio = site.locator('#music audio');
          const player = site.locator('.ih-site-bottom-player');
          await expect(player).toBeVisible();
          const expandPlayer = player.getByRole('button', { name: /Open player/ });
          await expect(expandPlayer).toHaveAttribute('aria-expanded', 'false');
          await expect(expandPlayer).toHaveAttribute('aria-controls', /.+/);
          await expandPlayer.click();
          await expect(player.getByRole('button', { name: /Close/ }).first()).toHaveAttribute('aria-expanded', 'true');
          await expect(player.getByText('Playing queue')).toBeVisible();
          await expect(player.getByRole('button', { name: 'Previous track' })).toBeDisabled();
          await expect(player.getByRole('button', { name: 'Next track' })).toBeDisabled();
          await expect(player.getByRole('button', { name: `${trackTitle} · Now playing`, exact: true })).toHaveAttribute('aria-current', 'true');
          await expect(audio).toHaveAccessibleName(`Play ${trackTitle}`);
          await audio.evaluate(async element => { await (element as HTMLAudioElement).play(); });
          await expect.poll(() => audio.evaluate(element => (element as HTMLAudioElement).currentTime))
            .toBeGreaterThan(0);
          // The expanded player is an intentional overlay. Close it through
          // its real control before following the show's public navigation.
          await player.getByRole('button', { name: /Close/ }).first().click();
          await expect(expandPlayer).toHaveAttribute('aria-expanded', 'false');
          await site.getByRole('navigation', { name: 'Quick actions' }).getByRole('link', { name: 'Shows' }).click();
        } else {
          await expect(site.locator('#music')).toHaveCount(0);
        }

        // Follow the real public show link with the cookie-free visitor, not
        // merely its href; title and route must resolve without signing in.
        await site.locator('#shows').getByRole('link', { name: new RegExp(showTitle) }).click();
        await expect(visitor).toHaveURL(new RegExp(`/shows/${showSlug}$`));
        await expect(visitor.getByRole('heading', { level: 1, name: showTitle })).toBeVisible();
        await visitor.goto(`/site/${profile.slug}`);

        await unpublishWebsite(ownerPage);
        await visitor.reload();
        await expect(visitor.locator('.ih-site:visible')).toHaveCount(0);
      }
    } finally {
      await guest.close();
      await venueContext.close();
    }
  });

  test('hiding a previously published profile immediately hides its site', async ({ context, page }) => {
    const artist = await signedIn(context, 'private-artist', 'ARTIST', true);
    await page.goto(`/app/me/sites/${artist.id}`);
    await openAdvanced(page);
    await expect(page.getByRole('button', { name: 'Publish changes', exact: true })).toBeEnabled();
    await publishWebsite(page);
    await page.goto(`/site/${artist.slug}`);
    await expect(page.locator('.ih-site h1:visible')).toContainText(artist.name);
    await setProfileFields(artist.id, { discoverable: false });
    await page.reload();
    await expect(page.locator('.ih-site:visible')).toHaveCount(0);
    await page.goto(`/app/me/sites/${artist.id}`);
    await openAdvanced(page);
    await expect(page.getByRole('button', { name: 'Publish changes', exact: true })).toBeDisabled();
    await openBuilderMode(page, 'Publication');
    await expect(page.locator('.ih-builder-note').filter({ hasText: /requires a verified profile with public discovery enabled/i })).toBeVisible();
  });

  test('phone viewport keeps Website + video discoverable and actions on-screen', async ({ context, page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    const venue = await signedIn(context, 'venue-mobile', 'VENUE', true);
    await page.goto(`/app/me/profiles?tab=mypage&profile=${venue.id}`);
    await chooseCreatorWorkspace(page, 'Page creator', 'page');
    const link = page.locator(`a[href="/app/me/sites/${venue.id}"]:visible`);
    await expect(link).toBeVisible({ timeout: 20_000 });
    const bounds = await link.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(377);
    await link.click();
    await expect(page.getByRole('button', { name: 'Publish changes', exact: true })).toBeVisible();
    const overflowing = await page.locator('.ih-builder').evaluate(element =>
      element.getBoundingClientRect().right > window.innerWidth + 2);
    expect(overflowing).toBe(false);
  });
});

test('My Pages opens the editor and protects unsaved changes when switching profiles', async ({ page, context }) => {
  const seeded = await applySessionCookie(context, `e2e-pages-switch-${RUN}@example.test`, {
    profiles: [
      { type: 'ARTIST', verified: true, name: 'Switch artist' },
      { type: 'VENUE', verified: true, name: 'Switch venue' },
    ],
  });
  await page.goto(`/app/me/profiles?profile=${seeded.profiles[0].id}`);
  await chooseCreatorWorkspace(page, 'About', 'about');
  const headline = page.getByPlaceholder('e.g. Indie rock from Portland');
  await expect(headline).toBeVisible();
  await headline.fill('Unsaved change');
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByLabel('Choose profile').selectOption(seeded.profiles[1].id);
  await expect(headline).toHaveValue('Unsaved change');
  // A submitted save may settle after switching to the other keyed editor.
  // Hold the source profile's response without touching real data.
  let releaseSave!: () => void;
  const saveGate = new Promise<void>(resolve => { releaseSave = resolve; });
  await page.route('**/api/profile-editor', async route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    await saveGate;
    await route.fulfill({ json: {} });
  });
  try {
    const pendingRequest = page.waitForRequest(request => request.url().endsWith('/api/profile-editor') && request.method() === 'PATCH');
    await page.getByRole('button', { name: 'Save changes', exact: true }).click();
    const request = await pendingRequest;
    expect(request.postDataJSON().profileId).toBe(seeded.profiles[0].id);
    page.once('dialog', dialog => dialog.accept());
    await page.getByLabel('Choose profile').selectOption(seeded.profiles[1].id);
    await expect(page.getByLabel('Choose profile')).toHaveValue(seeded.profiles[1].id);
    await chooseCreatorWorkspace(page, 'About', 'about');
    await expect(headline).toBeVisible();
    await headline.fill('Venue draft');
    const savedResponse = page.waitForResponse(response => response.url().endsWith('/api/profile-editor') && response.request().method() === 'PATCH');
    releaseSave();
    await (await savedResponse).finished();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    page.once('dialog', dialog => dialog.dismiss());
    await page.getByLabel('Choose profile').selectOption(seeded.profiles[0].id);
    await expect(page.getByLabel('Choose profile')).toHaveValue(seeded.profiles[1].id);
    await expect(headline).toHaveValue('Venue draft');
  } finally {
    releaseSave();
    await page.unroute('**/api/profile-editor');
  }
});

test('My Pages is a single scrolling visual canvas and preserves the profile draft', async ({ page, context }) => {
  await page.setViewportSize({ width: 393, height: 852 });
  const seeded = await applySessionCookie(context, `e2e-editor-canvas-${RUN}@example.test`, {
    profiles: [{ type: 'ARTIST', verified: true, name: 'Canvas artist' }],
  });
  await page.goto(`/app/me/profiles?profile=${seeded.profiles[0].id}`);
  await chooseCreatorWorkspace(page, 'About', 'about');
  const canvas = page.locator('.profile-editor-canvas');
  await expect(canvas).toBeVisible();
  await expect(canvas.locator('.profile-editor-sheet')).toContainText('Canvas artist');
  await expect(page.locator('.creator-workspace-verification')).toContainText('Verified');
  await expect(page.getByRole('link', { name: 'View as visitor' })).toBeVisible();
  const headline = page.getByPlaceholder('e.g. Indie rock from Portland');
  await headline.fill('Live draft headline');
  await expect(canvas.locator('.profile-editor-sheet')).toContainText('Live draft headline');
  await expect(canvas.locator('.profile-editor-savebar').getByRole('status')).toContainText('Unsaved changes');
  await canvas.getByRole('button', { name: 'Hero banner (3:1 recommended)' }).click();
  await expect(canvas.locator('[data-editor-panel="appearance"]')).toHaveAttribute('open', '');
  await expect(canvas.locator('[data-editor-panel="about"]')).toHaveCount(0);
  await expect(canvas.locator('.profile-editor-savebar').getByRole('status')).toContainText('Unsaved changes');
  await chooseCreatorWorkspace(page, 'About', 'about');
  await expect(headline).toHaveValue('Live draft headline');
  await expect(canvas.locator('[data-editor-panel="media"]')).toHaveCount(0);
  expect(await canvas.evaluate(node => node.getBoundingClientRect().right)).toBeLessThanOrEqual(395);
  expect(await canvas.evaluate(node => getComputedStyle(node).overflowY)).not.toBe('scroll');
  const save = canvas.getByRole('button', { name: 'Save changes', exact: true });
  const bounds = await save.boundingBox();
  expect(bounds?.height).toBeGreaterThanOrEqual(44);
});


test('public sharing opens the real published site, exact released track and approved show without leaking drafts', async ({ page, context, browser }) => {
  test.setTimeout(90_000);
  const base = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://localhost:8787');
  const scratch = new URL(databaseUrl());
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(base.hostname);
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(scratch.hostname);
  const owner = await applySessionCookie(context, 'e2e-public-share-' + RUN + '@example.test', {
    profiles: [{ type: 'ARTIST', name: 'Share QA Artist', verified: true }, { type: 'VENUE', name: 'Share QA Venue', verified: true }],
  });
  const artist = owner.profiles.find(p => p.type === 'ARTIST')!;
  const venue = owner.profiles.find(p => p.type === 'VENUE')!;
  const trackHex = '0x' + createHash('sha256').update('share-track-' + RUN).digest('hex').slice(0, 32);
  const futureHex = '0x' + createHash('sha256').update('share-future-' + RUN).digest('hex').slice(0, 32);
  const hiddenHex = '0x' + createHash('sha256').update('share-hidden-' + RUN).digest('hex').slice(0, 32);
  const showSlug = 'share-qa-show-' + RUN;
  const draftSlug = 'share-qa-draft-' + RUN;
  const privateTitle = 'PRIVATE draft ' + RUN;
  const heldSlug = 'share-qa-held-' + RUN;
  const heldTitle = 'Moderation hold ' + RUN;
  const trackTitle = 'Share QA chime';
  const bytes = readFileSync('public/audio/samples/signal-chime.wav');
  const storageUrl = new URL('/audio/samples/signal-chime.wav', base).href;
  const artistSite = { ...newProfileSite('ARTIST'), published: true, stickyAudio: true, shareTitle: 'Share QA Artist Website', shareDescription: 'Approved fixture artist public preview' };
  const venueSite = { ...newProfileSite('VENUE'), published: true, shareTitle: 'Share QA Venue Website', shareDescription: 'Approved fixture venue public preview' };
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const guest = await browser.newContext({ viewport: { width: 393, height: 852 } });
  try {
    await db.profile.update({ where: { id: artist.id }, data: { discoverable: true, siteConfig: artistSite, heroImage: new URL('/icons/icon-512.png', base).href } });
    await db.profile.update({ where: { id: venue.id }, data: { discoverable: true, siteConfig: venueSite } });
    await db.artistMediaAsset.createMany({ data: [
      { hexId: trackHex, profileId: artist.id, title: trackTitle, originalFileName: 'signal-chime.wav', mimeType: 'audio/wav', fileSizeBytes: bytes.length, fileDataBase64: bytes.toString('base64'), storageUrl, isPublished: true },
      { hexId: futureHex, profileId: artist.id, title: 'Unreleased private fixture', originalFileName: 'signal-chime.wav', mimeType: 'audio/wav', fileSizeBytes: bytes.length, storageUrl, isPublished: true, publishAt: new Date(Date.now() + 7 * 86_400_000) },
      { hexId: hiddenHex, profileId: artist.id, title: 'Unpublished private fixture', originalFileName: 'signal-chime.wav', mimeType: 'audio/wav', fileSizeBytes: bytes.length, storageUrl, isPublished: false },
    ] });
    await db.show.createMany({ data: [
      { slug: showSlug, title: 'Share QA Show', startsAt: new Date(Date.now() + 86_400_000), timeZone: 'America/New_York', creatorId: owner.user.id, venueProfileId: venue.id, headlinerProfileId: artist.id, status: 'SCHEDULED', moderationStatus: 'APPROVED', isTicketed: false, tags: [] },
      { slug: draftSlug, title: privateTitle, startsAt: new Date(Date.now() + 86_400_000), timeZone: 'America/New_York', creatorId: owner.user.id, status: 'DRAFT', moderationStatus: 'APPROVED', isTicketed: false, tags: [] },
      { slug: heldSlug, title: heldTitle, startsAt: new Date(Date.now() + 86_400_000), timeZone: 'America/New_York', creatorId: owner.user.id, status: 'SCHEDULED', moderationStatus: 'PENDING', isTicketed: false, tags: [] },
    ] });

    await context.addInitScript(() => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      // Exercise the real on-click path without sending a message or touching
      // the operator's clipboard. Chromium does not have a real native sheet.
      Object.defineProperty(navigator, 'share', { configurable: true, value: async (data: ShareData) => { Reflect.set(window, '__qaPublicShared', data); } });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => { Reflect.set(window, '__qaPublicCopied', value); } } });
    });
    await guest.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
    await page.setViewportSize({ width: 393, height: 852 });
    const visitor = await guest.newPage();

    await page.goto('/app/artists/' + artist.slug);
    const shareArtist = page.locator('.mmm-profile-actions').getByRole('button', { name: 'Share', exact: true });
    await expect(shareArtist).toBeVisible();
    const box = await shareArtist.boundingBox();
    expect(box?.width).toBeGreaterThanOrEqual(44);
    expect(box?.height).toBeGreaterThanOrEqual(44);
    await shareArtist.click();
    const artistUrl = new URL('/site/' + artist.slug, base).href;
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__qaPublicShared'))).toEqual({ title: artist.name, url: artistUrl });
    await visitor.goto(artistUrl);
    await expect(visitor.locator('.ih-site:visible').getByRole('heading', { name: artist.name, level: 1 })).toBeVisible();
    await expect(visitor.locator('meta[property="og:title"]')).toHaveAttribute('content', artistSite.shareTitle);
    await expect(visitor.locator('meta[property="og:description"]')).toHaveAttribute('content', artistSite.shareDescription);
    await expect(visitor.locator('meta[property="og:image"]')).toHaveAttribute('content', new URL('/icons/icon-512.png', base).href);
    await expect(visitor.locator('link[rel="canonical"]')).toHaveAttribute('href', artistUrl);
    await visitor.goto(artistUrl + '?preview=draft');
    await expect(visitor.locator('.ih-site:visible')).toHaveCount(0);
    await expect(visitor.locator('.public-share-button:visible')).toHaveCount(0);
    expect(await visitor.content()).not.toContain(artistSite.shareTitle);

    await page.goto('/app/venues/' + venue.slug);
    await page.evaluate(() => Object.defineProperty(navigator, 'share', { configurable: true, value: undefined }));
    await page.locator('.mmm-profile-actions').getByRole('button', { name: 'Share', exact: true }).click();
    const venueUrl = new URL('/site/' + venue.slug, base).href;
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__qaPublicCopied'))).toBe(venueUrl);
    await visitor.goto(venueUrl);
    await expect(visitor.locator('.ih-site:visible').getByRole('heading', { name: venue.name, level: 1 })).toBeVisible();
    await expect(visitor.locator('meta[property="og:title"]')).toHaveAttribute('content', venueSite.shareTitle);

    await page.goto('/app/tracks/' + trackHex);
    await page.locator('.mmm-profile-actions').getByRole('button', { name: 'Share', exact: true }).click();
    const trackUrl = artistUrl + '#track-' + trackHex;
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__qaPublicShared'))).toEqual({ title: trackTitle, url: trackUrl });
    await visitor.goto(trackUrl);
    await expect(visitor).toHaveURL(trackUrl);
    const fragment = 'track-' + trackHex;
    // The exact #1247 Workerd traces show Next can consume the incoming
    // fragment before the streamed page mounts, leaving a duplicate in
    // BODY > DIV#S:1[hidden]. The published site's real mount handler must
    // land on the visible, eligible anchor and focus it without starting audio.
    // The URL and document's ID lookup must still resolve the one visible main
    // anchor; other matching IDs are permitted only in hidden streaming staging.
    await expect.poll(() => visitor.evaluate(id => {
      const nodes = Array.from(document.querySelectorAll('[id]')).filter(node => node.id === id);
      const visible = nodes.filter(node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden'
        && !node.closest('[hidden]'));
      const anchor = visible.length === 1 ? visible[0] : null;
      return {
        visibleCount: visible.length,
        inMain: Boolean(anchor?.closest('#main-content #music')),
        onlyHiddenStaging: nodes.every(node => node === anchor || Boolean(node.closest('div[hidden][id^="S:"]'))),
        exactHash: location.hash === '#' + id,
        documentTarget: Boolean(anchor && document.getElementById(id) === anchor),
        focusedTarget: Boolean(anchor && document.activeElement === anchor),
      };
    }, fragment)).toEqual({ visibleCount: 1, inMain: true, onlyHiddenStaging: true, exactHash: true, documentTarget: true, focusedTarget: true });
    const track = visitor.locator('#main-content #' + fragment);
    await expect(track).toHaveCount(1);
    await expect(track).toBeVisible();
    // No scrollIntoView/click before this assertion: the shared URL itself
    // must naturally bring the intended track into the viewport.
    await expect(track).toBeInViewport();
    await expect(track).toHaveAccessibleName('Play ' + trackTitle);
    const music = visitor.locator('#main-content #music');
    const audio = music.locator('audio');
    await expect(audio).toHaveCount(1);
    expect(await audio.evaluate(node => (node as HTMLAudioElement).paused)).toBe(true);
    await track.click();
    await expect.poll(() => audio.evaluate(node => (node as HTMLAudioElement).currentTime)).toBeGreaterThan(0);
    await expect(music).not.toContainText('Unreleased private fixture');
    await expect(music).not.toContainText('Unpublished private fixture');

    // The same already-published eligible track is the featured release.
    // A fresh document (via the venue) proves #release also lands without
    // autoplay or test-driven scrolling, not just a same-page hash change.
    await visitor.goto(venueUrl);
    const releaseUrl = artistUrl + '#release';
    await visitor.goto(releaseUrl);
    await expect(visitor).toHaveURL(releaseUrl);
    const release = visitor.locator('#main-content #release');
    await expect.poll(() => visitor.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('[id="release"]'));
      const visible = nodes.filter(node => node.getClientRects().length > 0 &&
        getComputedStyle(node).visibility !== 'hidden' && !node.closest('[hidden]'));
      const anchor = visible.length === 1 ? visible[0] : null;
      return {
        visibleCount: visible.length,
        inMain: Boolean(anchor?.closest('#main-content')),
        onlyHiddenStaging: nodes.every(node => node === anchor || Boolean(node.closest('div[hidden][id^="S:"]'))),
        exactHash: location.hash === '#release',
        documentTarget: Boolean(anchor && document.getElementById('release') === anchor),
        focusedTarget: Boolean(anchor && document.activeElement === anchor),
      };
    })).toEqual({ visibleCount: 1, inMain: true, onlyHiddenStaging: true, exactHash: true, documentTarget: true, focusedTarget: true });
    await expect(release).toHaveCount(1);
    await expect(release).toBeInViewport();
    await expect(release).toContainText(trackTitle);
    const releaseAudio = release.locator('audio');
    await expect(releaseAudio).toHaveCount(1);
    await expect(releaseAudio).toHaveAttribute('src', '/api/public-media/' + trackHex);
    expect(await releaseAudio.evaluate(node => (node as HTMLAudioElement).paused)).toBe(true);
    expect(await visitor.locator('#main-content #music audio').evaluate(node => (node as HTMLAudioElement).paused)).toBe(true);

    await page.goto('/app/shows/' + showSlug);
    await page.locator('.public-share-button:visible').click();
    const showUrl = new URL('/shows/' + showSlug, base).href;
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__qaPublicShared'))).toEqual({ title: 'Share QA Show', url: showUrl });
    await visitor.goto(showUrl);
    await expect(visitor.getByRole('heading', { name: 'Share QA Show', level: 1 })).toBeVisible();
    await expect(visitor.locator('meta[property="og:title"]')).toHaveAttribute('content', /Share QA Show/);
    await expect(visitor.locator('link[rel="canonical"]')).toHaveAttribute('href', showUrl);
    const publicImage = await guest.request.get('/shows/' + showSlug + '/opengraph-image');
    expect(publicImage.status()).toBe(200);
    expect(publicImage.headers()['content-type']).toContain('image/png');

    await page.goto('/app/shows/' + draftSlug);
    await expect(page.getByRole('heading', { name: privateTitle, level: 1 })).toBeVisible();
    await expect(page.locator('.public-share-button:visible')).toHaveCount(0);
    await visitor.goto('/shows/' + draftSlug);
    await expect(visitor.locator('body')).not.toContainText(privateTitle);
    expect(await visitor.content()).not.toContain(privateTitle);
    const draftImage = await guest.request.get('/shows/' + draftSlug + '/opengraph-image');
    expect(draftImage.status()).toBe(404);
    const heldImage = await guest.request.get('/shows/' + heldSlug + '/opengraph-image');
    expect(heldImage.status()).toBe(404);
    await visitor.goto('/shows/' + heldSlug);
    await expect(visitor.locator('meta[property="og:title"]')).not.toHaveAttribute('content', new RegExp(heldTitle));
    await expect(visitor.locator('.public-share-button:visible')).toHaveCount(0);

    await page.goto('/app/tracks/' + futureHex);
    await expect(page.locator('.public-share-button:visible')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('Unreleased private fixture');
    await page.goto('/app/tracks/' + hiddenHex);
    await expect(page.locator('.public-share-button:visible')).toHaveCount(0);

    // Owner hides the music section (track link no longer offered), then the
    // whole site. Direct public URL enforcement remains on the existing route.
    await db.profile.update({ where: { id: artist.id }, data: { siteConfig: { ...artistSite, sections: { ...artistSite.sections, music: false, release: false } } } });
    await page.goto('/app/tracks/' + trackHex);
    await expect(page.locator('.public-share-button:visible')).toHaveCount(0);
    await db.profile.update({ where: { id: artist.id }, data: { siteConfig: { ...artistSite, published: false } } });
    await page.goto('/app/artists/' + artist.slug);
    await expect(page.locator('.public-share-button:visible')).toHaveCount(0);
    await visitor.goto(artistUrl);
    await expect(visitor.locator('.ih-site:visible')).toHaveCount(0);
    await db.profile.update({ where: { id: artist.id }, data: { siteConfig: artistSite, discoverable: false } });
    await page.goto('/app/artists/' + artist.slug);
    await expect(page.locator('.public-share-button:visible')).toHaveCount(0);
    await visitor.goto(artistUrl);
    await expect(visitor.locator('.ih-site:visible')).toHaveCount(0);
    await expect(visitor.locator('body')).not.toContainText(artistSite.shareTitle);
  } finally {
    await guest.close();
    await db.$disconnect();
  }
});

test('visitor deliberately plays a cleared public track, then joins to choose HYPE or save the show', async ({ browser, context }) => {
  test.setTimeout(120_000);
  const base = new URL(process.env.PLAYWRIGHT_BASE_URL ?? 'http://invalid.invalid');
  const scratch = new URL(process.env.E2E_WORKERD_DATABASE_URL ?? 'postgresql://invalid.invalid');
  const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
  expect(base.protocol).toBe('http:');
  expect(loopback.has(base.hostname) && loopback.has(scratch.hostname)).toBe(true);
  expect(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY).toBe('1x00000000000000000000AA');
  for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_TEST_SECRET_KEY', 'RESEND_API_KEY', 'MUX_TOKEN_ID', 'MUX_TOKEN_SECRET', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'ACRCLOUD_ACCESS_KEY', 'OPENAI_API_KEY']) {
    expect(Boolean(process.env[name]), 'Provider credential must be absent: ' + name).toBe(false);
  }
  const owner = await applySessionCookie(context, 'e2e-public-listen-owner-' + RUN + '@example.test', { profiles: [
    { type: 'ARTIST', name: 'Public Listen Scratch Artist', verified: true }, { type: 'VENUE', name: 'Public Listen Scratch Venue', verified: true },
  ] });
  const hidden = await applySessionCookie(context, 'e2e-public-listen-hidden-' + RUN + '@example.test', { profiles: [{ type: 'ARTIST', name: 'Unverified private listen fixture' }] });
  const artist = owner.profiles.find(p => p.type === 'ARTIST')!;
  const venue = owner.profiles.find(p => p.type === 'VENUE')!;
  expect(hidden.user.id).not.toBe(owner.user.id);
  expect(hidden.profiles[0].id).not.toBe(artist.id);
  const site = { ...newProfileSite('ARTIST'), published: true };
  const venueSite = { ...newProfileSite('VENUE'), published: true };
  const pureHex = (key: string) => '0x' + createHash('sha256').update('listen-first-' + key + RUN).digest('hex').slice(0, 32);
  const liveHex = pureHex('live'), heldHex = pureHex('held'), futureHex = pureHex('future'), unverifiedHex = pureHex('unverified');
  const bytes = readFileSync('public/audio/samples/signal-chime.wav');
  const trackTitle = 'Public Listening QA chime ' + RUN;
  const showTitle = 'Public Listening QA Show ' + RUN;
  const showSlug = 'public-listening-qa-show-' + RUN;
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const guest = await browser.newContext({ baseURL: base.origin, viewport: { width: 393, height: 600 } });
  try {
    await db.profile.update({ where: { id: artist.id }, data: { discoverable: true, siteConfig: site } });
    await db.profile.update({ where: { id: venue.id }, data: { discoverable: true, siteConfig: venueSite, city: 'Example City', latitude: 43.5, longitude: -70.2 } });
    const privateProfile = await db.profile.update({ where: { id: hidden.profiles[0].id }, data: { discoverable: true, siteConfig: site }, select: { ownerId: true, verificationStatus: true } });
    expect(privateProfile).toEqual({ ownerId: hidden.user.id, verificationStatus: 'UNVERIFIED' });
    const media = { originalFileName: 'signal-chime.wav', mimeType: 'audio/wav', fileSizeBytes: bytes.length, fileDataBase64: bytes.toString('base64') };
    await db.artistMediaAsset.createMany({ data: [
      { ...media, hexId: liveHex, profileId: artist.id, title: trackTitle, isPublished: true },
      { ...media, hexId: heldHex, profileId: artist.id, title: 'Private held audio ' + RUN, isPublished: false },
      { ...media, hexId: futureHex, profileId: artist.id, title: 'Private scheduled audio ' + RUN, isPublished: true, publishAt: new Date(Date.now() + 86400000) },
      { ...media, hexId: unverifiedHex, profileId: hidden.profiles[0].id, title: 'Private unverified audio ' + RUN, isPublished: true },
    ] });
    const scheduled = { creatorId: owner.user.id, venueProfileId: venue.id, headlinerProfileId: artist.id, startsAt: new Date(Date.now() + 1800000), timeZone: 'America/New_York', isTicketed: false, tags: [] };
    const show = await db.show.create({ data: { ...scheduled, slug: showSlug, title: showTitle, status: 'SCHEDULED', moderationStatus: 'APPROVED' } });
    await db.show.createMany({ data: [
      { ...scheduled, slug: showSlug + '-held', title: 'Private held show ' + RUN, status: 'SCHEDULED', moderationStatus: 'PENDING' },
      { ...scheduled, slug: showSlug + '-draft', title: 'Private draft show ' + RUN, status: 'DRAFT', moderationStatus: 'APPROVED' },
      { ...scheduled, slug: showSlug + '-cancel', title: 'Private canceled show ' + RUN, status: 'CANCELED', moderationStatus: 'APPROVED', canceledAt: new Date() },
    ] });

    await guest.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
    // No live assets, payments, mail or production account in this rehearsal.
    await guest.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === base.origin || url.origin === 'https://challenges.cloudflare.com' ? route.continue() : route.abort();
    });
    const page = await guest.newPage();
    const mediaRequests: string[] = [];
    page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/public-media/')) mediaRequests.push(req.url()); });
    await page.goto('/');
    await page.getByRole('link', { name: 'Listen before joining' }).click();
    await expect(page).toHaveURL(/\/listen-first$/);
    await expect(page.getByRole('heading', { name: 'Listen before joining' })).toBeVisible();
    const track = page.locator('.public-listen-tracks li').filter({ hasText: trackTitle });
    await expect(track).toBeVisible();
    await expect(page.getByText('Private held audio ' + RUN)).toHaveCount(0);
    await expect(page.getByText('Private scheduled audio ' + RUN)).toHaveCount(0);
    await expect(page.getByText('Private unverified audio ' + RUN)).toHaveCount(0);
    await expect(page.getByText('Private held show ' + RUN)).toHaveCount(0);
    await expect(page.getByText('Private draft show ' + RUN)).toHaveCount(0);
    await expect(page.getByText('Private canceled show ' + RUN)).toHaveCount(0);
    const showCard = page.locator('.public-listen-shows li').filter({ hasText: showTitle });
    await expect(showCard).toBeVisible();
    const saveLink = showCard.getByRole('link', { name: 'Join to save show' });
    expect(new URL(await saveLink.getAttribute('href') ?? '', base).searchParams.get('callbackUrl')).toBe('/app/shows/' + showSlug + '?from=listen#save-show');
    await expect(page.locator('.public-listen-player audio')).not.toHaveAttribute('src', /.+/);
    expect(mediaRequests).toHaveLength(0);
    const play = track.getByRole('button', { name: 'Play ' + trackTitle + ' · ' + artist.name });
    await expect(play).toBeEnabled();
    const playBox = await play.boundingBox();
    expect(playBox?.height).toBeGreaterThanOrEqual(44);
    const streamed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/public-media/' + liveHex);
    await play.click();
    const mediaResponse = await streamed;
    expect([200, 206]).toContain(mediaResponse.status());
    expect(mediaResponse.headers()['cache-control']).toContain('no-store');
    const audio = page.locator('.public-listen-player audio');
    await expect.poll(() => audio.evaluate(el => (el as HTMLAudioElement).currentTime > 0)).toBe(true);
    await expect.poll(() => audio.evaluate(el => (el as HTMLAudioElement).ended)).toBe(true);
    expect(mediaRequests.every(url => new URL(url).pathname === '/api/public-media/' + liveHex)).toBe(true);
    const legacyTrack = (hex: string) => '/api/public-media/' + hex;
    const strictTrack = (hex: string) => legacyTrack(hex) + '?source=listen';
    for (const hex of [heldHex, futureHex, unverifiedHex]) {
      expect((await guest.request.get(strictTrack(hex))).status()).toBe(404);
      expect((await guest.request.get(legacyTrack(hex))).status()).toBe(404);
      expect((await guest.request.get('/embed/' + hex)).status()).toBe(404);
    }
    // The independent published-track embed intentionally still works without
    // a published microsite. No visitor catalog access is implied by that.
    await db.profile.update({ where: { id: artist.id }, data: { siteConfig: { ...site, published: false } } });
    expect((await guest.request.get(strictTrack(liveHex), { headers: { Range: 'bytes=0-15' } })).status()).toBe(404);
    const legacy = await guest.request.get(legacyTrack(liveHex), { headers: { Range: 'bytes=0-15' } });
    expect(legacy.status()).toBe(206);
    expect(legacy.headers()['cache-control']).toContain('no-store');
    const embed = await guest.request.get('/embed/' + liveHex);
    expect(embed.status()).toBe(200);
    expect(embed.headers()['cache-control']).toContain('no-store');
    expect(await embed.text()).toContain(trackTitle);
    const artistHex = (await db.profile.findUniqueOrThrow({ where: { id: artist.id }, select: { hexId: true } })).hexId;
    const profileEmbed = await guest.request.get('/embed/' + artistHex);
    expect(profileEmbed.status()).toBe(200);
    expect(await profileEmbed.text()).toContain(trackTitle);
    // Revoking the public artist itself must also revoke legacy bytes and
    // embed metadata even when the visitor already knows the exact media ID.
    await db.profile.update({ where: { id: artist.id }, data: { discoverable: false } });
    for (const path of [strictTrack(liveHex), legacyTrack(liveHex), '/embed/' + liveHex, '/embed/' + artistHex]) {
      expect((await guest.request.get(path)).status()).toBe(404);
    }
    await db.profile.update({ where: { id: artist.id }, data: { siteConfig: site, discoverable: true } });
    // Existing editor ownership, not a permissive public URL, is the private
    // preview authorization. The hidden fixture owner holds this context's
    // scratch session while the visitor remains signed out.
    const previewPage = await context.newPage();
    await previewPage.goto('/site/' + hidden.profiles[0].slug + '?preview=draft&embedded=1');
    await expect(previewPage.locator('#main-content #music audio[src="/api/media/' + unverifiedHex + '"]')).toHaveCount(1);
    const ownerPreview = await context.request.get('/api/media/' + unverifiedHex, { headers: { Range: 'bytes=0-15' } });
    expect(ownerPreview.status()).toBe(206);
    expect(ownerPreview.headers()['cache-control']).toContain('no-store');
    expect((await guest.request.get('/api/media/' + unverifiedHex)).status()).toBe(401);
    await previewPage.close();
    const range = await guest.request.get(strictTrack(liveHex), { headers: { Range: 'bytes=0-15' } });
    expect(range.status()).toBe(206);
    expect(range.headers()['content-range']).toBe('bytes 0-15/' + bytes.length);
    // The exact public share target is a read-only eligibility result. No
    // owner contact, raw source, referral code or private metadata leaves it.
    const shareEndpoint = (hex: string) => '/api/media/' + hex + '/public-share';
    expect((await guest.request.get(shareEndpoint(liveHex))).status()).toBe(401);
    const eligible = await context.request.get(shareEndpoint(liveHex));
    expect(eligible.status()).toBe(200);
    expect(eligible.headers()['cache-control']).toContain('no-store');
    expect(await eligible.json()).toEqual({ path: '/listen-first?track=' + liveHex });
    for (const hex of [heldHex, futureHex, unverifiedHex, pureHex('unknown')]) {
      expect(await (await context.request.get(shareEndpoint(hex))).json()).toEqual({ path: null });
    }
    await page.goto('/listen-first?track=' + liveHex);
    await expect(page.locator('.public-listen-tracks li').first()).toContainText(trackTitle);
    const share = track.getByRole('button', { name: 'Share', exact: true });
    const sharedUrl = new URL('/listen-first?track=' + liveHex, base).href;
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'share', { configurable: true, value: async (data: ShareData) => Reflect.set(window, '__qaListenShare', data) });
    });
    await share.click();
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__qaListenShare'))).toEqual({ title: trackTitle, url: sharedUrl });
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (value: string) => Reflect.set(window, '__qaListenCopy', value) } });
    });
    await share.click();
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__qaListenCopy'))).toBe(sharedUrl);
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('denied'); } } }));
    await share.click();
    const manual = track.getByRole('textbox', { name: 'Copy this link' });
    await expect(manual).toHaveValue(sharedUrl);
    await expect(manual).toBeFocused();
    const mediaRequestsBeforeShareOpen = mediaRequests.length;
    await page.goto(sharedUrl);
    await expect(page).toHaveURL(sharedUrl);
    await expect(page.getByRole('link', { name: 'Join free', exact: true })).toHaveAttribute('href', '/register?callbackUrl=' + encodeURIComponent('/app/tracks/' + liveHex));
    await expect(page.locator('.public-listen-tracks li').first()).toHaveAttribute('data-shared-track', 'true');
    // The streaming RSC document briefly contains the hidden staging tree
    // as well as the target. Wait for one real player, not a first() shortcut.
    const recipientAudio = page.locator('.public-listen-player audio');
    await expect(recipientAudio).toHaveCount(1);
    await expect(recipientAudio).not.toHaveAttribute('src', /.+/);
    expect(await recipientAudio.evaluate(el => (el as HTMLAudioElement).paused)).toBe(true);
    expect(mediaRequests).toHaveLength(mediaRequestsBeforeShareOpen);
    await page.setViewportSize({ width: 320, height: 600 });
    await page.evaluate(() => document.documentElement.style.fontSize = '140%');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
    await page.evaluate(() => document.documentElement.style.removeProperty('font-size'));
    await page.setViewportSize({ width: 393, height: 600 });
    const recipientMember = await context.newPage();
    await recipientMember.goto(sharedUrl);
    await expect(recipientMember).toHaveURL(new RegExp('/app/tracks/' + liveHex + '$'));
    await expect(recipientMember.getByRole('heading', { name: trackTitle, level: 1 })).toBeVisible();
    await recipientMember.close();
    const cdp = await guest.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } });
    try {
      const joinLink = track.getByRole('link', { name: 'Join to HYPE & follow' });
      const artistDestination = '/app/artists/' + artist.slug;
      await expect(joinLink).toHaveAttribute('href', '/register?callbackUrl=' + encodeURIComponent(artistDestination));
      await joinLink.click();
      // Preserve the actual artist join route from reliability, then repeat
      // the shared-track recipient flow without creating an extra account.
      await expect(page).toHaveURL(url => url.pathname === '/register' && url.searchParams.get('callbackUrl') === artistDestination);
      await page.goto(sharedUrl);
      const trackDestination = '/app/tracks/' + liveHex;
      await page.getByRole('link', { name: 'Join free', exact: true }).click();
      await expect(page).toHaveURL(url => url.pathname === '/register' && url.searchParams.get('callbackUrl') === trackDestination);
      await page.getByRole('button', { name: /^Passkey/ }).click();
      await page.getByRole('checkbox', { name: /13 years/ }).check();
      await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(/.+/, { timeout: 25_000 });
      const registered = page.waitForResponse(r => new URL(r.url()).pathname === '/api/register' && r.request().method() === 'POST');
      const verified = page.waitForResponse(r => new URL(r.url()).pathname === '/api/auth/passkey/register-first' && r.request().method() === 'POST');
      await page.getByRole('button', { name: 'Create account with passkey' }).click();
      const registration = await registered;
      expect(registration.ok()).toBe(true);
      const newId: string = (await registration.json()).id;
      expect((await verified).ok()).toBe(true);
      await expect(page).toHaveURL(new RegExp('/app/tracks/' + liveHex + '$'), { timeout: 20_000 });
      expect((await (await page.request.get('/api/auth/session')).json()).user.id).toBe(newId);
      expect(await db.profileHypeEvent.count({ where: { userId: newId } })).toBe(0);
      expect(await db.follow.count({ where: { followerId: newId } })).toBe(0);
      expect(await db.savedShow.count({ where: { userId: newId } })).toBe(0);
      // The show return is a read-only destination: no implicit save. The
      // same existing private NightOut action runs only after explicit tap.
      await page.goto('/app/shows/' + showSlug + '?from=listen#save-show');
      const save = page.locator('#save-show').getByRole('button', { name: 'Save show' });
      await expect(save).toBeEnabled();
      expect(await db.savedShow.count({ where: { userId: newId } })).toBe(0);
      await save.click();
      await expect(page.locator('#save-show').getByRole('button', { name: 'Saved' })).toBeVisible();
      expect(await db.savedShow.count({ where: { userId: newId, showId: show.id } })).toBe(1);
    } finally { await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId }); }
  } finally { await guest.close(); await db.$disconnect(); }
});
