'use client';

import { useRouter } from 'next/navigation';
import { useRegisteredStations } from '@/components/mmm/MmmStations';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './profile-quick-actions.css';

type OwnerActions = { editHref: string; editLabel: string; analyticsHref: string; analyticsLabel: string };

/** Shared visitor action row; the role's existing public reads determine what can play. */
export function ProfileQuickActions({ showsHref, showsLabel, showTab, children, ownerActions }: {
  showsHref: string;
  showsLabel: string;
  showTab: 'tour' | 'calendar';
  children?: ReactNode;
  ownerActions?: OwnerActions;
}) {
  const router = useRouter();
  const registered = useRegisteredStations();
  return (
    <div className="profile-quick-actions">
      <div className="profile-quick-visitor">
        {children}
        <Link href={showsHref} onClick={event => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          // Follow the same in-shell section transition as the profile's tuner,
          // rather than tearing down the media provider on a full-page load.
          if (registered?.stations.some(tab => tab.id === showTab)) registered.onChange(showTab);
          else router.replace(showsHref, { scroll: false });
        }}>{showsLabel} <span aria-hidden="true">→</span></Link>
      </div>
      {ownerActions && <div className="profile-quick-owner">
        <Link href={ownerActions.editHref}>{ownerActions.editLabel}</Link>
        <Link href={ownerActions.analyticsHref}>{ownerActions.analyticsLabel}</Link>
      </div>}
    </div>
  );
}
