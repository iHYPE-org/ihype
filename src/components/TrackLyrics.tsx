'use client';

import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { activeLyricIndex, parseTrackLyrics } from '@/lib/track-lyrics';
import './track-lyrics.css';

export function TrackLyrics({ mediaId, currentTime, onSeek, cover }: {
  mediaId: string; currentTime: number; onSeek: (seconds: number) => void; cover?: ReactNode;
}) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const lyricsId = useId();
  const list = useRef<HTMLOListElement>(null);
  const parsed = useMemo(() => parseTrackLyrics(text), [text]);
  const active = parsed ? activeLyricIndex(parsed.cues, currentTime) : -1;

  useEffect(() => {
    if (!/^0x[0-9a-f]+$/i.test(mediaId)) return;
    const controller = new AbortController();
    void fetch(`/api/media/${encodeURIComponent(mediaId)}/lyrics`, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const data = await response.json() as { lyrics?: string | null };
        if (!controller.signal.aborted) setText(typeof data.lyrics === 'string' ? data.lyrics : '');
      })
      .catch(() => {});
    return () => controller.abort();
  }, [mediaId]);

  useEffect(() => {
    const scroll = list.current;
    const line = scroll?.children.item(active) as HTMLElement | null | undefined;
    if (open && scroll) scroll.scrollTop = line ? line.offsetTop - scroll.clientHeight / 3 : 0;
  }, [active, open]);

  if (!parsed?.text) return cover ?? null;

  const lines = parsed.cues.length ? (
    <ol className="track-lyrics-lines" ref={list}>
      {parsed.cues.map((cue, index) => (
        <li key={cue.seconds} data-played={index < active ? true : undefined}>
          <button aria-current={index === active ? 'true' : undefined} onClick={() => onSeek(cue.seconds)} type="button">
            {cue.text}
          </button>
        </li>
      ))}
    </ol>
  ) : <p className="track-lyrics-lines" tabIndex={cover ? 0 : undefined}>{parsed.text}</p>;

  if (cover) {
    return (
      <div className="track-lyrics-switch" data-open={open}>
        <button
          aria-controls={lyricsId}
          aria-expanded={open}
          className="track-lyrics-toggle"
          onClick={() => setOpen(!open)}
          type="button"
        >
          {open ? t('trackLyrics.showCover', 'Show cover art') : (
            <>
              {cover}
              <span className="track-lyrics-label">{t('trackLyrics.showLyrics', 'Show lyrics')}</span>
            </>
          )}
        </button>
        <div className="track-lyrics-large" hidden={!open} id={lyricsId}>
          {open && lines}
        </div>
      </div>
    );
  }

  return (
    <details className="track-lyrics" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t('trackLyrics.title', 'Lyrics')}</summary>
      {lines}
    </details>
  );
}
