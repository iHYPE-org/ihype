'use client';

import { useEffect, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useMediaPlayer } from '@/components/GlobalMediaPlayer';
import { useI18n } from '@/components/I18nProvider';
import { MmmShelf } from './MmmShelf';
import { toQueue, type PlayableRow } from '@/lib/mmm-play';

type Artist = { id: string; slug: string; name: string; city: string | null };
type Result<T> = { rows: T[]; state: 'loading' | 'ready' | 'error' };

function usePrivateRows<T>(path: string, field: string, open: boolean) {
  const [result, setResult] = useState<Result<T>>({ rows: [], state: 'loading' });
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setResult({ rows: [], state: 'loading' });
    void fetch(path, { signal: controller.signal, cache: 'no-store' }).then(async response => {
      if (!response.ok) throw new Error('read');
      const body = await response.json();
      if (!Array.isArray(body[field])) throw new Error('read');
      if (!controller.signal.aborted) setResult({ rows: body[field], state: 'ready' });
    }).catch(() => { if (!controller.signal.aborted) setResult({ rows: [], state: 'error' }); });
    return () => controller.abort();
  }, [path, field, open]);
  return result;
}

function PrivateLibraryExtras() {
  const { t } = useI18n();
  const { currentTrack, togglePlayback, isPlaying, playTrack } = useMediaPlayer();
  const [open, setOpen] = useState(false);
  const followed = usePrivateRows<Artist>('/api/follow/library', 'artists', open);
  const recent = usePrivateRows<PlayableRow>('/api/media-listens', 'recents', open);
  const queue = toQueue(recent.rows);
  return <details className="mmm-library-extras" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('mmmLibrary.more', 'Following & listening history')}</summary>
    {open && <>
      {followed.state === 'loading' ? <p role="status">{t('mmmFullPlayer.loading', 'Loading…')}</p> : followed.state === 'error' ? <p role="status">{t('mmmLibrary.followFailed', 'Following could not be loaded.')}</p>
        : followed.rows.length ? <MmmShelf heading={t('mmmLibrary.followed', 'Followed artists')} tiles={followed.rows.map(artist => ({ id: artist.id, title: artist.name, sub: artist.city, href: `/app/artists/${encodeURIComponent(artist.slug)}` }))} />
          : <p>{t('mmmLibrary.noFollows', 'No followed artists yet.')}</p>}
      {recent.state === 'loading' ? <p role="status">{t('mmmFullPlayer.loading', 'Loading…')}</p> : recent.state === 'error' ? <p role="status">{t('mmmLibrary.historyFailed', 'Listening history could not be loaded.')}</p>
        : <>
          {queue.length > 0 && <MmmShelf heading={t('mmmLibrary.recent', 'Recently played')} tiles={queue.map((entry, index) => ({
            id: entry.id, title: entry.title, sub: entry.artistName, artworkUrl: entry.artworkUrl,
            active: currentTrack?.id === entry.id,
            actionLabel: currentTrack?.id === entry.id && isPlaying ? t('mmmMusic.pause', 'Pause') : t('mmmMusic.play', 'Play'),
            onSelect: () => currentTrack?.id === entry.id ? togglePlayback() : playTrack(entry, queue.slice(index).concat(queue.slice(0, index))),
          }))} />}
          {recent.rows.filter(row => !toQueue([row]).length).map(row => <p key={row.id ?? row.hexId}>{row.title} · {t('mmmMusic.audioUnavailable', 'Audio unavailable')}</p>)}
          {!recent.rows.length && <p>{t('mmmLibrary.noHistory', 'No completed listens yet.')}</p>}
        </>}
    </>}
  </details>;
}

/** The keyed read is discarded on a session change, never persisted in the shared tab cache. */
export function LibraryExtras() {
  const { data: session } = useSession();
  return session?.user?.id ? <PrivateLibraryExtras key={session.user.id} /> : null;
}
