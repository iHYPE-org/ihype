'use client';

import { useState } from 'react';
import { siteArtworkContrast } from '@/lib/site-background-editor';
import type { SiteConfig } from '@/lib/profile-site';
import { useI18n } from '@/components/I18nProvider';
import { siteBackgrounds, type SiteBackground, type SiteFrame } from '@/lib/profile-site';

export function SiteBackgroundSelect({ label, context, value, disabled, uploading, hasImage, frame, theme, onFrame, onChange, onUpload, onRemove }: {
  label: string;
  context?: string;
  value: SiteBackground;
  disabled: boolean;
  uploading: boolean;
  hasImage: boolean;
  frame?: SiteFrame;
  theme: SiteConfig['theme'];
  onFrame: (frame: SiteFrame) => void;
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
      {frame && (
        <details>
          <summary>{t('siteBuilder.cropAndContrast', 'Crop and text contrast')}</summary>
          {([
            ['x', t('siteBuilder.focalHorizontal', 'Horizontal focus'), 0, 100],
            ['y', t('siteBuilder.focalVertical', 'Vertical focus'), 0, 100],
            ['zoom', t('siteBuilder.artworkZoom', 'Zoom'), 100, 200],
          ] as const).map(([axis, description, min, max]) => (
            <label key={axis} className="ih-builder-crop">
              <span>{description} · {frame[axis]}%</span>
              <input type="range" min={min} max={max} value={frame[axis]} disabled={disabled}
                onChange={event => onFrame({ ...frame, [axis]: Number(event.target.value) })} />
            </label>
          ))}
          <label className="ih-builder-crop">
            <span>Text overlay · {frame.overlay ?? 87}%</span>
            <input type="range" min={50} max={100} value={frame.overlay ?? 87} disabled={disabled}
              onChange={event => onFrame({ ...frame, overlay: Number(event.target.value) })} />
          </label>
          <label>
            <input type="checkbox" checked={Boolean(frame.mobile)} disabled={disabled}
              onChange={event => onFrame({ ...frame, mobile: event.target.checked ? { x: frame.x, y: frame.y, zoom: frame.zoom } : undefined })} />
            Separate phone crop
          </label>
          {frame.mobile && (['x', 'y', 'zoom'] as const).map(axis => (
            <label key={axis} className="ih-builder-crop">
              <span>Phone {axis === 'x' ? 'horizontal focus' : axis === 'y' ? 'vertical focus' : 'zoom'} · {frame.mobile![axis]}%</span>
              <input type="range" min={axis === 'zoom' ? 100 : 0} max={axis === 'zoom' ? 200 : 100}
                value={frame.mobile![axis]} disabled={disabled} onChange={event => {
                  if (frame.mobile) onFrame({ ...frame, mobile: { ...frame.mobile, [axis]: Number(event.target.value) } });
                }} />
            </label>
          ))}
          <small role={siteArtworkContrast(theme, frame.overlay) < 4.5 ? 'status' : undefined}>{t('siteBuilder.artworkContrastEstimate', 'Estimated minimum text contrast over the image: {ratio}:1')
            .replace('{ratio}', siteArtworkContrast(theme, frame.overlay).toFixed(1))}{siteArtworkContrast(theme, frame.overlay) < 4.5 && ' · Increase the text overlay for better readability.'}</small>
        </details>
      )}
    </div>
  );
}
