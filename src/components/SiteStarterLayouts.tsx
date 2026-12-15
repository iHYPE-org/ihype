'use client';

import { useState } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { orderedSiteSections, siteSectionLabels, type SiteConfig, type SiteSectionId } from '@/lib/profile-site';

type Layout = {
  name: string;
  sections: SiteSectionId[];
  heroLayout: SiteConfig['heroLayout'];
  primaryAction: SiteConfig['primaryAction'];
};

export function SiteStarterLayouts({ profileType, site, disabled, onApply }: {
  profileType: string; site: SiteConfig; disabled: boolean; onApply: (site: SiteConfig) => void;
}) {
  const { t } = useI18n();
  const [index, setIndex] = useState(0);
  const layouts: Layout[] = profileType === 'VENUE' ? [
    { name: t('siteStarter.calendar', 'Show calendar'), sections: ['shows', 'links', 'about'], heroLayout: 'compact', primaryAction: 'shows' },
    { name: t('siteStarter.rental', 'Room rental'), sections: ['gallery', 'about', 'contact'], heroLayout: 'banner', primaryAction: 'contact' },
    { name: t('siteStarter.venueBooking', 'Booking page'), sections: ['contact', 'shows', 'about'], heroLayout: 'centered', primaryAction: 'contact' },
  ] : [
    { name: t('siteStarter.release', 'New release'), sections: ['release', 'music', 'links'], heroLayout: 'poster', primaryAction: 'release' },
    { name: t('siteStarter.tour', 'Tour dates'), sections: ['shows', 'links', 'music'], heroLayout: 'compact', primaryAction: 'shows' },
    { name: t('siteStarter.pressKit', 'Press kit'), sections: ['about', 'gallery', 'music', 'contact'], heroLayout: 'banner', primaryAction: 'contact' },
  ];
  const layout = layouts[index];
  const sectionOrder = orderedSiteSections([...layout.sections, ...site.sectionOrder], profileType);
  const sections = { ...site.sections };
  for (const id of layout.sections) sections[id] = true;
  const previewOrder = sectionOrder.filter(id => sections[id]);
  const action = siteSectionLabels[layout.primaryAction as SiteSectionId];

  return <details className="ih-builder-editor">
    <summary>{t('siteStarter.title', 'Starter layouts')}</summary>
    <label className="ih-builder-background">
      {t('siteStarter.choose', 'Choose a layout')}
      <select value={index} disabled={disabled} onChange={event => setIndex(Number(event.currentTarget.value))}>
        {layouts.map((option, i) => <option key={option.name} value={i}>{option.name}</option>)}
      </select>
    </label>
    <p>{t('siteStarter.previewAction', 'Primary button points to {section}').replace('{section}', action)}</p>
    <ol>{previewOrder.map(id => <li key={id}>{siteSectionLabels[id]}</li>)}</ol>
    <button type="button" disabled={disabled} onClick={() => onApply({
      ...site, sectionOrder, sections, heroLayout: layout.heroLayout, primaryAction: layout.primaryAction,
    })}>{t('siteStarter.apply', 'Apply to draft')}</button>
  </details>;
}
