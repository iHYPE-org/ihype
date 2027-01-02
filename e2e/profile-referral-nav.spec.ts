import { test, expect, type Page } from '@playwright/test';
import { applySessionCookie, canSeedSession, databaseUrl } from './fixtures/session';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { createHash } from 'node:crypto';

const VENUE = ['Event Calendar','Venue Info','Rules & FAQs','Contact'];
const VENUE_IDS = ['calendar','info','rules','contact'];

test.skip(!canSeedSession(), 'Needs Workerd scratch DB and auth secret.');

async function acceptCookies(page: Page) {
  await page.addInitScript(() => localStorage.setItem('ihype_cookie_consent','accepted'));
}

test('Me and Settings explain and share the same account HYPE referral on narrow phones', async ({ page, context, browser, browserName, baseURL }) => {
  const stamp = Date.now().toString(36);
  await applySessionCookie(context, `e2e-hype-link-purpose-${stamp}@ihype.test`, {
    profiles: [{ type:'ARTIST', name:'Scratch HYPE Artist', verified:true }, { type:'VENUE', name:'Scratch HYPE Venue', verified:true }],
    advertiser: { companyName:'Scratch HYPE Advertiser' },
  });
  await acceptCookies(page);
  const me = await context.request.get('/api/me');
  expect(me.ok()).toBe(true);
  const code = (await me.json()).inviteHexId as string;
  expect(code).toBeTruthy();
  const canonical = `https://ihype.org/h/${code}`;
  if (browserName === 'chromium') await context.grantPermissions(['clipboard-read','clipboard-write']);
  await page.addInitScript(() => {
    localStorage.setItem('ihype-accessibility-settings', JSON.stringify({textScale:1.4}));
    Object.defineProperty(navigator,'share',{configurable:true,value:undefined});
  });
  for (const [width, role] of [[320,'fan'],[320,'venue'],[393,'artist'],[393,'advertiser']] as const) {
    await page.setViewportSize({ width, height:600 });
    await page.goto(`/app/me?role=${role}&section=profiles`);
    const card = page.locator('.mmm-hype-link:visible');
    await expect(card).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe('1.4');
    const share = card.getByRole('button',{name:'Share: Your HYPE link',exact:true});
    const info = card.getByRole('button',{name:'How this works',exact:true});
    await expect(share).toBeVisible();
    await expect(card.getByText('Invite friends to iHYPE',{exact:true})).toBeVisible();
    await expect(info).toHaveAttribute('aria-expanded','false');
    await expect(card.locator('.mmm-link-value')).toBeHidden();
    for (const control of [share,info]) {
      const box = await control.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44); expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0); expect(box!.x+box!.width).toBeLessThanOrEqual(width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const resting = (await card.boundingBox())!.height;
    if (browserName === 'chromium') {
      await share.focus();
      await share.press('Enter');
      await expect(card.getByRole('status')).toHaveText('Copied');
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(canonical);
      await expect(card.getByRole('status')).toHaveText('');
    }
    await info.focus();
    await info.press('Enter');
    await expect(card.getByText(/Eligible signups can earn you HYPE/)).toBeVisible();
    await expect(card.getByText(/with no cash payout/)).toBeVisible();
    await expect(card.locator('.mmm-link-value')).toHaveText(canonical);
    await expect(card.getByText(/30 days in the same browser/)).toBeVisible();
    await expect(card.getByText(/not a playlist or a show-specific link/)).toBeVisible();
    expect((await card.boundingBox())!.height).toBeGreaterThan(resting);
    await info.press('Enter');
    await expect(info).toHaveAttribute('aria-expanded','false');
  }
  // Native share is immediate and sends only the canonical referral URL.
  await page.evaluate(() => Object.defineProperty(navigator,'share',{configurable:true,value:async (data:ShareData) => { (window as Window & {qaHypeShare?:ShareData}).qaHypeShare=data; }}));
  await page.locator('.mmm-hype-link:visible').getByRole('button',{name:'Share: Your HYPE link'}).click();
  await expect.poll(() => page.evaluate(() => (window as Window & {qaHypeShare?:ShareData}).qaHypeShare?.url)).toBe(canonical);
  if (browserName === 'chromium') {
    const card = page.locator('.mmm-hype-link:visible');
    const info = card.getByRole('button',{name:'How this works'});
    await info.click();
    await card.getByRole('button',{name:'Copy',exact:true}).click();
    await expect(card.getByRole('status')).toHaveText('Copied');
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(canonical);
    await info.click();
  }
  // Unavailable platform share AND denied clipboard reveal the selectable URL.
  await page.evaluate(() => {
    Object.defineProperty(navigator,'share',{configurable:true,value:undefined});
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw new Error('denied');}}});
  });
  await page.locator('.mmm-hype-link:visible').getByRole('button',{name:'Share: Your HYPE link'}).click();
  await expect(page.locator('.mmm-hype-link:visible .mmm-link-value')).toBeVisible();
  const member = await context.request.get(`/h/${code}`, { maxRedirects:0 });
  expect([302,307,308]).toContain(member.status());
  expect(new URL(member.headers().location, baseURL!).pathname).toBe('/app/map');
  expect(member.headers()['set-cookie']).toContain('ihype_ref=');
  expect(member.headers()['set-cookie'].toLowerCase()).toContain('max-age=2592000');
  const guest = await browser.newContext();
  try {
    const visit = await guest.request.get(new URL(`/h/${code}`,baseURL!).href, {maxRedirects:0});
    const destination = new URL(visit.headers().location,baseURL!);
    expect(destination.pathname).toBe('/register');
    expect(destination.searchParams.get('ref')).toBe(code);
    expect(visit.headers()['set-cookie']).toContain('ihype_ref=');
  } finally { await guest.close(); }
  // Exercise the real Settings share action without sending to an external
  // recipient: capture only the browser's native share boundary.
  await page.goto('/app/me/settings');
  await page.evaluate(() => Object.defineProperty(navigator,'share',{ configurable:true,value:async (data:ShareData) => { (window as Window & { qaHypeShare?:ShareData }).qaHypeShare=data; } }));
  const section = page.locator('.settings-section').filter({has:page.getByText('Your HYPE link',{exact:true})});
  await expect(section.getByText(`ihype.org/h/${code}`,{exact:true})).toBeVisible();
  await expect(section.getByText(/Eligible signups can earn you HYPE/)).toBeVisible();
  await section.getByRole('button',{name:'Share',exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as Window & {qaHypeShare?:ShareData}).qaHypeShare?.url)).toBe(canonical);
  for(const name of ['Message','X','Email']) {
    const href = await section.getByRole('link',{name,exact:true}).getAttribute('href');
    expect(decodeURIComponent(href!)).toContain(canonical);
    expect(decodeURIComponent(href!)).not.toContain('/invite/');
  }
});

test('venue and artist detail use one persistent wrapping profile rail with URL history, touch and RTL', async ({ page, context, browserName, baseURL }) => {
  test.setTimeout(120_000);
  const stamp = Date.now().toString(36);
  const seeded = await applySessionCookie(context, `e2e-profile-loop-${stamp}@ihype.test`, {
    profiles: [{type:'ARTIST',name:'Scratch Loop Artist',verified:true},{type:'VENUE',name:'Scratch Loop Venue',verified:true}],
  });
  await acceptCookies(page);
  const venue = seeded.profiles.find(p=>p.type==='VENUE')!;
  const artist = seeded.profiles.find(p=>p.type==='ARTIST')!;
  const path = `/app/venues/${venue.slug}`;
  await page.setViewportSize({width:320,height:852});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(`${path}?source=map`);
  const rail = page.locator('.mmm-profile-loop ul');
  const strip = page.getByRole('tablist',{name:'Venue sections'});
  const center = rail.locator('[data-carousel-position="center"] button');
  await expect(strip).toHaveCount(1);
  await expect(page.getByRole('tablist')).toHaveCount(1);
  await expect(center).toHaveText(VENUE[0]);
  await expect.poll(()=>rail.evaluate(el=>el.children.length)).toBe(20);
  await page.evaluate(() => { (window as Window & { qaProfileRail?:Element }).qaProfileRail=document.querySelector('.mmm-profile-loop ul')!; });
  const originalHistory = await page.evaluate(()=>history.length);
  let index=0;
  async function checkCenter(label:string,id:string,width:number) {
    await expect(center).toHaveText(label);
    await expect(center).toHaveAttribute('aria-selected','true');
    await expect.poll(()=>new URL(page.url()).searchParams.get('tab')).toBe(id==='calendar'?null:id);
    expect(new URL(page.url()).searchParams.get('source')).toBe('map');
    await expect(strip.getByRole('tab')).toHaveCount(3);
    expect(await page.evaluate(() => (window as Window & {qaProfileRail?:Element}).qaProfileRail===document.querySelector('.mmm-profile-loop ul'))).toBe(true);
    expect(await rail.locator('li[aria-hidden="true"] button:not([tabindex="-1"])').count()).toBe(0);
    const colors=await rail.evaluate(el=>[...el.querySelectorAll<HTMLElement>('li[data-carousel-position] button')].map(button=>getComputedStyle(button).backgroundColor));
    expect(colors[1]).not.toBe(colors[0]); expect(colors[0]).toBe(colors[2]);
    for(const control of await strip.getByRole('tab').all()) {
      const box=await control.boundingBox(); expect(box!.width).toBeGreaterThanOrEqual(44); expect(box!.height).toBeGreaterThanOrEqual(44);
      const text=control.locator('span');
      const overflow=await text.evaluate(el=>({width:el.scrollWidth-el.clientWidth,height:el.scrollHeight-el.clientHeight}));
      expect(overflow.width).toBeLessThanOrEqual(1); expect(overflow.height).toBeLessThanOrEqual(1);
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect.poll(async()=>{const a=await center.boundingBox(),b=await rail.boundingBox();return Math.abs(a!.x+a!.width/2-b!.x-b!.width/2);}).toBeLessThanOrEqual(1);
  }
  // Nine consecutive choices cross the physical-copy rebase threshold in
  // each direction; the same rail DOM stays mounted across real RSC updates.
  for(const direction of [1,-1]) for(let n=0;n<9;n++) {
    await center.focus();
    await page.keyboard.press(direction===1?'ArrowRight':'ArrowLeft');
    index=(index+direction+VENUE.length)%VENUE.length;
    await checkCenter(VENUE[index],VENUE_IDS[index],320);
  }
  expect(await page.evaluate(()=>history.length)).toBe(originalHistory+18);
  await page.goBack(); index=(index+1)%4;
  await checkCenter(VENUE[index],VENUE_IDS[index],320);
  await page.setViewportSize({width:393,height:852});
  await page.emulateMedia({reducedMotion:'no-preference'});
  await checkCenter(VENUE[index],VENUE_IDS[index],393);
  await center.scrollIntoViewIfNeeded();
  // Native Chromium touch gestures at the actual venue rail; no synthetic
  // scrollTo or manual DOM selection. Mouse fallback for other engines.
  const touch=browserName==='chromium' ? await context.newCDPSession(page):null;
  if(touch) await touch.send('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});
  for(const direction of [1,-1]) {
    const before=await rail.evaluate(el=>({x:el.scrollLeft,step:Math.abs(el.children[1].getBoundingClientRect().left-el.children[0].getBoundingClientRect().left)}));
    const box=await center.boundingBox(); const x=box!.x+box!.width/2,y=box!.y+box!.height/2,dx=-direction*before.step*.76;
    if(touch) {
      await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      for(let i=1;i<=8;i++) await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/8,y}]});
    } else { await page.mouse.move(x,y); await page.mouse.down(); await page.mouse.move(x+dx,y,{steps:8}); }
    await expect.poll(()=>rail.evaluate((el,start)=>Math.abs(el.scrollLeft-start),before.x)).toBeGreaterThan(20);
    if(touch) await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}); else await page.mouse.up();
    index=(index+direction+VENUE.length)%VENUE.length;
    await checkCenter(VENUE[index],VENUE_IDS[index],393);
  }
  if(touch) { await touch.send('Emulation.setTouchEmulationEnabled',{enabled:false}); await touch.detach(); }
  // The same registered rail contract applies to an artist deep link, with
  // actual Arabic document direction and reduced motion.
  await context.addCookies([{name:'ihype_locale',value:'ar',url:baseURL!}]);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto(`/app/artists/${artist.slug}?tab=press`);
  await expect(page.locator('html')).toHaveAttribute('dir','rtl');
  await expect(page.getByRole('tablist')).toHaveCount(1);
  await expect.poll(()=>rail.evaluate(el=>el.children.length)).toBe(30);
  await expect(center).toHaveAttribute('aria-selected','true');
  await center.focus(); await page.keyboard.press('ArrowLeft');
  await expect.poll(()=>new URL(page.url()).searchParams.get('tab')).toBeNull();
  await expect(center).toHaveAttribute('aria-selected','true');
  await center.focus(); await page.keyboard.press('ArrowRight');
  await expect.poll(()=>new URL(page.url()).searchParams.get('tab')).toBe('press');
  await expect(center).toHaveAttribute('aria-selected','true');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
});


test('legacy and canonical visitor profiles share the compact viewer header and actual centered rail', async ({ page, context }) => {
  const stamp = Date.now().toString(36);
  const seeded = await applySessionCookie(context, `e2e-compact-viewer-${stamp}@ihype.test`, {
    profiles: [{type:'ARTIST',name:'Scratch long readable artist identity',verified:true},{type:'VENUE',name:'Scratch long readable venue identity',verified:true}],
  });
  await context.addInitScript(() => localStorage.setItem('ihype-accessibility-settings', JSON.stringify({ textScale: 1.4 })));
  await acceptCookies(page);
  for (const [profile, route, width, tab, label, section, returnHref] of [
    [seeded.profiles[0], 'artists', 393, 'press', 'Press Kit', 'Artist sections', '/app/music/charts'],
    [seeded.profiles[1], 'venues', 320, 'info', 'Venue Info', 'Venue sections', '/app/map'],
  ] as const) {
    await page.setViewportSize({ width, height: 600 });
    await page.goto(`/${route}/${profile.slug}?tab=${tab}&source=map`);
    await expect.poll(() => new URL(page.url()).pathname).toBe(`/app/${route}/${profile.slug}`);
    expect(new URL(page.url()).searchParams.get('tab')).toBe(tab);
    const rail = page.getByRole('navigation', { name: section });
    const center = rail.locator('[data-carousel-position="center"] button');
    await expect(center).toHaveText(label);
    await expect(center).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tablist')).toHaveCount(1);
    await expect(page.locator('.mmm-strip')).toHaveCount(0);
    const viewer = page.locator('.mmm-public-profile:visible');
    await expect(viewer).toHaveCount(1);
    await expect(viewer.getByRole('heading', { level: 1 })).toHaveText(profile.name);
    await expect(viewer.locator('.mmm-show-back')).toHaveCount(0);
    const returnLink = viewer.locator('.mmm-profile-return');
    await expect(returnLink).toHaveAttribute('href', returnHref);
    const target = (await returnLink.boundingBox())!;
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ihype-text-scale').trim())).toBe('1.4');
    const header = viewer.locator('.mmm-profile-head');
    const title = header.getByRole('heading', { level: 1 });
    const railBox = (await rail.boundingBox())!;
    const headerBox = (await header.boundingBox())!;
    const titleBox = (await title.boundingBox())!;
    const artBox = (await header.locator('.mmm-profile-art').boundingBox())!;
    // At 393 the compact identity is one row; a narrow enlarged-text title
    // gets the full width on the next row instead of a 130px vertical sliver.
    if (width === 320) {
      expect(titleBox.y).toBeGreaterThanOrEqual(artBox.y + artBox.height);
      expect(headerBox.height).toBeLessThanOrEqual(190);
    } else expect(titleBox.x).toBeGreaterThanOrEqual(artBox.x + artBox.width);
    expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(width);
    expect(headerBox.y - railBox.y - railBox.height).toBeLessThanOrEqual(24);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    console.log(`[viewer-shell] ${route} ${width}px rail-to-identity gap ${headerBox.y-railBox.y-railBox.height}px; compact header ${headerBox.height}px`);
    await test.info().attach(`viewer-shell-${route}-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
  }
});


test('Me edit links keep the explicitly viewed artist or venue despite remembered workspace', async ({page, context}) => {
  const seeded = await applySessionCookie(context, `e2e-me-explicit-profile-${Date.now().toString(36)}@ihype.test`, {
    profiles:[{type:'ARTIST',name:'Scratch Target Artist',verified:true},{type:'VENUE',name:'Scratch Target Venue',verified:true}],
  });
  await acceptCookies(page);
  await page.setViewportSize({width:393,height:600});
  for (const role of ['venue','artist','venue'] as const) {
    const target = seeded.profiles.find(p=>p.type===role.toUpperCase())!;
    await page.goto(`/app/me?role=${role}&panel=profiles`);
    await page.getByRole('link',{name:'Edit page',exact:true}).click();
    await expect.poll(()=>new URL(page.url()).searchParams.get('profile')).toBe(target.id);
    await expect.poll(()=>new URL(page.url()).searchParams.get('workspace')).toBe('dashboard');
    await expect(page.getByLabel('Choose profile')).toHaveValue(target.id);
  }
});


test('profile selector, creation menu and stats preserve their separate surfaces', async ({ page, context }) => {
  const stamp = Date.now().toString(36);
  const seeded = await applySessionCookie(context, `e2e-me-choice-${stamp}@ihype.test`, {
    profiles: [
      { type: 'ARTIST', name: 'Scratch Choice Artist', verified: true },
      { type: 'VENUE', name: 'Scratch Choice Venue', verified: true },
    ],
  });
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl() }) });
  const second = await db.profile.create({ data: { name: 'Second Scratch Artist', type: 'ARTIST', ownerId: seeded.user.id, slug: `e2e-second-artist-${stamp}`, hexId: `0x${createHash('sha256').update(`second-${stamp}`).digest('hex').slice(0, 32)}`, genres: [] }, select: { id: true } });
  await db.$disconnect();
  await page.addInitScript(() => localStorage.setItem('ihype_cookie_consent', 'accepted'));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/app/me?role=fan');
  const picker = page.getByLabel('View as');
  await expect(picker).toBeVisible();
  await expect(picker.locator('option')).toContainText(['Fan', 'Artist', 'Artist', 'Venue', 'Advertiser', 'New profile']);
  await picker.selectOption(`profile:${second.id}`);
  await expect.poll(() => new URL(page.url()).searchParams.get('profile')).toBe(second.id);
  await expect(page.getByText('Second Scratch Artist', { exact: true }).first()).toBeVisible();
  const artist = seeded.profiles.find(profile => profile.type === 'ARTIST')!;
  await picker.selectOption(`profile:${artist.id}`);
  await expect.poll(() => new URL(page.url()).searchParams.get('profile')).toBe(artist.id);
  await expect(page.getByText('Scratch Choice Artist', { exact: true }).first()).toBeVisible();
  // A profile ID outside the account cannot select someone else's data.
  await page.goto('/app/me?role=artist&profile=unowned-synthetic-id');
  await expect(page.getByText('Scratch Choice Artist', { exact: true }).first()).toBeVisible();
  await page.goto('/app/me');
  await expect.poll(() => new URL(page.url()).searchParams.get('profile')).toBe(artist.id);
  await picker.selectOption('new');
  await expect(page.getByRole('link', { name: /Add artist profile/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Add venue profile/ })).toBeVisible();
  await expect(page.locator('.mmm-hype-floating')).toBeVisible();
  const center = page.getByRole('navigation', { name: 'Sections in ME' }).locator('[data-carousel-position="center"] button');
  await expect(center).toHaveText('Profiles');
  for (const label of ['Stats', 'Notifications', 'Info', 'Settings', 'Profiles']) {
    await center.press('ArrowRight');
    await expect(center).toHaveText(label);
    await expect(center).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.mmm-me-section:visible')).toHaveAttribute('aria-label', label);
  }
  await page.goto('/app/me?role=fan&view=stats');
  await expect(page.locator('.mmm-stat-grid').first()).toBeVisible();
  await expect(page.locator('.mmm-hype-floating')).toHaveCount(0);
});
