import { expect, test } from '@playwright/test';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { applySessionCookie, canSeedSession, databaseUrl, seedSessionCookie, seedShowWithTicket } from './fixtures/session';

/**
 * A SHOW'S DOOR TIME IS THE VENUE'S WALL CLOCK (DESIGN_SYNC row 464).
 *
 * This runs against the built worker because that is where the defect lived:
 * `Show.startsAt` is an instant, the readers formatted it with no zone, and a
 * Cloudflare Worker's zone is UTC — so the page that SELLS THE TICKET named the
 * wrong night. A unit test proves `formatDoorTime` does the arithmetic; only
 * driving the real page proves the show page passes it `show.timeZone` and the
 * column survives the query.
 *
 * The instant is chosen so the two readings fall on DIFFERENT DAYS: 02:00 UTC
 * on Sunday 13 December 2026 is 9:00 PM on Saturday the 12th in New York, which
 * is where `seedShowWithTicket` puts its venue. An instant that read the same
 * day in both zones would pass over the bug.
 */
const ORGANISER = 'door-time-organiser@example.com';
const DOORS = new Date('2026-12-13T02:00:00.000Z');

test.describe('a show names the venue clock', () => {
  test.skip(!canSeedSession(), 'needs a seeded database and AUTH_SECRET');

  test('the public show page shows the venue night and names the zone', async ({ page }) => {
    const session = await seedSessionCookie(ORGANISER);
    const show = await seedShowWithTicket({
      buyerUserId: session.user.id,
      buyerEmail: ORGANISER,
      key: 'door-time',
      startsAt: DOORS,
    });

    await page.goto(`/shows/${show.slug}`);
    const when = page.locator('.showpage-inline').first();
    await expect(when).toBeVisible();
    const text = (await when.innerText()).replace(/\s+/g, ' ');

    // The venue's night, not the Worker's.
    expect(text).toContain('Saturday, December 12, 2026');
    expect(text).not.toContain('December 13');
    // And the clock says which clock it is, so a fan four zones away can tell.
    expect(text).toMatch(/9:00\s*PM\s*(EST|GMT-5)/);
  });
});

test('explicit venue clock edits reject gaps, require overlap choice and preserve untouched instants', async ({page,context}) => {
  test.skip(!canSeedSession(),'needs isolated scratch DB and auth secret');
  const owner=await applySessionCookie(context,'e2e-venue-clock-edit-'+Date.now()+'@ihype.test',{profiles:[{type:'VENUE',name:'Scratch Clock Hall',verified:true}]});
  const db=new PrismaClient({adapter:new PrismaPg({connectionString:databaseUrl()})});
  const original=new Date('2027-01-09T01:00:45Z');
  const show=await db.show.create({data:{slug:'scratch-clock-edit-'+Date.now(),title:'Scratch Clock Event',startsAt:original,timeZone:'America/New_York',creatorId:owner.user.id,venueProfileId:owner.profiles[0].id,status:'DRAFT',tags:[]}});
  try {
    const route=`/app/me/shows/${show.slug}/edit`;
    await page.goto(route);
    const time=page.locator('#show-edit-starts:visible');
    await expect(time).toHaveValue('2027-01-08T20:00');
    await page.locator('#show-edit-description:visible').fill('Updated description only.');
    await page.getByRole('button',{name:'Save changes'}).click();
    await page.waitForURL(url=>url.pathname===`/app/shows/${show.slug}`);
    const unchanged=await db.show.findUniqueOrThrow({where:{id:show.id}});
    expect(unchanged.startsAt.toISOString()).toBe(original.toISOString());
    expect(unchanged.timeZone).toBe('America/New_York');
    await page.goto(route);
    await time.fill('2027-03-14T02:30');
    await expect(page.getByText('This local time does not exist. Choose a different time.')).toBeVisible();
    await expect(page.getByRole('button',{name:'Save changes'})).toBeDisabled();
    const rejected=await page.request.patch(`/api/shows/${show.id}`,{data:{startsAt:'2027-03-14T07:30:00Z',wallClock:'2027-03-14T02:30'}});
    expect(rejected.status()).toBe(400);
    expect((await rejected.json()).code).toBe('INVALID_WALL_CLOCK');
    await time.fill('2027-11-07T01:30');
    await expect(page.getByText('This local time occurs twice. Choose which one.')).toBeVisible();
    await expect(page.getByRole('button',{name:'Save changes'})).toBeDisabled();
    const choices=page.locator('input[name="show-edit-overlap"]:visible');
    await expect(choices).toHaveCount(2);
    await choices.nth(1).check();
    await page.getByRole('button',{name:'Save changes'}).click();
    await page.waitForURL(url=>url.pathname===`/app/shows/${show.slug}`);
    const edited=await db.show.findUniqueOrThrow({where:{id:show.id}});
    expect(edited.startsAt.toISOString()).toBe('2027-11-07T06:30:00.000Z');
    expect(edited.timeZone).toBe('America/New_York');
    expect(edited.status).toBe('DRAFT');
  } finally { await db.show.delete({where:{id:show.id}}); await db.$disconnect(); }
});
