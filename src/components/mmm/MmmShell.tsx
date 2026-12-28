'use client';

import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { MmmNowPlaying } from '@/components/mmm/MmmNowPlaying';
import { MmmFullPlayer } from '@/components/mmm/MmmFullPlayer';
import { MmmSectionStrip } from '@/components/mmm/MmmSectionStrip';
import { MmmMap, type MapLayer, type MapSheetTarget } from '@/components/mmm/MmmMap';
import { MmmSheet } from '@/components/mmm/MmmSheet';
import { MmmGettingStarted } from '@/components/mmm/MmmGettingStarted';
import { MmmPlayIntentProvider } from '@/components/mmm/MmmPlayIntent';
import { MmmStationsProvider } from '@/components/mmm/MmmStations';
import { useMediaPlayer, useMediaPlayerClock } from '@/components/GlobalMediaPlayer';
import { resolveDefaultStation, type PlayableRow, type StationChoice } from '@/lib/mmm-play';
import { isMmmDetailPath, moduleForPath } from '@/lib/mmm-nav';
import { formatHypeWait, hypeWaitUntil, HYPE_WINDOW_MS } from '@/lib/hype-window';
import { isAdvertisingTrack } from '@/lib/confirmed-ad-playback';
import { resolvePick, splitQueue } from '@/lib/mmm-queue';

/**
 * One row as the full player draws it. It used to live in `MmmPlayer.tsx` and
 * moved here when the pill retired — the shape is the shell's, and the full
 * player is now its only consumer.
 */
export type MmmPlayerTrack = {
  title: string;
  artist: string;
  isAd?: boolean;
  initial: string;
  artworkUrl?: string | null;
  /** Shown after the artist as "artist · album" in the full player's meta line. */
  album?: string;
};

/** The full player's HYPE target — see `hypeTarget` inside the shell. */
type HypeTarget = { profileId: string; hyped: boolean; nextHypeAt: string | null };

/**
 * The Music · Map · Me frame.
 *
 * ## The contract
 *
 * 1. **No chrome of its own but the now-playing pill.** The walnut dock — four
 *    tabs and a mini player along the bottom of every screen — is DELETED
 *    (2026-09-22, owner: "The chrome button bottom nav is no longer the
 *    direction we're going for the design of this app. You can remove those
 *    components to save space"). The four destinations are text links in the
 *    SITE HEADER (`AdaptiveSiteHeader.tsx`), which renders above this frame
 *    on every page a member reaches, and the transport is `MmmNowPlaying.tsx`,
 *    a pill that exists only while a track is loaded. Nothing either was wired
 *    to was dropped: the commit rescue moved to the header, the play-intent
 *    chain and `wakeAudio` to the pill. The logo trigger, the radial arc, the
 *    nav hint, the scrim, the player pill of 2026-08 and the phone mini-player
 *    were retired before either (2026-08-22).
 * 2. **The map is the base layer and stays mounted.** Music and Me are panes
 *    over it, so returning to MAP keeps your pan and zoom. This component is
 *    rendered by the `/app` LAYOUT, which is the only place the App Router
 *    guarantees a subtree survives navigation.
 * 3. **Module, tab and view are routes, not state.** Only `sheet`, `fullOpen`,
 *    `queueOpen`, `faved` and `hyped` live here.
 * 4. **A page with its own sections draws them** (`MmmSectionStrip`), fed by
 *    `MmmStationsProvider` (mounted here). The "one dial per screen" rule that
 *    preceded it protected against two identical controls on one screen; with
 *    no dial in the chrome, the strip is the only way a member sees them.
 * 5. One scroll container: the module pane. `html`/`body` are locked by
 *    `.mmm-locked`, which this component toggles. The lock no longer hides the
 *    site header — it is the navigation — and `.mmm-frame` starts below it.
 *
 * ## What the chrome cost, deliberately
 *
 * With nothing loaded there is NO transport anywhere in the shell: a member on
 * MAP, ME or a ticket starts audio from a surface's own play control (the deck,
 * a chart row, a station shelf, a release row). That trade predates the pill
 * (owner, 2026-09-04: "remove radio tab on bottom it's already under listen")
 * and the pill keeps it — the alternative is a permanent control whose only
 * job is to reach a tab.
 */
/* The one reader of the playback clock in the shell (2026-09-24, DESIGN_SYNC
   row 513). The clock ticks about four times a second while a track plays, and
   MmmShell used to read it for this player's progress bar alone, so the whole
   shell (the map layer, its pins, the strip and the pill) re-rendered on every
   tick. Only this wrapper subscribes now, and it is mounted only while the
   player is open, which is also the only time MmmFullPlayer draws anything. */
function ClockedFullPlayer({
  seekTo,
  ...props
}: Omit<ComponentProps<typeof MmmFullPlayer>, 'currentTime' | 'durationSeconds' | 'onSeek' | 'progress'>) {
  const { currentTime, duration } = useMediaPlayerClock();
  return (
    <MmmFullPlayer
      {...props}
      currentTime={currentTime}
      durationSeconds={duration}
      seekTo={seekTo}
      onSeek={(value) => { if (duration > 0) seekTo((value / 100) * duration); }}
      progress={duration > 0 ? (currentTime / duration) * 100 : 0}
    />
  );
}

export function MmmShell({
  children,
  isAdmin = false,
}: {
  children: ReactNode;
  isAdmin?: boolean;
}) {
  const pathname = usePathname() ?? '/app/map';
  const searchParams = useSearchParams();
  const router = useRouter();
  const activeModule = moduleForPath(pathname);
  /**
   * A detail surface (a show) renders as a pane even though `moduleForPath`
   * answers `map` for it — the map is where you reached it from, so the arc
   * keeps saying MAP, but the map itself stands down while it is open.
   */
  const detailOpen = isMmmDetailPath(pathname);
  const mapActive = activeModule === 'map' && !detailOpen;
  const requestedLayer = searchParams?.get('layer');
  const initialMapLayer: MapLayer =
    requestedLayer === 'venues' || requestedLayer === 'artists' ? requestedLayer : 'events';

  const [sheet, setSheet] = useState<MapSheetTarget | null>(null);
  /**
   * The artist the full player's HYPE lands on, and the viewer's window on it.
   *
   * Keyed on the track that is PLAYING, not on the last listen. Until
   * 2026-09-22 this was `hyped`/`hypeNextAt` for `nowPlaying` alone, and the
   * control was gated on `!currentTrack` — while the full player can only be
   * opened from the pill, which exists only WITH a track loaded. So HYPE could
   * never render there (owner: "I don't see hype button"). The queue rows
   * carry `artistProfileSlug` and no id, so the state is read from
   * `GET /api/hype` for the current track's artist — non-discoverable and
   * own profiles come back `hypeable: false` and the control stays hidden
   * rather than being drawn to fail. With nothing loaded there is no target:
   * the /app layout used to seed one from the viewer's last listen, and that
   * resolution went with row 509, because no surface could show it. `nextHypeAt`
   * is the 429's own field: a spent hype used to look identical to an
   * available one.
   */
  const [hypeTarget, setHypeTarget] = useState<HypeTarget | null>(null);
  const [hypePending, setHypePending] = useState(false);

  // Real playback, not local state. The pill used to own a `playing` boolean
  // that toggled nothing — DESIGN_SYNC row 268 open item (d). /app sits inside
  // AppProviders, so the same MediaPlayerProvider the rest of the site uses is
  // already overhead; the pill just was not reading it.
  const {
    canGoBack,
    canGoForward,
    currentIndex,
    currentTrack,
    isPlaying,
    playbackError,
    playNext,
    playPrevious,
    playTrack,
    queue,
    seekTo,
    togglePlayback,
  } = useMediaPlayer();

  /* The stick's LEFT throw, as a record deck behaves (owner, 2026-08-24:
     "Left to restart track, twice in 1 second to go to prev track"): one
     throw re-cues the needle to the top of the side; a second throw within a
     second is the actual "back one track". `seekTo(0)` on a live track,
     `playPrevious()` on the double — and when nothing is playing there is
     nothing to re-cue, so the single throw falls through to previous too. */
  const lastBackThrow = useRef(0);
  const skipBack = useCallback(() => {
    const now = Date.now();
    const doubled = now - lastBackThrow.current < 1000;
    lastBackThrow.current = doubled ? 0 : now;
    if (doubled || !currentTrack) {
      playPrevious();
      return;
    }
    seekTo(0);
  }, [currentTrack, playPrevious, seekTo]);

  /**
   * Generic transport fallback only: never switch a specifically requested
   * station. The compact pill is still absent when nothing is loaded; the
   * Radio pane exposes the user-visible empty/error result of this same
   * bounded resolver without adding idle chrome.
   */
  const fallbackRequest = useRef<AbortController | null>(null);
  useEffect(() => () => fallbackRequest.current?.abort(), []);
  useEffect(() => {
    if (currentTrack) fallbackRequest.current?.abort();
  }, [currentTrack]);
  const startRadio = useCallback(async () => {
    if (currentTrack || fallbackRequest.current) return;
    const controller = new AbortController();
    fallbackRequest.current = controller;
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const list = await fetch('/api/stations', { cache: 'no-store', signal: controller.signal });
      if (!list.ok) return;
      const stations = ((await list.json()) as { stations?: StationChoice[] }).stations;
      if (!Array.isArray(stations)) return;
      const result = await resolveDefaultStation(stations, async (slug) => {
        const response = await fetch(`/api/stations/${encodeURIComponent(slug)}/tracks`, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error(String(response.status));
        const rows = ((await response.json()) as { tracks?: PlayableRow[] }).tracks;
        if (!Array.isArray(rows)) throw new Error('Invalid station response');
        return rows;
      });
      if (!controller.signal.aborted && result.status === 'ready') playTrack(result.queue[0], result.queue);
    } catch {
      // No idle chrome: the Radio pane has explicit result messages.
    } finally {
      clearTimeout(timeout);
      if (fallbackRequest.current === controller) fallbackRequest.current = null;
    }
  }, [currentTrack, playTrack]);

  /**
   * Queue and history are ONE list split at the current index — what follows is
   * up next, what precedes is played, most recent first. The provider also
   * keeps a separate `history` array of listens; deriving both halves from the
   * queue instead is the design system's rule (ADHERENCE 27), and it is the
   * rule because two independently maintained arrays drift apart, leaving the
   * panel describing a queue that is not the one the player will actually play.
   */
  const toPanelTrack = useCallback((item: { id: string; adClipId?: string | null; title: string; artistName: string; artworkUrl?: string | null }): MmmPlayerTrack => ({
    title: item.title,
    artist: item.artistName,
    isAd: isAdvertisingTrack(item),
    initial: (item.artistName || item.title).charAt(0).toUpperCase(),
    artworkUrl: item.artworkUrl ?? null,
  }), []);
  const split = splitQueue(queue, currentIndex);
  const upNext = split.upNext.map(toPanelTrack);
  const playedMusic = split.played.map((item, position) => ({ item, position })).filter(({ item }) => !isAdvertisingTrack(item));
  const played = playedMusic.map(({ item }) => toPanelTrack(item));

  /**
   * Resolve a panel row back to the queue entry it was cut from. The panel
   * hands back which half it came from and the position inside that half, and
   * the arithmetic that inverts each slice lives here rather than in the
   * component — the component never sees the queue, only the two halves.
   */
  const pickTrack = useCallback((_row: MmmPlayerTrack, list: 'queue' | 'history', position: number) => {
    const originalPosition = list === 'history'
      ? splitQueue(queue, currentIndex).played.map((item, index) => ({ item, index })).filter(({ item }) => !isAdvertisingTrack(item))[position]?.index ?? -1
      : position;
    const target = resolvePick(queue, currentIndex, list, originalPosition);
    // Null means the row could not be resolved — a stale panel after the queue
    // moved under it. Doing nothing beats playing a neighbouring track.
    if (target) playTrack(target);
  }, [currentIndex, playTrack, queue]);

  // Chrome that is anchored to the pill: the queue panel and the phone's
  // full-screen player.
  const [queueOpen, setQueueOpen] = useState(false);
  const [fullOpen, setFullOpen] = useState(false);

  // The heart, which is NOT the HYPE control. SHELL_LOCK is explicit that they
  // are two acts: HYPE spends from your balance and moves the artist up the
  // local chart, the heart only saves the track. Collapsing them into one lost
  // the mechanic the product is named after, which is the state this shell was
  // in. `/api/fan-favorites` already existed to back it.
  const [faved, setFaved] = useState(false);
  const [favPending, setFavPending] = useState(false);

  // A track change re-reads the heart from the ACCOUNT: a like is stored
  // until unliked (owner, 2026-08-24), so a track you loved last week arrives
  // already lit. Reset first — a stale heart from the previous track is a lie
  // while the fetch is in flight.
  useEffect(() => {
    setFaved(false);
    /* The TRACK's name, never the queue entry's: `id` is the hexId on a station
       row but the asset's ROW id on a deck card, and was `radio-<hexId>` on an
       autoplay row — so one track was liked under three names and a heart lit
       under one never showed under another (row 437). `mediaId` is the hexId
       on every surface; `id` is the fallback for an entry with none (an ad). */
    if (!currentTrack || isAdvertisingTrack(currentTrack)) return undefined;
    const mediaId = currentTrack.mediaId ?? currentTrack.id;
    if (!mediaId) return undefined;
    let stale = false;
    void fetch(`/api/fan-favorites?mediaId=${encodeURIComponent(mediaId)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => { if (!stale && data) setFaved(Boolean(data.liked)); })
      .catch(() => { /* the heart just stays unlit */ });
    return () => { stale = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the track's identity alone
  }, [currentTrack?.mediaId, currentTrack?.id, currentTrack?.adClipId]);

  const toggleFav = useCallback(async () => {
    if (!currentTrack || isAdvertisingTrack(currentTrack) || favPending) return;
    const previous = faved;
    setFavPending(true);
    setFaved(!previous); // Optimistic: a heart that lags reads as a dropped tap.
    try {
      /* DELETE carries a JSON body — the API has always parsed one, and the
         old query-string form 400'd, which meant UNLIKE never worked: the
         optimistic heart un-lit and then silently reverted. */
      const response = previous
        ? await fetch('/api/fan-favorites', {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ mediaId: currentTrack.mediaId ?? currentTrack.id }),
          })
        : await fetch('/api/fan-favorites', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              mediaId: currentTrack.mediaId ?? currentTrack.id,
              title: currentTrack.title,
              artistName: currentTrack.artistName,
              url: currentTrack.url,
              artistProfileSlug: currentTrack.artistProfileSlug ?? null,
              artworkUrl: currentTrack.artworkUrl ?? null,
            }),
          });
      if (!response.ok) setFaved(previous);
    } catch {
      setFaved(previous);
    } finally {
      setFavPending(false);
    }
  }, [currentTrack, faved, favPending]);

  /* What the full player shows: `currentTrack`, the track the audio element
     actually holds, and nothing else. Until 2026-09-23 (DESIGN_SYNC row 509)
     this fell back to a `nowPlaying` the /app layout resolved from the viewer's
     LAST LISTEN — three dependent database reads on every cold load of the
     shell — and the fallback could never be on screen: the player opens only
     from the pill, and the pill exists only with a track loaded. A last listen
     has no url, so it could be displayed but never started; the layout no
     longer resolves it, and the shell no longer takes it. */
  const displayTrack = currentTrack
    ? {
        title: currentTrack.title,
        artist: currentTrack.artistName,
        isAd: isAdvertisingTrack(currentTrack),
        initial: (currentTrack.artistName || currentTrack.title).charAt(0).toUpperCase(),
        artworkUrl: currentTrack.artworkUrl ?? null,
      }
    : null;

  /* The artist behind whatever the pill is showing. Null when there is no
     linked profile: the name then stays plain text and the panel has no target
     to open. */
  const artistSlug = currentTrack && !isAdvertisingTrack(currentTrack) ? currentTrack.artistProfileSlug ?? null : null;

  /* The PILL shows `currentTrack` and nothing else. With nothing loaded there is
     no pill at all. (What would give the shell a "Resume" affordance is an
     endpoint that returns the last listen WITH a playable url — an endpoint
     change, not a chrome one.) */
  const dockTrack = currentTrack
    ? {
        title: currentTrack.title,
        artist: currentTrack.artistName,
        isAd: isAdvertisingTrack(currentTrack),
        initial: (currentTrack.artistName || currentTrack.title).charAt(0).toUpperCase(),
        artworkUrl: currentTrack.artworkUrl ?? null,
      }
    : null;

  useEffect(() => {
    setQueueOpen(false);
    setFullOpen(false);
  }, [pathname]);

  /* The hype target follows the audio element: with a track loaded it is that
     track's artist, read from the route by slug; with nothing loaded there is
     no target (and no player to show one in). A read that fails hides the
     control, because a HYPE that is guaranteed to answer 404 is worse than
     none. The cancelled flag keeps a slow answer for the previous track from
     landing on the next one. */
  const loadedArtistSlug = artistSlug;
  const trackLoaded = Boolean(currentTrack);
  useEffect(() => {
    if (!trackLoaded) {
      setHypeTarget(null);
      return;
    }
    if (!loadedArtistSlug) {
      setHypeTarget(null);
      return;
    }
    let cancelled = false;
    setHypeTarget(null);
    fetch(`/api/hype?targetType=profile&slug=${encodeURIComponent(loadedArtistSlug)}`, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { hypeable?: boolean; profileId?: string | null; hyped?: boolean; nextHypeAt?: string | null } | null) => {
        if (cancelled) return;
        if (body?.hypeable && body.profileId) {
          setHypeTarget({ profileId: body.profileId, hyped: Boolean(body.hyped), nextHypeAt: body.nextHypeAt ?? null });
        } else {
          setHypeTarget(null);
        }
      })
      .catch(() => { if (!cancelled) setHypeTarget(null); });
    return () => { cancelled = true; };
  }, [trackLoaded, loadedArtistSlug]);

  const canHype = Boolean(currentTrack && !isAdvertisingTrack(currentTrack) && hypeTarget?.profileId);
  const hyped = hypeTarget?.hyped ?? false;

  // Leaving the map closes any open pin sheet — it belongs to the map, and a
  // sheet floating over the Music pane would be orphaned chrome.
  useEffect(() => {
    if (!mapActive) setSheet(null);
  }, [mapActive]);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('mmm-locked');
    return () => root.classList.remove('mmm-locked');
  }, []);

  // The heart writes through to /api/hype — the same endpoint the artist
  // page's HypeButton posts to, so a hype tapped here counts once, in the same
  // place, and spends from the same balance.
  //
  // It is no longer a toggle: HYPE resets every 24 hours per target, so a
  // filled heart means "spent, and spendable again later", and tapping it
  // again inside the window does nothing rather than refunding. Optimistic,
  // then reverted on failure — leaving the heart filled after a refusal would
  // tell the viewer they spent a hype they still have.
  const toggleHype = useCallback(async () => {
    const target = hypeTarget;
    if (!canHype || !target || hypePending || target.hyped) return;
    /* Every write below is guarded on the profile id, so an answer arriving
       after the track (and the target) changed cannot mark the next artist. */
    const patch = (change: Partial<HypeTarget>) =>
      setHypeTarget((current) => (current && current.profileId === target.profileId ? { ...current, ...change } : current));
    patch({ hyped: true });
    setHypePending(true);
    try {
      const res = await fetch('/api/hype', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ targetType: 'profile', targetId: target.profileId }),
      });
      // A 429 from the 24h window is not a failure to reflect: the hype IS
      // spent for this target, which is what the filled heart says. What it
      // also carries is WHEN — captured here so the controls can say it.
      if (res.status === 429) {
        const body = (await res.json().catch(() => null)) as { nextHypeAt?: string } | null;
        patch({ hyped: true, nextHypeAt: body?.nextHypeAt ?? target.nextHypeAt });
      } else if (!res.ok) {
        patch({ hyped: false });
      } else {
        patch({ nextHypeAt: new Date(Date.now() + HYPE_WINDOW_MS).toISOString() });
      }
    } catch {
      patch({ hyped: false });
    } finally {
      setHypePending(false);
    }
  }, [canHype, hypeTarget, hypePending]);

  const hypeWait = hypeWaitUntil(hypeTarget?.nextHypeAt ?? null);
  const hypeLocked = hypeWait > 0;
  const hypeLabel = formatHypeWait(hypeWait);

  return (
    <MmmStationsProvider>
      <MmmPlayIntentProvider>
      <div className="mmm-frame">
        <MmmMap active={mapActive} initialLayer={initialMapLayer} onOpenSheet={setSheet} />

        {!mapActive && (
          <div className="mmm-pane">
            {/* A screen's own sections, drawn once here rather than by each
                screen. Every surface that had a set already registered it with
                MmmStationsProvider for the dock's dial to tune; retiring the
                dial moved the CONSUMER and left all four registrations alone,
                which is why this reached profiles, ME and the page editor
                without touching any of them. Screens that register nothing
                (MUSIC) fall back to their route set. See MmmSectionStrip.tsx. */}
            <MmmSectionStrip />
            {/* The migrated workflows already use the shared primitive aliases
                scoped beneath .mmm-migrated-surface. This nested surface
                activates those paint-only aliases without reviving any retired
                layout or chrome. */}
            {/* Keyed on the pathname so `.mmm-migrated-surface`'s enter
                animation replays on every route (row 510). */}
            <div className="mmm-migrated-surface" key={pathname}>{children}</div>
          </div>
        )}

        {sheet && mapActive && <MmmSheet onClose={() => setSheet(null)} target={sheet} />}

        {/* The quick-start guide: once per browser session until the member
            ticks "Don't show this again"; `?guide=1` reopens it. */}
        <MmmGettingStarted suspended={fullOpen && Boolean(dockTrack)} />

        {/* Every control the retired pill and mini-player carried — seek,
            the heart, HYPE, the queue and the played list — lives here,
            wired to exactly the same endpoints as before. What changed is the
            way in: the joystick's ▲ opens it at EVERY width, where the phone
            was previously the only place it could be reached. */}
        {fullOpen ? <ClockedFullPlayer
          addTarget={currentTrack && !isAdvertisingTrack(currentTrack) ? {
            mediaId: currentTrack.mediaId ?? currentTrack.id,
            title: currentTrack.title,
            artistName: currentTrack.artistName,
            url: currentTrack.url,
            artistProfileSlug: currentTrack.artistProfileSlug ?? null,
            artworkUrl: currentTrack.artworkUrl ?? null,
          } : null}
          canFavourite={Boolean(currentTrack && !isAdvertisingTrack(currentTrack))}
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          canHype={canHype}
          canTogglePlay={Boolean(currentTrack)}
          faved={faved}
          history={played}
          hyped={hyped}
          hypeLabel={hypeLabel}
          hypeLocked={hypeLocked}
          onClose={() => setFullOpen(false)}
          onSearch={(query) => {
            setFullOpen(false);
            router.push(`/app/music/discover?q=${encodeURIComponent(query)}`);
          }}
          onNext={playNext}
          onOpenArtist={artistSlug ? () => { setFullOpen(false); router.push(`/app/artists/${artistSlug}`); } : undefined}
          /* Albums is the artist pane's first tab, so the album name lands on
             the grouped release list. The callback existed and was never
             passed, so the name rendered as plain text (2026-09-06 audit). */
          onOpenAlbum={artistSlug ? () => { setFullOpen(false); router.push(`/app/artists/${artistSlug}`); } : undefined}
          onPickTrack={pickTrack}
          onPrev={playPrevious}
          seekTo={seekTo}
          onToggleFav={() => void toggleFav()}
          onToggleHype={() => void toggleHype()}
          onTogglePlay={togglePlayback}
          open={fullOpen}
          playing={Boolean(currentTrack) && isPlaying}
          playbackError={playbackError}
          queue={upNext}
          track={dockTrack}
        /> : null}

        {/* The whole of the shell's own chrome: a now-playing pill, only while
            a track is loaded — see MmmNowPlaying.tsx. Navigation is the site
            header's. The transport's resolution order is UNCHANGED and is the
            thing not to break here: pause the current track, else start
            whatever the surface registered (MmmPlayIntent.tsx), else turn the
            radio on. */}
        <MmmNowPlaying
          canTogglePlay={Boolean(currentTrack)}
          onPlayFallback={startRadio}
          onExpand={() => setFullOpen(true)}
          onNext={playNext}
          onPrev={skipBack}
          onTogglePlay={togglePlayback}
          track={dockTrack}
          playbackError={playbackError}
          playing={Boolean(currentTrack) && isPlaying}
        />
      </div>
      </MmmPlayIntentProvider>
    </MmmStationsProvider>
  );
}
