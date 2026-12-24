'use client';

import { useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent, WheelEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

type Item = { href: string; text: string; current: boolean };
type Direction = -1 | 1;
type Gesture = { id: number; x: number; y: number; axis: 'pending' | 'horizontal' | 'vertical'; limit: number; motion: boolean };
type Motion = {
  href: string;
  time: number;
  physical: Direction;
  centers: Map<string, number>;
  focus: boolean;
};

// The public shell is rendered by several different route segments, so the
// navigation can remount on a client transition. Capture geometry by actual
// destination rather than slot: the same three links then continue moving
// across a remount (including the last-to-first wrap). Nothing is persisted.
let pendingMotion: Motion | null = null;
const MOTION_MS = 260;
const MOTION_EXPIRY_MS = 1800;
const EASE = 'cubic-bezier(0.22, 0.61, 0.36, 1)';
const translate = (x: number) => 'translate3d(' + x + 'px, 0, 0)';

function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    document.documentElement.classList.contains('a11y-reduce-motion');
}

function centerX(rect: DOMRect) {
  return rect.left + rect.width / 2;
}

function physicalDirection(node: HTMLElement, direction: Direction): Direction {
  return getComputedStyle(node).direction === 'rtl' ? (direction === 1 ? -1 : 1) : direction;
}

function links(track: HTMLElement) {
  return [...track.querySelectorAll<HTMLAnchorElement>('li > a')];
}

export function PublicNavigation({ label, items }: { label: string; items: Item[] }) {
  const router = useRouter();
  const activeIndex = Math.max(0, items.findIndex((item) => item.current));
  const itemAt = (offset: number) => items[(activeIndex + offset + items.length) % items.length];
  const activeHref = itemAt(0).href;
  const hasCurrent = itemAt(0).current;
  const track = useRef<HTMLUListElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const wheel = useRef({ time: 0, distance: 0, consumed: false });
  const drag = useRef(0);
  const replayMotion = useRef<Motion | null>(null);
  const animations = useRef<Animation[]>([]);
  const snapAnimations = useRef<Animation[]>([]);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearDrag = (snap = false) => {
    const list = track.current;
    const offset = drag.current;
    drag.current = 0;
    list?.style.removeProperty('--carousel-drag');
    if (snap && offset && list && !reducedMotion() && typeof list.animate === 'function') {
      snapAnimations.current = [...list.children].map((child) =>
        child.animate([{ transform: translate(offset) }, { transform: translate(0) }], {
          duration: 160, easing: EASE,
        }));
    }
  };

  useLayoutEffect(() => {
    const list = track.current;
    if (!list) return;
    // Consume only a matching route; a transient old render must not steal
    // the incoming motion. Keep a local replay for React's development
    // setup/cleanup/setup cycle, which otherwise cancels the first animation
    // before its first frame. A different destination cannot replay it.
    if (pendingMotion && Date.now() - pendingMotion.time > MOTION_EXPIRY_MS) pendingMotion = null;
    if (pendingMotion?.href === activeHref && hasCurrent) {
      replayMotion.current = pendingMotion;
      pendingMotion = null;
    }
    const motion = replayMotion.current;
    drag.current = 0;
    list.style.removeProperty('--carousel-drag');
    if (motion && motion.href === activeHref && hasCurrent &&
      Date.now() - motion.time <= MOTION_EXPIRY_MS) {
      if (!reducedMotion() && typeof list.animate === 'function') {
        const bounds = list.getBoundingClientRect();
        animations.current = links(list).map((link) => {
          const rect = link.getBoundingClientRect();
          const href = link.getAttribute('href') ?? '';
          const previous = motion.centers.get(href);
          const entering = previous === undefined;
          const from = (previous ?? (motion.physical === 1
            ? bounds.right + rect.width / 2 : bounds.left - rect.width / 2)) - centerX(rect);
          return link.animate(
            [{ transform: translate(from), opacity: entering ? 0.5 : 1 },
              { transform: translate(0), opacity: 1 }],
            { duration: MOTION_MS, easing: EASE },
          );
        });
      }
      if (motion.focus) list.querySelector<HTMLAnchorElement>('[data-carousel-position="center"] a')?.focus({ preventScroll: true });
    } else {
      replayMotion.current = null;
    }
    return () => {
      animations.current.forEach((animation) => animation.cancel());
      snapAnimations.current.forEach((animation) => animation.cancel());
      animations.current = [];
      snapAnimations.current = [];
      if (timeout.current !== null) clearTimeout(timeout.current);
    };
  }, [activeHref, hasCurrent]);

  const prepareMotion = (direction: Direction, focus = false) => {
    const list = track.current;
    if (!list) return;
    if (timeout.current !== null) clearTimeout(timeout.current);
    const motion: Motion = {
      href: itemAt(direction).href,
      time: Date.now(),
      physical: physicalDirection(list, direction),
      centers: new Map(links(list).map((link) => [link.getAttribute('href') ?? '', centerX(link.getBoundingClientRect())])),
      focus,
    };
    pendingMotion = motion;
    // Keep the finger's offset until the actual route arrives. If navigation
    // stalls or is abandoned, return to the original centered rail instead
    // of leaving the old page permanently shifted.
    timeout.current = setTimeout(() => {
      if (pendingMotion === motion) pendingMotion = null;
      clearDrag(true);
    }, MOTION_EXPIRY_MS);
  };

  const show = (direction: Direction, focus = false) => {
    prepareMotion(direction, focus);
    router.push(itemAt(direction).href);
  };

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    snapAnimations.current.forEach((animation) => animation.cancel());
    snapAnimations.current = [];
    clearDrag();
    suppressClick.current = false;
    gesture.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, axis: 'pending',
      limit: Math.max(44, Math.min(96, (track.current?.clientWidth ?? 0) * 0.28)),
      motion: !reducedMotion(),
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const start = gesture.current;
    const list = track.current;
    if (!start || !list || event.pointerId !== start.id) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (start.axis === 'pending') {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;
      if (Math.abs(dx) <= Math.abs(dy) * 1.25) {
        start.axis = 'vertical';
        return;
      }
      start.axis = 'horizontal';
      // Keep tracking even if a deliberate swipe leaves the rail. Vertical
      // scrolling stays native (touch-action: pan-y on the track).
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
    }
    if (start.axis !== 'horizontal' || !start.motion) return;
    // Follow the finger near its origin and add gentle resistance near the
    // edge, instead of jumping the labels only when the finger is lifted.
    drag.current = start.limit * Math.tanh(dx / start.limit);
    list.style.setProperty('--carousel-drag', drag.current + 'px');
  };

  const onPointerUp = (event: PointerEvent<HTMLElement>) => {
    const start = gesture.current;
    gesture.current = null;
    if (!start || event.pointerId !== start.id) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (start.axis === 'vertical' || Math.abs(dx) < 40 || Math.abs(dx) <= Math.abs(dy) * 1.25) {
      clearDrag(true);
      return;
    }
    // A swipe changes the selected route once, rather than also activating
    // whichever link the finger happened to land on.
    suppressClick.current = true;
    show(physicalDirection(event.currentTarget, dx < 0 ? 1 : -1));
  };

  const onClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    if (event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    show(physicalDirection(event.currentTarget, event.key === 'ArrowRight' ? 1 : -1), true);
  };

  const onWheel = (event: WheelEvent<HTMLElement>) => {
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    const now = Date.now();
    if (now - wheel.current.time > 180) wheel.current = { time: now, distance: 0, consumed: false };
    wheel.current.time = now;
    wheel.current.distance += event.deltaX;
    if (wheel.current.consumed || Math.abs(wheel.current.distance) < 40) return;
    wheel.current.consumed = true;
    show(physicalDirection(event.currentTarget, wheel.current.distance > 0 ? 1 : -1));
  };

  return (
    <nav className="fan-entry-subnav" aria-label={label} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
      onPointerUp={onPointerUp} onPointerCancel={() => { gesture.current = null; clearDrag(true); }}
      onClickCapture={onClickCapture} onWheel={onWheel} onKeyDown={onKeyDown}>
      <ul ref={track}>
        {([-1, 0, 1] as const).map((offset) => {
          const item = itemAt(offset);
          const position = offset === 0 ? 'center' : offset < 0 ? 'previous' : 'next';
          return (
            <li key={position} data-carousel-position={position}>
              <Link href={item.href} draggable={false} aria-current={offset === 0 && item.current ? 'page' : undefined} title={item.text}
                onClick={(event) => {
                  // Retain native Link behavior (including modified clicks)
                  // and merely capture the outgoing layout before it routes.
                  if (offset !== 0 && !event.defaultPrevented && event.button === 0 &&
                    !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
                    prepareMotion(offset, event.detail === 0);
                  }
                }}>
                <span>{item.text}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
