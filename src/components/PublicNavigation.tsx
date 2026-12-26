'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent, WheelEvent } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';

type Item = { href: string; text: string };
type Drag = {
  id: number; x: number; y: number; start: number; index: number;
  axis: 'pending' | 'horizontal' | 'vertical'; reduced: boolean;
};

const COPIES = 5;
const CENTER_COPY = Math.floor(COPIES / 2);
const SETTLE_MS = 140;
const mod = (value: number, size: number) => ((value % size) + size) % size;

function reducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    document.documentElement.classList.contains('a11y-reduce-motion');
}

function destination(pathname: string, tab: string | null) {
  if (pathname === '/info') {
    const canonical = tab === 'privacy' ? 'terms' : tab;
    return '/info?tab=' + (canonical && ['transparency', 'trust', 'terms', 'charter', 'dmca'].includes(canonical) ? canonical : 'trust');
  }
  return pathname === '/advertise' ? '/advertise' : '/mission';
}

// The enclosing public layout persists on soft navigation. This is a native
// scrolling rail, not three replaced labels: fixed lanes retain their geometry,
// the browser supplies touch inertia / trackpad scrolling, and equivalent
// repeated cycles are rebased only after scrolling has settled.
export function PublicNavigation({ label, items, selection }: {
  label: string; items: Item[];
  selection?: { value: string; onChange: (value: string) => void; disabled?: boolean; routeDriven?: boolean };
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const query = params.toString();
  const routeKey = selection?.value ?? pathname + (query ? '?' + query : '');
  const routeHref = selection?.value ?? destination(pathname, params.get('tab'));
  const hasCurrent = Boolean(selection) || pathname === '/mission' || pathname === '/advertise' || pathname === '/info';
  const count = items.length;
  const routeIndex = Math.max(0, items.findIndex((item) => item.href === routeHref));
  const middle = (index: number) => CENTER_COPY * count + mod(index, count);

  // Server and pre-hydration markup shows the same three destinations as the
  // initial viewport. Expand to the repeated track and reposition before paint.
  const [ready, setReady] = useState(false);
  const [selected, setSelected] = useState(() => middle(routeIndex));
  const selectedRef = useRef(selected);
  const track = useRef<HTMLUListElement>(null);
  const metrics = useRef({ step: 0, sign: 1 });
  const drag = useRef<Drag | null>(null);
  const touchActive = useRef(false);
  const suppressClick = useRef(false);
  const focusOnSettle = useRef(false);
  const intent = useRef<'sync' | 'user'>('sync');
  const target = useRef<{ index: number; force: boolean; started: number; attempt: number } | null>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const routeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef(new Set<string>());
  const latestRequest = useRef<string | null>(null);
  const actual = useRef({ key: routeKey, href: routeHref, index: routeIndex });
  const previousRouteKey = useRef(routeKey);
  const reducedWheel = useRef({ time: 0, distance: 0, consumed: false });
  const total = COPIES * count;

  const select = (index: number) => {
    if (selectedRef.current === index) return;
    selectedRef.current = index;
    setSelected(index);
  };
  const clamped = (index: number) => Math.max(1, Math.min(total - 2, index));
  const offset = () => (track.current?.scrollLeft ?? 0) * metrics.current.sign;
  const position = (index: number) => (index - 1) * metrics.current.step;
  const nearest = () => metrics.current.step ? clamped(Math.round(offset() / metrics.current.step) + 1) : selectedRef.current;

  const move = (index: number, behavior: ScrollBehavior) => {
    track.current?.scrollTo({ left: position(clamped(index)) * metrics.current.sign, behavior });
  };

  const sync = (index: number) => {
    intent.current = 'sync';
    target.current = null;
    const at = middle(index);
    select(at);
    move(at, 'auto');
  };

  const navigate = (href: string, force = false) => {
    if (selection?.disabled) { sync(actual.current.index); return; }
    if (selection && !selection.routeDriven) {
      if (href !== actual.current.href) { pending.current.add(href); selection.onChange(href); }
      return;
    }
    if (latestRequest.current === href ||
      (!force && !latestRequest.current && actual.current.href === href)) return;
    pending.current.add(href);
    latestRequest.current = href;
    if (selection) selection.onChange(href);
    else router.push(href);
    // Network or route failures must not leave the red choice permanently
    // pointing at content that never arrived. A late valid route still syncs.
    if (routeTimer.current !== null) clearTimeout(routeTimer.current);
    routeTimer.current = setTimeout(() => {
      if (latestRequest.current !== href) return;
      latestRequest.current = null;
      pending.current.clear();
      if (intent.current === 'sync') sync(actual.current.index);
    }, 4000);
  };

  const settle = () => {
    if (touchActive.current || drag.current || !metrics.current.step) return;
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    settleTimer.current = null;
    let index = nearest();
    const programmed = target.current;
    if (programmed) {
      // Scrolling a focused link into view can queue an old scrollend before
      // the clicked link's smooth motion begins. It must never commit that
      // old lane as the route. Keep the explicit destination until its
      // actual center is reached; a new real gesture cancels this target.
      if (Math.abs(offset() - position(programmed.index)) > 1) {
        const now = Date.now();
        if (now - programmed.attempt > SETTLE_MS * 2) {
          programmed.attempt = now;
          move(programmed.index, reducedMotion() || now - programmed.started > 1800 ? 'auto' : 'smooth');
        }
        scheduleSettle();
        return;
      }
      index = programmed.index;
      target.current = null;
    }
    // A scrollend event (or the inactivity fallback) may arrive fractionally
    // off the snap point. Correct only the remainder, never restart movement
    // while the finger, wheel or native momentum is still active.
    if (Math.abs(offset() - position(index)) > 1) {
      move(index, reducedMotion() ? 'auto' : 'smooth');
      scheduleSettle();
      return;
    }
    // The manual mouse drag's programmatic release must finish with snap
    // disabled; only restore snap at the already-centered position. Enabling
    // it on pointerup lets the browser jump the remaining fraction instantly.
    track.current?.removeAttribute('data-dragging');
    select(index);
    const user = intent.current === 'user';
    intent.current = 'sync';
    if (user) navigate(items[mod(index, count)].href, programmed?.force ?? false);
    else if (!latestRequest.current && mod(index, count) !== actual.current.index) {
      // Passive browser focus/scrollIntoView is not a navigation gesture.
      sync(actual.current.index);
      return;
    }
    // The same item and flanking lanes appear in every copy. Rebase only at
    // rest, well before the physical ends; the highlighted logical item is
    // identical before/after the jump and the visible geometry is unchanged.
    if (index < count || index >= (COPIES - 1) * count) {
      index = middle(index);
      select(index);
      move(index, 'auto');
    }
    const list = track.current;
    const focused = document.activeElement;
    const focusHidden = list?.contains(focused) &&
      ![index - 1, index, index + 1].some((i) => list.children[i]?.contains(focused));
    if (focusOnSettle.current || focusHidden) {
      focusOnSettle.current = false;
      requestAnimationFrame(() => {
        if (list?.isConnected && selectedRef.current === index && !touchActive.current && !drag.current && !target.current) {
          list.children[index]?.querySelector<HTMLElement>('a, button')?.focus({ preventScroll: true });
        }
      });
    }
  };

  function scheduleSettle() {
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(settle, SETTLE_MS);
  }

  useLayoutEffect(() => { setReady(true); }, []);
  useLayoutEffect(() => {
    if (!ready || !track.current) return;
    const list = track.current;
    const measure = () => {
      if (list.children.length < 2) return;
      const step = Math.abs(list.children[1].getBoundingClientRect().left - list.children[0].getBoundingClientRect().left);
      const sign = getComputedStyle(list).direction === 'rtl' ? -1 : 1;
      if (step <= 0 || (Math.abs(step - metrics.current.step) < 0.01 && sign === metrics.current.sign)) return;
      metrics.current = { step, sign };
      intent.current = 'sync';
      target.current = null;
      move(selectedRef.current, 'auto');
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    const onHistory = () => {
      latestRequest.current = null;
      pending.current.clear();
      intent.current = 'sync';
      target.current = null;
      if (routeTimer.current !== null) clearTimeout(routeTimer.current);
    };
    window.addEventListener('popstate', onHistory);
    return () => {
      observer.disconnect();
      window.removeEventListener('popstate', onHistory);
      if (settleTimer.current !== null) clearTimeout(settleTimer.current);
      if (routeTimer.current !== null) clearTimeout(routeTimer.current);
    };
    // Layout measurement is independent of the current destination.
  }, [ready]);

  useLayoutEffect(() => {
    actual.current = { key: routeKey, href: routeHref, index: routeIndex };
    if (!ready || previousRouteKey.current === routeKey) return;
    previousRouteKey.current = routeKey;
    if (pending.current.delete(routeKey)) {
      // A rail-initiated navigation has arrived. Do NOT move the rail here:
      // the next gesture may already be in progress on this same DOM track.
      if (latestRequest.current === routeKey) {
        latestRequest.current = null;
        pending.current.clear();
        if (routeTimer.current !== null) clearTimeout(routeTimer.current);
      }
      return;
    }
    // Browser history, direct/legal links, or account navigation changed the
    // actual route. Synchronize without creating another history entry.
    latestRequest.current = null;
    pending.current.clear();
    if (routeTimer.current !== null) clearTimeout(routeTimer.current);
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    sync(routeIndex);
  }, [ready, routeKey, routeHref, routeIndex]);

  const go = (index: number, focus = false, force = false) => {
    intent.current = 'user';
    focusOnSettle.current = focus;
    const at = clamped(index);
    const now = Date.now();
    target.current = { index: at, force, started: now, attempt: now };
    if (reducedMotion()) {
      move(at, 'auto');
      select(at);
      settle();
      if (target.current) scheduleSettle();
    } else {
      move(at, 'smooth');
      scheduleSettle();
    }
  };

  const onPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (!ready || !event.isPrimary || event.button !== 0) return;
    suppressClick.current = false;
    const reduced = reducedMotion();
    // Touch uses the browser's scrolling and momentum, except when motion
    // has explicitly been disabled. Mouse/pen get equivalent drag support.
    if (event.pointerType === 'touch' && !reduced) return;
    target.current = null;
    focusOnSettle.current = false;
    intent.current = 'sync';
    // A new drag can catch the previous release in flight. Cancel at its
    // actual position while snap is disabled, rather than jumping back to
    // the old center or letting an earlier animation outrun the pointer.
    const list = track.current;
    if (list?.dataset.dragging === 'true') list.scrollTo({ left: list.scrollLeft, behavior: 'auto' });
    drag.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY,
      start: offset(), index: nearest(), axis: 'pending', reduced,
    };
  };

  const onPointerMove = (event: PointerEvent<HTMLElement>) => {
    const start = drag.current;
    const list = track.current;
    if (!start || !list || event.pointerId !== start.id) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (start.axis === 'pending') {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 10) return;
      if (Math.abs(dx) <= Math.abs(dy) * 1.25) { start.axis = 'vertical'; return; }
      start.axis = 'horizontal';
      intent.current = 'user';
      list.dataset.dragging = 'true';
      try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* pointer already gone */ }
    }
    if (start.axis !== 'horizontal' || start.reduced) return;
    const step = metrics.current.step;
    const value = start.start - dx * metrics.current.sign;
    // One deliberate mouse drag selects at most the neighboring destination.
    // Touch and wheel retain the browser's own native momentum.
    const bounded = Math.max(position(start.index) - step, Math.min(position(start.index) + step, value));
    list.scrollLeft = bounded * metrics.current.sign;
  };

  const finishDrag = (event: PointerEvent<HTMLElement>, canceled = false) => {
    const start = drag.current;
    if (!start || event.pointerId !== start.id) return;
    drag.current = null;
    if (start.axis !== 'horizontal') {
      if (track.current?.dataset.dragging === 'true') scheduleSettle();
      return;
    }
    if (start.reduced) track.current?.removeAttribute('data-dragging');
    suppressClick.current = true;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const direction = !canceled && Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.25
      ? (dx < 0 ? 1 : -1) * metrics.current.sign : 0;
    go(start.index + direction);
  };

  const onClickCapture = (event: MouseEvent<HTMLElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    if (event.detail === 0) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!ready || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    // Repeated keys advance the intended selection, not a partially
    // scrolled frame. A second key must not accidentally commit the first.
    go((target.current?.index ?? selectedRef.current) + (event.key === 'ArrowRight' ? 1 : -1) * metrics.current.sign, true);
  };

  const onWheel = (event: WheelEvent<HTMLElement>) => {
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    target.current = null;
    focusOnSettle.current = false;
    intent.current = 'user';
    if (!reducedMotion()) return; // native trackpad movement, no snap interruption
    const now = Date.now();
    if (now - reducedWheel.current.time > 180) reducedWheel.current = { time: now, distance: 0, consumed: false };
    reducedWheel.current.time = now;
    reducedWheel.current.distance += event.deltaX;
    if (reducedWheel.current.consumed || Math.abs(reducedWheel.current.distance) < 40) return;
    reducedWheel.current.consumed = true;
    go(nearest() + (reducedWheel.current.distance > 0 ? 1 : -1) * metrics.current.sign);
  };

  const indices = ready ? Array.from({ length: total }, (_, i) => i) : [selected - 1, selected, selected + 1];
  return (
    <nav className="fan-entry-subnav" aria-label={label} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
      onPointerUp={finishDrag} onPointerCancel={(event) => finishDrag(event, true)}
      onClickCapture={onClickCapture} onWheel={onWheel} onKeyDown={onKeyDown}
      onTouchStart={() => { target.current = null; focusOnSettle.current = false; touchActive.current = true; intent.current = 'user'; }}
      onTouchEnd={() => { touchActive.current = false; scheduleSettle(); }}
      onTouchCancel={() => { touchActive.current = false; scheduleSettle(); }}>
      <ul ref={track} role={selection?.routeDriven ? "tablist" : undefined} aria-label={selection?.routeDriven ? label : undefined} onScroll={() => { if (ready) { if (intent.current === 'user') select(nearest()); scheduleSettle(); } }} onScrollEnd={settle}>
        {indices.map((index) => {
          const item = items[mod(index, count)];
          const relative = index - selected;
          const slot = relative === 0 ? 'center' : relative === -1 ? 'previous' : relative === 1 ? 'next' : undefined;
          const active = mod(index, count) === mod(selected, count);
          return (
            <li key={index} role={selection?.routeDriven ? "presentation" : undefined} data-carousel-position={slot} data-carousel-active={active ? 'true' : undefined} aria-hidden={slot ? undefined : true}>
              {selection ? <button type="button" title={item.text} disabled={selection.disabled}
                role={selection.routeDriven ? "tab" : undefined}
                aria-selected={selection.routeDriven ? Boolean(slot && item.href === selection.value) : undefined}
                aria-pressed={selection.routeDriven ? undefined : Boolean(slot && item.href === selection.value)} tabIndex={slot ? undefined : -1}
                onClick={event => { if (ready) go(index, event.detail === 0); }}>
                <span>{item.text}</span>
              </button> : <Link href={item.href} draggable={false} title={item.text}
                tabIndex={slot ? undefined : -1} prefetch={slot ? undefined : false}
                aria-current={slot && hasCurrent && item.href === routeHref ? 'page' : undefined}
                onClick={(event) => {
                  if (!ready || event.defaultPrevented || event.button !== 0 ||
                    event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  go(index, event.detail === 0, index === selectedRef.current && !hasCurrent);
                }}>
                <span>{item.text}</span>
              </Link>}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
