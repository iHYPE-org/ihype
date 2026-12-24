import Link from 'next/link';
import { getServerT } from '@/lib/i18n/server';
import { PublicLandingShell } from '@/components/PublicLandingShell';

export async function FanFirstLanding() {
  const t = await getServerT();
  return (
    <PublicLandingShell>
      <section id="mission" className="fan-entry-hero">
        <div className="fan-entry-copy">
          <h1>{t('fanFirstLanding.missionHeadline', 'Your music scene starts with you.')}</h1>
          <p className="fan-entry-lead">{t('publicLanding.invitation', 'The next artist you love could be playing down the street. Discover local music, show your support, and invite someone along. Every HYPE, share, and show helps your scene be seen.')}</p>
        </div>
        <div className="fan-entry-section fan-entry-mission-detail">
          <p>{t('publicLanding.missionIntro', 'Artists make the music. Venues give it a home. Fans bring it to life. iHYPE connects all three, so local scenes can grow together.')}</p>
          <Link className="fan-entry-secondary" href="/mission">{t('publicLanding.readMission', 'Explore our mission')}</Link>
        </div>
      </section>
    </PublicLandingShell>
  );
}
