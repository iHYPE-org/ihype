import { chooseCreatorWorkspace } from './fixtures/creator-workspace';
import { openBuilderMode } from './fixtures/builder-modes';
import { expect, test, type Locator } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { applySessionCookie, canSeedSession, databaseUrl } from './fixtures/session';

test.skip(!canSeedSession(), 'Requires authenticated Workerd scratch database.');
test.use({ hasTouch: true });

test('My Pages draws, moves and resizes persisted mobile geometry before explicit publication', async ({ page, context, browser }) => {
  test.setTimeout(90_000);
  const seed = await applySessionCookie(context, `e2e-draw-${Date.now()}@example.test`, {
    profiles: [{ type: 'ARTIST', name: 'Canvas Geometry Artist', verified: true }, { type: 'VENUE', name: 'Canvas Geometry Venue', verified: true }],
  });
  const [artist, venue] = seed.profiles;
  const bio = 'A long description of the artist and the local community that remains readable when a section is narrowed. '.repeat(5);
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  try { await prisma.profile.update({ where: { id: artist.id }, data: { bio, discoverable: true } }); } finally { await prisma.$disconnect(); }
  await context.addInitScript(() => {
    localStorage.setItem('ihype_cookie_consent', 'accepted');
    localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
  });
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto(`/app/me/profiles?profile=${artist.id}`);
  await chooseCreatorWorkspace(page, 'Page creator', 'page');
    await page.getByRole('link', { name: 'Page builder', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/app/me/sites/${artist.id}$`));
  await openBuilderMode(page, 'Advanced');
  const module = page.locator('#edit-site-about');
  await expect(module).toBeVisible();
  const drawn = module.locator('.site-draw-content');
  expect(await drawn.evaluate(el => el.style.width)).toBe('');
  const saved = async () => {
    const response = await context.request.get(`/api/site-builder?profileId=${artist.id}`);
    expect(response.ok()).toBe(true);
    return (await response.json()).site.sectionGeometry;
  };
  expect(await saved()).toEqual({});
  const chooser = page.locator('.site-draw-chooser');
  await chooser.getByLabel('Component').selectOption('about');
  await chooser.getByRole('button', { name: 'Draw component' }).click();
  const pad = module.getByTestId('site-draw-pad');
  await pad.scrollIntoViewIfNeeded();
  const bounds = (await pad.boundingBox())!;
  expect(await pad.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), { x: bounds.x + bounds.width * .05, y: bounds.y + bounds.height * .1 })).toBe(true);
  // Real mouse drawing from the blank canvas.
  await page.mouse.move(bounds.x + bounds.width * .05, bounds.y + bounds.height * .1);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * .85, bounds.y + bounds.height * .7, { steps: 6 });
  await expect.poll(() => drawn.evaluate(el => el.style.width)).not.toBe('');
  await page.mouse.up();
  await expect(module.locator('.site-draw-rectangle')).toBeVisible();
  const padAfter = (await pad.boundingBox())!;
  expect(Math.abs(padAfter.width - bounds.width)).toBeLessThanOrEqual(1);
  await expect(drawn).toContainText(bio.trim());
  await module.locator('.site-draw-dimensions summary').click();
  await expect.poll(() => drawn.evaluate(el => el.style.width)).not.toBe('');
  const rectangle = module.locator('[data-geometry-rectangle]');
  await rectangle.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const moved = (await rectangle.boundingBox())!;
  expect(await rectangle.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), { x: moved.x + moved.width / 2, y: moved.y + moved.height / 2 })).toBe(true);
  const originalLeft = Number(await module.getByLabel('Left (%)').inputValue());
  await page.mouse.move(moved.x + moved.width / 2, moved.y + moved.height / 2);
  await page.mouse.down();
  await page.mouse.move(moved.x + moved.width / 2 + 8, moved.y + moved.height / 2 + 8, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => Number(await module.getByLabel('Left (%)').inputValue())).toBeGreaterThan(originalLeft);
  const originalHeight = Number(await module.getByLabel('Min. height (px)').inputValue());
  expect(originalHeight).toBeGreaterThan(300);

  // Real touch resizing via Chromium's input protocol, not a synthetic DOM
  // handler call. The pointer capture keeps the action independent of scrolling.
  const handle = module.locator('[data-geometry-handle]');
  await handle.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const rect = (await handle.boundingBox())!;
  expect(rect.width).toBeGreaterThanOrEqual(44);
  expect(rect.height).toBeGreaterThanOrEqual(44);
  const session = await context.newCDPSession(page);
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  expect(await handle.evaluate((el, point) => el.contains(document.elementFromPoint(point.x, point.y)), { x, y })).toBe(true);
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - 35 }] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(async () => Number(await module.getByLabel('Min. height (px)').inputValue())).toBeLessThan(originalHeight);
  await session.detach();
  // Keyboard/tap alternatives, undo and reset; the section remains enabled.
  await module.getByLabel('Min. height (px)').fill('320');
  await expect(module.getByLabel('Min. height (px)')).toHaveValue('320');
  await module.getByRole('button', { name: 'Undo' }).click();
  await expect(module.getByLabel('Min. height (px)')).not.toHaveValue('320');
  await module.getByRole('button', { name: 'Automatic layout' }).click();
  await expect.poll(() => drawn.evaluate(el => el.style.width)).toBe('');
  await module.getByLabel('Width (%)').fill('80');
  await module.getByLabel('Left (%)').fill('10');
  await module.getByLabel('Min. height (px)').fill('320');
  await module.getByLabel('Space above (px)').fill('32');
  const expected = { x: 10, width: 80, height: 320, gap: 32 };
  await expect.poll(async () => (await saved()).about, { timeout: 20_000 }).toEqual(expected);
  await module.getByRole('button', { name: 'Save and preview' }).click();
  await expect(page.locator('#site-builder-preview')).toBeFocused();
  await page.reload();
  await openBuilderMode(page, 'Advanced');
  await expect(module).toBeVisible();
  await expect.poll(() => drawn.evaluate(el => el.style.minHeight)).toBe('320px');
  await expect(module.getByRole('button', { name: 'Draw component' })).toBeVisible();
  await page.setViewportSize({ width: 320, height: 600 });
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe('1.4');
  await module.getByRole('button', { name: 'Draw component' }).click();
  const editorGeometry = await module.evaluate(el => ({ paneOverflow: el.scrollWidth - el.clientWidth, doc: document.documentElement.scrollWidth, pad: el.querySelector('[data-testid="site-draw-pad"]')!.getBoundingClientRect().width, content: el.querySelector('.site-draw-content')!.getBoundingClientRect().width }));
  expect(editorGeometry.paneOverflow).toBeLessThanOrEqual(0);
  expect(editorGeometry.doc).toBeLessThanOrEqual(320);
  expect(editorGeometry.pad).toBeGreaterThanOrEqual(editorGeometry.content);
  expect((await context.request.get(`/api/site-builder?profileId=${venue.id}`).then(r => r.json())).site.sectionGeometry).toEqual({});

  // Private geometry does not publish simply because it was drawn or saved.
  const guest = await browser.newContext({ baseURL: new URL(page.url()).origin });
  try {
    await guest.addInitScript(() => localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 })));
    const visitor = await guest.newPage();
    await visitor.goto(`/site/${artist.slug}`);
    await expect(visitor.locator('.ih-site')).toHaveCount(0);
    await expect(visitor.locator('#about')).toHaveCount(0);
    expect(await visitor.content()).not.toContain(bio.trim());
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    const preview = page.frameLocator('iframe[title="Visitor preview"]');
    // Workerd / Next streaming may leave a second copy temporarily inside
    // a hidden S: staging div. Assert the real document section, while
    // requiring every extra whole-document ID match to be hidden staging.
    async function assertRenderedGeometry(about: Locator, viewportWidth?: number) {
      await expect(about).toHaveCount(1);
      await expect(about).toBeVisible();
      await expect(about).toContainText(bio.trim());
      await expect(about).toHaveCSS('min-height', '320px');
      await expect(about).toHaveCSS('margin-top', '32px');
      const dimensions = await about.evaluate(el => {
        const parent = el.parentElement!;
        const css = getComputedStyle(parent);
        const available = parent.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
        const expectedWidth = Math.min(available, Math.max(260, available * .8));
        const nodes = [...document.querySelectorAll('#about')];
        return {
          box: el.getBoundingClientRect().toJSON(), expectedWidth, expectedOffset: Math.min(available * .1, available - expectedWidth),
          offset: parseFloat(getComputedStyle(el).marginLeft), scroll: el.scrollWidth - el.clientWidth,
          doc: document.documentElement.scrollWidth, viewport: window.innerWidth,
          textScale: getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim(),
          onlyHiddenStaging: nodes.every(node => node === el || Boolean(node.closest('div[hidden][id^="S:"]'))),
          visibleNodes: nodes.filter(node => node.getClientRects().length > 0 && getComputedStyle(node).visibility !== 'hidden').length,
        };
      });
      expect(dimensions.onlyHiddenStaging).toBe(true);
      expect(dimensions.visibleNodes).toBe(1);
      expect(dimensions.textScale).toBe('1.4');
      expect(Math.abs(dimensions.box.width - dimensions.expectedWidth)).toBeLessThanOrEqual(1);
      expect(Math.abs(dimensions.offset - dimensions.expectedOffset)).toBeLessThanOrEqual(1);
      expect(dimensions.box.x).toBeGreaterThanOrEqual(0);
      expect(dimensions.box.right).toBeLessThanOrEqual(viewportWidth ?? dimensions.viewport);
      expect(dimensions.scroll).toBeLessThanOrEqual(0);
      expect(dimensions.doc).toBeLessThanOrEqual(viewportWidth ?? dimensions.viewport);
    }
    const previewHeader = preview.locator('.adaptive-site-header.is-microsite.has-nav:visible');
    await expect(previewHeader).toHaveCount(1);
    const previewNav = previewHeader.getByRole('navigation', { name: 'Main' });
    await expect(previewNav.getByRole('link')).toHaveCount(4);
    for (const name of ['Listen', 'Map', 'Tickets', 'Me']) {
      const link = previewNav.getByRole('link', { name, exact: true });
      await expect(link.locator('.member-nav-icon')).toBeVisible();
      const geometry = await link.evaluate(el => {
        const box = el.getBoundingClientRect();
        return { x: box.x, right: box.right, width: box.width, height: box.height, minHeight: parseFloat(getComputedStyle(el).minHeight), viewport: window.innerWidth };
      });
      expect(geometry.width).toBeGreaterThanOrEqual(44);
      expect(geometry.height).toBeGreaterThanOrEqual(44);
      expect(geometry.minHeight).toBeGreaterThanOrEqual(48);
      expect(geometry.x).toBeGreaterThanOrEqual(0);
      expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
    }
    await assertRenderedGeometry(preview.locator('#main-content #about:visible'));
    await page.getByRole('button', { name: 'Close preview' }).click();
    await page.getByRole('button', { name: 'Publish changes', exact: true }).click();
    await page.getByRole('region', { name: 'Pre-publish check' }).getByRole('button', { name: /^Publish (website|anyway)$/ }).click();
    await expect(page.getByText('Website changes published.', { exact: true })).toBeVisible();
    for (const width of [320, 393]) {
      await visitor.setViewportSize({ width, height: 600 });
      await visitor.goto(`/site/${artist.slug}`);
      await expect.poll(() => visitor.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe('1.4');
      await assertRenderedGeometry(visitor.locator('#main-content #about:visible'), width);
    }
  } finally { await guest.close(); }
});
