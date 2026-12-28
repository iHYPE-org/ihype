import { expect, test, type Locator } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { createHash } from 'node:crypto';
import { applySessionCookie, canSeedSession, databaseUrl } from './fixtures/session';

test.skip(!canSeedSession(), 'Needs Workerd scratch DB and auth secret.');
const RUN = Date.now().toString(36);

for (const width of [320, 393]) {
  test(`creator readiness reports actual profile visibility at ${width}×600 and 140% text`, async ({ page, context, browser }) => {
    test.setTimeout(90_000);
    await context.addInitScript(() => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
    });
    await page.setViewportSize({ width, height: 600 });
    // Opposite verification combinations across the phone-size matrix.
    const artistVerified = width === 320;
    const seed = await applySessionCookie(context, `e2e-readiness-${width}-${RUN}@example.test`, {
      role: 'ARTIST', profiles: [
        { type: 'ARTIST', name: 'Readiness Artist', verified: artistVerified },
        { type: 'VENUE', name: 'Readiness Venue', verified: !artistVerified },
      ],
    });
    const [artist, venue] = seed.profiles;
    const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
    const slug = `e2e-readiness-show-${width}-${RUN}`;
    const hex = (label: string) => `0x${createHash('sha256').update(slug + label).digest('hex').slice(0, 32)}`;
    try {
      // Use only scratch rows; an existing nonmusical fixture URL is never
      // requested/played by the checklist. A held/scheduled track and missing
      // storage URL must not count as a playable release.
      await prisma.profile.update({ where: { id: artist.id }, data: { discoverable: true, bio: 'Scratch artist biography' } });
      await prisma.profile.update({ where: { id: venue.id }, data: { discoverable: !artistVerified, capacity: artistVerified ? null : 250, addressLine1: artistVerified ? null : '10 Music Street', city: artistVerified ? null : 'Portland' } });
      for (const track of [
        { name: 'held', isPublished: false, publishAt: null, storageUrl: '/audio/samples/signal-chime.wav' },
        { name: 'future', isPublished: true, publishAt: new Date(Date.now() + 86400000), storageUrl: '/audio/samples/signal-chime.wav' },
        { name: 'missing-storage', isPublished: true, publishAt: null, storageUrl: null },
        ...(artistVerified ? [{ name: 'released', isPublished: true, publishAt: null, storageUrl: '/audio/samples/signal-chime.wav' }] : []),
      ]) {
        await prisma.artistMediaAsset.create({ data: { hexId: hex(track.name), title: track.name, profileId: artist.id,
          originalFileName: 'scratch.wav', mimeType: 'audio/wav', fileSizeBytes: 1024,
          isPublished: track.isPublished, publishAt: track.publishAt, storageUrl: track.storageUrl } });
      }
      await prisma.show.create({ data: { slug, title: 'Approved scratch show', startsAt: new Date(Date.now() + 7 * 86400000), status: 'SCHEDULED', moderationStatus: artistVerified ? 'APPROVED' : 'PENDING',
        creatorId: seed.user.id, venueProfileId: venue.id, headlinerProfileId: artist.id, tags: [] } });
    } finally { await prisma.$disconnect(); }

    // Publish the verified artist via the existing owner API and leave the
    // other website unpublished. No tests change verification or permissions.
    if (artistVerified) {
      const response = await context.request.get(`/api/site-builder?profileId=${artist.id}`);
      expect(response.ok()).toBe(true);
      const site = await response.json();
      const publish = await context.request.patch('/api/site-builder', { data: { profileId: artist.id, site: site.site, revision: site.revision, action: 'publish' } });
      expect(publish.ok()).toBe(true);
    }

    await page.goto(`/app/me/profiles?profile=${artist.id}`);
    const canvas = page.locator('.profile-editor-canvas:visible');
    await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-workspace', 'dashboard');
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe('1.4');
    const readiness = canvas.locator('.creator-readiness');
    const summary = readiness.locator('summary');
    await expect(readiness).not.toHaveAttribute('open', '');
    await summary.focus();
    await summary.press('Enter');
    await expect(readiness).toHaveAttribute('open', '');
    const row = (label: string) => readiness.locator('.creator-readiness-row', { has: page.getByText(label, { exact: true }) });
    await expect(row('Cover and profile artwork')).toContainText('Needs attention');
    await expect(row('Bio')).toContainText('Added');
    await expect(row('Playable release')).toContainText(artistVerified ? 'Added' : 'Needs attention');
    await expect(row('Venue address and capacity')).toHaveCount(0);
    await expect(row('Approved upcoming show')).toContainText(artistVerified ? 'Added' : 'Needs attention');
    await expect(row('Verification')).toContainText(artistVerified ? 'Verified' : 'Not verified');
    await expect(row('Public website')).toContainText(artistVerified ? 'Published and public' : 'Verification required');
    if (artistVerified) {
      await expect(row('Approved upcoming show').getByRole('link', { name: 'View show' })).toHaveAttribute('href', `/app/shows/${slug}`);
      await expect(readiness.getByRole('link', { name: 'Open public website' })).toHaveAttribute('href', `/site/${artist.slug}`);
    } else {
      await expect(readiness.getByRole('link', { name: 'Open public website' })).toHaveCount(0);
      await expect(row('Verification').getByRole('link', { name: 'Review' })).toHaveAttribute('href', `/app/me/artists/${artist.slug}/onboarding`);
    }
    async function target(control: Locator) {
      await expect(control).toBeVisible();
      const box = (await control.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    await target(summary);
    for (const control of await readiness.locator('.creator-readiness-action').all()) await target(control);
    expect(await readiness.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect(await canvas.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await row('Cover and profile artwork').getByRole('button', { name: 'Edit' }).press('Enter');
    await expect(canvas.locator('[data-editor-panel="appearance"]')).toHaveAttribute('open', '');
    await expect(canvas.locator('[data-editor-panel="appearance"] summary')).toBeFocused();
    await expect(page.getByRole('link', { name: 'View as visitor' })).toHaveAttribute('href', `/app/artists/${artist.slug}`);

    // Switch inside My Pages rather than manually setting a URL. The keyed
    // editor must clear the old profile's state, including published links.
    await page.getByLabel('Choose profile').selectOption(venue.id);
    await expect.poll(() => new URL(page.url()).searchParams.get('profile')).toBe(venue.id);
    await expect(page.locator('.creator-workspace-panel:visible')).toHaveCount(1);
    await expect(page.locator('.creator-workspace-panel:visible')).toHaveAttribute('data-profile-id', venue.id);
    await expect(canvas).toHaveCount(1);
    await expect(readiness).toHaveCount(1);
    await expect(canvas.locator('.creator-workspace-metrics')).toHaveCount(1);
    await expect(page.getByLabel('Choose profile')).toHaveValue(venue.id);
    await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-workspace', 'dashboard');
    await expect(readiness).not.toHaveAttribute('open', '');
    await readiness.locator('summary').press('Enter');
    await expect(row('Playable release')).toHaveCount(0);
    await expect(row('Venue address and capacity')).toContainText(artistVerified ? 'Needs attention' : 'Added');
    await expect(row('Verification')).toContainText(artistVerified ? 'Not verified' : 'Verified');
    await expect(row('Public website')).toContainText(artistVerified ? 'Verification required' : 'Not published');
    await expect(readiness.getByRole('link', { name: 'Open public website' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'View as visitor' })).toHaveAttribute('href', `/app/venues/${venue.slug}`);

    // Trigger a controlled transport failure on the real owner-read route.
    // Unknown is not an empty result or public visibility.
    await readiness.locator('summary').press('Enter');
    await expect(readiness).not.toHaveAttribute('open', '');
    await page.route('**/api/site-builder?profileId=*', route => route.fulfill({ status: 503, body: '{}' }));
    await readiness.locator('summary').press('Enter');
    await expect(row('Approved upcoming show')).toContainText('Could not check');
    await expect(row('Public website')).toContainText('Could not check');
    await expect(readiness.getByRole('link', { name: 'Open public website' })).toHaveCount(0);
    await page.unroute('**/api/site-builder?profileId=*');
    await readiness.getByRole('button', { name: 'Try again' }).click();
    await expect(row('Public website')).toContainText(artistVerified ? 'Verification required' : 'Not published');
    const outsider = await browser.newContext({ baseURL: new URL(page.url()).origin });
    try {
      await applySessionCookie(outsider, `e2e-readiness-outsider-${width}-${RUN}@example.test`, { profiles: [] });
      expect((await outsider.request.get(`/api/site-builder?profileId=${venue.id}`)).status()).toBe(403);
      const visitor = await outsider.newPage();
      await visitor.goto(`/site/${venue.slug}`);
      await expect(visitor.locator('.ih-site:visible')).toHaveCount(0);
      if (artistVerified) {
        await visitor.goto(`/site/${artist.slug}`);
        await expect(visitor.locator('.ih-site h1:visible')).toContainText(artist.name);
        // The website remains marked published in its workspace, but the
        // existing discovery gate takes precedence. A fresh owner read must
        // not show the public URL or imply that the website is visible.
        const hidden = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
        try { await hidden.profile.update({ where: { id: artist.id }, data: { discoverable: false } }); }
        finally { await hidden.$disconnect(); }
        await visitor.reload();
        await expect(visitor.locator('.ih-site:visible')).toHaveCount(0);
        await page.getByLabel('Choose profile').selectOption(artist.id);
        await expect.poll(() => new URL(page.url()).searchParams.get('profile')).toBe(artist.id);
        await expect(page.locator('.creator-workspace-panel:visible')).toHaveCount(1);
        await expect(page.locator('.creator-workspace-panel:visible')).toHaveAttribute('data-profile-id', artist.id);
        await expect(canvas).toHaveCount(1);
        await expect(readiness).toHaveCount(1);
        await expect(canvas.locator('.creator-workspace-metrics')).toHaveCount(1);
        await expect(page.getByLabel('Choose profile')).toHaveValue(artist.id);
        await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-workspace', 'dashboard');
        await readiness.locator('summary').press('Enter');
        await expect(row('Public website')).toContainText('Public discovery is off');
        await expect(readiness.getByRole('link', { name: 'Open public website' })).toHaveCount(0);
      }
    } finally { await outsider.close(); }
  });
}
