'use client';

import { useEffect, useState } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { PublicShareButton } from '@/components/PublicShareButton';

/** Fetch eligibility only while the expanded player is mounted; a share is
 * then a single gesture with no asynchronous read before the native sheet. */
export function PlayerPublicShare({ mediaId, title }: { mediaId: string | null | undefined; title: string }) {
  const { t } = useI18n();
  const [resolved, setResolved] = useState<{ id: string; path: string } | null>(null);
  useEffect(() => {
    setResolved(null);
    if (!mediaId || !/^0x[a-f0-9]{1,128}$/i.test(mediaId)) return;
    const controller = new AbortController();
    void fetch(`/api/media/${encodeURIComponent(mediaId)}/public-share`, { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(value => {
        if (!controller.signal.aborted && value?.path === `/listen-first?track=${mediaId}`) setResolved({ id: mediaId, path: value.path });
      }).catch(() => {});
    return () => controller.abort();
  }, [mediaId]);
  return <PublicShareButton path={resolved && resolved.id === mediaId ? resolved.path : null} title={title} actionLabel={t('globalMediaPlayer.shareTrack', 'Share track')} copyLabel={t('globalMediaPlayer.copyTrackLink', 'Copy track link')} />;
}
