'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useMediaPlayer } from '@/components/GlobalMediaPlayer';
import { useI18n } from '@/components/I18nProvider';
import { localStationQueue } from '@/lib/mmm-play';
import './artist-radio.css';

/** Deliberate radio action separate from direct Play. Preserve the currently
 * audible queue until the selected artist's actual rotation is ready. */
export function ArtistRadioButton({ slug, track }: { slug: string; track?: string }) {
  const { t } = useI18n();
  const { currentTrack, playTrack } = useMediaPlayer();
  const { data: session, status: sessionStatus } = useSession();
  const memberId = session?.user?.id;
  const [status, setStatus] = useState<'idle' | 'loading' | 'empty' | 'failed'>('idle');
  const pending = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setStatus('idle');
    return () => { pending.current?.abort(); pending.current = null; };
  }, [memberId, sessionStatus, currentTrack?.id, slug, track]);
  const start = async () => {
    if (pending.current || sessionStatus !== 'authenticated' || !memberId) return;
    const controller = new AbortController();
    pending.current = controller;
    const timer = setTimeout(() => controller.abort(), 15_000);
    setStatus('loading');
    try {
      const params = new URLSearchParams({ artist: slug, ...(track ? { track } : {}) });
      const response = await fetch(`/api/radio/artist?${params}`, { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('Artist radio unavailable');
      const queue = localStationQueue(await response.json());
      if (pending.current !== controller) return;
      if (controller.signal.aborted) throw new Error('Artist radio timed out');
      if (!queue.length) setStatus('empty');
      else { setStatus('idle'); playTrack(queue[0], queue); }
    } catch {
      if (pending.current === controller) setStatus('failed');
    } finally {
      clearTimeout(timer);
      if (pending.current === controller) pending.current = null;
    }
  };
  return <div className="artist-radio-action">
    <button type="button" className="profile-quick-play" disabled={status === 'loading'} aria-busy={status === 'loading'} onClick={() => void start()}>
      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <circle cx="12" cy="12" r="2"/><path d="M7.8 7.8a6 6 0 0 0 0 8.4m8.4-8.4a6 6 0 0 1 0 8.4M4.3 4.3a11 11 0 0 0 0 15.4m15.4-15.4a11 11 0 0 1 0 15.4"/>
      </svg>
      {status === 'loading' ? t('mmmMusic.loading', 'Loading…') : t('artistRadio.play', 'Artist radio')}
    </button>
    {status === 'empty' && <p role="status">{t('artistRadio.empty', 'No playable artist radio tracks yet.')}</p>}
    {status === 'failed' && <p role="status">{t('artistRadio.failed', 'Artist radio could not be loaded. Try again.')}</p>}
  </div>;
}
