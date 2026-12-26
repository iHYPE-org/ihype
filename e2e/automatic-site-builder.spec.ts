import { chooseCreatorWorkspace } from './fixtures/creator-workspace';
import { openBuilderMode } from './fixtures/builder-modes';
import { expect, test, type Page } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { readFileSync } from 'node:fs';
import { newProfileSite } from '../src/lib/profile-site';
import { getProfileCopy } from '../src/lib/profile-copy';
import { applySessionCookie, canSeedSession, databaseUrl } from './fixtures/session';

test.skip(!canSeedSession(), 'Requires authenticated Workerd scratch database.');
test.use({ hasTouch: true });

async function publish(page: Page) {
  await page.getByRole('button', { name: 'Publish changes', exact: true }).click();
  await page.getByRole('region', { name: 'Pre-publish check' }).getByRole('button', { name: /^Publish (website|anyway)$/ }).click();
  await expect(page.getByText('Website changes published.', { exact: true })).toBeVisible();
}

test('My Pages automatically composes two real profiles, loops modes and publishes only on request', async ({ page, context, browser }) => {
  test.setTimeout(90_000);
  const run = Date.now().toString(36);
  const seeded = await applySessionCookie(context, `e2e-automatic-${run}@example.test`, {
    profiles: [
      { type: 'ARTIST', name: 'Automatic Artist', verified: true },
      { type: 'VENUE', name: 'Automatic Venue', verified: true },
    ],
  });
  await context.addInitScript(() => {
    localStorage.setItem('ihype_cookie_consent', 'accepted');
    localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
  });
  const [artist, venue] = seeded.profiles;
  const bytes = readFileSync('public/audio/samples/signal-chime.wav');
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  try {
    for (const entry of [artist, venue]) {
      const record = await prisma.profile.update({ where: { id: entry.id }, data: {
        ...getProfileCopy(entry.type, entry.name),
        bio: `Real ${entry.type.toLowerCase()} biography`,
        discoverable: true,
        links: 'https://example.test/music',
        ...(entry.type === 'VENUE' ? { capacity: 125, roomType: 'Listening room', addressLine1: '10 Music Street' } : {}),
      }, select: { siteConfig: true } });
      expect(record.siteConfig).toBeNull();
    }
    const date = new Date(Date.now() + 86_400_000);
    for (const [title, moderationStatus] of [['Approved local concert', 'APPROVED'], ['Private held concert', 'PENDING']] as const) {
      await prisma.show.create({ data: { slug: `automatic-${moderationStatus.toLowerCase()}-${run}`, title, startsAt: date,
        timeZone: 'America/New_York', creatorId: seeded.user.id, venueProfileId: venue.id, headlinerProfileId: artist.id,
        status: 'SCHEDULED', moderationStatus } });
    }
    for (const [index, title, isPublished, playable] of [
      [0, 'Released scratch chime', true, true], [1, 'Unreleased private chime', false, true], [2, 'Unavailable media row', true, false],
    ] as const) {
      await prisma.artistMediaAsset.create({ data: { hexId: `0x${Buffer.from(run + index).toString('hex')}`, profileId: artist.id, title,
        originalFileName: 'signal-chime.wav', mimeType: 'audio/wav', fileSizeBytes: bytes.length,
        isPublished, ...(playable ? { fileDataBase64: bytes.toString('base64') } : {}) } });
    }
  } finally { await prisma.$disconnect(); }

  const guest = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const visitor = await guest.newPage();
    await guest.addInitScript(() => {
      localStorage.setItem('ihype_cookie_consent', 'accepted');
      localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
    });
    await page.setViewportSize({ width: 393, height: 600 });
    await page.goto(`/app/me/profiles?profile=${artist.id}`);
    await chooseCreatorWorkspace(page, 'Page creator', 'page');
    await page.getByRole('link', { name: 'Page builder', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/app/me/sites/${artist.id}$`));
    const rail = page.getByRole('navigation', { name: 'Page creator views' });
    const center = rail.locator('[data-carousel-position="center"] button');
    const assertMode = async (mode: string) => {
      await expect(center).toHaveText(mode);
      await expect(center).toHaveAttribute('aria-pressed', 'true');
      expect((await center.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect((await center.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    };
    await assertMode('Automatic');
    await expect(page.locator('.ih-builder-grid')).toHaveCount(0);
    // Loop across the end, then walk all real tools on the same rail.
    await center.press('ArrowLeft');
    await assertMode('Followers');
    await center.press('ArrowRight');
    await assertMode('Automatic');
    for (const [label, key] of [
      ['Appearance', 'appearance'], ['Advanced', 'advanced'], ['Goal', 'goal'],
      ['Layouts', 'layouts'], ['Content', 'content'], ['Share', 'share'],
      ['Publication', 'publication'], ['Videos', 'videos'], ['Manage', 'manage'],
      ['Followers', 'followers'], ['Automatic', 'automatic'],
    ]) {
      await center.press('ArrowRight');
      await assertMode(label);
      await expect(page.locator('[data-builder-panel]')).toHaveCount(1);
      await expect(page.locator(`[data-builder-panel="${key}"]`)).toBeVisible();
    }
    // Native touch swipe from the center to the left reveals the next real mode.
    const box = (await center.boundingBox())!;
    const cdp = await context.newCDPSession(page);
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
    for (let i = 1; i <= 8; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x - box.width * i / 8, y: start.y }] });
      await page.waitForTimeout(35);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await assertMode('Appearance');
    await rail.getByRole('button', { name: 'Automatic', exact: true }).click();
    await assertMode('Automatic');

    for (const [entry, width] of [[artist, 393], [venue, 320]] as const) {
      if (entry === venue) {
        await page.getByLabel('Choose profile').selectOption(venue.id);
        await expect(page).toHaveURL(new RegExp(`/app/me/sites/${venue.id}$`));
      }
      await page.setViewportSize({ width, height: 600 });
      await assertMode('Automatic');
      await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe('1.4');
      const builder = page.locator('.ih-builder');
      await openBuilderMode(page, 'Appearance');
      await page.getByLabel('Headline or tagline').fill('Draft preserved across tools');
      await openBuilderMode(page, 'Advanced');
      await expect(page.getByRole('region', { name: 'Page canvas' })).toBeVisible();
      await expect(page.locator('[data-builder-panel]')).toHaveCount(1);
      await openBuilderMode(page, 'Appearance');
      await expect(page.getByLabel('Headline or tagline')).toHaveValue('Draft preserved across tools');
      await page.getByLabel('Headline or tagline').fill('');
      await openBuilderMode(page, 'Automatic');
      // The prior 320px trace showed the selected red lane partly beyond the
      // pane despite the inner text being readable. Constrain the real rail.
      const railList = builder.locator('.fan-entry-subnav ul');
      const selectedLane = railList.locator('[data-carousel-position="center"] button');
      await expect(selectedLane).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(async () => {
        const a = (await railList.boundingBox())!, b = (await selectedLane.boundingBox())!;
        return Math.abs(a.x + a.width / 2 - b.x - b.width / 2);
      }).toBeLessThanOrEqual(1);
      const railBox = (await railList.boundingBox())!;
      expect(railBox.x).toBeGreaterThanOrEqual(0);
      expect(railBox.x + railBox.width).toBeLessThanOrEqual(width);
      for (const control of await railList.locator('li[data-carousel-position] button').all()) {
        const box = (await control.boundingBox())!;
        expect(box.width).toBeGreaterThanOrEqual(44);
        expect(box.height).toBeGreaterThanOrEqual(44);
        const text = await control.locator('span').evaluate(el => ({ x: el.scrollWidth - el.clientWidth, y: el.scrollHeight - el.clientHeight }));
        expect(text.x).toBeLessThanOrEqual(1);
        expect(text.y).toBeLessThanOrEqual(1);
      }
      const compactStatus = builder.locator('.ih-builder-publish-details');
      await expect(compactStatus).not.toHaveAttribute('open', '');
      const previewFrame = builder.locator('iframe[title="Automatic page preview"]');
      await expect(previewFrame).toHaveCount(1);
      await expect(previewFrame).toBeVisible();
      const before = await builder.evaluate(el => {
        const top = el.getBoundingClientRect().top;
        const frame = el.querySelector('iframe')!.getBoundingClientRect();
        const publish = el.querySelector('.ih-builder-primary')!.getBoundingClientRect();
        const back = el.querySelector('.ih-builder-head .ih-builder-secondary')!.getBoundingClientRect();
        return { previewOffset: frame.top - top, publishBottom: publish.bottom - top, backWidth: back.width, backHeight: back.height, frameCount: el.querySelectorAll('iframe').length };
      });
      console.log(`[compact-creator] ${width}px collapsed: ${JSON.stringify(before)}`);
      expect(before.previewOffset).toBeLessThanOrEqual(300);
      expect(before.publishBottom).toBeLessThan(before.previewOffset);
      expect(before.backWidth).toBeGreaterThanOrEqual(44);
      expect(before.backHeight).toBeGreaterThanOrEqual(44);
      expect(before.frameCount).toBe(1);
      await compactStatus.locator('summary').click();
      await expect(compactStatus.getByRole('link', { name: 'Edit profile content' })).toBeVisible();
      const expandedOffset = await builder.evaluate(el => el.querySelector('iframe')!.getBoundingClientRect().top - el.getBoundingClientRect().top);
      expect(expandedOffset).toBeGreaterThan(before.previewOffset + 48);
      console.log(`[compact-creator] ${width}px expanded: ${expandedOffset}px; saved ${expandedOffset - before.previewOffset}px`);
      await compactStatus.locator('summary').click();
      await expect(compactStatus).not.toHaveAttribute('open', '');
      await test.info().attach(`compact-creator-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
      const frame = page.frameLocator('iframe[title="Automatic page preview"]');
      const site = frame.locator('#main-content .ih-site:visible');
      await expect(site.getByRole('heading', { level: 1 })).toHaveText(entry.name);
      await expect(site.locator('#about')).toContainText(`Real ${entry.type.toLowerCase()} biography`);
      await expect(site.locator('#shows')).toContainText('Approved local concert');
      await expect(site.locator('#links a[href="https://example.test/music"]')).toHaveCount(1);
      await expect(site.locator('#contact')).toHaveCount(0);
      await expect(site).not.toContainText('Private held concert');
      if (entry.type === 'ARTIST') {
        await expect(site.locator('#music')).toContainText('Released scratch chime');
        await expect(site).not.toContainText('Unreleased private chime');
        await expect(site).not.toContainText('Unavailable media row');
        expect(await site.locator('audio').evaluateAll(els => els.every(el => (el as HTMLAudioElement).paused))).toBe(true);
      } else {
        await expect(site.locator('#venueSpecs')).toContainText('125');
        await expect(site.locator('#music')).toHaveCount(0);
      }
      await expect.poll(() => site.evaluate(el => {
        const root = el.ownerDocument.documentElement, window = el.ownerDocument.defaultView!;
        return root.scrollWidth <= window.innerWidth && root.scrollHeight <= window.innerHeight + 1;
      })).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      // The actual owner draft preview has touch-sized edit controls on its
      // real content. Unknown intent/profile markers cannot drive the parent.
      const artwork = site.getByRole('button', { name: 'Edit artwork' });
      await expect(artwork).toBeVisible();
      const artBox = (await artwork.boundingBox())!;
      expect(artBox.width).toBeGreaterThanOrEqual(44);
      expect(artBox.height).toBeGreaterThanOrEqual(44);
      await artwork.evaluate(el => el.setAttribute('data-site-owner-edit', 'arbitrary'));
      await artwork.tap();
      await expect(builder.locator('[data-builder-panel="automatic"]')).toBeVisible();
      await artwork.evaluate(el => el.setAttribute('data-site-owner-edit', 'artwork'));
      await site.evaluate(el => el.setAttribute('data-owner-edit-profile', 'foreign-profile'));
      await artwork.tap();
      await expect(builder.locator('[data-builder-panel="automatic"]')).toBeVisible();
      await site.evaluate((el, id) => el.setAttribute('data-owner-edit-profile', id), entry.id);
      await artwork.tap();
      await expect(builder.locator('[data-builder-panel="content"]')).toBeVisible();
      await expect(page.getByLabel('Upload website header image')).toBeFocused();
      await expect(builder.locator('iframe')).toHaveCount(0);
      await openBuilderMode(page, 'Automatic');
      const media = entry.type === 'ARTIST'
        ? site.locator('#music').getByRole('button', { name: 'Edit tracks' })
        : site.getByRole('button', { name: 'Edit gallery' });
      if (width === 320) await media.press('Enter');
      else await media.tap();
      await expect(entry.type === 'ARTIST'
        ? page.getByRole('link', { name: 'Upload or manage tracks' })
        : page.getByLabel('Add gallery image')).toBeFocused();
      await openBuilderMode(page, 'Automatic');
      await site.getByRole('button', { name: 'Edit bio' }).tap();
      const bio = page.getByLabel('Website bio');
      await expect(bio).toBeFocused();
      const revisedBio = `Private contextual ${entry.type.toLowerCase()} bio`;
      await bio.fill(revisedBio);
      await page.getByRole('button', { name: 'Save draft', exact: true }).click();
      await expect(page.getByText('Private draft saved.', { exact: true })).toBeVisible();
      await openBuilderMode(page, 'Automatic');
      await expect(site.locator('#about')).toContainText(revisedBio);
      await visitor.goto(`/site/${entry.slug}?preview=draft&embedded=1&edit=1`);
      await expect(visitor.locator('.ih-site')).toHaveCount(0);
      expect(await visitor.content()).not.toContain(revisedBio);
      await expect(visitor.locator('[data-site-owner-edit]')).toHaveCount(0);
      await visitor.goto(`/site/${entry.slug}`);
      await expect(visitor.locator('.ih-site')).toHaveCount(0);
      await page.getByRole('button', { name: 'Preview', exact: true }).click();
      await expect(builder.locator('iframe')).toHaveCount(1);
      await expect(builder.locator('[data-builder-panel]')).toHaveCount(0);
      const explicitPreview = page.frameLocator('iframe[title="Visitor preview"]');
      await expect(explicitPreview.locator('#main-content .ih-site h1:visible')).toHaveText(entry.name);
      await expect(explicitPreview.locator('[data-site-owner-edit]')).toHaveCount(0);
      await page.getByRole('button', { name: 'Close preview' }).click();
      await publish(page);
      await visitor.setViewportSize({ width, height: 600 });
      await visitor.goto(`/site/${entry.slug}`);
      const live = visitor.locator('#main-content .ih-site:visible');
      await expect(live.getByRole('heading', { level: 1 })).toHaveText(entry.name);
      await expect(live.locator('#about')).toContainText(revisedBio);
      await expect(live.locator('[data-site-owner-edit]')).toHaveCount(0);
      await visitor.goto(`/site/${entry.slug}?embedded=1&edit=1`);
      await expect(live.locator('#about')).toContainText(revisedBio);
      await expect(live.locator('[data-site-owner-edit]')).toHaveCount(0);
      await expect(live).not.toContainText('Private held concert');
      expect(await visitor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  } finally { await guest.close(); }
});

test('Automatic respects a custom saved live layout and distinct private draft', async ({ page, context, browser }) => {
  const run = Date.now().toString(36);
  const { profiles: [artist] } = await applySessionCookie(context, `e2e-auto-existing-${run}@example.test`, {
    profiles: [{ type: 'ARTIST', name: 'Existing custom artist', verified: true }],
  });
  const live = {...newProfileSite('ARTIST'), published: true, theme: 'paper' as const, tagline: 'Existing public headline', sectionGeometry: { about: { x: 10, width: 80, height: 320, gap: 32 } } };
  const workspace = {...live, draft: {...live, tagline: 'Existing private headline'}, revision: '7ce87612-1d89-4d7c-8f11-83d4adde7182', hasPublished: true};
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  try { await prisma.profile.update({ where: { id: artist.id }, data: { discoverable: true, siteConfig: workspace } }); } finally { await prisma.$disconnect(); }
  await context.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
  await page.goto(`/app/me/profiles?profile=${artist.id}`);
  await chooseCreatorWorkspace(page, 'Page creator', 'page');
    await page.getByRole('link', { name: 'Page builder', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Page creator views' }).locator('[data-carousel-position="center"] button')).toHaveText('Automatic');
  const preview = page.frameLocator('iframe[title="Automatic page preview"]').locator('#main-content .ih-site:visible');
  await expect(preview).toHaveClass(/ih-site--paper/);
  await expect(preview).toContainText('Existing private headline');
  const read = await context.request.get(`/api/site-builder?profileId=${artist.id}`);
  expect((await read.json()).site).toMatchObject(workspace.draft);
  await preview.getByRole('button', { name: 'Edit bio' }).tap();
  await expect(page.getByLabel('Website bio')).toBeFocused();
  await page.getByLabel('Website bio').fill('Private contextual custom biography');
  await page.getByRole('button', { name: 'Save draft', exact: true }).click();
  await expect(page.getByText('Private draft saved.', { exact: true })).toBeVisible();
  const changed = await context.request.get(`/api/site-builder?profileId=${artist.id}`);
  expect((await changed.json()).site).toMatchObject({ ...workspace.draft, bio: 'Private contextual custom biography' });
  const guest = await browser.newPage();
  try {
    await guest.goto(new URL(`/site/${artist.slug}`, page.url()).href);
    await expect(guest.locator('#main-content .ih-site:visible')).toContainText('Existing public headline');
    expect(await guest.content()).not.toContain('Existing private headline');
    expect(await guest.content()).not.toContain('Private contextual custom biography');
    await expect(guest.locator('[data-site-owner-edit]')).toHaveCount(0);
  } finally { await guest.close(); }
});
