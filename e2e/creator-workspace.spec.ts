import { expect, test } from '@playwright/test';
import { applySessionCookie, canSeedSession, databaseUrl } from './fixtures/session';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { createHash } from 'node:crypto';
import { chooseCreatorWorkspace } from './fixtures/creator-workspace';

test.skip(!canSeedSession(), 'Needs authenticated Workerd scratch database.');
test.use({ hasTouch: true });

test('My Pages uses one profile rail, real selected tools, preserves edits and history', async ({ page, context }) => {
  test.setTimeout(90_000);
  const { profiles: [artist, venue] } = await applySessionCookie(context, `e2e-workspace-${Date.now()}@example.test`, {
    profiles: [{ type: 'ARTIST', name: 'Workspace Artist', verified: true }, { type: 'VENUE', name: 'Workspace Venue with a long readable title', verified: true }],
  });
  await context.addInitScript(() => {
    localStorage.setItem('ihype_cookie_consent', 'accepted');
    localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
  });
  await page.setViewportSize({ width: 393, height: 600 });
  await page.goto(`/app/me/profiles?profile=${artist.id}`);
  const rail = page.getByRole('navigation', { name: 'Profile options' });
  const center = rail.locator('[data-carousel-position="center"] button');
  const panel = page.locator('.creator-workspace-panel');
  await expect(center).toHaveText('Dashboard');
  await expect(panel.locator('.creator-workspace-metrics')).toBeVisible();
  await expect(panel.locator('[data-editor-panel]')).toHaveCount(0);
  await expect(page.locator('.mmm-strip')).toHaveCount(0);
  await expect(rail).toHaveCount(1);
  async function measureCompactWorkspace(width: number, expectedName: string) {
    const identity = page.locator('.creator-workspace-identity:visible');
    const picker = identity.locator('.compact-profile-picker');
    await expect(picker.locator('.compact-profile-name')).toHaveText(expectedName);
    await expect(page.locator('.mmm-me-route-context')).toHaveCount(0);
    await expect(panel.getByRole('heading', { name: 'Dashboard' })).toHaveCount(0);
    await expect.poll(async () => {
      const railBox = (await rail.boundingBox())!;
      const identityBox = (await identity.boundingBox())!;
      return identityBox.y - (railBox.y + railBox.height);
    }).toBeLessThanOrEqual(24);
    const geometry = await picker.evaluate(el => {
      const text = el.querySelector('.compact-profile-name') as HTMLElement;
      return { width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height, textOverflowX: text.scrollWidth - text.clientWidth, textOverflowY: text.scrollHeight - text.clientHeight };
    });
    expect(geometry.width).toBeGreaterThanOrEqual(44);
    expect(geometry.height).toBeGreaterThanOrEqual(44);
    if (width === 320 && expectedName.length > 24) {
      expect(geometry.width).toBeGreaterThanOrEqual(width - 36);
      expect(geometry.height).toBeLessThanOrEqual(100);
    }
    expect(geometry.textOverflowX).toBeLessThanOrEqual(1);
    expect(geometry.textOverflowY).toBeLessThanOrEqual(1);
    for (const action of await identity.locator('button, a').all()) {
      const rect = (await action.boundingBox())!;
      expect(rect.height).toBeGreaterThanOrEqual(44);
      expect(rect.width).toBeGreaterThanOrEqual(44);
      expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    }
    const railBox = (await rail.boundingBox())!;
    const identityBox = (await identity.boundingBox())!;
    console.log(`[creator-shell] ${width}px rail-to-identity gap: ${identityBox.y - railBox.y - railBox.height}px; picker ${geometry.width}×${geometry.height}; full selected label`);
    await test.info().attach(`creator-shell-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
  }
  await measureCompactWorkspace(393, artist.name);
  // The left neighbor wraps to the actual artist EPK, not an artificial placeholder.
  const touchBox = (await center.boundingBox())!;
  const cdp = await context.newCDPSession(page);
  const start = { x: touchBox.x + touchBox.width / 2, y: touchBox.y + touchBox.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
  for (let i = 1; i <= 8; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + touchBox.width * i / 8, y: start.y }] });
    await page.waitForTimeout(35);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(center).toHaveText('Press kit');
  await expect(panel.locator('[data-editor-panel="presskit"]')).toBeVisible();
  await expect(panel.locator('[data-editor-panel="about"]')).toHaveCount(0);
  await expect(panel.getByRole('link', { name: /View press kit/ })).toHaveAttribute('href', `/app/me/artists/${artist.slug}/epk`);
  await chooseCreatorWorkspace(page, 'About', 'about');
  const headline = panel.getByPlaceholder('e.g. Indie rock from Portland');
  await headline.fill('Unsaved workspace headline');
  await chooseCreatorWorkspace(page, 'Stats & analytics', 'stats');
  await expect(panel.locator('[data-editor-panel="about"]')).toHaveCount(0);
  await expect(panel.locator('[data-editor-panel="stats"]')).toBeVisible();
  await expect(panel.getByRole('link', { name: /Analytics/ })).toHaveAttribute('href', `/app/me/artists/${artist.slug}/analytics`);
  await page.goBack();
  await expect(center).toHaveText('About');
  await expect(headline).toHaveValue('Unsaved workspace headline');
  await chooseCreatorWorkspace(page, 'Media', 'media');
  await expect(panel.locator('[data-editor-panel="media"]')).toBeVisible();
  await expect(panel.locator('[data-editor-panel="about"]')).toHaveCount(0);
  await chooseCreatorWorkspace(page, 'Tour / events', 'tour');
  await expect(panel.locator('#tour-creator')).toBeVisible();
  await expect(panel.getByRole('link', { name: /Event creator/ })).toHaveAttribute('href', `/app/me/events/new?artist=${artist.id}`);
  await chooseCreatorWorkspace(page, 'Page creator', 'page');
  await expect(panel.getByRole('link', { name: 'Page builder', exact: true })).toHaveAttribute('href', `/app/me/sites/${artist.id}`);
  // Selecting the Page Creator lane itself never leaves the infinite rail.
  await expect(page).toHaveURL(/\/app\/me\/profiles\?/);
  await center.press('ArrowRight');
  await expect(center).toHaveText('Press kit');
  // Dirty profile-switch confirmation continues protecting the actual draft.
  page.once('dialog', dialog => dialog.accept());
  await page.getByLabel('Choose profile').selectOption(venue.id);
  await page.setViewportSize({ width: 320, height: 600 });
  await expect(center).toHaveText('Dashboard');
  await expect(page.getByLabel('Choose profile')).toHaveValue(venue.id);
  await measureCompactWorkspace(320, venue.name);
  await expect(rail.locator('button', { hasText: 'Press kit' })).toHaveCount(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await chooseCreatorWorkspace(page, 'Media', 'media');
  await expect(panel.locator('[data-editor-panel="appearance"]')).toBeVisible();
  await expect(panel.locator('[data-editor-panel="media"]')).toHaveCount(0);
  await chooseCreatorWorkspace(page, 'Tour / events', 'tour');
  await expect(panel.locator('[data-editor-panel="eventinfo"]')).toBeVisible();
  await expect(panel.getByRole('link', { name: /Event creator/ })).toHaveAttribute('href', `/app/me/events/new?venue=${venue.id}`);
  await chooseCreatorWorkspace(page, 'Page creator', 'page');
  const geometry = await center.boundingBox();
  expect(geometry!.height).toBeGreaterThanOrEqual(44);
  expect(geometry!.width).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe('1.4');
  await panel.getByRole('link', { name: 'Page builder', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/app/me/sites/${venue.id}$`));
  await expect(page.getByRole('navigation', { name: 'Profile options' })).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Page creator views' })).toHaveCount(1);
  await page.getByRole('link', { name: 'Back to profiles' }).click();
  await expect(center).toHaveText('Page creator');
  await expect(panel.getByRole('link', { name: 'Page builder', exact: true })).toBeVisible();
});

test('event entry prefills only owned selected roles and preserves restored draft; foreign tour requests are denied', async ({ page, context, browser }) => {
  const { profiles: [artist, venue] } = await applySessionCookie(context, `e2e-workspace-event-${Date.now()}@example.test`, {
    profiles: [{ type: 'ARTIST', name: 'Selected event artist', verified: true }, { type: 'VENUE', name: 'Selected event venue', verified: true }],
  });
  const outsider = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  try {
    const { profiles: [foreign] } = await applySessionCookie(outsider, `e2e-workspace-foreign-${Date.now()}@example.test`, {
      profiles: [{ type: 'ARTIST', name: 'Foreign artist', verified: true }],
    });
    expect((await context.request.get(`/api/tour/suggestions?profileId=${foreign.id}`)).status()).toBe(403);
    expect((await context.request.get(`/api/tour/suggestions?profileId=${venue.id}`)).status()).toBe(403);
    await context.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
    await page.goto(`/app/me/events/new?artist=${artist.id}`);
    await expect(page.getByText(artist.name, { exact: true })).toBeVisible();
    await page.getByLabel('Event title').fill('Unsubmitted restored show');
    page.on('dialog', dialog => dialog.accept());
    await page.goto(`/app/me/events/new?venue=${venue.id}`);
    await expect(page.getByLabel('Event title')).toHaveValue('Unsubmitted restored show');
    await expect(page.getByText(artist.name, { exact: true })).toBeVisible();
    await expect(page.getByText(venue.name, { exact: true })).toBeVisible();
    await page.goto(`/app/me/events/new?artist=${foreign.id}`);
    await expect(page.getByText(artist.name, { exact: true })).toBeVisible();
    await expect(page.getByText(foreign.name, { exact: true })).toHaveCount(0);
    await applySessionCookie(context, `e2e-workspace-draft-other-${Date.now()}@example.test`);
    await page.goto('/app/me/events/new');
    await expect(page.getByLabel('Event title')).toHaveValue('');
    await expect(page.getByText(artist.name, { exact: true })).toHaveCount(0);
  } finally { await outsider.close(); }
});


test('creator dashboard opens both primary tasks directly and remembers only owned profile context', async ({ context, page }) => {
  test.setTimeout(90_000);
  page.on('dialog', dialog => dialog.accept());
  const stamp = Date.now();
  const email = `e2e-resume-creator-${stamp}@example.test`;
  const first = await applySessionCookie(context, email, { profiles: [{ type: 'ARTIST', name: 'Resume artist', verified: true }, { type: 'VENUE', name: 'Resume venue', verified: true }] });
  const [artist, venue] = first.profiles;
  await context.addInitScript(() => {
    localStorage.setItem('ihype_cookie_consent', 'accepted');
    localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 }));
  });
  for (const width of [320, 393]) {
    const profile = width === 320 ? artist : venue;
    await page.setViewportSize({ width, height: 600 });
    await page.goto(`/app/me/profiles?profile=${profile.id}&workspace=dashboard`);
    const actions = page.locator('.creator-quick-actions:visible');
    await expect(actions.getByRole('link')).toHaveCount(2);
    for (const link of await actions.getByRole('link').all()) {
      const rect = (await link.boundingBox())!;
      expect(rect.height).toBeGreaterThanOrEqual(44);
      expect(rect.width).toBeGreaterThanOrEqual(44);
      expect(rect.x + rect.width).toBeLessThanOrEqual(width);
    }
    const event = actions.getByRole('link', { name: 'Event creator' });
    await event.click();
    await expect(page).toHaveURL(new RegExp(`/app/me/events/new\\?${width === 320 ? 'artist' : 'venue'}=${profile.id}$`));
    await expect(page.getByLabel('Event title')).toBeVisible();
    await expect(page.getByText(profile.name, { exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/app/me/profiles\\?profile=${profile.id}&workspace=dashboard$`));
    await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-profile-id', profile.id);
    await actions.getByRole('link', { name: 'Edit page' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/me/sites/${profile.id}$`));
    await page.getByRole('link', { name: 'Back to profiles' }).click();
    await chooseCreatorWorkspace(page, 'Media', 'media');
    await page.goto('/app/me/profiles');
    await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-profile-id', profile.id);
    await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-workspace', 'media');
  }
  await page.goto(`/app/me/profiles?profile=${artist.id}&workspace=about`);
  await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-workspace', 'about');
  const other = await applySessionCookie(context, `e2e-resume-other-${stamp}@example.test`, { profiles: [{ type: 'VENUE', name: 'Other venue', verified: true }] });
  await page.goto('/app/me/profiles');
  await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-profile-id', other.profiles[0].id);
  await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-workspace', 'dashboard');
  await applySessionCookie(context, email);
  await page.goto('/app/me/profiles');
  await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-profile-id', artist.id);
  await expect(page.locator('.creator-workspace-panel')).toHaveAttribute('data-workspace', 'about');
});


test('two owned venues preserve independent unfinished events when a shortcut targets another room', async ({ context, page }) => {
  test.setTimeout(90_000);
  const stamp = Date.now();
  const email = `e2e-conflicting-event-${stamp}@example.test`;
  const owner = await applySessionCookie(context, email, { profiles: [{ type: 'VENUE', name: 'Draft venue A', verified: true }] });
  const a = owner.profiles[0];
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const b = await db.profile.create({ data: { name: 'Draft venue B', ownerId: owner.user.id, type: 'VENUE', verificationStatus: 'VERIFIED', slug: `draft-b-${stamp}`, hexId: '0x'+createHash('sha256').update(`draft-b-${stamp}`).digest('hex').slice(0,32), genres: [] } });
  try {
    await context.addInitScript(() => { localStorage.setItem('ihype_cookie_consent', 'accepted'); localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 })); });
    await page.setViewportSize({ width: 320, height: 600 });
    await page.goto(`/app/me/events/new?venue=${a.id}`);
    await expect(page.getByText(a.name, { exact: true })).toBeVisible();
    await page.getByLabel('Event title').fill('Unfinished A');
    page.on('dialog', dialog => dialog.accept());
    await page.goto(`/app/me/profiles?profile=${b.id}&workspace=dashboard`);
    await page.locator('.creator-quick-actions:visible').getByRole('link', { name: 'Event creator' }).click();
    await expect(page.getByRole('heading', { name: 'Choose your event draft' })).toBeVisible();
    await expect(page.getByText('Unfinished A', { exact: true })).toBeVisible();
    const newB = page.getByRole('button', { name: 'New draft for Draft venue B' });
    expect((await newB.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await newB.click();
    await expect(page.getByText(b.name, { exact: true })).toBeVisible();
    await expect(page.getByText(a.name, { exact: true })).toHaveCount(0);
    await expect(page.getByLabel('Event title')).toHaveValue('');
    await page.getByLabel('Event title').fill('Unfinished B');
    await page.goto(`/app/me/events/new?venue=${a.id}`);
    await expect(page.getByLabel('Event title')).toHaveValue('Unfinished A');
    await expect(page.getByText(a.name, { exact: true })).toBeVisible();
    await page.goto(`/app/me/events/new?venue=${b.id}`);
    await page.getByRole('button', { name: 'Resume draft for Draft venue B' }).click();
    await expect(page.getByLabel('Event title')).toHaveValue('Unfinished B');
    await expect(page.getByText(b.name, { exact: true })).toBeVisible();
    await page.goto(`/app/me/events/new?venue=${b.id}`);
    await page.getByRole('button', { name: 'Resume existing draft' }).click();
    await expect(page.getByLabel('Event title')).toHaveValue('Unfinished A');
    await expect(page.getByText(a.name, { exact: true })).toBeVisible();
    await applySessionCookie(context, `e2e-conflicting-other-${stamp}@example.test`);
    await page.goto(`/app/me/events/new?venue=${b.id}`);
    await expect(page.getByLabel('Event title')).toHaveValue('');
    await expect(page.getByText(a.name, { exact: true })).toHaveCount(0);
    await expect(page.getByText(b.name, { exact: true })).toHaveCount(0);
  } finally { await db.$disconnect(); }
});

test('explicit owned profile picker wins over an unsettled rail during delayed route commit', async ({ page, context }) => {
  test.setTimeout(90_000);
  const stamp = Date.now();
  const account = await applySessionCookie(context, `e2e-picker-intent-${stamp}@example.test`, { profiles: [{ type: 'ARTIST', name: 'Picker artist A', verified: true }, { type: 'VENUE', name: 'Picker venue', verified: true }] });
  const [artist, venue] = account.profiles;
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const second = await db.profile.create({ data: { name: 'Picker artist B', ownerId: account.user.id, type: 'ARTIST', verificationStatus: 'VERIFIED', slug: `picker-b-${stamp}`, hexId: '0x'+createHash('sha256').update(`picker-b-${stamp}`).digest('hex').slice(0,32), genres: [] } });
  try {
    await context.addInitScript(() => { localStorage.setItem('ihype_cookie_consent','accepted'); localStorage.setItem('ihype-accessibility-settings',JSON.stringify({textScale:1.4})); });
    await page.setViewportSize({ width: 320, height: 600 });
    for (const target of [second, venue]) {
      await page.goto(`/app/me/profiles?profile=${artist.id}&workspace=page`);
      const rail = page.getByRole('navigation',{name:'Profile options'});
      const center = rail.locator('[data-carousel-position="center"] button');
      const panel = page.locator('.creator-workspace-panel:visible');
      await expect(center).toHaveText('Page creator');
      await expect(panel).toHaveAttribute('data-workspace','page');
      await expect(panel).toHaveAttribute('data-profile-id',artist.id);
      const match=(url:URL)=>url.pathname==='/app/me/profiles'&&url.searchParams.get('profile')===target.id&&url.searchParams.get('workspace')==='dashboard';
      let held=false;
      await page.route(match, async route=>{
        if(!route.request().isNavigationRequest()){held=true;await new Promise(resolve=>setTimeout(resolve,550));}
        await route.continue();
      });
      const late:string[]=[];
      const record=(request:import('@playwright/test').Request)=>{const url=new URL(request.url());if(held&&url.pathname==='/app/me/profiles'&&url.searchParams.get('profile')===artist.id&&url.searchParams.get('workspace')==='presskit')late.push(url.pathname);};
      await center.press('ArrowRight');
      page.on('request',record);
      await page.getByLabel('Choose profile').selectOption(target.id);
      await expect(page).toHaveURL(new RegExp(`/app/me/profiles\\?profile=${target.id}&workspace=dashboard$`));
      await expect(panel).toHaveAttribute('data-profile-id',target.id);
      await expect(panel).toHaveAttribute('data-workspace','dashboard');
      await expect(page.getByLabel('Choose profile')).toHaveValue(target.id);
      await expect(center).toHaveText('Dashboard');
      expect(held,'actual selected profile RSC was delayed').toBe(true);
      expect(late,'unsettled older rail must not send a new old-owner route').toEqual([]);
      page.off('request',record);
      await page.unroute(match);
      await chooseCreatorWorkspace(page,'About','about');
      await expect(panel).toHaveAttribute('data-profile-id',target.id);
      await expect(panel).toHaveAttribute('data-workspace','about');
      await page.goBack();
      await expect(panel).toHaveAttribute('data-profile-id',target.id);
      await expect(panel).toHaveAttribute('data-workspace','dashboard');
    }
  } finally { await db.$disconnect(); }
});
