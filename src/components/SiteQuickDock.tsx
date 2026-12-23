'use client';

import { useI18n } from '@/components/I18nProvider';

export function SiteQuickDock({ hype, shows, tickets, contact }: { hype: boolean; shows: boolean; tickets: boolean; contact: boolean }) {
  const { t } = useI18n();
  if (!hype && !shows && !contact) return null;
  return <nav className="ih-site-quick-dock" aria-label={t('siteQuickDock.label', 'Quick actions')}>
    {hype && <a href="#hype">{t('siteQuickDock.hype', 'Hype')}</a>}
    {shows && <a href="#shows" onClick={() => {
      const details = document.querySelector<HTMLDetailsElement>('#shows details');
      if (details) details.open = true;
    }}>{tickets ? t('siteQuickDock.tickets', 'Shows & tickets') : t('siteQuickDock.shows', 'Shows')}</a>}
    {contact && <a href="#contact">{t('siteQuickDock.contact', 'Contact')}</a>}
  </nav>;
}
