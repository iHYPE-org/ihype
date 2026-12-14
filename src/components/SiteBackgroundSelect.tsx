'use client';

import { useState } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { siteBackgrounds, type SiteBackground } from '@/lib/profile-site';

export function SiteBackgroundSelect({ label, context, value, disabled, uploading, hasImage, onChange, onUpload, onRemove }: {
  label: string;
  context?: string;
  value: SiteBackground;
  disabled: boolean;
  uploading: boolean;
  hasImage: boolean;
  onChange: (background: SiteBackground) => void;
  onUpload: (file: File) => Promise<void>;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState('');
  const labels: Record<SiteBackground, string> = {
    theme: t('siteBuilder.backgroundTheme', 'Theme default'),
    solid: t('siteBuilder.backgroundSolid', 'Tinted solid'),
    gradient: t('siteBuilder.backgroundGradient', 'Theme gradient'),
    artwork: t('siteBuilder.backgroundArtwork', 'Profile header artwork'),
    image: t('siteBuilder.backgroundImage', 'Uploaded image'),
  };
  return (
    <div className="ih-builder-background">
      <label>
        {label}
        <select aria-label={context ? `${context} · ${label}` : undefined} value={value} disabled={disabled}
          onChange={event => onChange(event.target.value as SiteBackground)}>
          {siteBackgrounds.map(background => <option key={background} value={background}>{labels[background]}</option>)}
        </select>
      </label>
      {value === 'image' && (
        <>
          <label>
            {hasImage ? t('siteBuilder.replaceBackgroundImage', 'Replace background image') : t('siteBuilder.uploadBackgroundImage', 'Upload background image')}
            <input type="file" aria-label={`${context ?? label} · ${t('siteBuilder.uploadBackgroundImage', 'Upload background image')}`}
              accept="image/jpeg,image/png,image/gif,image/webp" disabled={disabled}
              onChange={event => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                if (file) {
                  setError('');
                  void onUpload(file).catch(cause => setError(
                    cause instanceof Error && cause.message ? cause.message : t('siteBuilder.backgroundUploadFailed', 'Could not upload the background image.'),
                  ));
                }
              }} />
          </label>
          <small>{t('siteBuilder.backgroundImageFormats', 'JPEG, PNG, GIF, or WebP. Up to 8 MB.')}</small>
          {error && <small role="alert">{error}</small>}
          {uploading && <small role="status">{t('siteBuilder.uploadingBackgroundImage', 'Uploading background image…')}</small>}
          {hasImage && <button type="button" disabled={disabled} onClick={onRemove}>{t('siteBuilder.removeBackgroundImage', 'Remove image')}</button>}
        </>
      )}
    </div>
  );
}
