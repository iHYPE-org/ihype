'use client';

import { useRef } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent, WheelEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

type Item = { href: string; text: string; current: boolean };
type Direction = -1 | 1;

export function PublicNavigation({ label, items }: { label: string; items: Item[] }) {
  const router = useRouter();
  const activeIndex = Math.max(0, items.findIndex((item) => item.current));
  const itemAt = (offset: number) => items[(activeIndex + offset + items.length) % items.length];
  const gesture = useRef<{ id: number; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const wheel = useRef({ time: 0, distance: 0, consumed: false });
  const show = (direction: Direction) => router.push(itemAt(direction).href);

  const visualDirection = (node: HTMLElement, physical: Direction): Direction =>
    getComputedStyle(node).direction === 'rtl' ? (physical === 1 ? -1 : 1) : physical;

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };

  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    const start = gesture.current;
    gesture.current = null;
    if (!start || event.pointerId !== start.id) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.abs(dx) < 40 || Math.abs(dx) <= Math.abs(dy) * 1.25) return;
    // A swipe changes the selected route once, rather than also activating
    // whichever link the finger happened to land on.
    suppressClick.current = true;
    show(visualDirection(event.currentTarget, dx < 0 ? 1 : -1));
  };

  const onClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    show(visualDirection(event.currentTarget, event.key === 'ArrowRight' ? 1 : -1));
  };

  const onWheel = (event: WheelEvent<HTMLElement>) => {
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    const now = Date.now();
    if (now - wheel.current.time > 180) wheel.current = { time: now, distance: 0, consumed: false };
    wheel.current.time = now;
    wheel.current.distance += event.deltaX;
    if (wheel.current.consumed || Math.abs(wheel.current.distance) < 40) return;
    wheel.current.consumed = true;
    show(visualDirection(event.currentTarget, wheel.current.distance > 0 ? 1 : -1));
  };

  return (
    <nav className="fan-entry-subnav" aria-label={label} onPointerDown={onPointerDown} onPointerUp={onPointerUp}
      onPointerCancel={() => { gesture.current = null; }} onClickCapture={onClickCapture} onWheel={onWheel} onKeyDown={onKeyDown}>
      <ul>
        {([-1, 0, 1] as const).map((offset) => {
          const item = itemAt(offset);
          const position = offset === 0 ? 'center' : offset < 0 ? 'previous' : 'next';
          return (
            <li key={position} data-carousel-position={position}>
              <Link href={item.href} draggable={false} aria-current={offset === 0 && item.current ? 'page' : undefined} title={item.text}>
                <span>{item.text}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
