'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react';
import Image from 'next/image';
import { useSession } from 'next-auth/react';
import dynamic from 'next/dynamic';
import { usePlayerKeyboard } from '@/lib/usePlayerKeyboard';
import { useDataSavingPlayback } from '@/lib/playback-data-saving';
import { useI18n } from '@/components/I18nProvider';
import { observeConfirmedAdPlayback, isAdvertisingTrack } from '@/lib/confirmed-ad-playback';
import { resolvePlaybackFailure } from '@/lib/player-recovery';
import { TrackLyrics } from '@/components/TrackLyrics';
import { resolvePlaybackGain } from '@/lib/track-gain';
import { appendRadioPage, continuationUrl, readRadioSource, type RadioSource } from '@/lib/radio-source';
import { toQueue, localStationQueue, canonicalArtistAudioUrl, type PlayableRow } from '@/lib/mmm-play';
import { PLAYER_NAVIGATION_RESCUE_EVENT, PLAYER_NAVIGATION_RESCUE_KEY, PLAYER_NAVIGATION_RECOVERY_MAX_AGE_MS, matchesPlayerNavigationRecovery, recoverySeek, type PlayerNavigationRecovery } from '@/lib/player-navigation-recovery';

/* Loaded only when the public pages' player sheet opens (2026-09-24, DESIGN_SYNC
   row 513). Both render inside the `expanded &&` branch of SitePlayerDock,
   which exists only for a signed-in member with a track loaded, yet they were
   static imports and so shipped in the root bundle of every public page,
   landing and sign-in included, to visitors who can never see them. */
const FanPlaylistManager = dynamic(
  () => import('@/components/FanPlaylistManager').then((m) => m.FanPlaylistManager),
  { ssr: false },
);
const PlayerQueuePanel = dynamic(
  () => import('@/components/PlayerQueuePanel').then((m) => m.PlayerQueuePanel),
  { ssr: false },
);

export type MediaTrack = {
  id: string;
  title: string;
  artistName: string;
  url: string;
  mediaId?: string | null;
  /* Set only on an advertising break mixed into a station rotation. A `mkt_`
     prefix means a real marketplace campaign (`mkt_<Ad.id>`) and is what an
     impression is reported against; anything else is a built-in placeholder
     clip and is never billed. An ad carries no `mediaId`, so it can never
     write a MediaListen row against an artist who did not perform it. */
  adClipId?: string | null;
  adPlayToken?: string | null;
  artistProfileSlug?: string | null;
  notes?: string | null;
  artworkUrl?: string | null;
  shareUrl?: string | null;
  /* Programme loudness in LUFS, measured in the uploader's browser at upload.
     Null on anything older or unmeasured, which plays at unity. See
     src/lib/track-gain.ts for the playback gain calculation. */
  loudnessLufs?: number | null;
  /** True peak in dBTP. Absent means the track is never boosted — see
   *  resolvePlaybackGain: guessing at headroom is how a boost clips. */
  truePeakDbtp?: number | null;
  radioSource?: RadioSource;
};

export type RepeatMode = 'off' | 'one' | 'all';

const SPEEDS = [1, 1.25, 1.5, 2, 0.75] as const;
const SLEEP_PRESETS = [15, 30, 45, 60] as const; // minutes

type MediaPlayerStableValue = {
  currentTrack: MediaTrack | null;
  canGoBack: boolean;
  canGoForward: boolean;
  queue: MediaTrack[];
  currentIndex: number;
  repeatMode: RepeatMode;
  isShuffle: boolean;
  isMuted: boolean;
  isAutoplay: boolean;
  playbackRate: number;
  sleepMinutes: number | null;
  history: MediaTrack[];
  playTrack: (track: MediaTrack, queue?: MediaTrack[]) => void;
  addToQueue: (track: MediaTrack) => void;
  removeFromQueue: (id: string) => void;
  togglePlayback: () => void;
  playNext: () => void;
  playPrevious: () => void;
  seekTo: (time: number) => void;
  cycleRepeat: () => void;
  toggleShuffle: () => void;
  cycleSpeed: () => void;
  toggleMute: () => void;
  toggleAutoplay: () => void;
  cycleSleepTimer: () => void;
  cancelSleepTimer: () => void;
};

/* Play state changes when the member acts; the clock changes on every
   `timeupdate` (about four times a second while anything plays). They are two
   contexts so that a component reading `isPlaying` does not re-render with the
   clock (2026-09-24, DESIGN_SYNC row 513). Until then `useMediaPlayer()` merged
   both, so the whole shell (the map layer and its pins included) and every
   release row's play button re-rendered on every tick for as long as a track
   played. Read the clock with `useMediaPlayerClock()`, and only in the small
   component that draws it. */
type MediaPlayerStateValue = {
  isPlaying: boolean;
  /** Set when a track's audio failed to load; cleared once anything decodes. */
  playbackError: string | null;
  isBuffering: boolean;
};

type MediaPlayerClockValue = {
  currentTime: number;
  duration: number;
  sleepRemainingSeconds: number | null;
};

type MediaPlayerContextValue = MediaPlayerStableValue & MediaPlayerStateValue;

const MediaPlayerStableCtx = createContext<MediaPlayerStableValue | null>(null);
const MediaPlayerStateCtx = createContext<MediaPlayerStateValue>({
  isPlaying: false, playbackError: null, isBuffering: false
});
const MediaPlayerClockCtx = createContext<MediaPlayerClockValue>({
  currentTime: 0, duration: 0, sleepRemainingSeconds: null
});

type PersistedPlayerState = {
  queue: MediaTrack[];
  currentIndex: number;
  currentTrack: MediaTrack | null;
  repeatMode: RepeatMode;
  isShuffle: boolean;
  playbackRate: number;
  isAutoplay: boolean;
  isMuted: boolean;
};

const STORAGE_KEY = 'ihype-global-media-player';
const DEFAULT_PLAYBACK_GAIN = 0.85;

function persistableTrack({ id, title, artistName, url, mediaId, artistProfileSlug, loudnessLufs, truePeakDbtp, radioSource }: MediaTrack): MediaTrack {
  return { id, title, artistName, url: canonicalArtistAudioUrl(url, mediaId ?? id), mediaId, artistProfileSlug, loudnessLufs, truePeakDbtp, radioSource: readRadioSource(radioSource) };
}

function persistableQueue(queue: MediaTrack[], track: MediaTrack | null) {
  const music = queue.filter(item => !isAdvertisingTrack(item)).map(persistableTrack);
  const currentTrack = track && !isAdvertisingTrack(track) ? persistableTrack(track) : null;
  return { queue: music, currentTrack, currentIndex: currentTrack ? music.findIndex(item => item.id === currentTrack.id) : -1 };
}

/** The absolute URL a media element reports back from `.src` for `url`. */
function resolveMediaUrl(url: string): string {
  try {
    return new URL(url, window.location.href).href;
  } catch {
    return url;
  }
}

function shuffleAfter<T>(arr: T[], fromIndex: number): T[] {
  const head = arr.slice(0, fromIndex + 1);
  const tail = arr.slice(fromIndex + 1);
  for (let i = tail.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [tail[i], tail[j]] = [tail[j], tail[i]];
  }
  return [...head, ...tail];
}

export function MediaPlayerProvider({ children }: { children: ReactNode }) {
  const { data, status } = useSession();
  const account = status === 'authenticated' ? data?.user?.id : undefined;
  return <AccountMediaPlayer key={account ?? 'guest'} account={account}>{children}</AccountMediaPlayer>;
}

function AccountMediaPlayer({ children, account }: { children: ReactNode; account?: string }) {
  const storageKey = account ? `${STORAGE_KEY}:${account}` : null;
  const { data: memberSession, status: memberSessionStatus } = useSession();
  const { t } = useI18n();
  const dataSaving = useDataSavingPlayback();
  const memberId = memberSession?.user?.id;
  const [navigationRecovery, setNavigationRecovery] = useState<unknown>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const loadedTrackId = useRef<string | null>(null);
  const preloadRef = useRef<HTMLAudioElement | null>(null);
  const completedMediaIdsRef = useRef<Set<string>>(new Set());
  const reportedAdClipsRef = useRef<Set<string>>(new Set());
  // A track whose audio fails to load used to do nothing at all: no `error`
  // listener existed, so the UI kept showing "playing", the position never
  // moved, and the queue never advanced. One dead URL silently ended the
  // listening session. These three drive the recovery below.
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [isBuffering, setIsBuffering] = useState(false);
  // Guards against spinning through an entire queue of broken URLs: after
  // this many consecutive failures we stop and surface it instead of
  // skipping forever. Reset by any track that actually starts playing.
  const consecutiveErrorsRef = useRef(0);
  const originalQueueRef = useRef<MediaTrack[]>([]);
  /* Boost — the half a media element cannot do. `HTMLMediaElement.volume` is
     capped at 1, so lifting a quiet track needs a Web Audio GainNode, and
     this graph is built LAZILY: only when a track actually asks for boost, so
     a member who never plays a quiet track never has one.

     THREE THINGS ABOUT THIS GRAPH THAT ARE NOT OPTIONAL.
     (1) `createMediaElementSource` may be called ONCE per element for the
         life of the page, and from then on ALL audio flows through the graph
         — there is no un-routing. `graphRef` is the once-only guard.
     (2) A cross-origin element routed through Web Audio without CORS yields
         SILENCE, not an error. Every audio URL this app plays is relative
         (tracks and covers on /cdn, the placeholder ad clips under /audio),
         and `wiring-guards.test.ts` fails if that stops being true — so the
         graph can never be handed tainted media.
     (3) If anything at all throws, the flag is set and it is never retried.
         The element was never re-routed in that case, so playback continues
         exactly as it did before boost existed. Boost is the feature that is
         allowed to be missing; playback is not. */
  const audioGraphRef = useRef<{ context: AudioContext; gain: GainNode } | null>(null);
  const graphUnavailableRef = useRef(false);
  const autoplayFetchingRef = useRef<AbortController | null>(null);
  const cancelRadioExtension = useCallback(() => { autoplayFetchingRef.current?.abort(); autoplayFetchingRef.current = null; }, []);

  const [queue, setQueue] = useState<MediaTrack[]>([]);
  const [currentIndex, setCurrentIndex] = useState(-1);
  const [currentTrack, setCurrentTrack] = useState<MediaTrack | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [repeatMode, setRepeatModeState] = useState<RepeatMode>('off');
  const [isShuffle, setIsShuffle] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [isAutoplay, setIsAutoplay] = useState(true);
  const [playbackRate, setPlaybackRateState] = useState(1);
  const [history, setHistory] = useState<MediaTrack[]>([]);

  // Sleep timer
  const [sleepMinutes, setSleepMinutes] = useState<number | null>(null);
  const [sleepRemainingSeconds, setSleepRemainingSeconds] = useState<number | null>(null);
  const sleepEndTimeRef = useRef<number | null>(null);

  const toggleMute = useCallback(() => setIsMuted(muted => !muted), []);
  // Pending extension belongs to the exact selected queue, track, and
  // member. Navigation alone preserves them; a new selection or logout does not.
  useLayoutEffect(() => cancelRadioExtension, [currentTrack, queue, memberId, memberSessionStatus, isAutoplay, repeatMode, cancelRadioExtension]);
  const togglePlayback = useCallback(() => {
    cancelRadioExtension();
    if (currentTrack) setIsPlaying(playing => !playing);
  }, [currentTrack, cancelRadioExtension]);

  // ── Keyboard shortcuts ─────────────────────────────────────────────────────
  usePlayerKeyboard(audioRef, {
    togglePlayPause: togglePlayback,
    skipNext: useCallback(() => {
      cancelRadioExtension();
      setQueue(prev => { setCurrentIndex(ci => { const n = ci >= 0 && ci < prev.length - 1 ? ci + 1 : ci; if (n !== ci) { setCurrentTrack(prev[n] ?? null); setIsPlaying(true); } return n; }); return prev; });
    }, [cancelRadioExtension]),
    skipPrevious: useCallback(() => {
      cancelRadioExtension();
      setQueue(prev => { setCurrentIndex(ci => { const p = ci > 0 ? ci - 1 : ci; if (p !== ci) { setCurrentTrack(prev[p] ?? null); setIsPlaying(true); } return p; }); return prev; });
    }, [cancelRadioExtension]),
    toggleMute,
    setCurrentTime: useCallback((time: number) => { cancelRadioExtension(); setCurrentTime(time); }, [cancelRadioExtension]),
  });

  // Unmount the account-specific media graph on a real identity change.
  useLayoutEffect(() => {
    const audio = audioRef.current;
    const preload = preloadRef.current;
    return () => {
      cancelRadioExtension();
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) {
        navigator.mediaSession.metadata = null;
        for (const action of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'seekto'] as const) {
          try { navigator.mediaSession.setActionHandler(action, null); } catch { /* unsupported device action */ }
        }
      }
      for (const element of [audio, preload]) {
        element?.pause();
        element?.removeAttribute('src');
        element?.load();
      }
    };
  }, [cancelRadioExtension]);

  // ── Restore persisted state ────────────────────────────────────────────────
  useEffect(() => {
    if (typeof window === 'undefined') return;
    // Consume on the first document mount, even for malformed or mismatched
    // markers. It cannot become a general resume history on a later visit.
    try {
      const marker = window.sessionStorage.getItem(PLAYER_NAVIGATION_RESCUE_KEY);
      window.sessionStorage.removeItem(PLAYER_NAVIGATION_RESCUE_KEY);
      if (marker) setNavigationRecovery(JSON.parse(marker) as unknown);
    } catch { /* storage unavailable or invalid */ }
    if (!storageKey) return;
    try {
      const raw = window.localStorage.getItem(storageKey);
      // A device-wide legacy preference may be reused, but never legacy
      // tracks or queue entries: their account ownership is unknowable.
      const legacy = raw ? null : window.localStorage.getItem(STORAGE_KEY);
      if (!raw && !legacy) return;
      const p = JSON.parse(raw ?? legacy!) as PersistedPlayerState;
      const music = persistableQueue(raw ? p.queue ?? [] : [], raw ? p.currentTrack ?? null : null);
      setQueue(music.queue);
      setCurrentIndex(music.currentIndex);
      setCurrentTrack(music.currentTrack);
      if (p.repeatMode === 'off' || p.repeatMode === 'one' || p.repeatMode === 'all') setRepeatModeState(p.repeatMode);
      if (typeof p.isShuffle === 'boolean') setIsShuffle(p.isShuffle);
      if (typeof p.playbackRate === 'number' && Number.isFinite(p.playbackRate) && p.playbackRate > 0 && p.playbackRate <= 4) setPlaybackRateState(p.playbackRate);
      if (typeof p.isAutoplay === 'boolean') setIsAutoplay(p.isAutoplay);
      if (typeof p.isMuted === 'boolean') setIsMuted(p.isMuted);
    } catch {
      window.localStorage.removeItem(storageKey);
    }
  }, []);

  // ── Persist state ──────────────────────────────────────────────────────────
  const persistTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined' || !storageKey) return;
    if (persistTimerRef.current) clearTimeout(persistTimerRef.current);
    persistTimerRef.current = setTimeout(() => {
      const payload: PersistedPlayerState = {
        ...persistableQueue(queue, currentTrack),
        repeatMode, isShuffle, playbackRate, isAutoplay, isMuted
      };
      if (storageKey) window.localStorage.setItem(storageKey, JSON.stringify(payload));
    }, 500);
    return () => { if (persistTimerRef.current) clearTimeout(persistTimerRef.current); };
  }, [queue, currentIndex, currentTrack, repeatMode, isShuffle, playbackRate, isAutoplay, isMuted, storageKey]);

  // A hard navigation rescue destroys the audio element itself. The header
  // signals this specific path synchronously, before window.location.assign.
  // Snapshot the existing queue (rather than racing the debounce) and a
  // short-lived seek marker. The marker has no URL, media bytes or credential.
  useEffect(() => {
    const capture = (event: Event) => {
      try {
        window.sessionStorage.removeItem(PLAYER_NAVIGATION_RESCUE_KEY);
        const target: unknown = (event as CustomEvent<unknown>).detail;
        const audio = audioRef.current;
        if (memberSessionStatus !== 'authenticated' || !memberId || !currentTrack?.mediaId ||
            currentTrack.adClipId || !audio || typeof target !== 'string' || !target.startsWith('/app/') ||
            !Number.isFinite(audio.currentTime) || audio.currentTime <= 0 ||
            audio.src !== resolveMediaUrl(currentTrack.url)) return;
        const path = new URL(target, window.location.origin).pathname;
        const payload: PersistedPlayerState = {
          ...persistableQueue(queue, currentTrack),
          repeatMode, isShuffle, playbackRate, isAutoplay, isMuted,
        };
        const marker: PlayerNavigationRecovery = { memberId, trackId: currentTrack.id, path, at: Date.now(), seconds: audio.currentTime };
        if (storageKey) window.localStorage.setItem(storageKey, JSON.stringify(payload));
        window.sessionStorage.setItem(PLAYER_NAVIGATION_RESCUE_KEY, JSON.stringify(marker));
      } catch { /* a storage failure must never prevent the navigation */ }
    };
    window.addEventListener(PLAYER_NAVIGATION_RESCUE_EVENT, capture);
    return () => window.removeEventListener(PLAYER_NAVIGATION_RESCUE_EVENT, capture);
  }, [memberId, memberSessionStatus, currentTrack, queue, currentIndex, repeatMode, isShuffle, playbackRate, isAutoplay, isMuted]);

  /**
   * Build the boost graph, once, on the first track that needs it. Returns
   * null whenever boost cannot be had, which every caller treats as "play it
   * flat" rather than as a failure.
   */
  const ensureAudioGraph = useCallback((): GainNode | null => {
    if (audioGraphRef.current) return audioGraphRef.current.gain;
    if (graphUnavailableRef.current) return null;
    const element = audioRef.current;
    if (!element) return null;
    try {
      const Ctor = window.AudioContext
        ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) throw new Error('no AudioContext');
      const context = new Ctor();
      const source = context.createMediaElementSource(element);
      const gain = context.createGain();
      source.connect(gain);
      gain.connect(context.destination);
      audioGraphRef.current = { context, gain };
      return gain;
    } catch {
      graphUnavailableRef.current = true;
      return null;
    }
  }, []);

  // ── Volume / mute / loudness sync ──────────────────────────────────────────
  useEffect(() => {
    const gain = resolvePlaybackGain(currentTrack ?? {});
    const audio = audioRef.current;
    if (audio) {
      audio.volume = DEFAULT_PLAYBACK_GAIN * gain.elementMultiplier;
      audio.muted = isMuted;
    }

    // Only create the graph once playback starts and the track needs a boost.
    const node = gain.boost > 1 && isPlaying ? ensureAudioGraph() : audioGraphRef.current?.gain;
    if (node) node.gain.value = gain.boost;
  }, [isMuted, currentTrack, isPlaying, ensureAudioGraph]);

  // ── Playback rate sync ─────────────────────────────────────────────────────
  useEffect(() => {
    const a = audioRef.current;
    if (a) a.playbackRate = playbackRate;
  }, [playbackRate]);

  // ── Sleep timer countdown ──────────────────────────────────────────────────
  useEffect(() => {
    if (sleepMinutes === null) {
      sleepEndTimeRef.current = null;
      setSleepRemainingSeconds(null);
      return;
    }
    sleepEndTimeRef.current = Date.now() + sleepMinutes * 60 * 1000;
    setSleepRemainingSeconds(sleepMinutes * 60);
    const interval = setInterval(() => {
      const end = sleepEndTimeRef.current;
      if (!end) { clearInterval(interval); return; }
      const remaining = Math.ceil((end - Date.now()) / 1000);
      if (remaining <= 0) {
        clearInterval(interval);
        setSleepMinutes(null);
        setSleepRemainingSeconds(null);
        sleepEndTimeRef.current = null;
        cancelRadioExtension();
        setIsPlaying(false);
      } else {
        setSleepRemainingSeconds(remaining);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [sleepMinutes, cancelRadioExtension]);

  // ── Preload next track ─────────────────────────────────────────────────────
  useEffect(() => {
    const pre = preloadRef.current;
    if (!pre) return;
    /* A track played outside the loaded queue (a deck card, a crate row)
       leaves the index at -1, and `queue[0]` is then the PREVIOUS queue's
       first track, which this element used to buffer in full with
       preload=auto, unasked, on the member's data plan (row 513). */
    const nextUrl = dataSaving === false && currentIndex >= 0 ? queue[currentIndex + 1]?.url : undefined;
    if (nextUrl && resolveMediaUrl(nextUrl) !== pre.src) {
      pre.src = nextUrl;
      pre.preload = 'auto';
      pre.load();
    } else if (!nextUrl && pre.hasAttribute('src')) {
      // Abort only speculation; the current audio element must never reload.
      pre.removeAttribute('src');
      pre.load();
    }
  }, [currentIndex, queue, dataSaving]);

  // ── Media Session API ──────────────────────────────────────────────────────
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    if (!currentTrack) { navigator.mediaSession.metadata = null; return; }
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title,
      artist: isAdvertisingTrack(currentTrack) ? t('globalMediaPlayer.advertisement', 'Advertisement') : currentTrack.artistName,
      artwork: dataSaving === false && currentTrack.artworkUrl
        ? [
            { src: currentTrack.artworkUrl, sizes: '512x512', type: 'image/jpeg' },
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          ]
        : [{ src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' }],
    });
    navigator.mediaSession.setActionHandler('play', () => { cancelRadioExtension(); setIsPlaying(true); });
    navigator.mediaSession.setActionHandler('pause', () => { cancelRadioExtension(); setIsPlaying(false); });
    navigator.mediaSession.setActionHandler('previoustrack', () => {
      cancelRadioExtension();
      const a = audioRef.current;
      if (a && a.currentTime > 4) { a.currentTime = 0; setCurrentTime(0); return; }
      setQueue(prev => { setCurrentIndex(ci => { const p = ci > 0 ? ci - 1 : ci; if (p !== ci) { setCurrentTrack(prev[p] ?? null); setIsPlaying(true); } return p; }); return prev; });
    });
    navigator.mediaSession.setActionHandler('nexttrack', () => {
      cancelRadioExtension();
      setQueue(prev => { setCurrentIndex(ci => { const n = ci >= 0 && ci < prev.length - 1 ? ci + 1 : ci; if (n !== ci) { setCurrentTrack(prev[n] ?? null); setIsPlaying(true); } return n; }); return prev; });
    });
    navigator.mediaSession.setActionHandler('seekto', (d) => {
      cancelRadioExtension();
      const a = audioRef.current;
      if (a && d.seekTime != null) { a.currentTime = d.seekTime; setCurrentTime(d.seekTime); }
    });
    navigator.mediaSession.setActionHandler('seekforward', (d) => {
      cancelRadioExtension();
      const a = audioRef.current;
      if (a) { a.currentTime = Math.min(a.duration || 0, a.currentTime + (d.seekOffset ?? 10)); setCurrentTime(a.currentTime); }
    });
    navigator.mediaSession.setActionHandler('seekbackward', (d) => {
      cancelRadioExtension();
      const a = audioRef.current;
      if (a) { a.currentTime = Math.max(0, a.currentTime - (d.seekOffset ?? 10)); setCurrentTime(a.currentTime); }
    });
  }, [currentTrack, dataSaving, t, cancelRadioExtension]);

  // ── Track history ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!currentTrack || isAdvertisingTrack(currentTrack)) return;
    setHistory(prev => {
      // Avoid duplicating the most-recent entry when pausing/resuming
      if (prev[0]?.id === currentTrack.id) return prev;
      return [currentTrack, ...prev].slice(0, 30);
    });
  }, [currentTrack]);

  // ── Autoplay radio fetch ───────────────────────────────────────────────────
  function fetchRadioTracks(existingQueue: MediaTrack[], source: RadioSource | undefined) {
    if (autoplayFetchingRef.current) return;
    const excludeIds = [...new Set(existingQueue.flatMap(track => track.mediaId ? [track.mediaId] : []))];
    const origin = readRadioSource(source);
    if (source && !origin) return;
    const url = continuationUrl(origin, excludeIds);
    if (!url) {
      if (origin) setPlaybackError(t('radioContinue.finished', 'Radio queue finished.'));
      return;
    }
    const controller = new AbortController();
    autoplayFetchingRef.current = controller;
    const timer = setTimeout(() => controller.abort(), 15000);
    void fetch(url, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('Radio unavailable');
        const payload = await response.json();
        if (controller.signal.aborted || autoplayFetchingRef.current !== controller) return;
        let page: MediaTrack[];
        if (origin) {
          page = localStationQueue(payload);
          if (page.some(track => track.radioSource?.kind !== origin.kind || track.radioSource.slug !== origin.slug)) throw new Error('Radio source changed');
        } else {
          // Ordinary direct/playlist playback retains its existing general
          // autoplay preference. This is not an explicit ad-supported rotation.
          if (!Array.isArray(payload.tracks)) throw new Error('Invalid radio response');
          page = toQueue(payload.tracks.filter((row: PlayableRow) => !row.adClipId)).map(track => {
            const row = payload.tracks.find((item: PlayableRow) => item.hexId === track.mediaId);
            return { ...track, notes: typeof row?.notes === 'string' ? row.notes : null, shareUrl: track.artistProfileSlug ? `/artists/${track.artistProfileSlug}` : null, radioSource: undefined };
          });
        }
        const extension = appendRadioPage(existingQueue, page);
        if (!extension.length) {
          if (origin) setPlaybackError(t('radioContinue.finished', 'Radio queue finished.'));
          return;
        }
        setQueue([...existingQueue, ...extension]);
        setCurrentIndex(existingQueue.length);
        setCurrentTrack(extension[0]);
        setIsPlaying(true);
      })
      .catch(() => {
        if (origin && autoplayFetchingRef.current === controller) setPlaybackError(t('radioContinue.failed', 'Radio could not continue.'));
      })
      .finally(() => {
        clearTimeout(timer);
        if (autoplayFetchingRef.current === controller) autoplayFetchingRef.current = null;
      });
  }

  // ── Audio event listeners ──────────────────────────────────────────────────
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const syncTime = () => {
      setCurrentTime(audio.currentTime);
      if (typeof navigator !== 'undefined' && 'mediaSession' in navigator && Number.isFinite(audio.duration) && audio.duration > 0) {
        navigator.mediaSession.setPositionState({ duration: audio.duration, playbackRate: audio.playbackRate, position: audio.currentTime });
      }
      if (currentTrack?.mediaId && Number.isFinite(audio.duration) && audio.duration > 0 && audio.currentTime / audio.duration >= 0.9) {
        persistCompletedMediaListen(currentTrack);
      }
    };
    const syncDuration = () => setDuration(audio.duration || 0);
    const syncPlay = () => { setIsPlaying(true); if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) navigator.mediaSession.playbackState = 'playing'; };
    const syncPause = () => { setIsPlaying(false); if (typeof navigator !== 'undefined' && 'mediaSession' in navigator) navigator.mediaSession.playbackState = 'paused'; };

    const onEnded = () => {
      persistCompletedMediaListen(currentTrack);
      setCurrentTime(0);

      if (repeatMode === 'one') {
        audio.currentTime = 0;
        void audio.play().catch(() => setIsPlaying(false));
        return;
      }

      setIsPlaying(false);
      setCurrentIndex(index => {
        const hasNext = index >= 0 && index < queue.length - 1;
        if (hasNext) {
          const next = index + 1;
          setCurrentTrack(queue[next] ?? null);
          setIsPlaying(true);
          return next;
        }
        if (repeatMode === 'all' && queue.length > 0) {
          setCurrentTrack(queue[0] ?? null);
          setIsPlaying(true);
          return 0;
        }
        // Queue exhausted — fetch radio tracks if autoplay is on
        if (isAutoplay) fetchRadioTracks(queue, currentTrack?.radioSource);
        return index;
      });
    };

    // Buffering: without this, a slow start on mobile data is visually
    // identical to a hang.
    const onWaiting = () => setIsBuffering(true);
    const onPlayable = () => {
      setIsBuffering(false);
      // Something actually decoded, so the run of failures is over.
      consecutiveErrorsRef.current = 0;
      setPlaybackError(null);
    };

    // A 404, a CORS rejection, or an undecodable file all land here.
    const onError = () => {
      setIsBuffering(false);
      consecutiveErrorsRef.current += 1;

      const failed = currentTrack?.title;
      setIsPlaying(false);

      // Decision lives in src/lib/player-recovery.ts so it can be unit-tested
      // — skipping forever through a broken queue is as wrong as never
      // skipping at all.
      setCurrentIndex(index => {
        const decision = resolvePlaybackFailure({
          consecutiveErrors: consecutiveErrorsRef.current,
          queueLength: queue.length,
          index,
          repeatMode: currentTrack && isAdvertisingTrack(currentTrack) && repeatMode === 'one' ? 'off' : repeatMode,
        });

        if (decision.action === 'stop') {
          setPlaybackError(
            failed
              ? `Couldn't play "${failed}". The audio file is unavailable.`
              : "Couldn't play this track. The audio file is unavailable."
          );
          return index;
        }

        setPlaybackError(failed ? `Skipped "${failed}" — audio unavailable.` : 'Skipped a track — audio unavailable.');
        // Advance like a natural end, minus the listen credit: a track that
        // never played is not a play.
        setCurrentTrack(queue[decision.nextIndex] ?? null);
        setIsPlaying(true);
        return decision.nextIndex;
      });
    };

    audio.addEventListener('timeupdate', syncTime);
    audio.addEventListener('loadedmetadata', syncDuration);
    audio.addEventListener('play', syncPlay);
    audio.addEventListener('pause', syncPause);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('stalled', onWaiting);
    audio.addEventListener('canplay', onPlayable);
    audio.addEventListener('playing', onPlayable);
    return () => {
      audio.removeEventListener('timeupdate', syncTime);
      audio.removeEventListener('loadedmetadata', syncDuration);
      audio.removeEventListener('play', syncPlay);
      audio.removeEventListener('pause', syncPause);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('stalled', onWaiting);
      audio.removeEventListener('canplay', onPlayable);
      audio.removeEventListener('playing', onPlayable);
    };
  }, [currentTrack, queue, repeatMode, isAutoplay]);

  // ── Playback control ───────────────────────────────────────────────────────
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!currentTrack) {
      loadedTrackId.current = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      setCurrentTime(0);
      setDuration(0);
      return;
    }
    /* `audio.src` reads back the RESOLVED absolute URL, and the deck's cards
       carry a root-relative one (`/api/media/<hexId>`), so comparing the two
       raw was never equal: every pause and resume of a deck card reloaded the
       clip from 0 and fetched it again, and a preloaded next track was never
       reused (row 513). Compare like with like. */
    const wanted = resolveMediaUrl(currentTrack.url);
    const changedTrack = loadedTrackId.current !== currentTrack.id;
    loadedTrackId.current = currentTrack.id;
    if (audio.src !== wanted) {
      const pre = preloadRef.current;
      if (pre && pre.src === wanted && pre.readyState >= 2) {
        audio.src = pre.src;
        audio.currentTime = 0;
      } else {
        audio.src = currentTrack.url;
      }
      audio.load();
      audio.playbackRate = playbackRate;
      setCurrentTime(0);
      setDuration(0); // The previous track's duration is not the new track's clock.
    } else if (changedTrack) {
      // Distinct queue entries can share an audio URL. Start the new entry at
      // its beginning without re-downloading the same bytes or resetting on pause.
      audio.currentTime = 0;
      setCurrentTime(0);
    }
    if (isPlaying) {
      const context = audioGraphRef.current?.context;
      if (context && context.state !== 'running') {
        void context.resume().catch(() => undefined);
      }
      void audio.play().catch(() => {
        if (loadedTrackId.current === currentTrack.id && audio.src === wanted) setIsPlaying(false);
      });
    } else {
      audio.pause();
    }
  }, [currentTrack, isPlaying]);

  // On the rescued destination, restore position once after metadata loads.
  // Never set isPlaying here: the document has changed and the member must
  // choose Play again. New visits, signout, track changes and expiry cannot
  // use this marker.
  useEffect(() => {
    if (!navigationRecovery || memberSessionStatus === 'loading') return;
    const audio = audioRef.current;
    const discard = () => setNavigationRecovery(null);
    if (memberSessionStatus !== 'authenticated' || !memberId || !currentTrack || !audio || isPlaying ||
        !matchesPlayerNavigationRecovery(navigationRecovery, memberId, currentTrack.id, window.location.pathname, Date.now())) {
      discard();
      return;
    }
    let attempts = 0;
    let finished = false;
    // Metadata can precede the actual seekable range. Wait for data/progress
    // and confirm the browser reached the requested position rather than
    // declaring a successful seek simply because assignment did not throw.
    const finish = () => { if (!finished) { finished = true; discard(); } };
    const restore = () => {
      if (finished) return;
      if (audio.src !== resolveMediaUrl(currentTrack.url)) return;
      if (!matchesPlayerNavigationRecovery(navigationRecovery, memberId, currentTrack.id, window.location.pathname, Date.now())) {
        finish();
        return;
      }
      const seconds = recoverySeek(navigationRecovery.seconds, audio.duration);
      if (seconds === null || audio.seeking) return;
      if (Math.abs(audio.currentTime - seconds) < 0.05) {
        setCurrentTime(audio.currentTime);
        finish();
        return;
      }
      let seekable = false;
      for (let index = 0; index < audio.seekable.length; index++) {
        if (audio.seekable.start(index) <= seconds && audio.seekable.end(index) >= seconds &&
            audio.seekable.end(index) > audio.seekable.start(index)) { seekable = true; break; }
      }
      if (!seekable || attempts >= 3) return;
      attempts += 1;
      try { audio.currentTime = seconds; } catch { /* await another media event */ }
    };
    const events = ['loadedmetadata', 'loadeddata', 'durationchange', 'canplay', 'progress', 'seeked'] as const;
    for (const name of events) audio.addEventListener(name, restore);
    audio.addEventListener('error', finish, { once: true });
    const timer = setTimeout(finish, Math.max(0, navigationRecovery.at + PLAYER_NAVIGATION_RECOVERY_MAX_AGE_MS - Date.now()));
    restore();
    return () => {
      clearTimeout(timer);
      for (const name of events) audio.removeEventListener(name, restore);
      audio.removeEventListener('error', finish);
    };
  }, [navigationRecovery, memberId, memberSessionStatus, currentTrack, isPlaying]);

  /* A served receipt is reportable only when the actual active audio advances.
     A play intent, a preloaded ad or a rejected play() spends nothing. Track
     identity and currentSrc guard against stale events on the reused element.
     Keep the existing per-campaign mounted-session and server daily dedup. */
  useEffect(() => {
    const audio = audioRef.current;
    const clipId = currentTrack?.adClipId;
    const playToken = currentTrack?.adPlayToken;
    if (!audio || !currentTrack || !clipId?.startsWith('mkt_') || !playToken || reportedAdClipsRef.current.has(clipId)) return;
    const trackId = currentTrack.id;
    return observeConfirmedAdPlayback(audio, resolveMediaUrl(currentTrack.url),
      () => audioRef.current === audio && loadedTrackId.current === trackId,
      () => {
        if (reportedAdClipsRef.current.has(clipId)) return;
        reportedAdClipsRef.current.add(clipId);
        void fetch('/api/ads/impression', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ playToken })
        }).catch(() => {});
      });
  }, [currentTrack]);

  function persistCompletedMediaListen(track: MediaTrack | null) {
    if (!track?.mediaId || isAdvertisingTrack(track)) return;
    if (completedMediaIdsRef.current.has(track.mediaId)) return;
    completedMediaIdsRef.current.add(track.mediaId);
    void fetch('/api/media-listens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mediaId: track.mediaId, title: track.title, mediaUrl: track.url, artistName: track.artistName, artistProfileSlug: track.artistProfileSlug ?? undefined })
    }).catch(() => {});
  }

  // ── Actions ────────────────────────────────────────────────────────────────
  const playTrack = useCallback((track: MediaTrack, nextQueue?: MediaTrack[]) => {
    cancelRadioExtension();
    setQueue(prev => {
      const resolved = nextQueue ?? prev;
      if (nextQueue) originalQueueRef.current = nextQueue;
      const idx = resolved.findIndex(item => item.id === track.id);
      setCurrentIndex(idx);
      setCurrentTrack(track);
      setIsPlaying(true);
      return resolved;
    });
  }, [cancelRadioExtension]);

  const playNext = useCallback(() => {
    cancelRadioExtension();
    setQueue(prev => {
      setCurrentIndex(ci => {
        const next = ci >= 0 && ci < prev.length - 1 ? ci + 1 : ci;
        if (next !== ci) { setCurrentTrack(prev[next] ?? null); setIsPlaying(true); }
        return next;
      });
      return prev;
    });
  }, [cancelRadioExtension]);

  const playPrevious = useCallback(() => {
    cancelRadioExtension();
    const audio = audioRef.current;
    if (audio && audio.currentTime > 4) { audio.currentTime = 0; setCurrentTime(0); return; }
    setQueue(prev => {
      setCurrentIndex(ci => {
        const p = ci > 0 ? ci - 1 : ci;
        if (p !== ci) { setCurrentTrack(prev[p] ?? null); setIsPlaying(true); }
        return p;
      });
      return prev;
    });
  }, [cancelRadioExtension]);

  const seekTo = useCallback((time: number) => {
    cancelRadioExtension();
    const a = audioRef.current;
    if (!a || !Number.isFinite(time)) return;
    a.currentTime = time;
    setCurrentTime(time);
  }, [cancelRadioExtension]);

  const addToQueue = useCallback((track: MediaTrack) => {
    cancelRadioExtension();
    setQueue(prev => prev.some(t => t.id === track.id) ? prev : [...prev, track]);
  }, [cancelRadioExtension]);

  const removeFromQueue = useCallback((id: string) => {
    cancelRadioExtension();
    setQueue(prev => {
      const idx = prev.findIndex(t => t.id === id);
      if (idx < 0) return prev;
      if (idx < currentIndex) setCurrentIndex(ci => ci - 1);
      return prev.filter(t => t.id !== id);
    });
  }, [currentIndex, cancelRadioExtension]);

  const cycleRepeat = useCallback(() => {
    cancelRadioExtension();
    setRepeatModeState(m => m === 'off' ? 'all' : m === 'all' ? 'one' : 'off');
  }, [cancelRadioExtension]);

  const toggleShuffle = useCallback(() => {
    cancelRadioExtension();
    setIsShuffle(prev => {
      const next = !prev;
      setCurrentIndex(ci => {
        setQueue(q => {
          if (next) {
            originalQueueRef.current = q;
            return shuffleAfter(q, ci);
          }
          const orig = originalQueueRef.current;
          if (!orig.length) return q;
          const played = new Set(q.slice(0, ci + 1).map(t => t.id));
          const remaining = orig.filter(t => !played.has(t.id));
          return [...q.slice(0, ci + 1), ...remaining];
        });
        return ci;
      });
      return next;
    });
  }, [cancelRadioExtension]);

  const cycleSpeed = useCallback(() => {
    setPlaybackRateState(prev => {
      const idx = SPEEDS.indexOf(prev as typeof SPEEDS[number]);
      const next = SPEEDS[(idx + 1) % SPEEDS.length] ?? 1;
      const a = audioRef.current;
      if (a) a.playbackRate = next;
      return next;
    });
  }, []);

  const toggleAutoplay = useCallback(() => { cancelRadioExtension(); setIsAutoplay(v => !v); }, [cancelRadioExtension]);

  const cycleSleepTimer = useCallback(() => {
    setSleepMinutes(prev => {
      if (prev === null) return SLEEP_PRESETS[0];
      const idx = SLEEP_PRESETS.indexOf(prev as typeof SLEEP_PRESETS[number]);
      return idx >= 0 && idx < SLEEP_PRESETS.length - 1 ? SLEEP_PRESETS[idx + 1] : null;
    });
  }, []);

  const cancelSleepTimer = useCallback(() => {
    setSleepMinutes(null);
    setSleepRemainingSeconds(null);
    sleepEndTimeRef.current = null;
  }, []);

  const stableValue = useMemo<MediaPlayerStableValue>(
    () => ({
      currentTrack, canGoBack: currentIndex > 0,
      canGoForward: currentIndex >= 0 && currentIndex < queue.length - 1,
      queue, currentIndex, repeatMode, isShuffle, isMuted, isAutoplay, playbackRate,
      sleepMinutes, history,
      playTrack, addToQueue, removeFromQueue, togglePlayback,
      playNext, playPrevious, seekTo,
      cycleRepeat, toggleShuffle, cycleSpeed, toggleMute, toggleAutoplay,
      cycleSleepTimer, cancelSleepTimer
    }),
    [currentIndex, currentTrack, queue, repeatMode, isShuffle, isMuted, isAutoplay, playbackRate, sleepMinutes, history]
  );

  const stateValue = useMemo<MediaPlayerStateValue>(
    () => ({ isPlaying, playbackError, isBuffering }),
    [isPlaying, playbackError, isBuffering]
  );

  const clockValue = useMemo<MediaPlayerClockValue>(
    () => ({ currentTime, duration, sleepRemainingSeconds }),
    [currentTime, duration, sleepRemainingSeconds]
  );

  return (
    <MediaPlayerStableCtx.Provider value={stableValue}>
      <MediaPlayerStateCtx.Provider value={stateValue}>
      <MediaPlayerClockCtx.Provider value={clockValue}>
        {children}
        {/* crossOrigin is set now rather than later: adding it after launch
            would require the R2/CDN CORS headers to already be right, and
            without it the Web Audio API can never read these buffers (no
            waveforms, no visualisers). It is inert for same-origin media. */}
        <audio crossOrigin="anonymous" preload={dataSaving === false || navigationRecovery ? 'metadata' : 'none'} ref={audioRef} />
        <audio crossOrigin="anonymous" preload={dataSaving === false ? 'auto' : 'none'} ref={preloadRef} style={{ display: 'none' }} />
      </MediaPlayerClockCtx.Provider>
      </MediaPlayerStateCtx.Provider>
    </MediaPlayerStableCtx.Provider>
  );
}

export function useMediaPlayer(): MediaPlayerContextValue {
  const stable = useContext(MediaPlayerStableCtx);
  if (!stable) throw new Error('useMediaPlayer must be used within MediaPlayerProvider');
  const state = useContext(MediaPlayerStateCtx);
  return useMemo(() => ({ ...stable, ...state }), [stable, state]);
}

/** The playback clock. Re-renders its reader on every `timeupdate`, so read it
 *  only in the component that draws the time, never in a surface's root. */
export function useMediaPlayerClock(): MediaPlayerClockValue {
  return useContext(MediaPlayerClockCtx);
}

// ── SVG icons (dock-only) ────────────────────────────────────────────────────
const DkPlay    = () => <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20"/></svg>;
const DkPause   = () => <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/></svg>;
const DkSkipP   = () => <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor"><polygon points="19 4 9 12 19 20"/><rect x="5" y="4" width="2" height="16"/></svg>;
const DkSkipN   = () => <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor"><polygon points="5 4 15 12 5 20"/><rect x="17" y="4" width="2" height="16"/></svg>;
const DkShuffle = () => <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/></svg>;
const DkRepeat  = () => <svg width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}><polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/></svg>;

// Deterministic pseudo-random bar heights per track id — a stable stand-in
// for a real audio-derived waveform, which needs offline analysis we don't
// run today. Same track always renders the same shape.
function seededWaveform(seed: string, bars = 46): number[] {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (Math.imul(h, 31) + seed.charCodeAt(i)) >>> 0;
  const out: number[] = [];
  for (let i = 0; i < bars; i++) {
    h = (Math.imul(h, 1103515245) + 12345) >>> 0;
    out.push(0.22 + ((h >>> 8) % 1000) / 1000 * 0.78);
  }
  return out;
}

function repeatLabel(mode: RepeatMode) {
  if (mode === 'one') return '1';
  if (mode === 'all') return '∞';
  return '';
}

function repeatTitleKey(mode: RepeatMode): [string, string] {
  if (mode === 'off') return ['globalMediaPlayer.repeatOff', 'Repeat off'];
  if (mode === 'all') return ['globalMediaPlayer.repeatAll', 'Repeat all'];
  return ['globalMediaPlayer.repeatOne', 'Repeat one'];
}

function fmtSleep(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = String(seconds % 60).padStart(2, '0');
  return `${m}:${s}`;
}

type DockPanel = 'queue' | 'history' | null;

/**
 * The now-playing pill on the PUBLIC pages — the same object `MmmNowPlaying`
 * draws inside the shell, for the pages outside it (a show page, a kit page,
 * the landing page signed in).
 *
 * (2026-09-23, owner: "do it", on the recommendation. DESIGN_SYNC row 500
 * retired the shell's walnut dock for "a compact pill at the bottom that
 * appears only when a track is loaded and disappears when nothing is. No
 * chrome the rest of the time" and left THIS bar as the one bottom bar in the
 * product — 82px of walnut on every public page, signed in, with or without a
 * track, reading "Nothing playing · Pick a track to start". The two were the
 * same member's player drawn two ways a route apart.)
 *
 * ## What it keeps, all of it pre-existing
 *
 *  - Every capability the bar carried is behind the title: tap it and a sheet
 *    opens ABOVE the pill with the waveform scrubber (keyboard-operable — a
 *    slider that is announced and ignores the arrow keys is the WCAG 2.1.1
 *    failure found on 2026-09-15), shuffle, repeat, mute, speed,
 *    the sleep timer, share, the queue/history panel and the playlist manager.
 *    `PlayerQueuePanel` and `FanPlaylistManager` are mounted by nothing else
 *    (`audit:mounts`), so they render here or nowhere.
 *  - The pill row is art · title/artist · previous · play · next, 44x44 keys,
 *    the transport the shell's pill carries. The status line replaces the
 *    artist name only while something is wrong or loading (`role="status"`).
 *  - `usePlayerKeyboard` still runs in the provider; nothing here changed it.
 *
 * ## What it drops, on purpose
 *
 *  - The "Nothing playing" state. The pill exists while a track is loaded and
 *    not otherwise, which is the rule the shell already follows and the whole
 *    point of the change: no chrome the rest of the time.
 *  - The scroll-settled shrink and the hover marquee: a pill has one height,
 *    and a title that does not fit ellipsises like the shell's.
 *
 * ## Material and geometry
 *
 * Painted by `.site-dock*` in `globals.css` (mmm.css is loaded only under the
 * `/app` layout), from the same `--dock-*` tokens as `.mmm-mini` — iOS's
 * translucent material by default, walnut and brass on the four character
 * themes — with `--ink-on-walnut*` for the ink, which is why the class names
 * changed and the material classes went: `walnut-panel walnut-lip-top` painted
 * the cabinet whatever the theme said. Inside the shell `html.mmm-locked
 * .site-dock { display: none }` still hides it, so a member never sees two
 * pills. `body:has(.site-dock) .site-shell` clears it — and the unconditional
 * `.site-shell { padding-bottom: 82px }` that padded EVERY public page for a
 * dock that might not exist is gone with the bar.
 *
 * The playlist panel used to open BELOW its launcher (`top: calc(100% + …)`),
 * which from a bar pinned to the bottom of the viewport is off-screen; inside
 * the sheet it is a static block, so it is reachable for the first time.
 */
export function SitePlayerDock() {
  const dataSaving = useDataSavingPlayback();
  const { status: sessionStatus } = useSession();
  const { t } = useI18n();
  const { currentTime, duration, sleepRemainingSeconds } = useMediaPlayerClock();
  const {
    currentTrack, isPlaying,
    queue, currentIndex, repeatMode, isShuffle, isMuted, isAutoplay, playbackRate,
    sleepMinutes, history,
    togglePlayback, playNext, playPrevious, seekTo, playTrack,
    removeFromQueue, cycleRepeat, toggleShuffle, cycleSpeed,
    toggleMute, toggleAutoplay, cycleSleepTimer, cancelSleepTimer,
    playbackError, isBuffering
  } = useMediaPlayer();

  const [panel, setPanel] = useState<DockPanel>(null);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const dockTouchStart = useRef<{ x: number; y: number } | null>(null);

  const progress = duration > 0 ? currentTime / duration : 0;
  const fmt = (s: number) => { const sec = Math.floor(s); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; };
  const waveform = useMemo(() => currentTrack ? seededWaveform(currentTrack.id) : [], [currentTrack?.id]);

  const upcomingTracks = queue.slice(currentIndex + 1);
  const rLabel = repeatLabel(repeatMode);

  function togglePanel(p: DockPanel) {
    setPanel(prev => prev === p ? null : p);
  }

  async function shareCurrentTrack() {
    if (!currentTrack || isAdvertisingTrack(currentTrack)) return;
    const url = currentTrack.shareUrl
      ? (currentTrack.shareUrl.startsWith('http') ? currentTrack.shareUrl : window.location.origin + currentTrack.shareUrl)
      : currentTrack.artistProfileSlug
        ? `${window.location.origin}/artists/${currentTrack.artistProfileSlug}`
        : window.location.href;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard denied */ }
  }

  // Playback is an authenticated app feature. Keeping the provider mounted
  // preserves navigation state after sign-in, while the pill itself never
  // appears on the public landing or other signed-out pages — and never while
  // nothing is loaded, which is the rule that makes it a pill and not a bar.
  if (sessionStatus !== 'authenticated' || !currentTrack) return null;

  const initial = (currentTrack.title.trim().charAt(0) || '♪').toUpperCase();
  const toolOn = (on: boolean) => (on ? 'true' : 'false');

  return (
    <div
      className="site-dock"
      data-expanded={expanded}
      role="region"
      aria-label={t('globalMediaPlayer.mediaPlayerRegion', 'Media player')}
      style={{ '--dock-progress': `${Math.round(progress * 1000) / 10}%` } as React.CSSProperties}
    >
      {expanded && (
        <div className="site-dock-sheet" id="site-dock-sheet">
          <div className="site-dock-scrub">
            <span className="site-dock-time">{fmt(currentTime)}</span>
            {/* A slider that is focusable and announced but ignores the arrow
                keys is a WCAG 2.1.1 failure that axe cannot see: it checks the
                role's required attributes, which were all present, and has no
                way to know the key handler is missing. Found by a static pass,
                2026-09-15. `aria-valuemin`/`-valuemax` are stated rather than
                left to default so `aria-valuetext` reads against a real range. */}
            <div
              className="site-dock-waveform"
              role="slider"
              aria-label={t('globalMediaPlayer.playbackPosition', 'Playback position')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(progress * 100)}
              aria-valuetext={`${fmt(currentTime)} / ${fmt(duration)}`}
              tabIndex={0}
              onClick={e => { const r = e.currentTarget.getBoundingClientRect(); seekTo(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration); }}
              onKeyDown={e => {
                if (!duration) return;
                const step = e.shiftKey ? 30 : 5;
                const to = (secs: number) => { e.preventDefault(); seekTo(Math.max(0, Math.min(duration, secs))); };
                if (e.key === 'ArrowRight' || e.key === 'ArrowUp') to(currentTime + step);
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') to(currentTime - step);
                else if (e.key === 'Home') to(0);
                else if (e.key === 'End') to(duration);
                else if (e.key === 'PageUp') to(currentTime + 60);
                else if (e.key === 'PageDown') to(currentTime - 60);
              }}
            >
              {waveform.map((h, i) => (
                <span
                  key={i}
                  className="site-dock-wave-bar"
                  data-played={i / waveform.length <= progress}
                  style={{ height: `${h * 100}%` }}
                />
              ))}
            </div>
            <span className="site-dock-time">{fmt(duration)}</span>
          </div>

          <div className="site-dock-tools">
            <button className="site-dock-tool" data-on={toolOn(isShuffle)} onClick={toggleShuffle} aria-pressed={isShuffle} aria-label={t('globalMediaPlayer.toggleShuffle', 'Toggle shuffle')} title={t('globalMediaPlayer.shuffle', 'Shuffle')} type="button">
              <DkShuffle />
            </button>
            <button className="site-dock-tool" data-on={toolOn(repeatMode !== 'off')} onClick={cycleRepeat} aria-label={t('globalMediaPlayer.cycleRepeat', 'Cycle repeat')} title={t(...repeatTitleKey(repeatMode))} type="button">
              <DkRepeat />
              {rLabel && <span className="site-dock-tool-badge">{rLabel}</span>}
            </button>
            <button className="site-dock-tool" data-on={toolOn(!isMuted)} onClick={toggleMute} aria-pressed={isMuted} aria-label={isMuted ? t('globalMediaPlayer.unmute', 'Unmute') : t('globalMediaPlayer.mute', 'Mute')} title={isMuted ? t('globalMediaPlayer.unmuteShortcut', 'Unmute (M)') : t('globalMediaPlayer.muteShortcut', 'Mute (M)')} type="button">
              {isMuted ? '⊘' : '◂))'}
            </button>
            <button className="site-dock-tool site-dock-tool-text" data-on={toolOn(playbackRate !== 1)} onClick={cycleSpeed} aria-label={t('globalMediaPlayer.cycleSpeed', 'Cycle speed')} title={t('globalMediaPlayer.playbackSpeed', 'Playback speed')} type="button">
              {playbackRate}×
            </button>
            <button className="site-dock-tool site-dock-tool-text" data-on={toolOn(sleepMinutes !== null)} onClick={sleepMinutes !== null ? cancelSleepTimer : cycleSleepTimer}
              aria-label={t('globalMediaPlayer.sleepTimer', 'Sleep timer')} title={sleepMinutes ? `${t('globalMediaPlayer.sleepIn', 'Sleep in')} ${sleepRemainingSeconds !== null ? fmtSleep(sleepRemainingSeconds) : '—'} — ${t('globalMediaPlayer.clickToCancel', 'click to cancel')}` : t('globalMediaPlayer.sleepTimer', 'Sleep timer')} type="button">
              {sleepMinutes !== null && sleepRemainingSeconds !== null ? fmtSleep(sleepRemainingSeconds) : '☾'}
            </button>
            {!isAdvertisingTrack(currentTrack) && <button className="site-dock-tool" data-on={toolOn(copied)} onClick={shareCurrentTrack} aria-label={t('globalMediaPlayer.shareTrack', 'Share track')} title={t('globalMediaPlayer.copyTrackLink', 'Copy track link')} type="button">
              {copied ? '✓' : '⬆'}
            </button>}
            <button className="site-dock-tool" data-on={toolOn(panel !== null)} onClick={() => togglePanel('queue')} aria-expanded={panel !== null} aria-label={t('globalMediaPlayer.toggleQueue', 'Toggle queue')} title={t('globalMediaPlayer.queueAndHistory', 'Queue & history')} type="button">
              ≡
              {upcomingTracks.length > 0 && <span className="site-dock-tool-badge site-dock-tool-count">{upcomingTracks.length}</span>}
            </button>
            {!isAdvertisingTrack(currentTrack) && <FanPlaylistManager currentTrack={currentTrack} playTrack={playTrack} />}
          </div>

          {!isAdvertisingTrack(currentTrack) && <TrackLyrics key={currentTrack.mediaId ?? currentTrack.id} mediaId={currentTrack.mediaId ?? currentTrack.id} currentTime={currentTime} onSeek={seekTo} />}

          <PlayerQueuePanel
            panel={panel}
            setPanel={setPanel}
            upcomingTracks={upcomingTracks}
            history={history}
            isAutoplay={isAutoplay}
            toggleAutoplay={toggleAutoplay}
            playTrack={playTrack}
            removeFromQueue={removeFromQueue}
            queue={queue}
          />
        </div>
      )}

      <div className="site-dock-pill"
        onTouchStart={event => { const touch = event.touches[0]; if (touch) dockTouchStart.current = { x: touch.clientX, y: touch.clientY }; }}
        onTouchEnd={event => {
          const start = dockTouchStart.current;
          dockTouchStart.current = null;
          const touch = event.changedTouches[0];
          if (!start || !touch) return;
          const dx = touch.clientX - start.x;
          const dy = touch.clientY - start.y;
          if (Math.abs(dy) > 50 && Math.abs(dy) > Math.abs(dx) * 1.5) setExpanded(Math.sign(dy) === -1);
        }}>

        <button
          className="site-dock-open"
          onClick={() => setExpanded(v => !v)}
          aria-expanded={expanded}
          aria-controls={expanded ? 'site-dock-sheet' : undefined}
          aria-label={`${isAdvertisingTrack(currentTrack) ? `${t('globalMediaPlayer.advertisement', 'Advertisement')}: ${currentTrack.title}. ` : ''}${expanded ? t('globalMediaPlayer.collapsePlayerControls', 'Collapse player controls') : t('globalMediaPlayer.expandPlayerControls', 'Expand player controls')}`}
          type="button"
        >
          <span className="site-dock-art">
            {dataSaving === false && currentTrack.artworkUrl
              ? <Image src={currentTrack.artworkUrl} alt="" fill sizes="44px" style={{ objectFit: 'cover' }} />
              : <span aria-hidden="true">{initial}</span>}
          </span>
          <span className="site-dock-meta">
            <span className="site-dock-title">{isAdvertisingTrack(currentTrack) ? `${t('globalMediaPlayer.advertisement', 'Advertisement')}: ` : ''}{currentTrack.title}</span>
            {/* The status line replaces the artist name only while something
                is actually wrong or loading — an unheard error is the same bug
                as no error handling at all. role="status" so screen readers
                announce it without stealing focus. */}
            {playbackError ? (
              <span className="site-dock-artist site-dock-error" role="status">{playbackError}</span>
            ) : isBuffering ? (
              <span className="site-dock-artist" role="status">{t('globalMediaPlayer.buffering', 'Buffering…')}</span>
            ) : (
              <span className="site-dock-artist">{currentTrack.artistName}</span>
            )}
          </span>
        </button>
        <button className="site-dock-key" type="button"
          aria-label={t('globalMediaPlayer.toggleQueue', 'Toggle queue')}
          onClick={() => { setExpanded(true); setPanel(previous => expanded && previous === 'queue' ? null : 'queue'); }}>
          ≡ {upcomingTracks.length > 0 && <span>{upcomingTracks.length}</span>}
        </button>
        <div className="site-dock-transport">
          <button className="site-dock-key" onClick={playPrevious} aria-label={t('globalMediaPlayer.previous', 'Previous')} type="button"><DkSkipP /></button>
          <button className="site-dock-key" data-lit={isPlaying} onClick={togglePlayback} aria-pressed={isPlaying} aria-label={isPlaying ? t('globalMediaPlayer.pause', 'Pause') : t('globalMediaPlayer.play', 'Play')} type="button">
            {isPlaying ? <DkPause /> : <DkPlay />}
          </button>
          <button className="site-dock-key" onClick={playNext} aria-label={t('globalMediaPlayer.next', 'Next')} type="button"><DkSkipN /></button>
        </div>
        {/* Position cue while the sheet (and its scrubber) is closed. Decorative
            and aria-hidden: the keyboard-operable slider is the waveform above,
            and announcing one value twice is worse than not announcing it here. */}
        {!expanded && <span aria-hidden="true" className="site-dock-hairline" />}
      </div>
    </div>
  );
}
