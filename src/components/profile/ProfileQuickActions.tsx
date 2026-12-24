import Link from 'next/link';
import type { ReactNode } from 'react';
import './profile-quick-actions.css';

type OwnerActions = { editHref: string; editLabel: string; analyticsHref: string; analyticsLabel: string };

/** Shared visitor action row; the role's existing public reads determine what can play. */
export function ProfileQuickActions({ showsHref, showsLabel, children, ownerActions }: {
  showsHref: string;
  showsLabel: string;
  children?: ReactNode;
  ownerActions?: OwnerActions;
}) {
  return (
    <div className="profile-quick-actions">
      <div className="profile-quick-visitor">
        {children}
        <Link className="profile-quick-show" href={showsHref}>{showsLabel} <span aria-hidden="true">→</span></Link>
      </div>
      {ownerActions && <div className="profile-quick-owner">
        <Link href={ownerActions.editHref}>{ownerActions.editLabel}</Link>
        <Link href={ownerActions.analyticsHref}>{ownerActions.analyticsLabel}</Link>
      </div>}
    </div>
  );
}
