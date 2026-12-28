'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useMediaPlayer } from '@/components/GlobalMediaPlayer';
import './unified-search.css';

import { useI18n } from '@/components/I18nProvider';
import type { Translate } from '@/lib/mmm-shell-labels';

/** One compact search surface, shared by the member Listen strip and the
 * signed-out catalog. Public browsing never requests the private playlist
 * scope. An explicit Play action is the only entry to the member transport. */
type SearchResult = {
  type: 'artist' | 'venue' | 'promoter' | 'song' | 'show' | 'genre' | 'city' | 'playlist';
  id: string;
  name: string;
  subtitle: string;
  slug?: string;
  publicPath?: string;
  artistName?: string;
  loudnessLufs?: number | null;
  truePeakDbtp?: number | null;
};

const SCOPES: ReadonlyArray<{ id: string; label: string; type: string }> = [
  { id: 'all', label: 'Everything', type: 'all' },
  { id: 'artists', label: 'Artists', type: 'artist' },
  { id: 'tracks', label: 'Tracks', type: 'song' },
  { id: 'venues', label: 'Venues', type: 'venue' },
  { id: 'shows', label: 'Events', type: 'show' },
  { id: 'genres', label: 'Genres', type: 'genre' },
  { id: 'cities', label: 'Cities', type: 'city' },
  { id: 'playlists', label: 'Playlists', type: 'playlist' },
];

/**
 * Where a result of each kind actually lives.
 *
 * **Every destination that has an in-shell equivalent resolves inside `/app`.**
 * This function used to return legacy routes for all eight kinds, which made
 * the most central control in MUSIC the widest door out of the shell: every
 * search result swapped the header and the player. It was also invisible to the
 * escape audit, which reads `href=` literals and cannot see a switch.
 *
 * Every kind now resolves inside `/app`. The last to move was CITY, which
 * needed `/api/discover/seeds` to grow a `city` parameter first — pointing it
 * at a tab that ignored the value would have reproduced the very bug this was
 * fixing rather than fixing it.
 */
function hrefFor(result: SearchResult): string {
  switch (result.type) {
    case 'song':
      return `/app/tracks/${result.id}`;
    case 'show':
      return `/app/shows/${result.slug ?? ''}`;
    case 'playlist':
      return `/app/playlists/${result.id}`;
    case 'venue':
      return `/app/venues/${result.slug ?? ''}`;
    // `/api/discover/seeds` grew a `city` parameter, so MUSIC's own Discover
    // tab now really filters by city and this no longer has to leave.
    case 'city':
      return `/app/music/discover?city=${encodeURIComponent(result.name)}`;
    // MUSIC's Discover tab takes `?genre=` and passes it to the seeds
    // endpoint, so this filter actually applies. Legacy sends genre results to
    // `/listen?genre=`, where the redirect drops the term.
    case 'genre':
      return `/app/music/discover?genre=${encodeURIComponent(result.name)}`;
    default:
      return `/app/artists/${result.slug ?? ''}`;
  }
}

/* Translated at the DRAW, keyed on the English the constant declares — the
   same rule as `mmm-shell-labels.ts`, and for the same reason: the extractor
   reads the source for a literal `t('key', 'English')`, so a `t(entry.key)`
   would be invisible to it and could never be given a translation. */
function translateScope(t: Translate, label: string): string {
  switch (label) {
    case 'Everything': return t('mmmSearch.scopeEverything', 'Everything');
    case 'Artists': return t('mmmSearch.scopeArtists', 'Artists');
    case 'Tracks': return t('mmmSearch.scopeTracks', 'Tracks');
    case 'Venues': return t('mmmSearch.scopeVenues', 'Venues');
    case 'Events': return t('unifiedSearch.events', 'Events');
    case 'Genres': return t('unifiedSearch.genres', 'Genres');
    case 'Cities': return t('mmmSearch.scopeCities', 'Cities');
    case 'Playlists': return t('mmmSearch.scopePlaylists', 'Playlists');
    default: return label;
  }
}

function translateKind(t: Translate, kind: string): string {
  switch (kind) {
    case 'Artist': return t('mmmSearch.kindArtist', 'Artist');
    case 'Venue': return t('mmmSearch.kindVenue', 'Venue');
    case 'Promoter': return t('mmmSearch.kindPromoter', 'Promoter');
    case 'Track': return t('mmmSearch.kindTrack', 'Track');
    case 'Show': return t('mmmSearch.kindShow', 'Show');
    case 'Genre': return t('mmmSearch.kindGenre', 'Genre');
    case 'City': return t('mmmSearch.kindCity', 'City');
    case 'Playlist': return t('mmmSearch.kindPlaylist', 'Playlist');
    default: return kind;
  }
}

const KIND_LABEL: Record<SearchResult['type'], string> = {
  artist: 'Artist',
  venue: 'Venue',
  promoter: 'Promoter',
  song: 'Track',
  show: 'Show',
  genre: 'Genre',
  city: 'City',
  playlist: 'Playlist',
};

/**
 * `initialQuery` prefills the field, so a search started somewhere else can be
 * continued here rather than restarted.
 *
 * MAP has its own venue/artist search bound to the map layers; its "Search all
 * of iHYPE" fallback is a handoff to THIS field, and the handoff is worthless
 * if it drops the words the member already typed.
 */
export function MmmSearch({
  autoFocus = false,
  initialQuery = '',
  compact = false,
  onOpen,
  publicMode = false,
}: { autoFocus?: boolean; initialQuery?: string; compact?: boolean; onOpen?: () => void; publicMode?: boolean } = {}) {
  const [query, setQuery] = useState(initialQuery);
  const [scope, setScope] = useState('all');
  const [focused, setFocused] = useState(false);
  const [expanded, setExpanded] = useState(autoFocus || Boolean(initialQuery));
  const [retry, setRetry] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const focusPending = useRef(autoFocus);
  const [state, setState] = useState<{ key: string; status: 'idle' | 'loading' | 'ready' | 'error'; results: SearchResult[] }>({ key: '', status: 'idle', results: [] });
  const listId = useId(), searchId = useId();
  const { t, locale } = useI18n();
  const { currentTrack, isPlaying, playTrack, togglePlayback } = useMediaPlayer();
  const scopes = SCOPES.filter(item => !publicMode || ['all', 'artist', 'venue', 'song', 'show'].includes(item.type));

  const openSearch = useCallback(() => {
    if (compact && window.matchMedia('(max-width: 768px)').matches) {
      onOpen?.(); focusPending.current = true; setExpanded(true);
      requestAnimationFrame(() => { if (focusPending.current) { focusPending.current = false; inputRef.current?.focus(); } });
    } else inputRef.current?.focus();
  }, [compact, onOpen]);
  const closeSearch = () => {
    focusPending.current = false; setFocused(false);
    if (compact && window.matchMedia('(max-width: 768px)').matches) {
      triggerRef.current?.focus({ preventScroll: true }); setExpanded(false);
    } else inputRef.current?.blur();
  };
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !document.querySelector('.mmm-immersive[role="dialog"]')) {
        event.preventDefault(); openSearch();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [openSearch]);
  useEffect(() => { if (autoFocus) openSearch(); }, [autoFocus, openSearch]);
  useEffect(() => { setQuery(initialQuery.slice(0,100)); if (initialQuery) setExpanded(true); }, [initialQuery]);

  const trimmed = query.trim();
  const activeType = scopes.find(item => item.id === scope)?.type ?? 'all';
  const searchKey = `${activeType}:${locale}:${trimmed}`;
  const enabled = publicMode || focused;
  useEffect(() => {
    if (!enabled || trimmed.length < 2) { setState({ key: searchKey, status: 'idle', results: [] }); return; }
    setState({ key: searchKey, status: 'loading', results: [] });
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ q: trimmed, type: activeType, locale, limit: '8', ...(publicMode ? { audience: 'public-catalog' } : {}) });
      void fetch(`/api/search?${params}`, { signal: controller.signal, cache: 'no-store' })
        .then(async response => { if (!response.ok) throw new Error('search'); return response.json() as Promise<{ results?: SearchResult[] }>; })
        .then(payload => {
          if (!controller.signal.aborted) {
            if (!Array.isArray(payload.results)) throw new Error('search');
            setState({ key: searchKey, status: 'ready', results: payload.results });
          }
        })
        .catch(() => { if (!controller.signal.aborted) setState({ key: searchKey, status: 'error', results: [] }); });
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [enabled, trimmed, activeType, locale, searchKey, retry, publicMode]);

  function memberPlay(result: SearchResult) {
    if (publicMode || result.type !== 'song' || !result.artistName || !/^0x[0-9a-f]{1,64}$/i.test(result.id)) return;
    if (currentTrack?.mediaId === result.id || currentTrack?.id === result.id) togglePlayback();
    else {
      const track = { id: result.id, mediaId: result.id, title: result.name, artistName: result.artistName, artistProfileSlug: result.slug, url: `/api/media/${encodeURIComponent(result.id)}`, loudnessLufs: result.loudnessLufs, truePeakDbtp: result.truePeakDbtp };
      playTrack(track, [track]);
    }
    closeSearch();
  }
  const onBlur = (event: React.FocusEvent<HTMLDivElement>) => {
    if (publicMode || event.currentTarget.contains(event.relatedTarget)) return;
    setTimeout(() => {
      if (wrapRef.current?.contains(document.activeElement)) return;
      setFocused(false);
      if (compact && window.matchMedia('(max-width: 768px)').matches) setExpanded(false);
    }, 140);
  };
  const resultHref = (result: SearchResult) => {
    const member = hrefFor(result);
    if (!publicMode) return member;
    if (result.publicPath && (/^\/(site|shows)\/[A-Za-z0-9%_-]+$/.test(result.publicPath) || /^\/listen-first\?track=0x[0-9a-f]{1,64}$/i.test(result.publicPath))) return result.publicPath;
    return `/login?callbackUrl=${encodeURIComponent(member)}`;
  };
  const results = state.key === searchKey && state.status === 'ready' ? state.results : [];
  const groups = [
    { type: 'song', label: 'Tracks' }, { type: 'artist', label: 'Artists' }, { type: 'venue', label: 'Venues' },
    { type: 'show', label: 'Events' }, { type: 'genre', label: 'Genres' }, { type: 'city', label: 'Cities' },
    { type: 'playlist', label: 'Playlists' },
  ];
  const label = t('mmmSearch.inputLabel', 'Search artists, tracks, venues, events, cities and playlists');
  const publicLabel = t('unifiedSearch.publicLabel', 'Search tracks, artists, venues and events');
  const active = enabled && trimmed.length >= 2;
  return (
    <div ref={wrapRef} className="mmm-search-wrap" data-compact={compact} data-search-open={expanded} data-public-search={publicMode || undefined} onBlur={onBlur} onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); closeSearch(); }
    }}>
      {compact && <button ref={triggerRef} className="music-search-trigger" type="button" aria-label={label} aria-expanded={expanded} aria-controls={searchId} onClick={() => expanded ? closeSearch() : openSearch()}>
        <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="10.5" cy="10.5" r="6.5" /><path d="M16 16l5 5" /></svg>
      </button>}
      <div className="music-search-body" id={searchId}>
        <div className="mmm-search-field">
          <svg className="mmm-search-glyph" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="10.5" cy="10.5" r="6.5" /><path d="M16 16l5 5" /></svg>
          <input aria-label={publicMode ? publicLabel : label} className="mmm-search-input" onChange={event => setQuery(event.target.value)}
            onFocus={() => setFocused(true)} placeholder={t('mmmSearch.placeholder', 'Search artists, tracks, venues, events')} ref={inputRef}
            type="search" maxLength={100} autoComplete="off" value={query} />
          {query && <button className="unified-search-clear" type="button" aria-label={t('unifiedSearch.clear', 'Clear search')} onClick={() => { setQuery(''); inputRef.current?.focus(); }}>×</button>}
        </div>
        {enabled && <div className="mmm-search-scopes">
          <label className="unified-search-filter">
            <span>{t('unifiedSearch.filter', 'Filter results')}</span>
            <select value={scope} onChange={event => setScope(event.target.value)}>
              {scopes.map(item => <option key={item.id} value={item.id}>{translateScope(t, item.label)}</option>)}
            </select>
          </label>
        </div>}
        {enabled && <div aria-label={t('mmmSearch.resultsLabel', 'Search results')} aria-live="polite" className="mmm-search-results" id={listId} role="region">
          {!active ? <p className="mmm-search-note">{t('unifiedSearch.prompt', 'Type at least two characters to search.')}</p> :
            state.key !== searchKey || state.status === 'loading' || state.status === 'idle'
              ? <p className="mmm-search-note" role="status">{t('mmmSearch.searching', 'Searching…')}</p>
              : state.status === 'error' ? <div className="mmm-search-note"><p>{t('mmmSearch.unavailable', 'Search is unavailable right now.')}</p><button type="button" className="unified-search-retry" onClick={() => setRetry(v => v + 1)}>{t('unifiedSearch.retry', 'Try again')}</button></div>
              : results.length === 0 ? <p className="mmm-search-note">{scope === 'all'
                ? t('mmmSearch.noMatch', 'Nothing matched “{query}”.').replace('{query}', trimmed)
                : t('mmmSearch.noMatchInScope', 'Nothing matched “{query}” in {scope}.').replace('{query}', trimmed).replace('{scope}', translateScope(t, scopes.find(item => item.id === scope)?.label ?? '').toLowerCase())}</p>
              : groups.map(group => {
                const rows = results.filter(result => result.type === group.type);
                if (!rows.length) return null;
                const heading = translateScope(t, group.label);
                return <section key={group.type} className="unified-search-group" aria-label={heading}>
                  <h3>{heading}</h3>
                  {rows.map(result => <div className="unified-search-row" key={result.id}>
                    <Link className="mmm-search-result" href={resultHref(result)} prefetch={false}
                      aria-label={`${translateKind(t, KIND_LABEL[result.type])}: ${result.name}`} onClick={closeSearch}>
                      <span className="mmm-search-result-main"><span className="mmm-row-title">{result.name}</span>{result.subtitle && <span className="mmm-row-sub">{result.subtitle}</span>}
                        {publicMode && !result.publicPath && <span className="unified-search-signin">{t('unifiedSearch.signIn', 'Sign in to open')}</span>}
                      </span><span aria-hidden="true">›</span>
                    </Link>
                    {!publicMode && result.type === 'song' && result.artistName && <button type="button" className="unified-search-play"
                      aria-label={`${currentTrack?.id === result.id && isPlaying ? t('mmmMusic.pause', 'Pause') : t('mmmMusic.play', 'Play')} ${result.name}`}
                      onClick={() => memberPlay(result)}><span aria-hidden="true">{currentTrack?.id === result.id && isPlaying ? '❚❚' : '▶︎'}</span></button>}
                  </div>)}
                </section>;
              })}
        </div>}
      </div>
    </div>
  );
}
