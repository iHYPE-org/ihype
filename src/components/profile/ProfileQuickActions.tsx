'use client';

import Link from 'next/link';
import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { PLAYER_NAVIGATION_RESCUE_EVENT } from '@/lib/player-navigation-recovery';
import './profile-quick-actions.css';

type OwnerActions = { editHref: string; editLabel: string; analyticsHref: string; analyticsLabel: string };
type UpcomingShow = { id: string; title: string; href: string; date: string; dateTime: string };

/** Shared actionable visitor preview, driven by the same public data as the full calendar. */
export function ProfileQuickActions({ shows, showsLabel, emptyLabel, unavailableLabel, children, ownerActions }: {
  shows: UpcomingShow[] | null;
  showsLabel: string;
  emptyLabel: string;
  unavailableLabel: string;
  children?: ReactNode;
  ownerActions?: OwnerActions;
}) {
  const pathname = usePathname();
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (pending.current) clearTimeout(pending.current);
    pending.current = null;
    return () => { if (pending.current) clearTimeout(pending.current); };
  }, [pathname]);

  // Match AdaptiveSiteHeader's tested soft-navigation rescue: Link handles the
  // usual transition (and preserves playback); a stuck commit is rescued once.
  // A modified/new-tab click must never navigate the current document.
  function armCommitGuard(event: MouseEvent<HTMLAnchorElement>, href: string) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (pending.current) clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      pending.current = null;
      if (window.location.pathname !== new URL(href, window.location.origin).pathname) {
        // Same one-shot notification as the header rescue. The live player
        // owns the recovery snapshot; this component never handles its data.
        window.dispatchEvent(new CustomEvent(PLAYER_NAVIGATION_RESCUE_EVENT, { detail: href }));
        window.location.assign(href);
      }
    }, 1200);
  }

  return (
    <div className="profile-quick-actions">
      <div className="profile-quick-visitor">
        {children}
        <details>
          <summary>{showsLabel}</summary>
          {shows === null ? <p role="status">{unavailableLabel}</p> : shows.length === 0 ? <p>{emptyLabel}</p> : (
            <ul>
              {shows.map(show => <li key={show.id}>
                <Link href={show.href} onClick={event => armCommitGuard(event, show.href)}><span>{show.title}</span><time dateTime={show.dateTime}>{show.date}</time></Link>
              </li>)}
            </ul>
          )}
        </details>
      </div>
      {ownerActions && <div className="profile-quick-owner">
        <Link href={ownerActions.editHref} onClick={event => armCommitGuard(event, ownerActions.editHref)}>{ownerActions.editLabel}</Link>
        <Link href={ownerActions.analyticsHref} onClick={event => armCommitGuard(event, ownerActions.analyticsHref)}>{ownerActions.analyticsLabel}</Link>
      </div>}
    </div>
  );
}
