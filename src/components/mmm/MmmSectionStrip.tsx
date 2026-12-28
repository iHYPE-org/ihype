'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useRegisteredStations } from '@/components/mmm/MmmStations';
import { moduleForPath, stationsForPath } from '@/lib/mmm-nav';
import { translateStationLabel, translateStripName } from '@/lib/mmm-shell-labels';
import { useI18n } from '@/components/I18nProvider';
import './music-section-disclosure.css';
import { MmmSearch } from '@/components/mmm/MmmSearch';
import { PublicNavigation } from '@/components/PublicNavigation';
import '../fan-first-landing.css';
import './profile-section-loop.css';

const SECTION_ICONS: Record<string, string> = {
  discover: 'M12 2l2.7 7.3L22 12l-7.3 2.7L12 22l-2.7-7.3L2 12l7.3-2.7L12 2Z',
  radio: 'M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M8 8a6 6 0 0 0 0 8M16 8a6 6 0 0 1 0 8M12 11v2',
  charts: 'M4 20V10M12 20V4M20 20v-7',
  recommended: 'M12 2l2.2 5.8 6.2.5-4.7 4.1 1.5 6-5.2-3.2-5.2 3.2 1.5-6-4.7-4.1 6.2-.5L12 2Z',
  profiles: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21v-2a8 8 0 0 1 16 0v2',
  info: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM12 11v6M12 7v.2',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2',
  playlists: 'M3 5h18M3 10h11M3 15h8M17 17v-7l5-1v6M17 17a2 2 0 1 1-2-2c1.1 0 2 .9 2 2ZM22 15a2 2 0 1 1-2-2c1.1 0 2 .9 2 2Z',
};

function SectionIcon({ id }: { id: string }) {
  return <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={SECTION_ICONS[id]} /></svg>;
}

/**
 * A screen's own sections, drawn on the screen.
 *
 * ## This is the rule that reversed, and it reversed for a reason
 *
 * The console handoff forbade exactly this: "**one dial per screen, and it is
 * the dock's** — an in-page tab strip alongside it puts two identical-looking
 * dials on screen meaning different things." That was not theoretical. A
 * profile really did draw its own `TunerDial` ten pixels above the dock's, and
 * `PagesHome` shipped a pair that disagreed about where you were — the in-page
 * one read "Creator" while the dock's read "Info" (reported 2026-09-01 as
 * "duplicated nav").
 *
 * The MIDDLE ROAD (2026-09-04) retires the dial from the chrome. The hazard the
 * rule protected against is a consequence of a section control EXISTING in the
 * dock; with none there, a page drawing its own strip is the only way a member
 * can see their sections at all. **Before re-deriving the old rule from the old
 * reasoning, check whether the chrome still carries one. It does not** — the
 * dock itself is gone (2026-09-22); navigation is the site header's.
 *
 * ## Why this reads the same registry the dial did
 *
 * `MmmStations` is untouched, and so is every call site: `ProfileTabs`,
 * `PagesHome` and `MmmMe` register the same `{stations, active, onChange,
 * label}` they always did. Only the consumer moved. That is deliberate — those
 * three keep the state where the panels are (`?tab=` for a profile, so it is
 * shareable and Back walks it), and rewriting them to own a strip each would
 * have forked one contract into three and made this change unreviewable.
 *
 * Screens that register nothing fall back to `stationsForPath`, which is how
 * MUSIC gets its five tabs and MAP its three layers with no code of their own.
 *
 * ## Two things it refuses to draw
 *
 * A set of fewer than two: one pill is not a choice, it is a label that looks
 * tappable. And the empty set TICKETS returns — a strip there would have to
 * invent sections for a wallet.
 *
 * ## The objection the dial had to this, and what answers it
 *
 * The retired dial's own notes make a measured case against a strip: "a strip
 * divides one row by the number of tabs, so every strip in this codebase had
 * drifted to 10-13px labels and two of the artist profile's six started
 * off-screen at 393px." Both halves are real and both are answered here rather
 * than argued with. The labels do not shrink — they are a fixed 13px and the
 * row SCROLLS, so five sections at 375px overflow instead of compressing. And
 * an item off the right edge is only a bug if nothing says so, which is what
 * the two mechanisms below are for: the active section is scrolled into view on
 * arrival, and a row that actually overflows is masked at its RIGHT edge, so
 * the last visible pill fades rather than ending flush. (Right only — a left
 * fade would have to know the live scroll position, which means a scroll
 * listener on a row that is mostly not scrolled; the right edge is where the
 * unseen sections are on arrival, which is the moment that matters. And only
 * when it overflows, or the fade tells the same lie in reverse: a complete set
 * that looks cut off.) Do not remove either and leave
 * the scroll: a strip that hides sections silently is the failure the dial was
 * right about.
 */
export function MmmSectionStrip({
  variant = 'pane',
}: {
  /** `brass` is the map's: an engraved segmented control over the chart, where
   *  a translucent pane pill would be unreadable on printed ground. */
  variant?: 'pane' | 'brass';
}) {
  const registeredSet = useRegisteredStations();
  const { t } = useI18n();
  const pathname = usePathname() ?? '';
  const router = useRouter();
  const registered = registeredSet?.profilePath && registeredSet.profilePath !== pathname ? null : registeredSet;
  const params = useSearchParams();

  const profileRoute = variant === 'pane' && /^\/app\/(artists|venues)\/[^/]+$/.test(pathname);
  const fallback = stationsForPath(pathname, { layer: params?.get('layer') ?? null });
  const stations = registered?.stations ?? fallback.stations;
  const active = registered?.active ?? fallback.active;
  /* "Sections in MUSIC", not a bare "Sections": this is the strip's accessible
     name and a screen reader announces it before the pills, so it has to say
     which screen's sections these are. A registered set brings its own — a
     profile's is "Sections in Half Waif". */
  const label = registered?.label ?? translateStripName(t, moduleForPath(pathname));
  // Listen's five route links are a progressive disclosure on phones only.
  // Registered surfaces and the map's brass layer control keep their own rows.
  const compactMusic = variant === 'pane' && !registered && moduleForPath(pathname) === 'music';
  const compact = compactMusic;
  const contextKey = pathname;
  const current = stations.find(station => station.id === active);
  const sectionText = current ? translateStationLabel(t, current.label) : label;
  const activeText = sectionText;
  // Route-keyed state avoids a stale route-change effect closing a menu the
  // member just reopened on the newly committed section.
  const [openPath, setOpenPath] = useState<string | null>(null);
  const open = openPath === contextKey;
  const closeSectionsForSearch = useCallback(() => setOpenPath(null), []);
  const disclosureRef = useRef<HTMLButtonElement>(null);
  const pendingRouteFocus = useRef<string | null>(null);
  const stripId = useId();
  const closeMusic = () => {
    // Move focus BEFORE hiding a selected link, never leaving an invisible
    // keyboard target. Desktop still has the ordinary always-visible links.
    if (compact && window.matchMedia('(max-width: 768px)').matches) {
      disclosureRef.current?.focus({ preventScroll: true });
      setOpenPath(null);
    }
  };

  /* Bring the lit section into view on arrival. A member landing on
     `?tab=merch` with Merch fourth of four would otherwise see three pills and
     no indication that the one they followed a link to exists. `nearest` and
     never `center`: on a set that already fits, centring scrolls a row that had
     no reason to move. */
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (compact && window.matchMedia('(max-width: 768px)').matches) return;
    const node = stripRef.current?.querySelector<HTMLElement>('[data-on="true"]');
    node?.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
  }, [active, compact]);

  /* The edge fade is only honest when there IS more beyond the edge. Rendering
     it unconditionally fades the last pill of a set that fits, which says
     "truncated" about a complete strip — caught by rendering the real
     stylesheet, where the map's three layers fit easily and ARTISTS looked cut
     off. CSS cannot ask whether a box overflows, so the component measures and
     the stylesheet keys on the answer. Re-measured on resize because a desktop
     window is dragged and the map's three segments fit at every width while
     MUSIC's five stop fitting somewhere around 500px. */
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    const node = stripRef.current;
    if (!node) return undefined;
    const measure = () => setOverflowing(node.scrollWidth - node.clientWidth > 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [stations]);

  // Browser Back/Forward and resize must not leave a closed, focused link.
  useEffect(() => {
    if (!compact) return;
    if (pendingRouteFocus.current === pathname) {
      pendingRouteFocus.current = null;
      if (window.matchMedia('(max-width: 768px)').matches) disclosureRef.current?.focus({ preventScroll: true });
    }
    setOpenPath(value => value === contextKey ? value : null);
    if (stripRef.current?.contains(document.activeElement) && window.matchMedia('(max-width: 768px)').matches) {
      disclosureRef.current?.focus({ preventScroll: true });
    }
  }, [pathname, contextKey, compact]);
  useEffect(() => {
    if (!compact) return;
    const narrow = window.matchMedia('(max-width: 768px)');
    const onChange = () => {
      if (narrow.matches && stripRef.current?.contains(document.activeElement)) setOpenPath(contextKey);
    };
    narrow.addEventListener('change', onChange);
    return () => narrow.removeEventListener('change', onChange);
  }, [compact, contextKey]);

  // A profile owns its URL-selected registered set; do not flash a stale
  // Me/map strip before hydration or while a different profile is mounting.
  if (profileRoute || (variant === 'pane' && (pathname === '/app/me' || pathname === '/app/me/profiles'))) {
    if (registered?.profilePath !== pathname || registered.stations.length < 2) return null;
    return <div className="mmm-profile-loop">
      <PublicNavigation key={`${pathname}:${registered.profileContextKey ?? ''}:${registered.stations.map(station => station.id).join(",")}`} label={registered.label} items={registered.stations.map(station => ({ href: station.id, text: translateStationLabel(t, station.label) }))}
        selection={{ value: registered.active, onChange: registered.onChange, routeDriven: true }} />
    </div>;
  }
  // Direct Settings, Info, Accessibility and legal deep links use the same
  // Me options as its root. Other nested tools still have no section rail.
  if (variant === 'pane' && moduleForPath(pathname) === 'me' && fallback.stations.length >= 2) {
    const meItems = [{ href: 'profiles', text: translateStationLabel(t, 'Profiles') },
      ...fallback.stations.map(station => ({ href: station.id, text: translateStationLabel(t, station.label) }))];
    return <div className="mmm-profile-loop">
      <PublicNavigation key={pathname} label={translateStripName(t, 'me')} items={meItems}
        selection={{ value: fallback.active, routeDriven: true, onChange: id => {
          const target = id === 'profiles' ? '/app/me?panel=profiles' : fallback.stations.find(station => station.id === id)?.href;
          if (target) router.push(target, { scroll: false });
        } }} />
    </div>;
  }
  if (stations.length < 2) return null;

  const strip = (
    <div
      aria-label={label}
      className="mmm-strip"
      id={compact ? undefined : stripId}
      data-overflow={overflowing}
      data-variant={variant}
      ref={stripRef}
      role="tablist"
    >
      {stations.map((station) => {
        const on = station.id === active;
        /* Registered sets are STATE (a profile's `?tab=`, ME's panel) and get a
           button; the fallback sets are ROUTES and get a real link, so Back
           walks them. Same split the dial made, for the same reason. */
        if (registered) {
          return (
            <button
              aria-selected={on}
              className="mmm-strip-item"
              data-on={on}
              key={station.id}
              onClick={() => { closeMusic(); registered.onChange(station.id); }}
              role="tab"
              type="button"
            >
              {compact && <span className="music-section-option-icon"><SectionIcon id={station.id} /></span>}
              {translateStationLabel(t, station.label)}
            </button>
          );
        }
        const href = (station as { href?: string }).href;
        return (
          <Link
            aria-selected={on}
            className="mmm-strip-item"
            data-on={on}
            href={href ?? pathname}
            key={station.id}
            onClick={(event) => {
              if (!event.defaultPrevented && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
                if (compact && window.matchMedia('(max-width: 768px)').matches && href && href !== pathname) pendingRouteFocus.current = href;
                closeMusic();
              }
            }}
            role="tab"
          >
            {compact && <span className="music-section-option-icon"><SectionIcon id={station.id} /></span>}
            {translateStationLabel(t, station.label)}
          </Link>
        );
      })}
    </div>
  );
  if (!compact) return strip;
  return (
    <div className="music-section-disclosure" data-open={open} data-context="music"
      onKeyDown={(event) => {
        if (!window.matchMedia('(max-width: 768px)').matches) return;
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          closeMusic();
          return;
        }
      }}
    >
      <button ref={disclosureRef} type="button" className="music-section-trigger" aria-label={`${label}: ${activeText}`} aria-expanded={open} aria-controls={stripId} onClick={() => setOpenPath(value => value === contextKey ? null : contextKey)}>
        {current && <SectionIcon id={current.id} />}
        <span>{activeText}</span>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      <div id={stripId} className="music-section-options">
        {strip}

      </div>
      {compactMusic && <MmmSearch compact onOpen={closeSectionsForSearch} autoFocus={params?.get('focus') === 'search'} initialQuery={params?.get('q') ?? ''} />}
    </div>
  );
}
