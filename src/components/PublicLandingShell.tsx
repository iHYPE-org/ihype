import type { ReactNode } from 'react';
import Link from 'next/link';
import { IhypeMark } from '@/components/brand/IhypeMark';
import { getServerT } from '@/lib/i18n/server';
import { AccessibilityControls } from '@/components/AccessibilityControls';
import { PublicLandingFrame } from '@/components/PublicLandingFrame';
import './fan-first-landing.css';

export async function PublicLandingShell({ children, active }: { children: ReactNode; active?: 'transparency' | 'mission' | 'advertise' }) {
  const t = await getServerT();
  return (
    <PublicLandingFrame header={
      <header aria-label="iHYPE" className="fan-entry-header">
        <AccessibilityControls compact />
        <Link aria-label={t('fanFirstLanding.home', 'iHYPE home')} className="fan-entry-logo" href="/"><IhypeMark size={24} /></Link>
        <nav aria-label={t('fanFirstLanding.accountNav', 'Account')} className="fan-entry-nav fan-entry-account-pill">
          <Link className="fan-entry-signin" href="/login">{t('fanFirstLanding.signIn', 'Sign In')}</Link>
          <Link className="fan-entry-signin fan-entry-join" href="/register" aria-label={t('publicLanding.signUp', 'Sign Up to Join')}>
            <span className="fan-entry-join-full">{t('publicLanding.signUp', 'Sign Up to Join')}</span>
            <span className="fan-entry-join-short">{t('publicLanding.joinShort', 'Join')}</span>
          </Link>
        </nav>
      </header>
    }>
      <nav className="fan-entry-subnav" aria-label={t('publicLanding.navigation', 'Explore iHYPE')}><ul>
        <li><Link aria-current={active === 'transparency' ? 'page' : undefined} href="/info?tab=transparency">{t('fanFirstLanding.transparency', 'Transparency')}</Link></li>
        <li><Link aria-current={active === 'mission' ? 'page' : undefined} href="/mission">{t('fanFirstLanding.mission', 'Mission')}</Link></li>
        <li><Link aria-current={active === 'advertise' ? 'page' : undefined} href="/advertise">{t('fanFirstLanding.advertise', 'Advertise')}</Link></li>
      </ul></nav>
      <div className="fan-entry-main">{children}</div>
      <footer aria-label={t('fanFirstLanding.footerLabel', 'Site information')} className="fan-entry-legal"><p>{t('publicLanding.copyright', '© 2026 iHYPE')}</p></footer>
    </PublicLandingFrame>
  );
}
