'use client';

import { useI18n } from '@/components/I18nProvider';
import { siteBackgrounds, type SiteBackground } from '@/lib/profile-site';

export function SiteBackgroundSelect({ label, context, value, disabled, onChange }: {
  label: string;
  context?: string;
  value: SiteBackground;
  disabled: boolean;
  onChange: (background: SiteBackground) => void;
}) {
  const { t } = useI18n();
  const labels: Record<SiteBackground, string> = {
    theme: t('siteBuilder.backgroundTheme', 'Theme default'),
    solid: t('siteBuilder.backgroundSolid', 'Tinted solid'),
    gradient: t('siteBuilder.backgroundGradient', 'Theme gradient'),
    artwork: t('siteBuilder.backgroundArtwork', 'Profile header artwork'),
  };
  return (
    <label className="ih-builder-background">
      {label}
      <select aria-label={context ? `${context} · ${label}` : undefined} value={value} disabled={disabled}
        onChange={event => onChange(event.target.value as SiteBackground)}>
        {siteBackgrounds.map(background => <option key={background} value={background}>{labels[background]}</option>)}
      </select>
    </label>
  );
}
