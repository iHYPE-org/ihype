'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MmmPlayerTrack } from '@/components/mmm/MmmShell';
import { PlayerScene } from './PlayerScene';
import { TrackLyrics } from '@/components/TrackLyrics';
import { PlayerPublicShare } from '@/components/PlayerPublicShare';
import { useI18n } from '@/components/I18nProvider';
import { useDataSavingPlayback } from '@/lib/playback-data-saving';
import './mmm-immersive-player.css';

/** Everything the playlist-items endpoint needs to store a playable row. */
export type PlaylistAddTarget = {
  mediaId: string;
  title: string;
  artistName: string;
  url: string;
  artistProfileSlug: string | null;
  artworkUrl: string | null;
};

/**
 * "+ Playlist" — the loop-closer between the player and the Playlists tab.
 *
 * Playlists existed and played, but nothing could ADD to one from where music
 * is actually heard: building a playlist meant leaving the player entirely
 * (owner-approved batch, 2026-08-24). Self-contained on purpose — it fetches
 * `/api/fan-playlists` only when opened, posts to the items endpoint the
 * playlist page already uses, and reports the endpoint's own verdicts: a 409
 * is "already in", not an error.
 */
function AddToPlaylist({ target }: { target: PlaylistAddTarget }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [lists, setLists] = useState<Array<{ id: string; name: string }> | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setOpen((value) => !value);
    setNote(null);
    if (lists) return;
    try {
      const response = await fetch('/api/fan-playlists', { cache: 'no-store' });
      if (!response.ok) throw new Error(String(response.status));
      const payload = (await response.json()) as { playlists?: Array<{ id: string; name: string }> };
      setLists((payload.playlists ?? []).map((list) => ({ id: list.id, name: list.name })));
    } catch {
      setLists([]);
      setNote(t('mmmFullPlayer.playlistsUnavailable', 'Playlists could not be loaded right now.'));
    }
  }, [lists, t]);

  const add = useCallback(async (playlistId: string, name: string) => {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      const response = await fetch(`/api/fan-playlists/${encodeURIComponent(playlistId)}/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(target),
      });
      if (response.status === 409) setNote(`${t('mmmFullPlayer.alreadyIn', 'Already in')} ${name}.`);
      else if (!response.ok) setNote(t('mmmFullPlayer.couldNotAdd', 'Could not add the track. Try again.'));
      else setNote(`${t('mmmFullPlayer.addedTo', 'Added to')} ${name}.`);
    } catch {
      setNote(t('mmmFullPlayer.couldNotAdd', 'Could not add the track. Try again.'));
    } finally {
      setBusy(false);
    }
  }, [busy, target, t]);

  const create = useCallback(async (name: string) => {
    if (busy || !name) return;
    setBusy(true);
    setNote(null);
    try {
      const response = await fetch('/api/fan-playlists', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      });
      if (!response.ok) throw new Error(String(response.status));
      const playlist = (await response.json()) as { id: string; name: string };
      setLists((value) => [...(value ?? []), { id: playlist.id, name: playlist.name }]);
      setBusy(false);
      await add(playlist.id, playlist.name);
      return;
    } catch {
      setNote(t('mmmFullPlayer.couldNotCreate', 'Could not create the playlist.'));
    }
    setBusy(false);
  }, [add, busy, t]);

  return (
    <>
      <button
        aria-expanded={open}
        aria-label={`${t('mmmFullPlayer.addToPlaylist', 'Add to playlist')}: ${target.title}`}
        className="mmm-full-fav"
        data-active={open || undefined}
        onClick={() => void load()}
        type="button"
      >
        <span aria-hidden="true">+</span>
      </button>
      {open && (
        <div className="mmm-full-list" data-add-panel="" style={{ width: '100%' }}>
          <p className="mmm-queue-eyebrow">{t('mmmFullPlayer.addToPlaylist', 'Add to playlist')}</p>
          {note && <p className="mmm-queue-eyebrow" role="status" style={{ color: 'var(--accent-text)' }}>{note}</p>}
          {lists === null && <p className="mmm-queue-eyebrow" role="status">{t('mmmFullPlayer.loading', 'Loading…')}</p>}
          {(lists ?? []).map((list) => (
            <button className="mmm-queue-row" disabled={busy} key={list.id} onClick={() => void add(list.id, list.name)} type="button">
              <span aria-hidden="true" className="mmm-queue-index">≡</span>
              <span className="mmm-queue-title">{list.name}</span>
            </button>
          ))}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const form = event.currentTarget;
              const value = new FormData(form).get('name');
              const name = typeof value === 'string' ? value.trim() : '';
              if (name) { void create(name); form.reset(); }
            }}
            style={{ display: 'flex', gap: 8, padding: '8px 0 0' }}
          >
            <input
              aria-label={t('mmmFullPlayer.newPlaylistName', 'New playlist name')}
              maxLength={60}
              name="name"
              placeholder={t('mmmFullPlayer.newPlaylist', 'New playlist')}
              style={{
                flex: 1, minWidth: 0, padding: '10px 12px', borderRadius: 'var(--radius-card)',
                border: '1.5px solid var(--line)', background: 'var(--bg-2)', color: 'var(--ink)',
                // max(16px, …): Safari zooms the page on a sub-16px focused
                // input and never zooms back — mobile-fit.css's own rule.
                fontSize: 'max(16px, 1rem)', fontFamily: 'var(--font-body)',
              }}
              type="text"
            />
            <button className="mmm-queue-row" disabled={busy} style={{ flex: '0 0 auto', width: 'auto' }} type="submit">
              <span className="mmm-queue-title">{t('mmmFullPlayer.create', 'Create')}</span>
            </button>
          </form>
        </div>
      )}
    </>
  );
}

/**
 * The immersive full-screen player, only while the member explicitly opens it.
 *
 * Built to `design/design-system-8/components/shell/FullPlayer.d.ts` and the
 * geometry in `SHELL_LOCK_2026-08-08.md`.
 *
 * ## Why it exists
 *
 * The phone form of the pill carries three things — artwork, the two names,
 * play — because at 393px nothing else fits beside a 40px square. Every other
 * control the wide pill has (seek, HYPE, the heart, prev/next, the
 * queue) is dropped there on the understanding that it lives HERE instead.
 * Until this file existed that was only half true: the drops had shipped and
 * the destination had not, so a phone had no route to any of them.
 *
 * ## Three things that are the design's and are easy to undo
 *
 * 1. **The way out is the same square in the same corner as the shell's nav
 *    trigger.** On this screen it means "back", which is why it carries its own
 *    label rather than reusing the trigger's. Moving it makes the way out
 *    somewhere new to look.
 * 2. **Nothing appears by transition or keyframe.** Every element is authored at
 *    its final value and appearance is a state change — `SHELL_LOCK` is explicit
 *    that a both-filled animation holds its from-state forever in contexts where
 *    the document timeline does not advance, which would leave this screen
 *    permanently invisible while its props read "open".
 * 3. **It owns no audio element.** Every value is passed in and every control is
 *    a callback, exactly as the pill is, so both render the same playback state
 *    rather than each keeping their own.
 *
 * One deliberate departure: the seek control uses `<input type="range">` rather than the design's pointer-maths div with
 * `role="slider"`. The range input is keyboard-operable and screen-reader
 * labelled for free, and this product ships an accessibility settings page.
 */

/** Elapsed and total clock. `seconds` is the real track length when known. */
function clock(pct: number, seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '--:--';
  const at = Math.round((Math.max(0, Math.min(100, pct)) / 100) * seconds);
  return `${Math.floor(at / 60)}:${String(at % 60).padStart(2, '0')}`;
}

export function MmmFullPlayer({
  addTarget,
  canGoBack,
  canGoForward,
  canFavourite,
  canHype,
  canTogglePlay,
  currentTime,
  durationSeconds,
  faved,
  history = [],
  hypeLabel,
  hypeLocked,
  hyped,
  onClose,
  onSearch,
  onNext,
  onOpenAlbum,
  onOpenArtist,
  onPickTrack,
  onPrev,
  onSeek,
  onToggleFav,
  onToggleHype,
  onTogglePlay,
  open,
  playing,
  playbackError,
  progress,
  queue = [],
  track,
  seekTo,
}: {
  /** The playing track in the playlist-items endpoint's own shape. Null hides the control. */
  addTarget?: PlaylistAddTarget | null;
  canGoBack: boolean;
  canGoForward: boolean;
  canFavourite: boolean;
  canHype: boolean;
  canTogglePlay: boolean;
  /** Real track length, for the clock. 0 when unknown — the clock says so. */
  durationSeconds: number;
  currentTime: number;
  faved: boolean;
  /** Already played, most recent first. Same list as `queue`, cut at the index. */
  history?: MmmPlayerTrack[];
  hypeLabel?: string;
  hypeLocked?: boolean;
  hyped: boolean;
  onClose: () => void;
  /** Submitting the search field leaves for discovery with the query. */
  onSearch?: (query: string) => void;
  onNext: () => void;
  onOpenAlbum?: () => void;
  onOpenArtist?: () => void;
  onPickTrack?: (track: MmmPlayerTrack, list: 'queue' | 'history', index: number) => void;
  onPrev: () => void;
  onSeek: (value: number) => void;
  onToggleFav: () => void;
  onToggleHype: () => void;
  onTogglePlay: () => void;
  open: boolean;
  playing: boolean;
  playbackError?: string | null;
  /** 0–100. */
  progress: number;
  queue?: MmmPlayerTrack[];
  track: MmmPlayerTrack | null;
  seekTo: (seconds: number) => void;
}) {
  const { t } = useI18n();
  const dataSaving = useDataSavingPlayback();
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const modeId = useId();
  const swipe = useRef<{ x: number; y: number; control: boolean } | null>(null);
  const suppressSwipeClickUntil = useRef(0);
  type Mode = 'art' | 'lyrics' | 'queue' | 'videos';
  type ArtistVideo = { id: string; title: string; muxPlaybackId: string };
  const [mode, setMode] = useState<Mode>('art');
  const [requestedCover, setRequestedCover] = useState<string | null>(null);
  const [requestedVideoMediaId, setRequestedVideoMediaId] = useState<string | null>(null);
  const [videoRead, setVideoRead] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle');
  const [videoRetry, setVideoRetry] = useState(0);
  const [artistVideos, setArtistVideos] = useState<{ mediaId: string; clips: ArtistVideo[] } | null>(null);
  const [pendingVideo, setPendingVideo] = useState<ArtistVideo | null>(null);
  const [activeVideo, setActiveVideo] = useState<ArtistVideo | null>(null);
  const mediaId = addTarget?.mediaId ?? '';
  const clips = artistVideos?.mediaId === mediaId ? artistVideos.clips : [];
  const validMediaId = /^0x[0-9a-f]{1,64}$/i.test(mediaId);
  const showVideosTab = clips.length > 0 || (dataSaving === true && validMediaId) || (mode === 'videos' && validMediaId);
  const shouldFetchVideos = open && validMediaId && (dataSaving === false || (dataSaving === true && requestedVideoMediaId === mediaId));
  const modes: { id: Mode; label: string }[] = [
    { id: 'art', label: t('mmmFullPlayer.cover', 'Cover') },
    { id: 'lyrics', label: t('trackLyrics.title', 'Lyrics') },
    { id: 'queue', label: t('mmmFullPlayer.upNext', 'Up next') },
    ...(showVideosTab ? [{ id: 'videos' as const, label: t('mmmFullPlayer.artistVideos', 'Artist videos') }] : []),
  ];

  // Standard mode keeps the existing bounded metadata on intentional player
  // expansion; data-saving mode waits until the artist-videos tab is chosen.
  // In either mode the Mux asset is not mounted until a clip is selected.
  // No durable cache can outlive a creator unpublishing a clip.
  useEffect(() => {
    if (!shouldFetchVideos) return;
    const controller = new AbortController();
    setVideoRead('loading');
    setArtistVideos(null);
    void fetch(`/api/media/${encodeURIComponent(mediaId)}/player-videos`, { signal: controller.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('video metadata');
        return response.json() as Promise<{ videos?: ArtistVideo[] }>;
      })
      .then(data => {
        if (!controller.signal.aborted) {
          const clips = (data.videos ?? []).filter(v => typeof v.muxPlaybackId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v.muxPlaybackId));
          setArtistVideos({ mediaId, clips });
          setVideoRead('ready');
        }
      }).catch(() => { if (!controller.signal.aborted) setVideoRead('failed'); });
    return () => controller.abort();
  }, [mediaId, shouldFetchVideos, videoRetry]);

  useEffect(() => {
    setRequestedCover(null);
    setRequestedVideoMediaId(null);
    setActiveVideo(null);
    setPendingVideo(null);
    setMode(previous => previous === 'videos' ? 'art' : previous);
  }, [mediaId]);

  // A video choice pauses audio through the same shared transport, then
  // reveals the user-selected clip. No automatic audio/video resumption.
  useEffect(() => {
    if (playing && activeVideo) setActiveVideo(null);
    if (!playing && pendingVideo) {
      setActiveVideo(pendingVideo);
      setPendingVideo(null);
    }
  }, [playing, activeVideo, pendingVideo]);

  const chooseMode = (next: Mode) => {
    setMode(next);
    if (next === 'videos') setRequestedVideoMediaId(mediaId);
    if (next !== 'videos') { setActiveVideo(null); setPendingVideo(null); }
  };

  const collapse = useCallback(() => {
    onClose();
    // The mini player remains mounted; restore focus only on an intentional
    // close, not after navigating to an artist or another member screen.
    requestAnimationFrame(() => {
      // A first-run guide may have been waiting for this modal to close.
      // Its focus trap owns the keyboard once presented.
      if (!document.querySelector('.mmm-guide[role="dialog"]')) document.querySelector<HTMLElement>('.mmm-mini-open')?.focus();
    });
  }, [onClose]);

  // Escape closes, the way it closes every other overlay in the app. The
  // listener is only bound while open, so it cannot swallow Escape elsewhere.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        collapse();
      } else if (event.key === 'Tab' && dialogRef.current) {
        const buttons = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), a[href], iframe, [tabindex="0"]')].filter(el => el.getClientRects().length > 0 && el.tabIndex >= 0);
        if (!buttons.length) return;
        const first = buttons[0], last = buttons[buttons.length - 1];
        const active = document.activeElement;
        if (!dialogRef.current.contains(active) || (event.shiftKey ? active === first : active === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [collapse, open]);

  // This is the primary modal surface. Keep background navigation and the
  // mini player out of the tab order and accessibility tree while expanded.
  // Preserve a pre-existing inert state and never affect the audio provider.
  useEffect(() => {
    if (!open || !dialogRef.current) return;
    const background = Array.from(document.body.children)
      .filter((el): el is HTMLElement => el instanceof HTMLElement && el !== dialogRef.current && !['SCRIPT', 'STYLE', 'LINK'].includes(el.tagName));
    const previouslyInert = background.map(el => ({ el, inert: el.inert }));
    background.forEach(el => { el.inert = true; });
    // Keyboard/switch users land on the way out immediately.
    closeRef.current?.focus();
    return () => { previouslyInert.forEach(({ el, inert }) => { el.inert = inert; }); };
  }, [open]);

  const pick = useCallback(
    (item: MmmPlayerTrack, list: 'queue' | 'history', index: number) => {
      onPickTrack?.(item, list, index);
    },
    [onPickTrack],
  );

  // Never a placeholder track: with nothing playing there is nothing to expand.
  if (!open || !track || typeof document === 'undefined') return null;

  // The shell frame is transformed to center the desktop map. Fixed
  // descendants are therefore clipped to that frame, not the viewport.
  // Portal the overlay only; React context and shared media stay mounted.
  return createPortal(
    <div aria-label={t('mmmFullPlayer.nowPlaying', 'Now playing')} aria-modal="true" className="mmm-full mmm-immersive" role="dialog" ref={dialogRef} data-mode={mode}>
      <header className="mmm-immersive-header">
        <button aria-label={t('mmmFullPlayer.shrink', 'Shrink back to the mini player')} title={t('mmmFullPlayer.close', 'Close')} className="mmm-full-back" onClick={collapse} ref={closeRef} type="button">
          <svg aria-hidden="true" fill="none" height="22" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" viewBox="0 0 24 24" width="22">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
        <p className="mmm-full-state">{playing ? t('mmmFullPlayer.nowPlaying', 'Now playing') : t('mmmFullPlayer.paused', 'Paused')}</p>
      </header>
      <div aria-label={t('mmmFullPlayer.modes', 'Player view')} className="mmm-immersive-modes" role="tablist">
        {modes.map((item, index) => (
          <button aria-controls={`${modeId}-${item.id}-panel`} aria-selected={mode === item.id}
            id={`${modeId}-${item.id}-tab`} key={item.id} role="tab" tabIndex={mode === item.id ? 0 : -1}
            onClick={() => chooseMode(item.id)}
            onKeyDown={event => {
              const target = event.key === 'ArrowRight' ? (index + 1) % modes.length
                : event.key === 'ArrowLeft' ? (index + modes.length - 1) % modes.length
                  : event.key === 'Home' ? 0 : event.key === 'End' ? modes.length - 1 : -1;
              if (target < 0) return;
              event.preventDefault();
              chooseMode(modes[target].id);
              document.getElementById(`${modeId}-${modes[target].id}-tab`)?.focus();
            }} type="button">{item.label}{item.id === 'queue' ? ` (${queue.length})` : ''}</button>
        ))}
      </div>

      <div className="mmm-full-scroll"
        onClickCapture={event => {
          if (Date.now() > suppressSwipeClickUntil.current) return;
          suppressSwipeClickUntil.current = 0;
          if (event.detail !== 0) { event.preventDefault(); event.stopPropagation(); }
        }}
        onTouchStart={event => {
          const node = event.target as Element;
          suppressSwipeClickUntil.current = 0;
          const lyricCue = Boolean(node.closest('.track-lyrics-lines button'));
          if (event.touches.length !== 1 || !node.closest('.mmm-immersive-stage') || (!lyricCue && node.closest('button,a,input,iframe,[role="button"]'))) { swipe.current = null; return; }
          swipe.current = { x: event.touches[0].clientX, y: event.touches[0].clientY, control: lyricCue };
        }}
        onTouchCancel={() => { swipe.current = null; }}
        onTouchEnd={event => {
          const start = swipe.current; swipe.current = null;
          if (!start || event.changedTouches.length !== 1) return;
          const dx = event.changedTouches[0].clientX - start.x, dy = event.changedTouches[0].clientY - start.y;
          if (Math.abs(dx) < 56 || Math.abs(dx) <= Math.abs(dy) * 1.5) return;
          suppressSwipeClickUntil.current = start.control ? Date.now() + 400 : 0;
          const index = modes.findIndex(item => item.id === mode);
          chooseMode(modes[(index + (dx < 0 ? 1 : modes.length - 1)) % modes.length].id);
        }}>
        <section aria-labelledby={`${modeId}-art-tab`} className="mmm-immersive-stage" id={`${modeId}-art-panel`} role="tabpanel" hidden={mode !== 'art'}>
          <span className="mmm-full-art">
            {track.artworkUrl && (dataSaving === false || (mode === 'art' && requestedCover === track.artworkUrl))
              ? <img alt="" src={track.artworkUrl} />
              : <span aria-hidden="true">{track.initial}</span>}
          </span>
          {dataSaving === true && track.artworkUrl && (
            <button className="mmm-queue-row mmm-data-saving-action" type="button" onClick={() => setRequestedCover(value => value === track.artworkUrl ? null : (track.artworkUrl ?? null))}>
              {requestedCover === track.artworkUrl ? t('mmmFullPlayer.hideCoverArt', 'Hide cover artwork') : t('mmmFullPlayer.loadCoverArt', 'Load cover artwork')}
            </button>
          )}
        </section>
        <section aria-labelledby={`${modeId}-lyrics-tab`} className="mmm-immersive-stage" id={`${modeId}-lyrics-panel`} role="tabpanel" hidden={mode !== 'lyrics'}>
          {mode === 'lyrics' && !track.isAd && <TrackLyrics key={mediaId || track.title} mediaId={mediaId} currentTime={currentTime} onSeek={seekTo} showUnavailable immersive />}
          {mode === 'lyrics' && track.isAd && <p className="mmm-full-meta">{t('globalMediaPlayer.advertisement', 'Advertisement')}</p>}
        </section>
        {showVideosTab && <section aria-labelledby={`${modeId}-videos-tab`} className="mmm-immersive-stage" id={`${modeId}-videos-panel`} role="tabpanel" hidden={mode !== 'videos'}>
          {mode === 'videos' && <>
            <p className="mmm-full-meta">{t('mmmFullPlayer.artistVideoNote', 'Published videos from the artist, separate from this track.')}</p>
            {videoRead === 'loading' && <p role="status" className="mmm-full-meta">{t('mmmFullPlayer.loading', 'Loading…')}</p>}
            {videoRead === 'ready' && artistVideos?.mediaId === mediaId && clips.length === 0 && <p role="status" className="mmm-full-meta">{t('mmmFullPlayer.noArtistVideos', 'No published artist videos.')}</p>}
            {videoRead === 'failed' && <>
              <p role="status" className="mmm-full-meta">{t('mmmFullPlayer.artistVideoUnavailable', 'Artist videos could not be loaded.')}</p>
              <button className="mmm-queue-row mmm-data-saving-action" type="button" onClick={() => setVideoRetry(value => value + 1)}>{t('mmmFullPlayer.retryArtistVideos', 'Try again')}</button>
            </>}
            {pendingVideo && <p role="status" className="mmm-full-meta">{t('mmmFullPlayer.pausingAudio', 'Pausing music…')}</p>}
            {activeVideo && !playing && <iframe className="mmm-immersive-video" title={activeVideo.title}
              src={`https://player.mux.com/${encodeURIComponent(activeVideo.muxPlaybackId)}?autoplay=false`}
              allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" />}
            <div className="mmm-full-list">
              {clips.map(clip => <button aria-pressed={activeVideo?.id === clip.id} className="mmm-queue-row" key={clip.id}
                onClick={() => {
                  if (playing) { setPendingVideo(clip); onTogglePlay(); }
                  else { setPendingVideo(null); setActiveVideo(clip); }
                }} type="button">
                <span aria-hidden="true" className="mmm-queue-index">▶︎</span>
                <span className="mmm-queue-title">{clip.title}</span>
              </button>)}
            </div>
          </>}
        </section>}

        <div className="mmm-full-titles">
          <h2 className="mmm-full-title">{track.title}</h2>
          {playbackError && <p role="status" className="mmm-full-meta">{playbackError}</p>}
          <p className="mmm-full-meta">
            {track.isAd ? <span className="mmm-full-name" data-plain="">{t('globalMediaPlayer.advertisement', 'Advertisement')}</span> : onOpenArtist ? (
              <button className="mmm-full-name" onClick={onOpenArtist} type="button">{track.artist}</button>
            ) : (
              <span className="mmm-full-name" data-plain="">{track.artist}</span>
            )}
            {track.album ? <span aria-hidden="true"> · </span> : null}
            {track.album
              ? onOpenAlbum
                ? <button className="mmm-full-name" onClick={onOpenAlbum} type="button">{track.album}</button>
                : <span className="mmm-full-name" data-plain="">{track.album}</span>
              : null}
          </p>
        </div>

        {validMediaId && <PlayerScene key={mediaId} mediaId={mediaId} />}

        <div className="mmm-full-seek">
          <span className="mmm-full-clock">{clock(progress, durationSeconds)}</span>
          <input
            aria-label={t('mmmFullPlayer.seek', 'Seek')}
            className="mmm-player-range"
            data-accent=""
            max={100}
            min={0}
            onChange={(event) => onSeek(Number(event.target.value))}
            step={1}
            style={{ ['--fill' as string]: `${Math.max(0, Math.min(100, progress))}%` }}
            type="range"
            value={Number.isFinite(progress) ? Math.max(0, Math.min(100, progress)) : 0}
          />
          <span className="mmm-full-clock" data-right="">{clock(100, durationSeconds)}</span>
        </div>

        <div className="mmm-full-transport">
          <button
            aria-label={t('mmmFullPlayer.previousTrack', 'Previous track')}
            className="mmm-full-step"
            disabled={!canGoBack}
            onClick={onPrev}
            type="button"
          >
            <span aria-hidden="true">‹</span>
          </button>

          {canTogglePlay && (
            <button
              aria-label={playing ? t('globalMediaPlayer.pause', 'Pause') : t('globalMediaPlayer.play', 'Play')}
              className="mmm-full-play"
              data-paused={!playing || undefined}
              onClick={() => { setActiveVideo(null); setPendingVideo(null); onTogglePlay(); }}
              type="button"
            >
              {/* `pathLength` normalises the circle to 100 so progress maps
                  straight onto it — the same trick the retired disc uses. */}
              {/* `currentColor` with an opacity attribute, rather than an
                  rgba() of a triplet: --ink-on-accent has no triplet, and
                  inventing one would mean a token name that resolves to
                  nothing — CSS then drops the declaration silently. */}
              <svg aria-hidden="true" height="78" viewBox="0 0 78 78" width="78">
                <circle cx="39" cy="39" fill="none" r="37.5" stroke="currentColor" strokeOpacity={0.24} strokeWidth="3" />
                <circle
                  cx="39"
                  cy="39"
                  fill="none"
                  pathLength={100}
                  r="37.5"
                  stroke="currentColor"
                  strokeDasharray={100}
                  strokeDashoffset={100 - Math.max(0, Math.min(100, progress))}
                  strokeLinecap="round"
                  strokeOpacity={0.9}
                  strokeWidth="3"
                  transform="rotate(-90 39 39)"
                />
              </svg>
              <span aria-hidden="true">{playing ? '❚❚' : '▶︎'}</span>
            </button>
          )}

          <button
            aria-label={t('mmmFullPlayer.nextTrack', 'Next track')}
            className="mmm-full-step"
            disabled={!canGoForward}
            onClick={onNext}
            type="button"
          >
            <span aria-hidden="true">›</span>
          </button>
        </div>

        {/* Two acts, two controls — never one heart standing for both. The
            third square is filing, not an act: it puts the track somewhere. */}
        {(canHype || canFavourite || addTarget) && (
          <div className="mmm-full-acts" style={{ flexWrap: 'wrap' }}>
            {canHype && (
              <button
                aria-label={
                  hypeLocked
                    ? `Already hyped ${track.artist}${hypeLabel ? `. Available again in ${hypeLabel}` : ''}`
                    : `HYPE ${track.artist}`
                }
                aria-pressed={hyped}
                className="mmm-full-hype"
                data-hyped={hyped || undefined}
                data-locked={hypeLocked || undefined}
                disabled={hypeLocked}
                onClick={onToggleHype}
                type="button"
              >
                <svg aria-hidden="true" fill="none" height="17" viewBox="0 0 12 16" width="13">
                  <path d="M7 0 0 9h4l-1 7 8-9.5H6.5L7 0Z" fill="currentColor" />
                </svg>
                <span>HYPE</span>
                {hypeLocked && hypeLabel ? <span className="mmm-full-hype-wait">{hypeLabel}</span> : null}
              </button>
            )}
            {canFavourite && (
              <button
                aria-label={faved ? `Remove ${track.title} from your library` : `Save ${track.title} to your library`}
                aria-pressed={faved}
                className="mmm-full-fav"
                data-active={faved || undefined}
                onClick={onToggleFav}
                type="button"
              >
                <span aria-hidden="true">{faved ? '♥' : '♡'}</span>
              </button>
            )}
            {addTarget && <PlayerPublicShare key={addTarget.mediaId} mediaId={addTarget.mediaId} title={addTarget.title} />}
            {addTarget && <AddToPlaylist key={addTarget.mediaId} target={addTarget} />}
          </div>
        )}

        <section aria-labelledby={`${modeId}-queue-tab`} id={`${modeId}-queue-panel`} role="tabpanel" hidden={mode !== 'queue'}>
        {onSearch ? (
          /* Search leaves for discovery rather than filtering in place: this
             sheet is what is playing, and a result list inside it would be a
             second, smaller music module competing with the real one. */
          <form
            className="mmm-full-search"
            onSubmit={(event) => {
              event.preventDefault();
              const query = new FormData(event.currentTarget).get('q');
              const text = typeof query === 'string' ? query.trim() : '';
              if (text) onSearch(text);
            }}
            role="search"
          >
            <svg aria-hidden="true" fill="none" height="16" stroke="currentColor" strokeLinecap="round" strokeWidth="2" viewBox="0 0 24 24" width="16">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" />
            </svg>
            <input
              aria-label={t('mmmFullPlayer.searchTracks', 'Search tracks and artists')}
              enterKeyHint="search"
              name="q"
              placeholder={t('mmmFullPlayer.searchTracks', 'Search tracks and artists')}
              type="search"
            />
          </form>
        ) : null}

        <div aria-label={t('mmmFullPlayer.upNext', 'Up next')} className="mmm-full-list" role="region">
            <p className="mmm-queue-eyebrow">{t('mmmFullPlayer.upNext', 'Up next')} ({queue.length})</p>
            {queue.length === 0 && <p className="mmm-full-meta">{t('playerQueuePanel.queueEmpty', 'Queue is empty.')}</p>}
            {queue.map((item, index) => (
              <button
                className="mmm-queue-row"
                key={`q${index}-${item.title}`}
                onClick={() => pick(item, 'queue', index)}
                type="button"
              >
                <span className="mmm-queue-index">{String(index + 1).padStart(2, '0')}</span>
                <span className="mmm-queue-title">{item.title}</span>
                <span className="mmm-queue-artist">{item.isAd ? t('globalMediaPlayer.advertisement', 'Advertisement') : item.artist}</span>
              </button>
            ))}
        </div>

        {history.length > 0 && (
          <div className="mmm-full-list" data-played="">
            <p className="mmm-queue-eyebrow">{t('mmmFullPlayer.played', 'Played')}</p>
            {history.map((item, index) => (
              <button
                className="mmm-queue-row"
                key={`h${index}-${item.title}`}
                onClick={() => pick(item, 'history', index)}
                type="button"
              >
                <span aria-hidden="true" className="mmm-queue-index">·</span>
                <span className="mmm-queue-title">{item.title}</span>
                <span className="mmm-queue-artist">{item.isAd ? t('globalMediaPlayer.advertisement', 'Advertisement') : item.artist}</span>
              </button>
            ))}
          </div>
        )}

        </section>
      </div>
    </div>, document.body
  );
}
