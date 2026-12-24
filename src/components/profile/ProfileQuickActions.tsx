import Link from 'next/link';
import type { ReactNode } from 'react';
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
  return (
    <div className="profile-quick-actions">
      <div className="profile-quick-visitor">
        {children}
        <details>
          <summary>{showsLabel}</summary>
          {shows === null ? <p role="status">{unavailableLabel}</p> : shows.length === 0 ? <p>{emptyLabel}</p> : (
            <ul>
              {shows.map(show => <li key={show.id}>
                <Link href={show.href}><span>{show.title}</span><time dateTime={show.dateTime}>{show.date}</time></Link>
              </li>)}
            </ul>
          )}
        </details>
      </div>
      {ownerActions && <div className="profile-quick-owner">
        <Link href={ownerActions.editHref}>{ownerActions.editLabel}</Link>
        <Link href={ownerActions.analyticsHref}>{ownerActions.analyticsLabel}</Link>
      </div>}
    </div>
  );
}
