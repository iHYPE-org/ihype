'use client';

import { useEffect, useRef, useState } from 'react';

/** Same-origin, owner-authorized private preview uses the actual public
 * renderer. Size to the rendered content instead of nesting a scroll pane. */
export function EmbeddedSitePreview({ src, title }: { src: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const dispose = useRef<(() => void) | undefined>(undefined);
  const [height, setHeight] = useState(520);
  useEffect(() => () => dispose.current?.(), []);
  function measure() {
    dispose.current?.();
    const doc = frame.current?.contentDocument;
    if (!doc) return;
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
    dispose.current = () => { observer?.disconnect(); mutations.disconnect(); };
  }
  return <iframe ref={frame} title={title} src={src} height={height} allow="autoplay 'none'" onLoad={measure} className="ih-builder-embedded-frame" />;
}
