'use client';

import type { Locale } from '@/lib/i18n/locales';
import { formatDoorTime, formatNumber } from '@/lib/format-locale';
import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { NightOutSave } from '@/components/mmm/NightOut';
import { MmmLikeButton } from '@/components/mmm/MmmLikeButton';
import { useI18n } from '@/components/I18nProvider';
import type { MapSheetTarget } from '@/components/mmm/MmmMap';


type SheetContent = {
  eyebrow: string;
  title: string;
  subtitle: string;
  about: string;
  verified: boolean;
  initial: string;
  venueShape: boolean;
  stats: Array<{ value: string; label: string }>;
  listTitle: string;
  list: Array<{ a: string; b: string; c: string }>;
  primary: { label: string; href: string } | null;
  secondary: { label: string; href: string } | null;
  /** A heart in the action row — the venue sheet offers one; likes are held
      on the account until unliked (/api/likes). Optional so the other pin
      kinds change nothing. */
  like?: { id: string; name: string } | null;
};

/**
 * The pin detail sheet. Slides up from the bottom over a scrim.
 *
 * The charter split line is unconditional and sits directly above the CTAs, as
 * drawn: the whole point of the sheet is that you see where the money goes
 * before you press the button that spends it.
 *
 * Every figure here comes from the map payload, which comes from the database.
 * A stat with nothing behind it is omitted rather than shown as a zero — the
 * same rule the shell's badge counts follow.
 */
export function MmmSheet({ onClose, target }: { onClose: () => void; target: MapSheetTarget }) {
  const { locale, t } = useI18n();
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    restoreRef.current = document.activeElement as HTMLElement | null;
    sheetRef.current?.querySelector<HTMLElement>('a, button')?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      restoreRef.current?.focus?.();
    };
  }, [onClose]);

  const content = describe(target, locale);

  return (
    <>
      <button aria-hidden="true" tabIndex={-1} className="mmm-sheet-scrim" onClick={onClose} type="button" />
      <div aria-labelledby="mmm-sheet-title" aria-modal="true" className="mmm-sheet" ref={sheetRef} role="dialog">
        <div aria-hidden="true" className="mmm-sheet-handle" />
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
          <div aria-hidden="true" className={`mmm-sheet-avatar${content.venueShape ? ' mmm-sheet-avatar-venue' : ''}`}>
            {content.initial}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="mmm-eyebrow mmm-eyebrow-accent" style={{ marginBottom: 5, fontSize: '0.9375rem', letterSpacing: '0.14em' }}>
              {content.eyebrow}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <h2 className="mmm-sheet-title" id="mmm-sheet-title">{content.title}</h2>
              {content.verified && <span aria-label={t('mmmSheet.verified', 'Verified')} className="mmm-verified" role="img">✓</span>}
            </div>
            <div style={{ fontSize: '0.9375rem', color: 'var(--ink-2)', marginTop: 4, lineHeight: 1.5 }}>
              {content.subtitle}
            </div>
          </div>
          <button className="mmm-sheet-close" type="button" aria-label={t('mmmSheet.closeDetails', 'Close details')} onClick={onClose}>
            <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>

        {content.about && (
          <p style={{ fontSize: '0.9375rem', color: 'var(--ink-3)', marginTop: 11, lineHeight: 1.6 }}>{content.about}</p>
        )}

        {content.stats.length > 0 && (
          <div className="mmm-sheet-stats">
            {content.stats.map((stat) => (
              <div key={stat.label}>
                <div style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1.05rem', color: 'var(--ink)' }}>
                  {stat.value}
                </div>
                <div className="mmm-stat-label" style={{ marginTop: 2, fontSize: '0.9375rem' }}>{stat.label}</div>
              </div>
            ))}
          </div>
        )}

        {content.list.length > 0 && (
          <>
            <div className="mmm-eyebrow" style={{ margin: '13px 0 7px', fontSize: '0.9375rem', letterSpacing: '0.11em' }}>
              {content.listTitle}
            </div>
            <div>
              {content.list.map((row) => (
                <div
                  key={`${row.a}-${row.b}`}
                  style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--hair-70)' }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: '0.9375rem', color: 'var(--ink)' }}>{row.a}</div>
                    <div style={{ fontSize: '0.9375rem', color: 'var(--ink-3)' }}>{row.b}</div>
                  </div>
                  <div className="mmm-row-meta">{row.c}</div>
                </div>
              ))}
            </div>
          </>
        )}

        <div className="mmm-eyebrow" style={{ margin: '11px 0 0', fontSize: '0.9375rem', letterSpacing: 0, textTransform: 'none' }}>
          {t('mmmSheet.splitLineAgreement', 'Venue sells · acts paid under signed splits · $0 iHYPE fee')}
        </div>

        {target.kind === 'event' && <NightOutSave key={target.data.id} showId={target.data.id} />}
        <div className="mmm-sheet-actions">
          {content.primary && (
            <Link className="mmm-sheet-cta" href={content.primary.href} style={{ display: 'block' }}>
              {content.primary.label}
            </Link>
          )}
          {content.secondary && (
            <Link className="mmm-sheet-cta-2" href={content.secondary.href}>{content.secondary.label}</Link>
          )}
          {content.like && (
            <MmmLikeButton name={content.like.name} targetId={content.like.id} targetType="VENUE" />
          )}
          <button className="mmm-sheet-dismiss" onClick={onClose} type="button">
            <span aria-hidden="true">✕</span>
            <span className="sr-only">{t('mmmSheet.close', 'Close')}</span>
          </button>
        </div>
      </div>
    </>
  );
}

function describe(target: MapSheetTarget, locale: Locale): SheetContent {
  if (target.kind === 'event') {
    const event = target.data;
    const fill = event.capacity > 0 ? `${Math.round((event.sold / event.capacity) * 100)}%` : '—';
    /* The venue's clock, not the reader's and not the Worker's. This used to
       force UTC, which put a late-evening show on the following day for every
       venue west of Greenwich — the map pin and the show page disagreeing about
       which night it is (DESIGN_SYNC row 464). */
    const when = formatDoorTime(locale, event.startsAt, event.timeZone, {
      weekday: 'short', month: 'short', day: 'numeric',
    });
    return {
      eyebrow: `Event page${event.genre ? ` · ${event.genre}` : ''}`,
      title: event.title,
      subtitle: [event.venueName, when].filter(Boolean).join(' · '),
      about: 'Presented through iHYPE — face-value pricing, every split locked by charter before a single ticket sells.',
      verified: false,
      initial: event.title.charAt(0) || '?',
      venueShape: false,
      stats: [
        { value: event.price === null ? 'Free' : `$${event.price}`, label: 'Face value' },
        ...(event.capacity > 0 ? [{ value: `${event.sold}/${event.capacity}`, label: 'Sold' }, { value: fill, label: 'Full' }] : []),
      ],
      listTitle: '',
      list: [],
      primary: {
        label: event.price === null ? 'Open this show' : `Get ticket — $${event.price}.00`,
        // Stays inside the shell. This used to be `/shows/<slug>`, which is the
        // legacy shell — so the one action the map exists to produce was also
        // the one that ejected you from MMM with no route back.
        href: `/app/shows/${event.slug}`,
      },
      secondary: event.venueSlug ? { label: 'Venue →', href: `/app/venues/${event.venueSlug}` } : null,
    };
  }

  if (target.kind === 'venue') {
    const venue = target.data;
    return {
      eyebrow: `Venue page${venue.city ? ` · ${venue.city}` : ''}`,
      title: venue.name,
      subtitle: [
        venue.capacity ? `Capacity ${venue.capacity}` : null,
        `${venue.upcomingCount} upcoming show${venue.upcomingCount === 1 ? '' : 's'}`,
      ].filter(Boolean).join(' · '),
      about: venue.addressLine1 ?? '',
      verified: venue.verified,
      initial: venue.name.charAt(0) || '?',
      venueShape: true,
      stats: [
        ...(venue.capacity ? [{ value: String(venue.capacity), label: 'Capacity' }] : []),
        { value: String(venue.upcomingCount), label: 'Upcoming' },
      ],
      listTitle: venue.genres.length ? 'Books' : '',
      list: venue.genres.map((entry) => ({ a: entry, b: '', c: '' })),
      primary: { label: 'Open venue page', href: `/app/venues/${venue.slug}` },
      secondary: null,
      like: { id: venue.id, name: venue.name },
    };
  }

  if (target.kind === 'artistCity') {
    const city = target.data;
    return {
      eyebrow: `Artists · ${city.city}`,
      title: city.city,
      subtitle: `${city.count} artist${city.count === 1 ? '' : 's'} on iHYPE here`,
      // Stated rather than hidden: the bubble sits on the city's venues because
      // artists never publish an exact location. See /api/map/artists.
      about: 'Artist locations are shown by city — an artist page never publishes a precise address.',
      verified: false,
      initial: city.city.charAt(0) || '?',
      venueShape: false,
      stats: [{ value: String(city.count), label: 'Artists' }],
      listTitle: 'Most hyped here',
      list: city.artists.map((artist) => ({
        a: artist.name,
        b: artist.genres.join(' · '),
        c: formatNumber(locale, artist.hypeCount),
      })),
      primary: city.artists[0] ? { label: `Open ${city.artists[0].name}`, href: `/app/artists/${city.artists[0].slug}` } : null,
      secondary: { label: 'Discover →', href: '/app/music/discover' },
    };
  }

  const cluster = target.data;
  return {
    eyebrow: `${cluster.label} · ${cluster.count} listing${cluster.count === 1 ? '' : 's'}`,
    title: cluster.label,
    subtitle: 'Zoom in to see each one.',
    about: '',
    verified: false,
    initial: cluster.label.charAt(0) || '?',
    venueShape: false,
    stats: [{ value: String(cluster.count), label: 'Listings' }],
    listTitle: '',
    list: [],
    primary: null,
    secondary: null,
  };
}
