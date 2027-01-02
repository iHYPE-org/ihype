'use client';

import { meActivityFallbackTitle } from '@/lib/i18n-enum-labels';
import { formatNumber } from '@/lib/format-locale';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { MMM_ME_PANELS } from '@/lib/mmm-nav';
import { useRegisterStations } from './MmmStations';
import { ME_PANEL_ROWS, canonicalMePanelId, isMePanelId, type MePanelId } from '@/lib/mmm-me-panels';
import { copyHypeLink, shareHypeLink } from '@/lib/share-hype-link';
import type { MmmMeData, MmmMeRole } from '@/lib/mmm-me';
import { useI18n } from '@/components/I18nProvider';
import { translateMeRow, translateMeStatLabel, translateRoleLabel } from '@/lib/mmm-shell-labels';

type ListeningSummary = {
  tracksThisMonth: number | null;
  tracksTotal: number | null;
  topArtists: Array<{ name: string; slug: string | null; tracks: number }> | null;
  hypesThisMonth: number | null;
};

/**
 * The account's LISTENING, beside its admin (owner-approved batch, 2026-08-24:
 * "a listening identity, not just an account"). Every figure is one the schema
 * can honestly answer — `MediaListen` keeps one row per (user, track), so
 * these count distinct tracks finished, never "plays", and the labels say so.
 * A figure that could not be read renders an em dash, never 0 (the
 * analytics-engine rule). Renders nothing at all for an account that has
 * never finished a track: a scoreboard of dashes on day one is noise.
 */
function ListeningCard() {
  const { locale, t } = useI18n();
  const [summary, setSummary] = useState<ListeningSummary | null>(null);
  useEffect(() => {
    let stale = false;
    void fetch('/api/me/listening-summary', { cache: 'no-store' })
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => { if (!stale && data) setSummary(data as ListeningSummary); })
      .catch(() => { /* the card just does not render */ });
    return () => { stale = true; };
  }, []);

  if (!summary || !summary.tracksTotal) return null;
  const figure = (value: number | null) => (value === null ? '—' : formatNumber(locale, value));

  return (
    <>
      <div className="mmm-me-stats-head">
        <span className="mmm-section-label">{t('mmmMe.listening.eyebrow', 'Your listening')}</span>
        <span aria-hidden="true" className="mmm-me-stats-rule" />
      </div>
      <div className="mmm-stat-grid" style={{ marginBottom: 12 }}>
        <div className="mmm-card">
          <div className="mmm-stat-value">{figure(summary.tracksThisMonth)}</div>
          <div className="mmm-stat-label">{t('mmmMe.listening.tracksThisMonth', 'Tracks this month')}</div>
        </div>
        <div className="mmm-card">
          <div className="mmm-stat-value">{figure(summary.tracksTotal)}</div>
          <div className="mmm-stat-label">{t('mmmMe.listening.tracksAllTime', 'Tracks all time')}</div>
        </div>
        <div className="mmm-card">
          <div className="mmm-stat-value">{figure(summary.hypesThisMonth)}</div>
          <div className="mmm-stat-label">{t('mmmMe.listening.hypesThisMonth', 'HYPEs this month')}</div>
        </div>
      </div>
      {summary.topArtists && summary.topArtists.length > 0 && (
        <div className="mmm-card" style={{ padding: 15, marginBottom: 16 }}>
          <div className="mmm-section-label" style={{ marginBottom: 8 }}>{t('mmmMe.listening.mostPlayed', 'Most played artists')}</div>
          {summary.topArtists.map((artist, index) => (
            <div key={`${artist.name}-${index}`} style={{ display: 'flex', gap: 10, alignItems: 'baseline', padding: '4px 0' }}>
              <span style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1rem', color: 'var(--ink-3)', width: 22 }}>
                {String(index + 1).padStart(2, '0')}
              </span>
              {artist.slug ? (
                <Link href={`/app/artists/${artist.slug}`} style={{ flex: 1, fontWeight: 600, color: 'var(--ink)' }}>{artist.name}</Link>
              ) : (
                <span style={{ flex: 1, fontWeight: 600, color: 'var(--ink)' }}>{artist.name}</span>
              )}
              <span style={{ color: 'var(--ink-3)', fontSize: '0.9375rem' }}>{artist.tracks === 1 ? t('mmmMe.listening.oneTrack', '1 track') : t('mmmMe.listening.nTracks', '{n} tracks').replace('{n}', String(artist.tracks))}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/**
 * The drawers above the account panels. Order is the design system's —
 * Profiles · My Tickets · Info · Settings. All four start closed so ME opens
 * as a clean index rather than choosing a destination for the member.
 */
/* One section with a body of its own, since My Tickets was promoted to a
   top-level tab (MIDDLE ROAD, 2026-09-04). `?section=tickets` still exists in
   links people already have and is redirected to `/app/tickets` by the page
   above, not silently dropped here — a deep link that lands on a screen with
   nothing on it is the worse failure. */

/**
 * The ME surface — a role-aware dashboard.
 *
 * From the app-shell redesign: ME has no fan-out submenu; Settings and Info
 * are rows on this surface. Accessibility is grouped under Settings and Legal
 * under Info so neither the Charter nor preferences have duplicate homes. The role switcher shows only the
 * roles the account actually holds, and **Fan is always present and always
 * first** because it is implicit and permanent (`BACKEND_REWRITE.md` §1).
 *
 * Two product decisions are visible here and both are deliberate:
 *
 *   - **Fans have no page editor.** The fan page creator was removed; a fan's
 *     primary surface is the HYPE link card. Artist and Venue still get one —
 *     `FRONTEND_GOTCHAS.md` §7 is explicit that only the *fan* creator went.
 *   - **There is no Promoter role or role colour.** Promoting needs no account
 *     type at all; a HYPE link records referrals, and the copy says so.
 *
 * `advertiser` is not in the switcher: an Advertiser account has no `Profile`
 * row and no dashboard of this shape — it has `/advertise/dashboard`, which the
 * Settings row links to. Showing an empty Advertiser tab here would be worse
 * than not showing one.
 */
/**
 * ME's sections are accordions, per Design System 8's
 * `templates/simplified-app/`: a labelled button carrying `aria-expanded`, a
 * chevron, `--radius-card` corners, and the body underneath.
 *
 * Why accordions rather than stacked cards: ME is the only surface in this
 * shell with no search and no tabs, so everything an account has lives on one
 * scroll. Left open, three screens of stats sit between the member and the
 * Account rows, which are what most visits are actually for. Collapsed, the
 * whole surface is one screen.
 *
 * Every drawer starts closed. Profiles remains first because it changes what
 * the account IS, but entering ME should show the four choices without making
 * one choice on the member's behalf.
 *
 * **One drawer open at a time, page-wide** — the sections here and the account
 * panels below are ONE group, not two. Each section used to hold its own
 * `useState`, so all three could stand open at once alongside a settings panel;
 * six open drawers is the state the folding was introduced to prevent. The open
 * id therefore lives in the parent (`meGroup`), which makes "one at a time"
 * structural rather than a rule every toggle has to remember.
 */
/**
 * ME's subnav, rendered by `MmmSectionStrip` at the top of the pane.
 *
 * Owner, 2026-08-25: "Profiles My Tickets Info Settings for the four subnav
 * options in Me". **It is three now, and only because My Tickets was
 * PROMOTED** (MIDDLE ROAD, 2026-09-04) — the wallet is a top-level tab at
 * `/app/tickets` rather than a section here. Nothing was dropped: the same
 * `MmmTickets`, from the same loader, one level shallower. Do not re-add it as
 * a section; two homes for a door credential is worse than either one.
 *
 * The set has to be ALL of what remains, for the reason it had to be all four
 * before: ME shows one card at a time, so a section missing from the subnav is
 * reachable only by closing whatever is open.
 *
 * Deliberately NOT added to `MMM_ME_PANELS`: that list drives the panel loop and
 * indexes `ME_PANEL_ROWS`, and Profiles has no rows there — it is a section
 * with a body of its own. Two lists, because they answer two different
 * questions.
 *
 * Module-level so its identity is stable. `useRegisterStations` compares
 * `stations` by reference in its effect, so an array rebuilt each render would
 * register on every render, set provider state, and re-render — the render loop
 * `useRegisterQueue` exists to prevent one floor up.
 */
const ME_STATIONS: readonly { id: string; label: string }[] = [
  { id: 'profiles', label: 'Profiles' },
  { id: 'stats', label: 'Stats' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'info', label: 'Info' },
  { id: 'settings', label: 'Settings' },
];

function AboutMeActivity({ data }: { data: MmmMeData }) {
  const { locale, t } = useI18n();
  return (
    <div className="mmm-me-about-in-profiles">
      <div className="mmm-section-label" style={{ marginBottom: 9 }}>{t('mmmMe.activity.eyebrow', 'About me · visible activity')}</div>
      {data.activity === null ? (
        /* The read failed. An empty-state sentence here would be a claim about
           the member over a query that never answered (row 408's rule). */
        <p className="mmm-empty" role="alert">{t('mmmMe.activity.unavailable', 'Recent activity could not be loaded. Try again in a moment.')}</p>
      ) : data.activity.length === 0 && data.role === 'advertiser' ? (
        /* An advertiser's activity is their campaigns, not hypes and follows —
           the fan sentence below told a sponsor to go HYPE a track (row 513). */
        <div className="mmm-empty-state">
          <strong>{t('mmmMe.activity.advertiserEmptyTitle', 'No campaigns yet')}</strong>
          <p>{t('mmmMe.activity.advertiserEmptyBody', 'Your sponsorships appear here once you start one: what it costs, when it runs and how many listeners heard it.')}</p>
          <div className="mmm-empty-actions">
            <Link className="mmm-btn-primary" href="/app/me/advertising">{t('mmmMe.activity.advertiserStart', 'Open advertising')}</Link>
          </div>
        </div>
      ) : data.activity.length === 0 ? (
        <div className="mmm-empty-state">
          <strong>{t('mmmMe.activity.emptyTitle', 'Build your visible activity')}</strong>
          <p>{t('mmmMe.activity.emptyBody', 'HYPE a track, follow local artists or save a show. This is the activity artists and venues can see.')}</p>
          <div className="mmm-empty-actions">
            <Link className="mmm-btn-primary" href="/app/music/discover">{t('mmmMe.activity.discover', 'Discover music')}</Link>
            <Link className="mmm-btn-ghost" href="/app/map">{t('mmmMe.activity.exploreMap', 'Explore the map')}</Link>
          </div>
        </div>
      ) : (
        <div>
          {data.activity.map((row) => {
            const title = row.title ?? meActivityFallbackTitle(t, row.fallbackTitle);
            const countLabel = row.count
              ? (row.count.unit === 'tickets'
                ? t('mmmMe.activity.ticketsCount', '{n} tickets')
                : t('mmmMe.activity.soldCount', '{n} sold')).replace('{n}', formatNumber(locale, row.count.n))
              : null;
            const sub = [row.when, countLabel].filter(Boolean).join(' · ');
            return (
            <div
              key={`${title}-${row.when}-${row.amount}`}
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '11px 2px', borderBottom: '1px solid var(--hair-70)' }}
            >
              <div>
                <div style={{ fontSize: '0.9375rem', color: 'var(--ink)' }}>{title}</div>
                <div style={{ fontSize: '0.9375rem', color: 'var(--ink-3)', marginTop: 1 }}>{sub}</div>
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', color: row.tone === 'positive' ? 'var(--success)' : row.tone === 'hot' ? 'var(--accent-text)' : 'var(--ink-3)' }}>
                {row.amount}
              </div>
            </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function MmmMe({ data, accountId }: { data: MmmMeData; accountId?: string }) {
  const { t } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [copied, setCopied] = useState(false);
  const [hypeDetails, setHypeDetails] = useState(false);
  const [creatingProfile, setCreatingProfile] = useState(false);

  const pickRole = (role: MmmMeRole, profileId?: string) => {
    const params = new URLSearchParams(searchParams?.toString() ?? '');
    params.set('role', role);
    if (profileId) params.set('profile', profileId); else params.delete('profile');
    if (accountId) { try { localStorage.setItem(`ihype-me-selection:${accountId}`, JSON.stringify({ role, profileId })); } catch { /* storage is optional */ } }
    router.replace(`/app/me?${params.toString()}`);
  };

  useEffect(() => {
    if (!accountId || searchParams?.get('role')) return;
    try {
      const saved = JSON.parse(localStorage.getItem(`ihype-me-selection:${accountId}`) ?? 'null') as { role?: MmmMeRole; profileId?: string } | null;
      if (!saved?.role || !data.availableRoles.includes(saved.role)) return;
      if (saved.profileId && !(data.profiles ?? []).some(p => p.id === saved.profileId && p.role === saved.role)) return;
      const params = new URLSearchParams(searchParams?.toString() ?? '');
      params.set('role', saved.role);
      if (saved.profileId) params.set('profile', saved.profileId);
      router.replace(`/app/me?${params.toString()}`, { scroll: false });
    } catch { /* unavailable or malformed storage */ }
  }, [accountId, data.availableRoles, data.profiles, router, searchParams]);

  const openPanel = canonicalMePanelId(searchParams?.get('panel'));
  const view = searchParams?.get('view');
  const activeId: 'profiles' | 'stats' | 'notifications' | MePanelId = view === 'stats' || view === 'notifications' ? view : openPanel ?? 'profiles';

  // Use one canonical URL value for the rail, card and browser history.
  // Legacy ?section=profiles still resolves to the default Profiles card.
  const setPanel = (id: MePanelId | null) => {
    const params = new URLSearchParams(searchParams?.toString() ?? '');
    params.delete('section');
    params.delete('view');
    if (id) params.set('panel', id);
    else params.delete('panel');
    const query = params.toString();
    router.push(query ? `/app/me?${query}` : '/app/me', { scroll: false });
  };

  /* Hand the set to the pane's section strip. The callback goes through a ref
     so its identity is permanently stable, because `useRegisterStations`
     depends on `onChange` by reference and this one closes over `openPanel`,
     the router and the search params, all of which change. */
  const selectStation = useRef<(id: string) => void>(() => {});
  selectStation.current = (id: string) => {
    if (id === 'stats' || id === 'notifications') {
      const params = new URLSearchParams(searchParams?.toString() ?? '');
      params.delete('panel'); params.set('view', id);
      router.push(`/app/me?${params.toString()}`, { scroll: false }); return;
    }
    if (id === 'profiles') {
      if (activeId === 'stats' || activeId === 'notifications') { setPanel(null); return; }
      // Only touch the URL when there is actually a panel to close, or every
      // tap pushes a history entry identical to the current one and Back walks
      // through dead steps.
      if (openPanel) setPanel(null);
      return;
    }
    if (isMePanelId(id)) {
      setPanel(id);
    }
  };
  const onStationChange = useCallback((id: string) => selectStation.current(id), []);

  useRegisterStations({
    stations: ME_STATIONS,
    /* The card on screen, which is always exactly one. The strip lights nothing
       when handed an `active` naming no section, which on ME's own root would
       be a control that looks broken; `activeId` cannot be null, so it always
       names one. */
    active: activeId,
    onChange: onStationChange,
    label: t('mmmStrip.sectionsInMe', 'Sections in ME'),
    profilePath: '/app/me',
  });

  const markCopied = () => {
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  const copy = async () => {
    if (data.hypeLink && await copyHypeLink(`https://${data.hypeLink.url}`) === 'copied') markCopied();
  };
  const share = async () => {
    if (!data.hypeLink) return;
    const result = await shareHypeLink(
      `https://${data.hypeLink.url}`,
      t('settingsPage.shareTitle', 'Join me on iHYPE'),
      t('settingsPage.shareText', 'Join me on iHYPE — music discovery, tickets, and more.'),
    );
    if (result === 'copied') {
      markCopied();
    } else if (result === 'manual') {
      setHypeDetails(true);
    }
  };

  return (
    <>
      {/* THE ROLE SWITCHER BELONGS TO PROFILES AND NOTHING ELSE (2026-09-13,
          owner, with a screenshot of it sitting over Settings: "Remove
          Fan/Artist/Venue for all but Profiles").

          It used to render above every section, so SETTINGS and INFO opened
          under two rows of pills — the section strip, then Fan · Artist ·
          Venue — and the second row changed nothing a member could see on
          either screen. `data.role` has exactly two readers: the role stats
          and cards inside the Profiles section, and one sentence in the
          HYPE-link card above it. So on Settings the control was a live
          toggle for a value that surface does not use, sitting one row under
          a strip that looks identical to it.

          A control appears where it changes something. */}
      {activeId === 'profiles' && (
        <label className="mmm-me-role-picker">
          <span>{t('mmmMe.viewAs', 'View as')}</span>
          <select className="mmm-me-role-native" value={data.page && data.page.kind !== 'advertising' ? `profile:${data.page.profileId}` : data.role} onChange={event => {
            if (event.target.value.startsWith('profile:')) {
              const selected = (data.profiles ?? []).find(profile => `profile:${profile.id}` === event.target.value);
              if (selected) pickRole(selected.role, selected.id);
              return;
            }
            const role = event.target.value as MmmMeRole | 'new';
            if (role === 'new') { setCreatingProfile(true); return; }
            setCreatingProfile(false);
            if (data.availableRoles.includes(role)) { pickRole(role); return; }
            if (role === 'advertiser') router.push('/app/me/advertising/start');
            else if (role === 'artist' || role === 'venue') router.push(`/app/me/profiles?create=${role}`);
          }}>
            {(['fan', 'artist', 'venue', 'advertiser'] as MmmMeRole[]).map(role => {
              const profiles = (data.profiles ?? []).filter(profile => profile.role === role);
              return profiles.length ? profiles.map(profile => <option key={profile.id} value={`profile:${profile.id}`}>{translateRoleLabel(t, role)} · {profile.name}</option>) : <option key={role} value={role}>{translateRoleLabel(t, role)}{data.availableRoles.includes(role) ? '' : ' +'}</option>;
            })}
            <option value="new">{t('mmmMe.newProfile', '+ New profile')}</option>
          </select>
        </label>
      )}

      {activeId === 'profiles' && data.hypeLink && (
        <section className="mmm-card mmm-hype-link mmm-hype-floating" aria-labelledby="mmm-hype-link-heading">
          <div className="mmm-hype-link-row">
            <h2 id="mmm-hype-link-heading" className="mmm-hype-link-label">
              <button className="mmm-btn-primary mmm-hype-share" type="button" aria-label={`${t('settingsPage.share', 'Share')}: ${t('mmmMe.hypeLink.label', 'Your HYPE link')}`} aria-describedby="mmm-hype-share-purpose" onClick={() => void share()}>
                <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="24" height="24">
                  <path d="M12 16V3m-5 5 5-5 5 5M5 12v8h14v-8" />
                </svg>
                <span><span className="mmm-hype-share-title">{t('mmmMe.hypeLink.label', 'Your HYPE link')}</span><span className="mmm-hype-share-sub" id="mmm-hype-share-purpose">{t('settingsPage.yourHypeLink', 'Invite friends to iHYPE')}</span></span>
              </button>
            </h2>
            <button className="mmm-btn-ghost mmm-hype-info" type="button" aria-label={t('mmmMe.hypeLink.howThisWorks', 'How this works')} aria-expanded={hypeDetails} aria-controls="mmm-hype-link-details" onClick={() => setHypeDetails(value => !value)}>ⓘ</button>
          </div>
          <span className="sr-only" role="status">{copied ? t('mmmMe.hypeLink.copied', 'Copied') : ''}</span>
          {copied && <p aria-hidden="true" className="mmm-hype-link-meta">{t('mmmMe.hypeLink.copied', 'Copied')}</p>}
          <div id="mmm-hype-link-details" hidden={!hypeDetails} className="mmm-hype-link-body">
            <p>{t('mmmMe.hypeLink.fanBody', 'Invite friends to iHYPE. Eligible signups can earn you HYPE and eligible ticket referrals are credited to you, with no cash payout.')}</p>
            <p>{t('mmmMe.hypeLink.bodyTracks', 'New visitors go to sign-up; members go to the map. Referral attribution can last up to 30 days in the same browser and may be replaced by another referral. HYPE awards have daily limits. This is not a playlist or a show-specific link.')}</p>
            <p dir="ltr" className="mmm-link-value">{`https://${data.hypeLink.url}`}</p>
            <button className="mmm-btn-ghost mmm-hype-copy" type="button" onClick={() => void copy()}>{t('mmmMe.hypeLink.copy', 'Copy')}</button>
            {(Boolean(data.hypeLink.tickets) || Boolean(data.hypeLink.earnedCents)) && (
              <p className="mmm-hype-link-meta">
                {data.hypeLink.tickets ? (data.hypeLink.tickets === 1 ? t('mmmMe.hypeLink.oneTicket', '1 ticket') : t('mmmMe.hypeLink.nTickets', '{n} tickets').replace('{n}', String(data.hypeLink.tickets))) : null}
                {data.hypeLink.tickets && data.hypeLink.earnedCents ? ' · ' : null}
                {data.hypeLink.earnedCents ? t('mmmMe.hypeLink.pastEarned', '${amount} earned under the old split').replace('{amount}', (data.hypeLink.earnedCents / 100).toFixed(0)) : null}
              </p>
            )}
          </div>
        </section>
      )}

      {activeId === 'notifications' && (
        <section aria-label={t('notificationsList.title', 'Notifications')} className="mmm-me-section">
          <Link className="mmm-card mmm-btn-ghost" href="/app/me/notifications" prefetch={false}
            style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', minHeight: 48, marginBottom: 16, gap: 8 }}>
            <span>{t('notificationsList.title', 'Notifications')}</span>
            <span aria-hidden="true">›</span>
          </Link>
        </section>
      )}

      {activeId === 'stats' && <section aria-label={t('mmmMe.stats', 'Stats')} className="mmm-me-section">
      {/* The stats that used to sit in a separate "Your year" section. The
          2026-08-10 template folds them under Profiles and labels them by role,
          because a figure like "Shows attended" belongs to the profile it was
          earned by — and a standing section of numbers above the thing you came
          to do was the top third of a phone screen. */}
      <ListeningCard />
      {data.stats.length > 0 && (
        <>
          <div className="mmm-me-stats-head">
            <span className="mmm-section-label">{t('mmmMe.roleStats', '{role} stats').replace('{role}', translateRoleLabel(t, data.role))}</span>
            <span aria-hidden="true" className="mmm-me-stats-rule" />
          </div>
          <div className="mmm-stat-grid" style={{ marginBottom: 16 }}>
            {data.stats.map((stat) => (
              <div className="mmm-card" key={stat.label}>
                <div className="mmm-stat-value">{stat.value}</div>
                <div className="mmm-stat-label">{translateMeStatLabel(t, stat.label)}</div>
              </div>
            ))}
          </div>
        </>
      )}


      </section>}

      {activeId === 'profiles' && (
      <section aria-label={t('mmmStrip.profiles', 'Profiles')} className="mmm-me-section">
      {data.page && (
        <div className="mmm-card mmm-card-accent" style={{ padding: 15, marginBottom: 16 }}>
          <div className="mmm-eyebrow mmm-eyebrow-accent" style={{ marginBottom: 6, fontSize: '0.9375rem' }}>{t('mmmMe.page.eyebrow', 'Your page')}</div>
          <div style={{ fontWeight: 600, fontSize: '0.95rem', color: 'var(--ink)', marginBottom: 3 }}>{data.page.name || t('mmmMe.page.advertiserName', 'Advertiser')}</div>
          <div style={{ fontSize: '0.9375rem', color: 'var(--ink-3)', lineHeight: 1.5, marginBottom: 12 }}>{data.page.status.split(' · ').map((part) => translateMeStatLabel(t, part)).join(' · ')}</div>
          <div style={{ display: 'flex', gap: 8 }}>
            {data.page.kind === 'advertising' ? (
              /* The advertiser has no public page to preview and no profile
                 editor: its one surface is the campaign dashboard (row 510). */
              <Link className="mmm-btn-primary" href="/app/me/advertising" style={{ flex: 1, display: 'block', textDecoration: 'none' }}>{t('mmmMe.page.openDashboard', 'Open dashboard')}</Link>
            ) : (
              <>
                <Link className="mmm-btn-primary" href={`/app/me/profiles?profile=${encodeURIComponent(data.page.profileId)}&workspace=dashboard`} style={{ flex: 1, display: 'block', textDecoration: 'none' }}>{t('mmmMe.page.edit', 'Edit page')}</Link>
                {/* `kind` is 'artists' | 'venues', and both now have a pane inside the
                    shell — so previewing your own page no longer means leaving the
                    design to look at it. */}
                <Link className="mmm-btn-ghost" href={`/app/${data.page.kind}/${data.page.slug}`}>{t('mmmMe.page.preview', 'Preview')}</Link>
              </>
            )}
          </div>
        </div>
      )}

      {creatingProfile && <div aria-label={t('mmmMe.newProfile', 'New profile')}>
      {/* Artist, venue, advertiser. Those are the things an account can ADD,
          and they are the whole list.

          Creating an artist or venue profile is a real POST /api/profiles and
          the full form already exists on /pages, so these link there instead of
          growing a second creator. The chip is not decoration: both types go
          through the verification queue all three onboarding wizards promise a
          48-hour turnaround on. Fan is absent because every account already is
          one — it is implicit and permanent. */}
      <div className="mmm-me-add-row">
        <Link className="mmm-me-add" data-kind="artist" href="/app/me/profiles?create=artist">
          <span aria-hidden="true">＋</span>
          {t('mmmMe.add.artist', 'Add artist profile')}
          <span className="mmm-me-add-chip">{t('mmmMe.add.verificationRequired', 'Verification required')}</span>
        </Link>
        <Link className="mmm-me-add" data-kind="venue" href="/app/me/profiles?create=venue">
          <span aria-hidden="true">＋</span>
          {t('mmmMe.add.venue', 'Add venue profile')}
          <span className="mmm-me-add-chip">{t('mmmMe.add.verificationRequired', 'Verification required')}</span>
        </Link>
        {!data.hasAdvertiser && (
          /* Advertiser is a real fifth account type with no Profile row, so it
             is a card here and never a role in the switcher — it has
             /advertise/dashboard, not a dashboard of this shape. Hidden once
             the account has one: this is an ADD button and there is nothing to
             add twice.

             Points at /start, the form that CREATES the AdvertiserAccount. It
             used to point at /new, the campaign builder — so the one button
             offering the role could not confer it, and the only route that
             could (`/api/advertise/register`) refuses an email that already has
             an account, i.e. every member who could see this button. */
          <Link className="mmm-me-add" data-kind="advertiser" href="/app/me/advertising/start">
            <span aria-hidden="true">＋</span>
            {t('mmmMe.add.advertiser', 'Add advertiser profile')}
            <span className="mmm-me-add-chip">{t('mmmMe.add.verificationRequired', 'Verification required')}</span>
          </Link>
        )}
        {data.hasAdvertiser && (
          /* The other half, and it was missing (2026-09-11, owner: "Make sure
             advertiser role add is included on Me page
             (artist/venue/advertiser)").

             `hasAdvertiser` had exactly ONE reader — the `!` above — so the
             moment an account HAD an advertiser account the type vanished
             from ME entirely: an artist or venue profile keeps a card in the
             switcher, an advertiser account got no card, no row and no link,
             because it has no `Profile` row for the switcher to hold. So the
             one surface that answers "what is this account" stopped listing a
             type the account actually has.

             An ADD button that hides on success is right; hiding the thing it
             created is not. This is the same row and the same shape, saying
             `Open` rather than `＋` — and no verification chip, because an
             advertiser account is not in the verification queue that chip
             promises a 48-hour turnaround on. */
          <Link className="mmm-me-add" data-kind="advertiser" href="/app/me/advertising">
            <span aria-hidden="true">›</span>
            {t('mmmMe.open.advertiser', 'Advertiser account')}
          </Link>
        )}
      </div>

      </div>}

      <p className="mmm-me-note">
        {t('mmmMe.promotingNoteTracks', 'Sharing is part of membership. Eligible ticket referrals are credited, not paid.')}
      </p>
      <AboutMeActivity data={data} />
      </section>
      )}


      {/* Account panels open IN PLACE, one at a time. They used to be separate
          routes under /app/me/[panel]; the 2026-08-10 template makes ME one
          column of drawers, and each panel is only a menu of bridge links —
          no form state — so nothing is lost by not navigating.

          Open state lives in the URL rather than component state, which buys
          three things a useState could not: /app/me?panel=settings is still
          deep-linkable (the old routes redirect onto it, so existing links
          keep working), Back closes the drawer instead of leaving ME, and
          "one at a time" is structural — a single value cannot hold two. */}
      <div>
        {MMM_ME_PANELS.map((panel) => {
          // The nav list types `id` as a plain string, so this is the narrowing
          // that lets the row look up its own contents. It is also the check
          // that keeps the two lists honest: a panel added to the nav without
          // rows here renders nothing rather than crashing on an undefined
          // index — and `mmm-me-panels.test.ts` fails the build for it.
          // Captured as a const rather than narrowed in place: the narrowing
          // does not survive into the onClick closure, where it is needed.
          const panelId: MePanelId | null = isMePanelId(panel.id) ? panel.id : null;
          if (!panelId) return null;
          // One card on screen, and the dial says which. A panel that is not it
          // renders nothing at all — not a collapsed header.
          if (activeId !== panelId) return null;
          return (
            <section aria-label={translateMeRow(t, { href: '', label: panel.label, detail: '' }).label} className="mmm-me-section" key={panel.id}>
              <div className="mmm-me-accordion-body">
                {ME_PANEL_ROWS[panelId].map((row) => {
                  const text = translateMeRow(t, row);
                  return (
                  <Link className="mmm-row" href={row.href} key={row.href + row.label} style={{ display: 'flex' }}>
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <span className="mmm-row-title" style={{ display: 'block' }}>{text.label}</span>
                      <span className="mmm-row-sub" style={{ display: 'block' }}>{text.detail}</span>
                    </span>
                    <span aria-hidden="true" style={{ color: 'var(--ink-3)' }}>›</span>
                  </Link>
                  );
                })}
              </div>
            </section>
          );
        })}

      </div>
    </>
  );
}
