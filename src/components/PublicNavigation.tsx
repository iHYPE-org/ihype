'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';

type Item = { href: string; text: string; current: boolean };

export function PublicNavigation({ label, items }: { label: string; items: Item[] }) {
  const rail = useRef<HTMLUListElement>(null);
  const active = items.find((item) => item.current)?.href;
  useEffect(() => {
    // Bring a direct legal link into view without moving the page vertically.
    const list = rail.current;
    const link = list?.querySelector<HTMLElement>('a[aria-current="page"]');
    if (!list || !link) return;
    const bounds = list.getBoundingClientRect();
    const target = link.getBoundingClientRect();
    if (target.left < bounds.left || target.right > bounds.right) {
      list.scrollLeft += target.left < bounds.left ? target.left - bounds.left : target.right - bounds.right;
    }
  }, [active]);
  return (
    <nav className="fan-entry-subnav" aria-label={label}>
      <ul ref={rail}>
        {items.map((item) => (
          <li key={item.href}>
            <Link href={item.href} aria-current={item.current ? 'page' : undefined}>{item.text}</Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
