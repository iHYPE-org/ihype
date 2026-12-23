import { IhypeMark } from '@/components/brand/IhypeMark';
import Link from 'next/link';
import './fan-first-landing.css';
import { getServerT } from '@/lib/i18n/server';

export async function FanFirstLanding() {
  const t = await getServerT();

  return (
    <div className="fan-entry">
      <header aria-label="iHYPE" className="fan-entry-header">
        <Link aria-label={t('fanFirstLanding.home', 'iHYPE home')} className="fan-entry-logo" href="/">
          <IhypeMark size={24} />
        </Link>
        <nav aria-label={t('fanFirstLanding.accountNav', 'Account')} className="fan-entry-nav">
          <Link className="fan-entry-signin" href="/register">{t('headerAuthLinks.joinFree', 'Join free')}</Link>
          <Link className="fan-entry-signin" href="/login">{t('fanFirstLanding.signIn', 'Sign in')}</Link>
        </nav>
      </header>

      <nav className="fan-entry-subnav" aria-label={t('fanFirstLanding.sectionNav', 'On this page')}>
        <ul>
          <li><a href="#mission">{t('fanFirstLanding.mission', 'Mission')}</a></li>
          <li><Link href="/info?tab=transparency">{t('fanFirstLanding.transparency', 'Transparency')}</Link></li>
        </ul>
      </nav>

      <div className="fan-entry-main">
        <section id="mission" className="fan-entry-hero">
          <div className="fan-entry-copy">
            <h1>{t('fanFirstLanding.missionHeadline', 'Your music scene starts with you.')}</h1>
            <p className="fan-entry-lead">
              {t('fanFirstLanding.missionExpanded', 'Local music brings people together, but the artists and venues creating it can be hard to discover. iHYPE helps fans find nearby music and shows, share what they love, and HYPE artists so their community can see the demand. Every discovery, share, and show helps a local scene grow.')}
            </p>
          </div>
          <div className="fan-entry-section fan-entry-mission-detail">
          <p>{t('fanFirstLanding.storyBody', 'We started in Portland, Maine, to make it easier to find the music being made down the street. Now we’re building iHYPE city by city with the fans, artists, and venues who know their scenes best.')}</p>
          <p>{t('fanFirstLanding.missionAccess', 'iHYPE is a nonprofit, free for fans, artists, and venues to use. By connecting the people who make music with the people who love it, we want to make it easier for every local scene to thrive.')}</p>
          </div>
        </section>

        <footer aria-label={t('fanFirstLanding.footerLabel', 'Site information')} className="fan-entry-legal">
          <div className="fan-entry-legal-links">
            <Link href="/support">{t('fanFirstLanding.support', 'Support')}</Link>
            <Link href="/advertise">{t('fanFirstLanding.advertise', 'Advertise')}</Link>
            <Link href="/info?tab=transparency">{t('fanFirstLanding.nonprofit', 'A 501(c)(3) nonprofit')}</Link>
          </div>
          <p>{'© 2026 ihype.org'}</p>
        </footer>
      </div>
    </div>
  );
}
