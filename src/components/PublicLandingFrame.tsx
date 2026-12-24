'use client';

import type { ReactNode } from 'react';
import { useSession } from 'next-auth/react';

// Match AdaptiveSiteHeader's session state so a returning member keeps the
// persistent app navigation, search and player on public information pages.
// Only anonymous visitors need the separate public account header.
export function PublicLandingFrame({ header, children }: { header: ReactNode; children: ReactNode }) {
  const { status } = useSession();
  const signedIn = status === 'authenticated';
  return (
    <div className={signedIn ? 'fan-entry fan-entry-member' : 'fan-entry fan-entry-anonymous'}>
      {!signedIn && header}
      {children}
    </div>
  );
}
