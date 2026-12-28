'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { TrackLyrics } from '@/components/TrackLyrics';
import { SiteQuickDock } from '@/components/SiteQuickDock';
import { publicTrackAnchor } from '@/lib/public-share';

type Track = { hexId: string; title: string; artworkUrl: string | null };

/** A single audio element keeps the public site's queue and controls in sync. */
export function SiteMusicPlayer({ tracks, quickActions, privatePreview = false }: { tracks: Track[]; privatePreview?: boolean; quickActions: { hype: boolean; shows: boolean; tickets: boolean; contact: boolean } }) {
  const { t } = useI18n();
  const queueId = useId();
  const [index, setIndex] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [playbackError, setPlaybackError] = useState(false);
  const audio = useRef<HTMLAudioElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const pendingPlay = useRef(false);
  useEffect(() => {
    if (!pendingPlay.current) return;
    pendingPlay.current = false;
    void audio.current?.play().catch(() => { setPlaying(false); setPlaybackError(true); });
  }, [index]);
  const track = tracks[index];
  if (!track) return null;
  function select(next: number) {
    if (next < 0 || next >= tracks.length) return;
    setPlaybackError(false);
    if (next === index) { void audio.current?.play().catch(() => { setPlaying(false); setPlaybackError(true); }); return; }
    pendingPlay.current = true;
    setCurrentTime(0);
    setIndex(next);
  }
  return <>
    <div className="ih-site-track-list">
      {tracks.map((item, i) => <button className="ih-site-music-card" id={publicTrackAnchor(item.hexId) ?? undefined} type="button" key={item.hexId}
        aria-label={`${t('globalMediaPlayer.play', 'Play')} ${item.title}`} onClick={() => select(i)}>
        {item.artworkUrl ? <img src={item.artworkUrl} alt="" loading="lazy" /> : <span className="ih-site-music-placeholder" aria-hidden="true">♪</span>}
        <span><strong>{item.title}</strong><small>{i === index && playing ? t('siteMusicPlayer.nowPlaying', 'Now playing') : t('siteMusicPlayer.playTrack', 'Play track')} ▶︎</small></span>
      </button>)}
    </div>
    <div className="ih-site-bottom-player">
      <button className="ih-site-player-title" type="button" aria-expanded={expanded} aria-controls={queueId} onClick={() => setExpanded(value => !value)} onTouchStart={event => { const touch = event.touches[0]; start.current = touch ? { x: touch.clientX, y: touch.clientY } : null; }}
      onTouchEnd={event => { const touch = event.changedTouches[0]; const origin = start.current; start.current = null; if (!origin || !touch) return; const dy = touch.clientY - origin.y; const dx = touch.clientX - origin.x; if (Math.abs(dy) > 60 && Math.abs(dy) > Math.abs(dx) * 1.5) setExpanded(Math.sign(dy) === -1); }}>
        {track.artworkUrl && <img src={track.artworkUrl} alt="" />}<span><small>{playing ? t('siteMusicPlayer.nowPlaying', 'Now playing') : t('siteMusicPlayer.selectedTrack', 'Selected track')} · {expanded ? t('siteMusicPlayer.close', 'Close') : t('siteMusicPlayer.open', 'Open player')}</small><strong>{track.title}</strong></span>
      </button>
      <audio ref={audio} controls preload="none" src={privatePreview ? `/api/media/${track.hexId}` : `/api/public-media/${track.hexId}`} aria-label={`${t('globalMediaPlayer.play', 'Play')} ${track.title}`}
        onTimeUpdate={event => setCurrentTime(event.currentTarget.currentTime)} onPlay={() => { setPlaybackError(false); setPlaying(true); }} onError={() => { setPlaying(false); setPlaybackError(true); }} onPause={() => setPlaying(false)} onEnded={() => { if (index + 1 < tracks.length) select(index + 1); else setPlaying(false); }}
        />
      {playbackError && <p role="status" className="ih-site-player-error">{t('siteMusicPlayer.playbackError', 'Playback could not start. Try again or choose another track.')}</p>}
      <div id={queueId} className="ih-site-player-queue" hidden={!expanded}>
        {track.artworkUrl && <img className="ih-site-player-cover" src={track.artworkUrl} alt="" />}
        {expanded && <TrackLyrics key={track.hexId} mediaId={track.hexId} currentTime={currentTime} onSeek={seconds => { if (audio.current) audio.current.currentTime = seconds; }} />}
        <div className="ih-site-player-navigation"><button type="button" disabled={index === 0} onClick={() => select(index - 1)}>{t('siteMusicPlayer.previous', 'Previous track')}</button><button type="button" disabled={index === tracks.length - 1} onClick={() => select(index + 1)}>{t('siteMusicPlayer.next', 'Next track')}</button></div>
        <strong>{t('siteMusicPlayer.queue', 'Playing queue')}</strong>
        <ol>{tracks.map((item, i) => <li key={item.hexId}><button type="button" aria-current={i === index ? 'true' : undefined} onClick={() => select(i)}>{item.title}{i === index ? ` · ${t('siteMusicPlayer.nowPlaying', 'Now playing')}` : ''}</button></li>)}</ol>
      </div>
      <SiteQuickDock {...quickActions} />
    </div>
  </>;
}
