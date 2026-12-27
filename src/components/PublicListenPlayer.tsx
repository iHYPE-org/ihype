'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useI18n } from '@/components/I18nProvider';
import { PublicShareButton } from '@/components/PublicShareButton';
import { publicListenJoinPath } from '@/lib/public-listen-paths';

type Track = { hexId: string; title: string; artist: string; artistSlug: string; artwork: string | null };
/** One native audio element, no src until a visitor deliberately presses Play.
 * No queue, autoplay or preloading; on ending, wait for another deliberate tap.
 * This is the direct public artist release, not a radio station. */
export function PublicListenPlayer({ tracks, selectedHex }: { tracks: Track[]; selectedHex?: string }) {
  const { t } = useI18n();
  const audio = useRef<HTMLAudioElement>(null);
  const attempt = useRef(0);
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); return () => { attempt.current += 1; }; }, []);
  const [selected, setSelected] = useState<Track | null>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  function play(track: Track) {
    const element = audio.current;
    if (!ready || !element) return;
    if (selected?.hexId === track.hexId && !element.paused) { element.pause(); return; }
    const request = ++attempt.current;
    setFailed(false);
    if (selected?.hexId !== track.hexId || element.error) {
      element.src = '/api/public-media/' + encodeURIComponent(track.hexId) + '?source=listen';
      setSelected(track);
    }
    // Still inside the gesture on mobile web; no network or state effect in
    // between the tap and .play().
    void element.play().catch(() => { if (attempt.current === request) { setFailed(true); setPlaying(false); } });
  }
  return <>
    {!ready && <p role="status">{t('mmmMusic.loading', 'Loading…')}</p>}
    <ul className="public-listen-tracks" aria-busy={!ready}>
      {tracks.map(track => <li key={track.hexId} data-shared-track={track.hexId === selectedHex || undefined}>
        <button className="public-listen-play" type="button" disabled={!ready} onClick={() => play(track)} aria-label={(playing && selected?.hexId === track.hexId ? t('globalMediaPlayer.pause', 'Pause') : t('globalMediaPlayer.play', 'Play')) + ' ' + track.title + ' · ' + track.artist}>
          {track.artwork
            ? <img src={track.artwork} alt="" loading="lazy" width={52} height={52} />
            : <span className="public-listen-art" aria-hidden="true">♪</span>}
          <span className="public-listen-track-label"><strong>{track.title}</strong><small>{track.artist}</small></span>
          <span className="public-listen-play-icon" aria-hidden="true">{playing && selected?.hexId === track.hexId ? 'Ⅱ' : '▶︎'}</span>
        </button>
        <div className="public-listen-track-links">
          <Link className="public-listen-action" href={`/site/${track.artistSlug}`} prefetch={false}>{t('publicListen.artist', 'Artist page')}</Link>
          <Link className="public-listen-action" href={publicListenJoinPath('/app/artists/' + track.artistSlug)} prefetch={false}>{t('publicListen.joinHype', 'Join to HYPE & follow')}</Link>
          <PublicShareButton path={'/listen-first?track=' + track.hexId} title={track.title} />
        </div>
      </li>)}
    </ul>
    <div className="public-listen-player" hidden={!selected}>
      {selected && <div className="public-listen-playing"><strong>{selected.title}</strong> <span>{selected.artist}</span></div>}
      <audio ref={audio} controls preload="none" aria-label={selected?.title ?? t('publicListen.tracks', 'Listen to a track')}
        onPlay={() => { setFailed(false); setPlaying(true); }} onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)} onError={() => { setFailed(true); setPlaying(false); }} />
      {failed && <p role="status">{t('siteMusicPlayer.playbackError', 'Playback could not start. Try again or choose another track.')}</p>}
    </div>
  </>;
}
