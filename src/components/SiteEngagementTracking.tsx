'use client';

import { useEffect, useRef, type ComponentProps } from 'react';

function record(profileId: string, event: 'view' | 'share-visit' | 'primary-click') {
  void fetch('/api/site-engagement', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ profileId, event }),
    keepalive: true,
  }).catch(() => {});
}

export function SiteVisitTracker({ profileId, viaShareCard }: { profileId: string; viaShareCard: boolean }) {
  const recorded = useRef(false);
  useEffect(() => {
    function trackVisiblePage() {
      if (recorded.current || document.visibilityState !== 'visible') return;
      recorded.current = true;
      record(profileId, viaShareCard ? 'share-visit' : 'view');
    }
    trackVisiblePage();
    document.addEventListener('visibilitychange', trackVisiblePage);
    return () => document.removeEventListener('visibilitychange', trackVisiblePage);
  }, [profileId, viaShareCard]);
  return null;
}

export function SitePrimaryLink({ profileId, ...props }: ComponentProps<'a'> & { profileId?: string }) {
  return <a {...props}
    onClick={profileId ? () => record(profileId, 'primary-click') : undefined}
    onAuxClick={profileId ? event => {
      if (event.button === 1) record(profileId, 'primary-click');
    } : undefined} />;
}
