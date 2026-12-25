import type { ReactNode } from 'react';
import { PublicLandingShell } from '@/components/PublicLandingShell';

// A single persistent public shell keeps its native scrolling rail and header
// mounted while the selected page changes beneath it. Route groups do not
// appear in URLs; these remain the same public, legal and account routes.
export default function PublicLayout({ children }: { children: ReactNode }) {
  return <PublicLandingShell>{children}</PublicLandingShell>;
}
