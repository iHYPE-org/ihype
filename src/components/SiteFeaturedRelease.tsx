'use client';

import { useEffect, useRef, useState } from 'react';
import { useI18n } from '@/components/I18nProvider';
import type { SiteConfig } from '@/lib/profile-site';

function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

export function SiteFeaturedRelease({ track, layout, date, privatePreview = false }: {
  track: { hexId: string; title: string; artworkUrl: string | null };
  layout: SiteConfig['moduleLayouts']['release'];
  date?: string;
  privatePreview?: boolean;
}) {
  const { t } = useI18n();
  const audio = useRef<HTMLAudioElement>(null);
  const [enhanced, setEnhanced] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => setEnhanced(true), []);

  async function toggle() {
    const player = audio.current;
    if (!player) return;
    if (!player.paused) {
      player.pause();
      return;
    }
    try {
      setFailed(false);
      await player.play();
    } catch {
      setFailed(true);
    }
  }

  return (
    <div className="ih-site-release" data-layout={layout}>
      <div className="ih-site-release-art" aria-hidden="true">
        {track.artworkUrl ? <img src={track.artworkUrl} alt="" loading="lazy" /> : <span>♪</span>}
      </div>
      <div className="ih-site-release-body">
        <strong>{track.title}</strong>
        {date && <small>{date}</small>}
        <audio ref={audio} controls={!enhanced} preload="none" src={privatePreview ? `/api/media/${track.hexId}` : `/api/public-media/${track.hexId}`} aria-label={track.title}
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
          onLoadedMetadata={event => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
          onDurationChange={event => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
          onTimeUpdate={event => setPosition(event.currentTarget.currentTime)} onError={() => setFailed(true)} />
        {enhanced && (
          <div className="ih-site-release-controls">
            <button className="ih-site-button" type="button" onClick={() => void toggle()}>
              {playing ? t('siteRelease.pause', 'Pause {title}').replace('{title}', track.title)
                : t('siteRelease.play', 'Play {title}').replace('{title}', track.title)}
            </button>
            {duration > 0 && <input type="range" min={0} max={duration} step={0.1} value={Math.min(position, duration)}
              aria-label={t('siteRelease.playbackPosition', 'Playback position')}
              aria-valuetext={`${clock(position)} / ${clock(duration)}`}
              onChange={event => {
                if (!audio.current) return;
                audio.current.currentTime = Number(event.target.value);
                setPosition(audio.current.currentTime);
              }} />}
            {failed && <p role="status">{t('siteRelease.playbackFailed', 'Playback could not start. Try again.')}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
