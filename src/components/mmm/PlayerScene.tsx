'use client';

import { useSession } from 'next-auth/react';
import { useEffect, useState } from 'react';
import { FollowButton } from '@/components/FollowButton';
import { useI18n } from '@/components/I18nProvider';
import { formatDoorTime } from '@/lib/format-locale';

type Scene = { artist: { id: string; name: string; canFollow: boolean } | null; shows: { slug: string; title: string; startsAt: string; timeZone: string | null; venueProfile: { name: string } | null }[] };

function MemberPlayerScene({ mediaId }: { mediaId: string }) {
  const { t, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [scene, setScene] = useState<Scene | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setFailed(false); setScene(null);
    void fetch(`/api/media/${encodeURIComponent(mediaId)}/player-scene`, { signal: controller.signal, cache: 'no-store' })
      .then(async response => { if (!response.ok) throw new Error('scene'); return response.json() as Promise<Scene>; })
      .then(value => { if (!controller.signal.aborted) setScene(value); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [mediaId, open, retry]);
  return <details className="mmm-player-scene" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('mmmPlayerScene.title', 'Artist & upcoming shows')}</summary>
    {open && <>
      {failed ? <><p role="status">{t('mmmPlayerScene.failed', 'Artist details could not be loaded.')}</p><button type="button" className="mmm-data-saving-action" onClick={() => setRetry(v => v + 1)}>{t('mmmFullPlayer.retryArtistVideos', 'Try again')}</button></>
        : !scene ? <p role="status">{t('mmmFullPlayer.loading', 'Loading…')}</p>
          : !scene.artist ? <p>{t('mmmPlayerScene.unavailable', 'Artist details are unavailable.')}</p>
            : <>
              {scene.artist.canFollow && <FollowButton key={scene.artist.id} profileId={scene.artist.id} />}
              <p>{scene.shows.length ? t('mmmPlayerScene.shows', 'Upcoming shows') : t('mmmPlayerScene.none', 'No approved upcoming shows listed.')}</p>
              {scene.shows.map(show => <a className="mmm-player-scene-show" key={show.slug} href={`/shows/${encodeURIComponent(show.slug)}`} target="_blank" rel="noopener noreferrer">
                <strong>{show.title} ↗</strong><span>{formatDoorTime(locale, new Date(show.startsAt), show.timeZone, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}{show.venueProfile ? ` · ${show.venueProfile.name}` : ''}</span>
              </a>)}
            </>}
    </>}
  </details>;
}

export function PlayerScene({ mediaId }: { mediaId: string }) {
  const { data: session } = useSession();
  return session?.user?.id ? <MemberPlayerScene key={session.user.id + ':' + mediaId} mediaId={mediaId} /> : null;
}
