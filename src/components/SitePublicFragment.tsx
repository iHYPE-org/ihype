'use client';

import { useEffect, useRef } from 'react';

/**
 * A shared track/release URL can arrive before its streamed site markup.
 * Restore that landing after the published site mounts, using its own visible
 * subtree instead of a matching ID in Next's hidden streaming staging.
 * Focus/scroll are the only side effects: playback still needs a user action.
 */
export function SitePublicFragment() {
  const marker = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let frame = 0;
    const land = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const id = window.location.hash.slice(1);
        if (!/^(?:release|track-0x[a-f0-9]+)$/i.test(id)) return;
        const site = marker.current?.closest('.ih-site');
        if (!site || site.closest('[hidden]')) return;
        const target = Array.from(site.querySelectorAll<HTMLElement>('[id]')).find(
          node => node.id === id && !node.closest('[hidden]') && node.getClientRects().length > 0,
        );
        if (!target) return;
        target.focus({ preventScroll: true });
        target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
      });
    };
    land();
    window.addEventListener('hashchange', land);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener('hashchange', land);
    };
  }, []);

  return <span hidden ref={marker} />;
}
