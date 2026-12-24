import type { Metadata } from 'next';
import { MmmAdvertiseLanding } from '@/components/mmm/MmmAdvertiseLanding';
import { PublicLandingShell } from '@/components/PublicLandingShell';

export const metadata: Metadata = {
  title: 'Advertise',
  description: 'Reach music fans on iHYPE. Open to music-industry entities only — AI-vetted, transparent pricing.',
};

export default async function Page() {
  return <PublicLandingShell active="advertise"><MmmAdvertiseLanding /></PublicLandingShell>;
}
