'use client';

import { useEffect, useRef, useState } from 'react';
import { isOwnerEditTarget, type OwnerEditTarget } from '@/lib/site-owner-edit';

/** Same-origin, owner-authorized private preview uses the actual public
 * renderer. Size to the rendered content instead of nesting a scroll pane. */
export function EmbeddedSitePreview({ src, title, profileId, onEdit }: { src: string; title: string; profileId: string; onEdit: (target: OwnerEditTarget) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const latestEdit = useRef(onEdit);
  latestEdit.current = onEdit;
  const dispose = useRef<(() => void) | undefined>(undefined);
  const [height, setHeight] = useState(520);
  useEffect(() => () => dispose.current?.(), []);
  function measure() {
    dispose.current?.();
    const doc = frame.current?.contentDocument;
    if (!doc) return;
    // Direct same-origin document events, not messages from arbitrary windows.
    // Verify the selected owner/profile and exact preview URL on each event.
    const expected = new URL(src, window.location.origin);
    const edit = (event: MouseEvent) => {
      const actual = new URL(doc.URL);
      if (frame.current?.contentDocument !== doc || actual.origin !== expected.origin
        || actual.pathname !== expected.pathname || actual.search !== expected.search
        || expected.origin !== window.location.origin || expected.searchParams.get('preview') !== 'draft'
        || expected.searchParams.get('embedded') !== '1' || expected.searchParams.get('edit') !== '1') return;
      const element = event.target as Element | null;
      const button = element?.closest?.('button[data-site-owner-edit]');
      const owner = button?.closest('#main-content .ih-site[data-owner-edit-profile]');
      const intent = button?.getAttribute('data-site-owner-edit');
      if (!owner || owner.getAttribute('data-owner-edit-profile') !== profileId || !isOwnerEditTarget(intent)) return;
      event.preventDefault();
      latestEdit.current(intent);
    };
    doc.addEventListener('click', edit);
    let observer: ResizeObserver | undefined;
    let site: HTMLElement | null = null;
    const fit = () => {
      const next = doc.querySelector<HTMLElement>('#main-content .ih-site[data-embedded-preview]');
      if (!next) return;
      if (site !== next) {
        observer?.disconnect();
        site = next;
        observer = new ResizeObserver(fit);
        observer.observe(site);
      }
      const bounds = next.getBoundingClientRect();
      const size = Math.ceil(bounds.top + bounds.height + (doc.defaultView?.scrollY ?? 0));
      if (size > 0) setHeight(size);
    };
    const mutations = new MutationObserver(fit);
    mutations.observe(doc.documentElement, { subtree: true, childList: true });
    fit();
    dispose.current = () => { doc.removeEventListener('click', edit); observer?.disconnect(); mutations.disconnect(); };
  }
  return <iframe ref={frame} title={title} src={src} height={height} allow="autoplay 'none'" onLoad={measure} className="ih-builder-embedded-frame" />;
}
