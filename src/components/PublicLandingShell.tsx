import type { ReactNode } from 'react';
import Link from 'next/link';
import { IhypeMark } from '@/components/brand/IhypeMark';
import { getServerT } from '@/lib/i18n/server';
import { AccessibilityControls } from '@/components/AccessibilityControls';
import { PublicLandingFrame } from '@/components/PublicLandingFrame';
import { PublicAccountControl } from '@/components/PublicAccountControl';
import { PublicNavigation } from '@/components/PublicNavigation';
import { infoTabLabel } from '@/lib/i18n-enum-labels';
import './fan-first-landing.css';

export async function PublicLandingShell({ children }: { children: ReactNode }) {
  const t = await getServerT();
  return (
    <PublicLandingFrame header={
      <header aria-label="iHYPE" className="fan-entry-header">
        <AccessibilityControls compact />
        <Link aria-label={t('fanFirstLanding.home', 'iHYPE home')} className="fan-entry-logo" href="/"><IhypeMark size={24} /></Link>
        <PublicAccountControl
          label={t('fanFirstLanding.accountNav', 'Account')}
          closeLabel={t('accessibilityControls.close', 'Close')}
          signIn={t('fanFirstLanding.signIn', 'Sign In')}
          signUp={t('publicLanding.signUp', 'Sign Up to Join')}
          tooltip={`${t('fanFirstLanding.signIn', 'Sign In')} / ${t('publicLanding.joinShort', 'Join')}`}
        />
      </header>
    }>
      <PublicNavigation label={t('publicLanding.navigation', 'Explore iHYPE')} items={[
        { href: '/mission', text: t('fanFirstLanding.mission', 'Mission') },
        { href: '/info?tab=transparency', text: t('fanFirstLanding.transparency', 'Transparency') },
        { href: '/info?tab=trust', text: infoTabLabel(t, 'Trust & Safety') },
        { href: '/info?tab=terms', text: infoTabLabel(t, 'Terms and privacy') },
        { href: '/info?tab=charter', text: infoTabLabel(t, 'The Charter') },
        { href: '/info?tab=dmca', text: infoTabLabel(t, 'DMCA') },
        { href: '/advertise', text: t('fanFirstLanding.advertise', 'Advertise') },
      ]} />
      <div className="fan-entry-main">{children}</div>
      <footer aria-label={t('fanFirstLanding.footerLabel', 'Site information')} className="fan-entry-legal"><p>{t('publicLanding.copyright', '© 2026 iHYPE')}</p></footer>
    </PublicLandingFrame>
  );
}
