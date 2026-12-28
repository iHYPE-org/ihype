import { formatDate, formatDoorTime } from '@/lib/format-locale';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { canManageOwnedResource } from '@/lib/permissions';
import { getServerI18n } from '@/lib/i18n/server';
import { calendarMonth, calendarMonthKey, venueCalendarParts } from '@/lib/venue-calendar';

type Props = { params: Promise<{ slug: string }>; searchParams?: Promise<{ month?: string | string[] }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const profile = await db.profile.findUnique({ where: { slug }, select: { name: true } });
  if (!profile) return {};
  return { title: `${profile.name} Calendar` };
}

export const dynamic = 'force-dynamic';

function getDaysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

function getFirstDayOfMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 1)).getUTCDay();
}

export default async function VenueCalendarPage({ params, searchParams }: Props) {
  const { locale, t } = await getServerI18n();
  const { slug } = await params;

  const profile = await db.profile.findUnique({
    where: { slug },
    select: { id: true, name: true, type: true, city: true, stateRegion: true, ownerId: true }
  });

  if (!profile || profile.type !== 'VENUE') notFound();

  /* Owner (or admin) only, like every other page under /app/me/venues/[slug]
     (security sweep, 2026-09-02). This one had no session check at all and
     lists every non-cancelled show including DRAFTs — the title, date and
     slug of a show whose own page 404s for everyone but its creator — to any
     member who typed the venue's slug into the URL. The DRAFT rows are the
     reason the query is not simply narrowed to public statuses: the owner
     wants to see their unpublished dates on their own calendar. */
  const session = await auth();
  if (!canManageOwnedResource(session, profile.ownerId)) notFound();

  const now = new Date();
  const requested = (await searchParams)?.month;
  const { year, month } = calendarMonth(typeof requested === 'string' ? requested : undefined, now);
  const startOfMonth = new Date(Date.UTC(year, month, 1));
  const nextMonth = new Date(Date.UTC(year, month + 1, 1));
  // Venue clocks can be on either side of UTC midnight. Overfetch only the
  // adjacent day, then filter precisely by each show's stored zone.
  const margin = 86400000;

  const candidates = await db.show.findMany({
    where: {
      venueProfileId: profile.id,
      status: { not: 'CANCELED' },
      startsAt: { gte: new Date(startOfMonth.getTime() - margin), lt: new Date(nextMonth.getTime() + margin) }
    },
    select: { id: true, title: true, slug: true, startsAt: true, timeZone: true, status: true },
    orderBy: { startsAt: 'asc' }
  });

  const shows = candidates.filter(show => {
    const local = venueCalendarParts(show.startsAt, show.timeZone);
    return local.year === year && local.month === month;
  });
  const showsByDay = new Map<number, typeof shows>();
  for (const show of shows) {
    const day = venueCalendarParts(show.startsAt, show.timeZone).day;
    if (!showsByDay.has(day)) showsByDay.set(day, []);
    showsByDay.get(day)!.push(show);
  }

  const daysInMonth = getDaysInMonth(year, month);
  const firstDay = getFirstDayOfMonth(year, month);
  const monthName = formatDate(locale, startOfMonth, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  const previousKey = calendarMonthKey(new Date(Date.UTC(year, month - 1, 1)));
  const nextKey = calendarMonthKey(nextMonth);
  const monthHref = (key: string) => `/app/me/venues/${slug}/calendar?month=${key}`;
  const isCurrentMonth = year === now.getUTCFullYear() && month === now.getUTCMonth();
  const showHref = (show: typeof shows[number]) => show.status === 'DRAFT' ? `/app/me/shows/${show.slug}/lineup` : `/app/shows/${show.slug}`;

  const cells: Array<number | null> = [];
  for (let i = 0; i < firstDay; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  const dayNames = [
    t('venuesSlugCalendarPage.daySun', 'Sun'),
    t('venuesSlugCalendarPage.dayMon', 'Mon'),
    t('venuesSlugCalendarPage.dayTue', 'Tue'),
    t('venuesSlugCalendarPage.dayWed', 'Wed'),
    t('venuesSlugCalendarPage.dayThu', 'Thu'),
    t('venuesSlugCalendarPage.dayFri', 'Fri'),
    t('venuesSlugCalendarPage.daySat', 'Sat'),
  ];

  return (
    <div className="container section" style={{ maxWidth: 900 }}>
      <div style={{ marginBottom: 16 }}>
        <Link href={`/app/me/venues/${slug}/dashboard`} className="text-link" style={{ fontSize: '0.9375rem' }}>
          {t('venuesSlugCalendarPage.backToPrefix', '← Back to')} {profile.name}
        </Link>
      </div>
      <h1 style={{ fontFamily: 'var(--f-d)', fontWeight: 800, fontSize: '1.75rem', marginBottom: 4 }}>
        {profile.name}
      </h1>
      <nav aria-label={t('venuesSlugCalendarPage.monthNavigation', 'Calendar month')} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 24 }}>
        {previousKey >= '2000-01' ? <Link href={monthHref(previousKey)} aria-label={t('venuesSlugCalendarPage.previousMonth', 'Previous month')} className="mmm-btn-ghost" style={{ minWidth: 44, minHeight: 44, display: 'grid', placeItems: 'center' }}>‹</Link> : <span style={{ minWidth: 44 }} />}
        <p className="meta" style={{ margin: 0, textAlign: 'center' }} aria-live="polite">{monthName} — {shows.length} {shows.length !== 1 ? t('venuesSlugCalendarPage.showsPlural', 'shows') : t('venuesSlugCalendarPage.showSingular', 'show')}</p>
        {nextKey <= '2100-12' ? <Link href={monthHref(nextKey)} aria-label={t('venuesSlugCalendarPage.nextMonth', 'Next month')} className="mmm-btn-ghost" style={{ minWidth: 44, minHeight: 44, display: 'grid', placeItems: 'center' }}>›</Link> : <span style={{ minWidth: 44 }} />}
      </nav>

      {/*
        `minmax(0, 1fr)`, never a bare `1fr` — the same spelling the design
        system moved its own date strip to (`templates/simplified-app/map.html`,
        `#dow,#grid`). A bare `1fr` is `minmax(auto, 1fr)`, and `auto` floors the
        track at the cell's min-content width. The event links below set
        `white-space: nowrap`, so their min-content IS the full untruncated show
        title: one long title widened its column and blew the whole seven-column
        grid out sideways, ellipsis and all. Measured in Chromium at 393px with a
        62-character title: the grid reported a 558px scrollWidth inside a 361px
        container and pushed the document to 574px. With this floor it measures
        361px and the ellipsis does its job.
      */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 2, marginBottom: 8 }}>
        {dayNames.map((d) => (
          <div key={d} style={{ fontFamily: 'var(--f-m)', fontSize: '0.9375rem', fontWeight: 600, color: 'var(--ink-3)', textAlign: 'center', padding: '4px 0', letterSpacing: '.08em', textTransform: 'uppercase' }}>
            {d}
          </div>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(0, 1fr))', gap: 2 }}>
        {cells.map((day, idx) => {
          const dayShows = day ? (showsByDay.get(day) ?? []) : [];
          const isToday = isCurrentMonth && day === now.getUTCDate();
          return (
            <div
              key={idx}
              style={{
                minHeight: 80,
                padding: '6px 8px',
                borderRadius: 6,
                background: day ? 'var(--bg-2)' : 'transparent',
                border: isToday ? '1px solid var(--accent)' : '1px solid transparent'
              }}
            >
              {day ? (
                <>
                  <span style={{ fontFamily: 'var(--f-m)', fontSize: '0.9375rem', fontWeight: isToday ? 700 : 400, color: isToday ? 'var(--accent-text)' : 'var(--ink-2)' }}>
                    {day}
                  </span>
                  {dayShows.map((s) => (
                    <Link
                      key={s.id}
                      href={showHref(s)}
                      style={{
                        display: 'block',
                        marginTop: 4,
                        fontSize: '0.9375rem',
                        fontFamily: 'var(--f-m)',
                        color: 'var(--ink)',
                        background: 'rgba(var(--role-fan-rgb),.15)',
                        borderRadius: 4,
                        padding: '2px 4px',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        textDecoration: 'none'
                      }}
                      title={s.title}
                    >
                      {formatDoorTime(locale, s.startsAt, s.timeZone, { hour: 'numeric', minute: '2-digit', hour12: true })} {s.title}
                    </Link>
                  ))}
                </>
              ) : null}
            </div>
          );
        })}
      </div>

      {shows.length > 0 && (
        <div style={{ marginTop: 32 }}>
          <h2 style={{ fontFamily: 'var(--f-d)', fontWeight: 700, fontSize: '1.125rem', marginBottom: 12 }}>{t('venuesSlugCalendarPage.upcomingShowsHeading', 'Upcoming shows')}</h2>
          {shows.map((s) => (
            <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '12px 0', borderBottom: '1px solid var(--line)' }}>
              <div style={{ minWidth: 60, fontFamily: 'var(--f-d)', fontWeight: 700, fontSize: '1.25rem', color: 'var(--accent-text)' }}>
                {venueCalendarParts(s.startsAt, s.timeZone).day}
              </div>
              <div>
                <Link href={showHref(s)} style={{ fontFamily: 'var(--f-d)', fontWeight: 700, fontSize: '0.9375rem', color: 'var(--ink)', textDecoration: 'none' }}>
                  {s.title}
                </Link>
                <p style={{ fontFamily: 'var(--f-m)', fontSize: '0.9375rem', color: 'var(--ink-2)', margin: '2px 0 0' }}>
                  {formatDoorTime(locale, s.startsAt, s.timeZone, { weekday: 'short', month: 'short', day: 'numeric' })} · {formatDoorTime(locale, s.startsAt, s.timeZone, { hour: 'numeric', minute: '2-digit', hour12: true })}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
