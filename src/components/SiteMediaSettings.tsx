'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { profileMicrositeThemePalettes } from '@/lib/profile-design';
import { siteHeroImage, type SiteConfig } from '@/lib/profile-site';

export function SiteMediaSettings({ site, profile, disabled, onChange, onUploadHero, onRemoveHero, onUploadGallery }: {
  site: SiteConfig;
  profile: { id: string; type: string; heroImage: string | null };
  disabled: boolean;
  onChange: (patch: Partial<SiteConfig>) => void;
  onUploadHero: (file: File) => Promise<void>;
  onRemoveHero: () => void;
  onUploadGallery: (file: File) => Promise<void>;
}) {
  const { t } = useI18n();
  const [error, setError] = useState('');
  const hero = siteHeroImage(site, profile);

  function uploader(label: string, upload: (file: File) => Promise<void>, atLimit = false) {
    return <label className="ih-builder-background">
      {label}
      <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" disabled={disabled || atLimit}
        onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!file) return;
          setError('');
          void upload(file).catch(cause => setError(cause instanceof Error ? cause.message
            : t('siteBuilder.mediaUploadFailed', 'Could not upload the image.')));
        }} />
    </label>;
  }

  return (
    <details className="ih-builder-editor">
      <summary>{t('siteBuilder.siteContentMedia', 'Website content and media')}</summary>
      <label className="ih-builder-background">
        {t('siteBuilder.websiteDisplayName', 'Website display name')}
        <input maxLength={100} disabled={disabled} value={site.displayName}
          onChange={event => onChange({ displayName: event.currentTarget.value })} />
      </label>
      <label className="ih-builder-background">
        {t('siteBuilder.websiteBio', 'Website bio')}
        <textarea maxLength={5000} rows={4} disabled={disabled} value={site.bio}
          onChange={event => onChange({ bio: event.currentTarget.value })} />
      </label>
      <p className="ih-builder-note">{t('siteBuilder.websiteProfileFallback', 'Leave the name or bio blank to use your iHYPE profile text.')}</p>
      <label className="ih-builder-background">
        {t('siteBuilder.websiteAccent', 'Accent color')}
        <input type="color" disabled={disabled} value={site.accentColor || profileMicrositeThemePalettes[site.theme].accent}
          onChange={event => onChange({ accentColor: event.currentTarget.value })} />
      </label>
      {site.accentColor && <button type="button" disabled={disabled} onClick={() => onChange({ accentColor: '' })}>
        {t('siteBuilder.resetWebsiteAccent', 'Use theme accent')}
      </button>}
      {uploader(t('siteBuilder.uploadWebsiteHero', 'Upload website header image'), onUploadHero)}
      {hero && site.backgroundImages.hero && <button type="button" disabled={disabled} onClick={onRemoveHero}>
        {t('siteBuilder.resetWebsiteHero', 'Use profile header image')}
      </button>}
      {uploader(t('siteBuilder.uploadWebsiteGallery', 'Add gallery image'), onUploadGallery, site.galleryImages.length >= 12)}
      {site.galleryImages.map((file, index) => <button type="button" key={file} disabled={disabled}
        onClick={() => onChange({ galleryImages: site.galleryImages.filter(item => item !== file) })}>
        {t('siteBuilder.removeGalleryImage', 'Remove gallery image {number}').replace('{number}', String(index + 1))}
      </button>)}
      {error && <p role="alert">{error}</p>}
      {site.videoLinks.map((link, index) => (
        <div key={index} className="ih-builder-background">
          <label>
            {t('siteBuilder.externalVideoUrl', 'YouTube or Vimeo URL')}
            <input type="url" maxLength={2048} value={link} disabled={disabled}
              onChange={event => onChange({ videoLinks: site.videoLinks.map((value, i) => i === index ? event.currentTarget.value : value) })} />
          </label>
          <button type="button" disabled={disabled} onClick={() => onChange({ videoLinks: site.videoLinks.filter((_, i) => i !== index) })}>
            {t('siteBuilder.removeExternalVideo', 'Remove video link')}
          </button>
        </div>
      ))}
      <button type="button" disabled={disabled || site.videoLinks.length >= 8} onClick={() => onChange({
        videoLinks: [...site.videoLinks, ''], sections: { ...site.sections, videos: true },
      })}>{t('siteBuilder.addExternalVideo', 'Add YouTube or Vimeo video')}</button>
      {profile.type === 'ARTIST' && <>
        <Link href={`/app/me/profiles?tab=creator&editor=media&profile=${encodeURIComponent(profile.id)}`}>
          {t('siteBuilder.manageWebsiteTracks', 'Upload or manage tracks')}
        </Link>
        <label className="ih-builder-background">
        <input type="checkbox" checked={site.stickyAudio} disabled={disabled}
          onChange={event => onChange({ stickyAudio: event.currentTarget.checked,
            sections: { ...site.sections, music: event.currentTarget.checked || site.sections.music } })} />
        {t('siteBuilder.enableStickyAudio', 'Keep the latest published track in a bottom player')}
        </label>
      </>}
    </details>
  );
}
