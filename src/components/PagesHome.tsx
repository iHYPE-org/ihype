'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FollowButton } from '@/components/FollowButton';
import './profile-editor-canvas.css';
import { CompactProfilePicker } from '@/components/profile/CompactProfilePicker';
import { PageEditor } from '@/components/PageEditor';
import { PageRoleModules } from '@/components/PageRoleModules';
import { PullToRefresh } from '@/components/PullToRefresh';
import { MoneyTermsDisclosure } from '@/components/MoneyTermsDisclosure';
import { useI18n } from '@/components/I18nProvider';
import { useRegisterStations } from '@/components/mmm/MmmStations';
import { createCardDesc, createCardName, netFilterLabel, pagesTabLabel, profileTypeLabel } from '@/lib/i18n-enum-labels';
import { getAppProfilePathForType } from '@/lib/profile-paths';

const TYPE_COLOR: Record<string, string> = {
  ARTIST: 'var(--role-artist)',
  VENUE: 'var(--role-venue)',
  LISTENER: 'var(--role-fan)',
};

const TYPE_LABEL: Record<string, string> = {
  ARTIST: 'Artist',
  VENUE: 'Venue',
  LISTENER: 'Fan',
};

// The shell pane for each type — a fan profile used to get `/artists/<slug>`,
// which the artist pane answers "No such artist" (row 513).
const profileRoute = (type: string, slug: string) => getAppProfilePathForType(type, slug);

/**
 * Tab ids the app shell's context strip already carries for PAGES ('mypage' via
 * Tour Creator, 'creator' via Page Creator). Inside the shell they come off this
 * strip; 'search' and 'network' stay, because the strip does not carry them.
 */

const TABS = [
  { id: 'search', label: 'Search' },
  { id: 'mypage', label: 'My Page' },
  { id: 'network', label: 'Network' },
  { id: 'creator', label: 'Creator' },
] as const;

type TabId = (typeof TABS)[number]['id'];

type SearchResult = {
  type: 'artist' | 'venue' | 'song' | 'show' | 'genre';
  id: string;
  name: string;
  subtitle: string;
  slug?: string;
};

const NET_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'ARTIST', label: 'Artists' },
  { id: 'VENUE', label: 'Venues' },
  { id: 'LISTENER', label: 'Fans' },
] as const;

const CREATE_CARDS: { type: string; color: string; bg: string; name: string; desc: string; icon: React.ReactNode }[] = [
  {
    type: 'ARTIST', color: 'var(--accent-text)', bg: 'rgba(var(--accent-rgb),.12)', name: 'Artist Page',
    desc: 'Upload tracks, list shows, and get paid directly by each venue under a signed split.',
    icon: (
      <svg fill="none" height="20" stroke="var(--accent)" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24" width="20">
        <path d="M9 18V5l12-2v13" />
        <circle cx="6" cy="18" r="3" />
        <circle cx="18" cy="16" r="3" />
      </svg>
    ),
  },
  {
    type: 'VENUE', color: 'var(--role-venue)', bg: 'rgba(var(--role-venue-rgb),.1)', name: 'Venue Page',
    desc: 'Book from the demand radar. Sell the tickets and pay each act under a signed split.',
    icon: (
      <svg fill="none" height="20" stroke="var(--role-venue)" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24" width="20">
        <path d="M3 21h18" />
        <path d="M5 21V7l8-4v18" />
        <path d="M19 21V11l-6-4" />
      </svg>
    ),
  },
  // No DJ card. The role is being removed (docs/dj-role-removal-scope.md) and
  // POST /api/profiles rejects it — radio is computed per listener now, and
  // "earn promoter cuts" is something every fan account already does through
  // HYPE links, with no page required.
];

const b: React.CSSProperties = {
  fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '0.9375rem', padding: '10px 18px',
  borderRadius: 9, cursor: 'pointer', border: 'none', textDecoration: 'none',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, whiteSpace: 'nowrap', minHeight: 44 };
const bSolid: React.CSSProperties = { ...b, background: 'var(--accent)', color: 'var(--ink-on-accent)' };
const bGhost: React.CSSProperties = { ...b, background: 'transparent', color: 'var(--ink-a70)', boxShadow: 'inset 0 0 0 1px var(--line-2)' };

function hexA(hex: string, a: number) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

type Profile = { id: string; slug: string; name: string; type: string; hexId: string; onboardedAt?: string | null; verificationStatus?: 'UNVERIFIED' | 'PENDING' | 'VERIFIED' | 'REJECTED'; owner?: { username: string | null } };
type NetProfile = { id: string; slug: string; name: string; type: string; city: string | null; genres: string[] };

type PagesData = {
  myProfiles: Profile[];
  following: NetProfile[];
  followersCount: number;
  suggested: NetProfile[];
  mutualCount: number;
};

export function PagesHome({
  accountId,
  initialTab,
  initialProfileId,
  initialEditorSection,
  initialWorkspace,
  initialTool,
  initialCreate,
}: {
  accountId?: string;
  initialTab?: string;
  initialProfileId?: string;
  initialEditorSection?: string;
  initialWorkspace?: string;
  initialTool?: string;
  /** `?create=artist` / `?create=venue` — the deep link ME's two add rows
   *  have always written and nothing has ever read. See the effect below. */
  initialCreate?: string;
} = {}) {
  const { t } = useI18n();
  const router = useRouter();
  const searchParams = useSearchParams();
  const requestedWorkspace = initialWorkspace ?? (initialTool === 'tour' || initialEditorSection === 'eventinfo' ? 'tour'
    : initialEditorSection === 'appearance' || initialEditorSection === 'media' ? 'media'
    : initialEditorSection === 'stats' ? 'stats'
    : initialEditorSection === 'presskit' ? 'presskit'
    : initialEditorSection ? 'about' : 'dashboard');
  const resumeKey = accountId ? `ihype-creator-workspace:${accountId}` : null;
  const [workspace, setWorkspace] = useState(requestedWorkspace);
  useEffect(() => setWorkspace(requestedWorkspace), [requestedWorkspace]);
  const validInitialTab = TABS.some((t) => t.id === initialTab) ? (initialTab as TabId) : null;
  /* ME's "Add artist page" / "Add venue page" rows link here with `?create=`,
     and until 2026-09-15 this component had no prop for it, the page did not
     forward it, and the member landed on My Page — which for anyone who
     already has a page is their existing page's editor, i.e. the link looked
     like it did nothing at all. Advertiser worked only because
     /app/me/advertising/start IS the form, so it had no handshake to drop.
     Matched case-insensitively against the real cards, so an unknown value
     falls through to the ordinary My Page landing rather than opening a form
     for a type POST /api/profiles would refuse. */
  const requestedCreateType =
    CREATE_CARDS.find((card) => card.type.toLowerCase() === initialCreate?.trim().toLowerCase())?.type ?? null;
  const [tab, setTab] = useState<TabId>(validInitialTab ?? 'mypage');
  // The app shell's context strip navigates between these tabs with real
  // links (/pages?tab=creator). Same route, different query = a soft nav, so
  // the useState initialiser above never re-runs and the tab would otherwise
  // stay put while its pill lit up.
  useEffect(() => {
    setTab(requestedCreateType ? 'creator' : validInitialTab ?? 'mypage');
  }, [validInitialTab, requestedCreateType]);
  const visibleTabs = TABS;

  /* ── The dock's dial owns this set; this page draws no selector ───────────
     This used to render its own <TunerDial> directly above the dock's, which
     put two identical-looking dials on screen ten pixels apart meaning
     different things — the exact failure MmmStations.tsx exists to prevent and
     that ProfileTabs was already converted away from. Reported 2026-09-01 as
     "duplicated nav": the in-page dial read "Creator" while the dock's read
     "Info", so the two controls did not even agree on where you were.

     The STATE stays here. The dock is a remote control for `tab`, not a second
     copy of it, and every existing setTab call site is untouched.

     Both values handed over must be reference-stable or the registration
     re-fires on every render, sets provider state, and re-renders — the loop
     MmmMe.tsx documents. `t` is redeclared on every I18nProvider render, so
     memoising on it would be no memo at all; the labels are digested into a
     string instead, the same technique useRegisterQueue uses for its rows. */
  const stationDigest = visibleTabs.map((item) => `${item.id}\u0001${pagesTabLabel(t, item.label)}`).join('\u0002');
  const stations = useMemo(
    // Built from visibleTabs, not parsed back out of the digest: a label like
    // "My Page" contains a space, so any separator-and-split scheme is one
    // translation away from breaking. The digest is only the cache key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    () => visibleTabs.map((item) => ({ id: item.id, label: pagesTabLabel(t, item.label) })),
    [stationDigest],
  );
  const selectStation = useRef<(id: string) => void>(() => {});
  selectStation.current = (id: string) => {
    if (tab === 'mypage' && id !== 'mypage' && editorDirty && !window.confirm(t('pagesHome.discardEdits', 'You have unsaved changes. Switch pages and discard them?'))) return;
    if (id !== 'mypage') setEditorDirty(false);
    if (!TABS.some(item => item.id === id) || id === tab) return;
    clearProfileSwitch(); // an explicit non-rail action supersedes a pending switch
    const params = new URLSearchParams(searchParams?.toString() ?? '');
    params.set('tab', id);
    params.delete('create');
    params.delete('editor');
    params.delete('tool');
    router.push(`/app/me/profiles?${params.toString()}`, { scroll: false });
  };
  const onStationChange = useCallback((id: string) => { if (!pendingProfileSwitch.current) selectStation.current(id); }, []);

  const [netFilter, setNetFilter] = useState<(typeof NET_FILTERS)[number]['id']>('all');
  const [selectedPageId, setSelectedPageId] = useState<string | null>(initialProfileId ?? null);
  const [editorDirty, setEditorDirty] = useState(false);
  // The looping rail paints its new center before scroll settlement commits
  // a URL. An explicit picker selection is newer than that unfinished gesture.
  const pendingProfileSwitch = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  const clearProfileSwitch = useCallback(() => {
    if (pendingProfileSwitch.current) clearTimeout(pendingProfileSwitch.current.timer);
    pendingProfileSwitch.current = null;
  }, []);
  useEffect(() => {
    window.addEventListener('popstate', clearProfileSwitch);
    return () => { window.removeEventListener('popstate', clearProfileSwitch); clearProfileSwitch(); };
  }, [clearProfileSwitch]);
  useEffect(() => {
    const target = pendingProfileSwitch.current?.id;
    // The requested URL *and* its actual editor context must both arrive.
    if (target && initialProfileId === target && selectedPageId === target && requestedWorkspace === 'dashboard' && workspace === 'dashboard') {
      clearProfileSwitch();
      setEditorDirty(false);
    }
  }, [initialProfileId, selectedPageId, requestedWorkspace, workspace, clearProfileSwitch]);

  const editorRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!editorDirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [editorDirty]);
  function openCreator() {
    selectStation.current('creator');
  }

  function selectPage(id: string) {
    if (!data?.myProfiles.some(profile => profile.id === id) || pendingProfileSwitch.current?.id === id || (!pendingProfileSwitch.current && id === (selectedPageId ?? data?.myProfiles[0]?.id))) return;
    if (editorDirty && !window.confirm(t('pagesHome.discardEdits', 'You have unsaved changes. Switch pages and discard them?'))) return;
    clearProfileSwitch();
    // Bounded release on failed navigation; old callbacks cannot clear a new
    // target. History/unmount and successful route commit clear immediately.
    pendingProfileSwitch.current = { id, timer: setTimeout(() => { if (pendingProfileSwitch.current?.id === id) clearProfileSwitch(); }, 4000) };
    router.push(`/app/me/profiles?profile=${encodeURIComponent(id)}&workspace=dashboard`, { scroll: false });
  }
  const [data, setData] = useState<PagesData | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  /* The pages read FAILED. It used to be caught by manufacturing an empty
     dataset, so an artist whose `/api/pages/home` did not land read "No pages
     yet — create an artist or venue page to get started" about profiles they
     already have. A failed read is a sentence about the read, never about
     the member (DESIGN_SYNC row 450). */
  const [loadFailed, setLoadFailed] = useState(false);
  const [q, setQ] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[] | null>(null);
  /* The search FAILED — distinct from "No results for X", which is a claim
     about the catalogue (DESIGN_SYNC row 450). */
  const [searchFailed, setSearchFailed] = useState(false);
  const [creatingType, setCreatingType] = useState<string | null>(null);
  // The artist upload-policy attestation, collected here because this is where
  // upload rights are granted. It must be a real tick: sending `true` because
  // the role happens to be ARTIST would be a rubber stamp, not consent.
  const [acceptedUploadPolicy, setAcceptedUploadPolicy] = useState(false);
  const [creatingName, setCreatingName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [justCreatedName, setJustCreatedName] = useState<string | null>(null);
  const contentTopRef = useRef<HTMLDivElement>(null);
  const createGridRef = useRef<HTMLDivElement>(null);
  /* One-shot, set by the deep-link effect below and consumed by the scroll
     reset. Without it the two fight and the reset wins: `setTab('creator')`
     and `setCreatingType(...)` land in the same batch, so the `[tab]` effect
     re-fires on that commit and scrolls the pane back to the top — where the
     member is looking at the EDITOR for the page they already have, because
     the creator tab renders `selectedProfile`'s PageEditor (over a thousand
     lines of it) above the create grid. Opening the right form and then
     scrolling away from it is not a fix. */
  const deepLinkScroll = useRef(false);

  // These are local tabs, not route navigation, so the shell's route scroll
  // manager never runs. `scrollIntoView()` was also the wrong primitive here:
  // it aligned the zero-height marker inside this component's 32px padding and
  // left `.mmm-pane` visibly scrolled down. Reset the actual scroll owner in
  // MMM, and fall back to the document when PagesHome is rendered elsewhere.
  useEffect(() => {
    if (deepLinkScroll.current) {
      deepLinkScroll.current = false;
      createGridRef.current?.scrollIntoView({ block: 'start', behavior: 'auto' });
      return;
    }
    const marker = contentTopRef.current;
    const pane = marker?.closest<HTMLElement>('.mmm-pane');
    if (pane) pane.scrollTo({ top: 0, behavior: 'auto' });
    else window.scrollTo({ top: 0, behavior: 'auto' });
  }, [tab]);

  /* THE DEEP LINK ME HAS ALWAYS WRITTEN. Same soft-navigation reason as the
     `initialTab` effect above — arriving from another `/app` surface is a soft
     nav, so the useState initialiser never re-runs. `requestedCreateType` is
     stable for the life of the mount, so this fires once and pressing Cancel
     does not re-open the card. */
  useEffect(() => {
    if (!requestedCreateType) return;
    deepLinkScroll.current = true;
    setTab('creator');
    setCreatingType(requestedCreateType);
  }, [requestedCreateType]);

  useEffect(() => {
    setSelectedPageId(initialProfileId ?? null);
  }, [initialProfileId]);

  const refreshAll = useCallback(() => {
    return fetch('/api/pages/home')
      .then((r) => {
        if (r.status === 401) { setSignedOut(true); return null; }
        if (!r.ok) throw new Error(`pages/home ${r.status}`);
        return r.json();
      })
      .then((d) => { if (d) { setData(d); setLoadFailed(false); } })
      .catch(() => setLoadFailed(true));
  }, []);

  useEffect(() => {
    refreshAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function addProfile(type: string) {
    const name = creatingName.trim();
    if (!name) return;
    setCreating(true);
    setCreateError(null);
    try {
      const res = await fetch('/api/profiles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // The artist upload-policy attestation moved here from signup, where
        // it was asked of every fan whether or not they would ever upload.
        // The confirm dialog below is what collects it.
        body: JSON.stringify({ role: type, name, acceptedArtistUploadPolicy: acceptedUploadPolicy }),
      });
      const created = await res.json();
      if (!res.ok) {
        setCreateError(created.error ?? t('pagesHome.createPageFailed', 'Could not create page.'));
        return;
      }
      setData((prev) =>
        prev && !prev.myProfiles.some((p) => p.id === created.id)
          ? { ...prev, myProfiles: [...prev.myProfiles, created] }
          : prev
      );
      setSelectedPageId(created.id);
      void refreshAll();
      setCreatingType(null);
      setCreatingName('');
      setAcceptedUploadPolicy(false);
      setJustCreatedName(created.name ?? name);
      contentTopRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      setTimeout(() => setJustCreatedName(null), 6000);
    } catch {
      setCreateError(t('pagesHome.networkError', 'Network error — try again.'));
    } finally {
      setCreating(false);
    }
  }

  useEffect(() => {
    const ql = q.trim();
    if (!ql) { setSearchResults(null); setSearchFailed(false); return; }
    const handle = setTimeout(() => {
      setSearchFailed(false);
      fetch(`/api/search?q=${encodeURIComponent(ql)}&type=artist`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`search ${r.status}`))))
        .then((d) => setSearchResults(d.results ?? []))
        .catch(() => { setSearchResults(null); setSearchFailed(true); });
    }, 250);
    return () => clearTimeout(handle);
  }, [q]);

  const myProfiles = data?.myProfiles ?? [];
  const following = data?.following ?? [];
  const followersCount = data?.followersCount ?? 0;
  const suggested = data?.suggested ?? [];
  const mutualCount = data?.mutualCount ?? 0;

  const netMatch = (type: string) => netFilter === 'all' || netFilter === type;
  const netListShown = following.filter((p) => netMatch(p.type));
  const netSuggestShown = suggested.filter((p) => netMatch(p.type));

  const selectedProfile = myProfiles.find((p) => p.id === selectedPageId) ?? myProfiles[0] ?? null;

  const typeLabel = (type: string) => profileTypeLabel(t, TYPE_LABEL[type] ?? type);
  const creatorWorkspace = selectedProfile?.type === 'ARTIST' || selectedProfile?.type === 'VENUE';
  const workspaceItems = [
    { href: 'dashboard', text: t('pageRoleModules.dashboardTitle', 'Dashboard') },
    { href: 'about', text: t('creatorWorkspace.about', 'About') },
    { href: 'stats', text: t('creatorWorkspace.stats', 'Stats & analytics') },
    { href: 'media', text: t('creatorWorkspace.media', 'Media') },
    { href: 'tour', text: t('creatorWorkspace.tour', 'Tour / events') },
    { href: 'page', text: t('creatorWorkspace.page', 'Page creator') },
    ...(selectedProfile?.type === 'ARTIST' ? [{ href: 'presskit', text: t('creatorWorkspace.presskit', 'Press kit') }] : []),
  ];
  const activeWorkspace = workspaceItems.some(item => item.href === workspace) ? workspace : 'dashboard';
  const explicitEntry = Boolean(initialProfileId || initialWorkspace || initialEditorSection || initialTool || initialCreate || initialTab);
  useEffect(() => {
    if (pendingProfileSwitch.current || !resumeKey || !data || explicitEntry || tab !== 'mypage') return;
    try {
      const saved = JSON.parse(window.localStorage.getItem(resumeKey) ?? 'null');
      const owned = data.myProfiles.find(profile => profile.id === saved?.profileId && ['ARTIST', 'VENUE'].includes(profile.type));
      const safe = ['dashboard', 'about', 'stats', 'media', 'tour', 'page', ...(owned?.type === 'ARTIST' ? ['presskit'] : [])];
      if (owned && safe.includes(saved.workspace)) router.replace(`/app/me/profiles?profile=${encodeURIComponent(owned.id)}&workspace=${saved.workspace}`, { scroll: false });
    } catch { /* browser storage unavailable */ }
  }, [data, explicitEntry, resumeKey, router, tab]);
  useEffect(() => {
    if (!resumeKey || tab !== 'mypage' || !creatorWorkspace || !selectedProfile || initialProfileId !== selectedProfile.id) return;
    try { window.localStorage.setItem(resumeKey, JSON.stringify({ profileId: selectedProfile.id, workspace: activeWorkspace })); } catch { /* optional resume */ }
  }, [activeWorkspace, creatorWorkspace, initialProfileId, resumeKey, selectedProfile, tab]);
  function chooseWorkspace(value: string) {
    if (pendingProfileSwitch.current || !selectedProfile || !workspaceItems.some(item => item.href === value)) return;
    router.push(`/app/me/profiles?profile=${encodeURIComponent(selectedProfile.id)}&workspace=${value}`, { scroll: false });
  }
  const workspaceDigest = workspaceItems.map(item => `${item.href}${item.text}`).join('');
  const workspaceStations = useMemo(() => workspaceItems.map(item => ({ id: item.href, label: item.text })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [workspaceDigest]);
  const workspaceChoice = useRef(chooseWorkspace);
  workspaceChoice.current = chooseWorkspace;
  const profileContext = selectedProfile?.id ?? '';
  const liveProfileContext = useRef(profileContext);
  liveProfileContext.current = profileContext;
  const onWorkspaceChoice = useCallback((id: string) => {
    if (profileContext !== liveProfileContext.current || pendingProfileSwitch.current) return;
    workspaceChoice.current(id);
  }, [profileContext]);
  useRegisterStations(tab === 'mypage' && creatorWorkspace ? {
    stations: workspaceStations, active: activeWorkspace, label: t('creatorWorkspace.sections', 'Profile options'),
    onChange: onWorkspaceChoice, profilePath: '/app/me/profiles', profileContextKey: profileContext,
  } : { stations, active: tab, onChange: onStationChange, label: t('pagesHome.tabstripAriaLabel', 'Pages sections'), profilePath: '/app/me/profiles' });



  if (signedOut) {
    return (
      <div className="mmm-profiles-page mmm-profiles-centre">
        <h1 style={{ fontFamily: 'var(--font-display)', fontSize: '1.375rem', fontWeight: 800, marginBottom: 10 }}>{t('pagesHome.signedOutHeading', 'Sign in to see your pages')}</h1>
        <Link href="/login?callbackUrl=/app/me/profiles" style={bSolid}>{t('pagesHome.logIn', 'Log in')}</Link>
      </div>
    );
  }

  return (
    <div className="mmm-profiles-page">
      <PullToRefresh onRefresh={refreshAll}>
      {/* The `section-content` hook this carried was answered by nothing —
          the page's own max-width and padding are on the div above. */}
      <div>
      <div ref={contentTopRef} />
      <h1 className="sr-only">{t('pagesHome.pagesHeading', 'Dashboard')}</h1>

      {tab === 'search' && (
        <div className="sub-panel">
          <div className="mmm-profiles-searchwrap">
            <svg fill="none" height="16" stroke="var(--ink-a50)" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" className="mmm-profiles-searchicon" viewBox="0 0 24 24" width="16">
              <circle cx="11" cy="11" r="8" /><line x1="21" x2="16.65" y1="21" y2="16.65" />
            </svg>
            <input
              autoFocus
              onChange={(e) => setQ(e.target.value)}
              placeholder={t('pagesHome.searchPlaceholder', 'Search artists, venues, shows…')}
              className="mmm-profiles-search"
              type="text"
              value={q}
            />
          </div>
          {!q.trim() ? (
            <div className="mmm-profiles-empty">
              <p>{t('pagesHome.searchEmptyState', 'Find an artist or venue page.')}</p>
            </div>
          ) : searchFailed ? (
            <div className="mmm-profiles-empty"><p role="status">{t('pagesHome.searchUnavailable', 'Search could not run just now. Try again in a moment.')}</p></div>
          ) : searchResults === null ? (
            <div className="mmm-profiles-empty"><p>{t('pagesHome.loading', 'Loading…')}</p></div>
          ) : searchResults.length === 0 ? (
            <div className="mmm-profiles-empty"><p>{t('pagesHome.noResultsFor', 'No results for')} &ldquo;{q}&rdquo;.</p></div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {searchResults.map((r) => {
                const color = r.type === 'venue' ? 'var(--role-venue)' : 'var(--accent)';
                const label = r.type === 'venue' ? t('pagesHome.resultTypeVenue', 'Venue') : t('pagesHome.resultTypeArtist', 'Artist');
                const route = r.type === 'venue' ? `/venues/${r.slug}` : `/artists/${r.slug}`;
                const initials = r.name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
                return (
                  <Link key={r.id} href={route} style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '14px 16px', border: '1px solid var(--line)', borderRadius: 14, background: 'var(--hair-30)', textDecoration: 'none', color: 'inherit' }}>
                    <div style={{
                      width: 46, height: 46, borderRadius: 9999, flexShrink: 0,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1rem', color: 'var(--ink-on-accent)',
                      background: color,
                    }}>
                      {initials}
                    </div>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="mmm-profiles-name">
                        <span className="mmm-profiles-nametext">{r.name}</span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', letterSpacing: '.1em', textTransform: 'uppercase', padding: '2px 6px', borderRadius: 4, color, background: hexA(color, 0.14), flexShrink: 0 }}>
                          {label}
                        </span>
                      </div>
                      <div className="mmm-profiles-sub">
                        {r.subtitle}
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'mypage' && (
        <div className="sub-panel">
          {!creatorWorkspace && <div className="mmm-profiles-eyebrow">
            {t('pagesHome.yourPagesTitle', 'Your pages')}
          </div>}

          {loadFailed && data === null ? (
            <div className="mmm-profiles-empty"><p role="status">{t('pagesHome.unavailable', 'Your pages could not be loaded just now. Refresh to try again.')}</p></div>
          ) : data === null ? (
            <div className="mmm-profiles-empty"><p>{t('pagesHome.loadingPages', 'Loading your pages…')}</p></div>
          ) : myProfiles.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '80px 0' }}>
              <p style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1.25rem', marginBottom: 8, color: 'var(--ink)' }}>
                {t('pagesHome.noPagesYet', 'No pages yet')}
              </p>
              <p style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)', marginBottom: 24 }}>
                {t('pagesHome.noPagesYetHint', 'Create an artist or venue page to get started.')}
              </p>
              <button onClick={openCreator} style={{ display: 'inline-block', padding: '12px 24px', background: 'var(--accent)', color: 'var(--ink-on-accent)', borderRadius: 8, fontWeight: 700, fontSize: '0.9375rem', border: 'none', cursor: 'pointer' }} type="button">
                {t('pagesHome.createFirstPage', 'Create your first page →')}
              </button>
            </div>
          ) : (
            <>
              {creatorWorkspace && selectedProfile ? (
                <div className="creator-workspace">
                  <div className="creator-workspace-identity" data-long-name={selectedProfile.name.length > 24}>
                    <CompactProfilePicker label={t('siteBuilder.chooseProfile', 'Choose profile')} value={selectedProfile.id} selectedLabel={selectedProfile.name}
                      options={myProfiles.map(p => ({ value: p.id, label: `${p.name} · ${typeLabel(p.type)}` }))} onChange={selectPage} />
                    <button type="button" title={t('pagesHome.newPage', '+ New page')} aria-label={t('pagesHome.newPage', '+ New page')} onClick={openCreator}>+</button>
                    <Link href={profileRoute(selectedProfile.type, selectedProfile.slug)} title={t('pagesHome.viewAsVisitor', 'View as visitor')} aria-label={t('pagesHome.viewAsVisitor', 'View as visitor')} onClick={event => { if (editorDirty && !window.confirm(t('pagesHome.discardEdits', 'You have unsaved changes. Switch pages and discard them?'))) event.preventDefault(); }}><span aria-hidden="true">↗</span></Link>
                    <p className="creator-workspace-verification">{typeLabel(selectedProfile.type)} · {selectedProfile.verificationStatus === 'VERIFIED' ? t('payoutSettingsPanel.verified', 'Verified') : t('pagesHome.notVerified', 'Not verified')}</p>
                  </div>
                  <div className="creator-workspace-panel" role="region" data-profile-id={selectedProfile.id} data-workspace={activeWorkspace} aria-label={workspaceItems.find(item => item.href === activeWorkspace)?.text}>
                    {activeWorkspace === 'dashboard' && <div className="creator-quick-actions">
                      <Link href={`/app/me/events/new?${selectedProfile.type === 'VENUE' ? 'venue' : 'artist'}=${encodeURIComponent(selectedProfile.id)}`} prefetch={false}>{t('pageRoleModules.eventCreatorTitle', 'Event creator')}</Link>
                      <Link href={`/app/me/sites/${encodeURIComponent(selectedProfile.id)}`} prefetch={false}>{t('pagesHome.editPage', 'Edit page')}</Link>
                    </div>}
                    <PageEditor initialSection={initialEditorSection} key={`editor:${selectedProfile.id}`} profileId={selectedProfile.id} workspace={activeWorkspace} onWorkspaceChange={chooseWorkspace} onDirtyChange={setEditorDirty} />
                    {['dashboard', 'stats', 'tour'].includes(activeWorkspace) && <PageRoleModules key={`toolkit:${selectedProfile.id}`} color={TYPE_COLOR[selectedProfile.type] ?? 'var(--accent)'} initialTool={initialTool} profile={selectedProfile} workspace={activeWorkspace} />}
                    {activeWorkspace === 'page' && <Link href={`/app/me/sites/${encodeURIComponent(selectedProfile.id)}`} className="creator-workspace-page-link" onClick={event => { if (editorDirty && !window.confirm(t('pagesHome.discardEdits', 'You have unsaved changes. Switch pages and discard them?'))) event.preventDefault(); }}>{t('siteDraw.builder', 'Page builder')} <span aria-hidden="true">↗</span></Link>}
                    {activeWorkspace === 'dashboard' && <details className="profile-editor-panel"><summary>{t('pagesHome.tabstripAriaLabel', 'Pages sections')}</summary>
                      <div className="creator-workspace-links"><button type="button" onClick={() => selectStation.current('search')}>{pagesTabLabel(t, 'Search')}</button><button type="button" onClick={() => selectStation.current('network')}>{pagesTabLabel(t, 'Network')}</button></div>
                    </details>}
                  </div>
                </div>
              ) : <>
              <div className="profile-editor-switcher">
                {myProfiles.map((p) => {
                  const color = TYPE_COLOR[p.type] ?? 'var(--accent)';
                  const selected = selectedProfile?.id === p.id;
                  return (
                    <div
                      key={p.id}
                      aria-current={selected ? 'true' : undefined}
                      onClick={() => selectPage(p.id)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectPage(p.id); } }}
                      role="button"
                      tabIndex={0}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10, padding: '11px 15px 11px 12px',
                        borderRadius: 12, cursor: 'pointer',
                        background: selected ? hexA(color, 0.1) : 'var(--hair-30)',
                        border: `1px solid ${selected ? color : 'var(--hair-100)'}`,
                        boxShadow: selected ? `0 0 0 1px ${color} inset` : 'none',
                      }}
                    >
                      <div style={{
                        width: 30, height: 30, borderRadius: 9999, flexShrink: 0,
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '0.9375rem', color: 'var(--ink-on-accent)',
                        background: color,
                      }}>
                        {p.name.charAt(0).toUpperCase()}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.15 }}>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', letterSpacing: '.14em', textTransform: 'uppercase', color }}>
                          {typeLabel(p.type)}
                        </span>
                        <span style={{ fontSize: '0.9375rem', fontWeight: 600, color: 'var(--ink)' }}>{p.name}</span>
                      </div>
                    </div>
                  );
                })}
                <button
                  onClick={openCreator}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 7, padding: '11px 16px', borderRadius: 12,
                    background: 'transparent', border: '1px dashed var(--hair-180)', cursor: 'pointer',
                    color: 'var(--ink-a65)', fontSize: '0.9375rem', fontWeight: 600,
                  }}
                  type="button"
                >
                  {t('pagesHome.newPage', '+ New page')}
                </button>
              </div>

              {selectedProfile && (
                <div className="profile-editor-profilebar">
                  <div className="mmm-profiles-card-body">
                    <div className="mmm-profiles-card-name">{selectedProfile.name}</div>
                    <div className="mmm-profiles-card-handle">
                      {typeLabel(selectedProfile.type).toUpperCase()} {t('pagesHome.pageSuffix', 'PAGE')} · {selectedProfile.verificationStatus === 'VERIFIED'
                        ? t('payoutSettingsPanel.verified', 'Verified')
                        : t('pagesHome.notVerified', 'Not verified')}
                    </div>
                  </div>
                  <div style={{
                    display: 'flex', gap: 8, flexWrap: 'wrap',
                    flexShrink: 1, minWidth: 0, maxWidth: '100%',
                  }}>
                    <Link href={profileRoute(selectedProfile.type, selectedProfile.slug)} title={t('pagesHome.view', 'View')} style={bGhost} onClick={event => { if (editorDirty && !window.confirm(t('pagesHome.discardEdits', 'You have unsaved changes. Switch pages and discard them?'))) event.preventDefault(); }}>
                      {t('pagesHome.viewAsVisitor', 'View as visitor')}
                    </Link>
                    {(selectedProfile.type === 'ARTIST' || selectedProfile.type === 'VENUE') && (
                      <Link href={`/app/me/sites/${selectedProfile.id}`} style={bGhost} onClick={event => { if (editorDirty && !window.confirm(t('pagesHome.discardEdits', 'You have unsaved changes. Switch pages and discard them?'))) event.preventDefault(); }}>
                        {t('siteDraw.builder', 'Page builder')}
                      </Link>
                    )}
                    <button onClick={() => editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })} style={bSolid} type="button">
                      {t('pagesHome.editPage', 'Edit page')}
                    </button>
                  </div>
                </div>
              )}

              {selectedProfile && <div ref={editorRef}>
                <div className="mmm-profiles-eyebrow">{t('pagesHome.editingLabel', 'EDITING')} · {selectedProfile.name}</div>
                <PageEditor initialSection={initialEditorSection} key={`editor:${selectedProfile.id}`} profileId={selectedProfile.id} onDirtyChange={setEditorDirty} />
              </div>}
              {selectedProfile && (
                <PageRoleModules
                  key={`toolkit:${selectedProfile.id}`}
                  color={TYPE_COLOR[selectedProfile.type] ?? 'var(--accent)'}
                  initialTool={initialTool}
                  profile={selectedProfile}
                />
              )}
              </>}
            </>
          )}

        </div>
      )}

      {tab === 'network' && (
        <div className="sub-panel">
          <div className="mmm-profiles-eyebrow">
            {t('pagesHome.yourNetworkLabel', 'YOUR NETWORK')}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10, marginBottom: 18 }}>
            <div className="mmm-profiles-tile">
              <div className="mmm-profiles-h2">
                {String(following.length).padStart(2, '0')}
              </div>
              <div className="mmm-profiles-meta">{t('pagesHome.followingStat', 'Following')}</div>
            </div>
            <div className="mmm-profiles-tile">
              <div className="mmm-profiles-h2">
                {String(followersCount).padStart(2, '0')}
              </div>
              <div className="mmm-profiles-meta">{t('pagesHome.followersStat', 'Followers')}</div>
            </div>
            <div className="mmm-profiles-tile">
              <div className="mmm-profiles-h2">
                {String(mutualCount).padStart(2, '0')}
              </div>
              <div className="mmm-profiles-meta">{t('pagesHome.mutualsStat', 'Mutuals')}</div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
            {NET_FILTERS.map((f) => (
              <div
                key={f.id}
                aria-pressed={netFilter === f.id}
                onClick={() => setNetFilter(f.id)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setNetFilter(f.id); } }}
                role="button"
                tabIndex={0}
                style={{
                  fontSize: '0.9375rem', padding: '7px 14px', borderRadius: 9999, cursor: 'pointer',
                  background: netFilter === f.id ? 'rgba(var(--accent-rgb),.12)' : 'var(--hair-30)',
                  border: `1px solid ${netFilter === f.id ? 'rgba(var(--accent-rgb),.4)' : 'var(--hair-100)'}`,
                  color: netFilter === f.id ? 'var(--ink)' : 'var(--ink-a65)',
                }}
              >
                {netFilterLabel(t, f.label)}
              </div>
            ))}
          </div>

          <div className="mmm-profiles-list">
            {loadFailed && data === null ? (
              <div className="mmm-profiles-rowhint" role="status">{t('pagesHome.unavailable', 'Your pages could not be loaded just now. Refresh to try again.')}</div>
            ) : netListShown.length === 0 ? (
              <div className="mmm-profiles-rowhint">{t('pagesHome.noConnectionsMatch', 'No connections match.')}</div>
            ) : (
              netListShown.map((p) => {
                const color = TYPE_COLOR[p.type] ?? 'var(--accent)';
                const initials = p.name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
                return (
                  <div key={p.id} className="mmm-profiles-row">
                    <Link href={profileRoute(p.type, p.slug)} style={{
                      width: 46, height: 46, borderRadius: 9999, flexShrink: 0,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1rem', color: 'var(--ink-on-accent)',
                      background: color, textDecoration: 'none',
                    }}>
                      {initials}
                    </Link>
                    <Link href={profileRoute(p.type, p.slug)} className="mmm-profiles-grow">
                      <div className="mmm-profiles-name">
                        <span className="mmm-profiles-nametext">{p.name}</span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', letterSpacing: '.1em', textTransform: 'uppercase', padding: '2px 6px', borderRadius: 4, color, background: hexA(color, 0.14), flexShrink: 0 }}>
                          {typeLabel(p.type)}
                        </span>
                      </div>
                      <div className="mmm-profiles-sub">
                        {p.genres[0] ? `${p.genres[0]} · ` : ''}{p.city ?? ''}
                      </div>
                    </Link>
                    <div className="mmm-profiles-fixed100">
                      <FollowButton profileId={p.id} />
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '8px 0 12px' }}>
            <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', letterSpacing: '.18em', textTransform: 'uppercase', color: 'var(--ink-a65)' }}>
              {t('pagesHome.suggestedForYou', 'SUGGESTED FOR YOU')}
            </div>
          </div>
          <div className="mmm-profiles-list">
            {loadFailed && data === null ? (
              <div className="mmm-profiles-rowhint" role="status">{t('pagesHome.unavailable', 'Your pages could not be loaded just now. Refresh to try again.')}</div>
            ) : netSuggestShown.length === 0 ? (
              <div className="mmm-profiles-rowhint">{t('pagesHome.noSuggestionsMatch', 'No suggestions match.')}</div>
            ) : (
              netSuggestShown.map((p) => {
                const color = TYPE_COLOR[p.type] ?? 'var(--accent)';
                const initials = p.name.split(' ').map((w) => w[0]).slice(0, 2).join('').toUpperCase();
                return (
                  <div key={p.id} className="mmm-profiles-row">
                    <Link href={profileRoute(p.type, p.slug)} style={{
                      width: 46, height: 46, borderRadius: 9999, flexShrink: 0,
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1rem', color: 'var(--ink-on-accent)',
                      background: color, textDecoration: 'none',
                    }}>
                      {initials}
                    </Link>
                    <Link href={profileRoute(p.type, p.slug)} className="mmm-profiles-grow">
                      <div className="mmm-profiles-name">
                        <span className="mmm-profiles-nametext">{p.name}</span>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', letterSpacing: '.1em', textTransform: 'uppercase', padding: '2px 6px', borderRadius: 4, color, background: hexA(color, 0.14), flexShrink: 0 }}>
                          {typeLabel(p.type)}
                        </span>
                      </div>
                      <div className="mmm-profiles-sub">
                        {p.genres[0] ? `${p.genres[0]} · ` : ''}{p.city ?? ''}
                      </div>
                    </Link>
                    <div className="mmm-profiles-fixed100">
                      <FollowButton profileId={p.id} />
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {tab === 'creator' && (
        <div className="sub-panel">
          {justCreatedName && (
            <div style={{
              display: 'flex', alignItems: 'center', gap: 10, padding: '12px 16px', marginBottom: 18,
              borderRadius: 12, border: '1px solid rgba(var(--role-venue-rgb),.3)', background: 'rgba(var(--role-venue-rgb),.08)',
              color: 'var(--role-venue)', fontSize: '0.9375rem', fontWeight: 600,
            }}>
              ✓ &ldquo;{justCreatedName}&rdquo; {t('pagesHome.pageCreatedSuffix', 'page created — saved to your account.')}
            </div>
          )}
          {selectedProfile && justCreatedName && <Link className="creator-workspace-page-link" href={`/app/me/profiles?profile=${encodeURIComponent(selectedProfile.id)}&workspace=about`} onClick={() => setTab('mypage')}>{t('pagesHome.editPage', 'Edit page')}</Link>}

          <div className="mmm-profiles-eyebrow" ref={createGridRef}>
            {selectedProfile ? t('pagesHome.addAnotherPageLabel', 'ADD ANOTHER PAGE') : t('pagesHome.pageCreatorLabel', 'PAGE CREATOR')}
          </div>
          <div className="pages-create-grid">
            {CREATE_CARDS.map((card) => {
              const isCreating = creatingType === card.type;
              const cardName = createCardName(t, card.name);
              const cardDesc = createCardDesc(t, card.desc);
              if (isCreating) {
                return (
                  <div key={card.type} style={{
                    border: `1px solid ${hexA(card.color, 0.35)}`, borderRadius: 14, padding: 20,
                    background: hexA(card.color, 0.06), display: 'flex', flexDirection: 'column', gap: 12,
                    /* An artist or venue page reads the money terms before it
                       exists, so the card takes the whole row to hold them. */
                    ...(card.type === 'ARTIST' || card.type === 'VENUE' ? { gridColumn: '1 / -1' } : {}),
                  }}>
                    <div style={{ width: 40, height: 40, borderRadius: 11, display: 'flex', alignItems: 'center', justifyContent: 'center', background: card.bg }}>
                      {card.icon}
                    </div>
                    <div style={{ fontFamily: 'var(--font-display)', fontSize: '1rem', fontWeight: 800, letterSpacing: '-.01em', color: card.color }}>
                      {cardName}
                    </div>
                    <input
                      autoFocus
                      disabled={creating}
                      onChange={(e) => setCreatingName(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') addProfile(card.type); }}
                      placeholder={`${cardName} ${t('pagesHome.createCardNameFieldSuffix', 'name')}`}
                      style={{ boxSizing: 'border-box', width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid var(--hair-100)', background: 'var(--hair-40)', color: 'var(--ink)', fontFamily: 'var(--font-body)', fontSize: '0.9375rem' }}
                      type="text"
                      value={creatingName}
                    />
                    {card.type === 'ARTIST' && (
                      <label style={{ display: 'flex', gap: 9, alignItems: 'flex-start', fontSize: '0.9375rem', lineHeight: 1.5, color: 'var(--ink-a70)' }}>
                        <input
                          checked={acceptedUploadPolicy}
                          disabled={creating}
                          onChange={(e) => setAcceptedUploadPolicy(e.target.checked)}
                          style={{ marginTop: 2 }}
                          type="checkbox"
                        />
                        <span>{t('pagesHome.uploadPolicyAttestation', 'I confirm I am authorized to upload or use the music/media I add to iHYPE.')}</span>
                      </label>
                    )}
                    {(card.type === 'ARTIST' || card.type === 'VENUE') && <MoneyTermsDisclosure role={card.type} />}
                    {createError && <div style={{ fontSize: '0.9375rem', color: 'var(--accent-text)' }}>{createError}</div>}
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        disabled={creating || !creatingName.trim() || (card.type === 'ARTIST' && !acceptedUploadPolicy)}
                        onClick={() => addProfile(card.type)}
                        style={{ flex: 1, padding: '10px 0', borderRadius: 8, border: 'none', background: card.color, color: 'var(--ink-on-accent)', fontWeight: 700, fontSize: '0.9375rem', cursor: creating ? 'default' : 'pointer', opacity: creating || !creatingName.trim() ? 0.6 : 1 }}
                        type="button"
                      >
                        {creating ? t('pagesHome.creating', 'Creating…') : t('pagesHome.create', 'Create')}
                      </button>
                      <button
                        disabled={creating}
                        onClick={() => { setCreatingType(null); setCreatingName(''); setCreateError(null); setAcceptedUploadPolicy(false); }}
                        className="mmm-profiles-ghost"
                        type="button"
                      >
                        {t('pagesHome.cancel', 'Cancel')}
                      </button>
                    </div>
                  </div>
                );
              }
              return (
                <button
                  key={card.type}
                  onClick={() => { setCreatingType(card.type); setCreatingName(''); setCreateError(null); }}
                  style={{
                    border: '1px solid var(--hair-70)', borderRadius: 14, padding: 20,
                    background: 'var(--hair-30)', textAlign: 'left', color: 'inherit', cursor: 'pointer',
                    display: 'flex', flexDirection: 'column', gap: 12, font: 'inherit',
                  }}
                  type="button"
                >
                  <div style={{ width: 40, height: 40, borderRadius: 11, display: 'flex', alignItems: 'center', justifyContent: 'center', background: card.bg }}>
                    {card.icon}
                  </div>
                  <div>
                    <div style={{ fontFamily: 'var(--font-display)', fontSize: '1rem', fontWeight: 800, letterSpacing: '-.01em', marginBottom: 3, color: card.color }}>
                      {cardName}
                    </div>
                    <div style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)', lineHeight: 1.5 }}>{cardDesc}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
      </div>
      </PullToRefresh>
      <style>{`
        .pages-create-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
        @media (max-width: 640px) {
          .pages-create-grid { grid-template-columns: 1fr; }
        }
      `}</style>
    </div>
  );
}
