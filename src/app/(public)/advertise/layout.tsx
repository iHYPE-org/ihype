import type { ReactNode } from 'react';
import '@/app/mmm.css';
import '@/components/advertise/public-advertise-landing.css';

// Restore the advertiser landing's original style boundary after its page
// moved into the persistent public group. The sibling /advertise layout
// still owns registration and the other nested advertiser routes; this
// content-only layout leaves the shared carousel mounted above it.
export default function AdvertiseLandingLayout({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
