'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { activeLyricIndex, parseTrackLyrics } from '@/lib/track-lyrics';
import './track-lyrics.css';

export function TrackLyrics({ mediaId, currentTime, onSeek }: {
  mediaId: string; currentTime: number; onSeek: (seconds: number) => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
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

  if (!parsed?.text) return null;
  return (
    <details className="track-lyrics" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{t('trackLyrics.title', 'Lyrics')}</summary>
      {parsed.cues.length ? (
        <ol className="track-lyrics-lines" ref={list}>
          {parsed.cues.map((cue, index) => (
            <li key={cue.seconds}>
              <button aria-current={index === active ? 'true' : undefined} onClick={() => onSeek(cue.seconds)} type="button">
                {cue.text}
              </button>
            </li>
          ))}
        </ol>
      ) : <p className="track-lyrics-lines">{parsed.text}</p>}
    </details>
  );
}
