'use client';

import Link from 'next/link';
import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import { SiteBackgroundArt } from '@/components/SiteBackgroundArt';
import { SiteBackgroundSelect } from '@/components/SiteBackgroundSelect';
import { useI18n } from '@/components/I18nProvider';
import { formatCalendarDay, formatDoorTime } from '@/lib/format-locale';
import { micrositeThemeVars } from '@/lib/profile-design';
import { DEFAULT_SITE_FRAME, MAX_SITE_LINKS, isSafeSiteUrl, orderedSiteSections, siteBackgroundImage, siteSectionLabels, type SiteBackground, type SiteConfig, type SiteGraphicTarget, type SiteFrame, type SiteSectionId } from '@/lib/profile-site';

type PreviewTrack = { hexId: string; title: string; artworkUrl: string | null };
export type SitePreviewContent = {
  events: ({ id: string } & (
    { kind: 'show'; startsAt: string; title: string; timeZone: string | null } | { kind: 'tour'; date: string; title: string | null }
  ))[];
  tracks: PreviewTrack[];
  release: PreviewTrack | null;
};

function TrackCard({ track }: { track: PreviewTrack }) {
  return (
    <div className="ih-site-track">
      <div className="ih-site-track-heading">
        {track.artworkUrl && <img src={track.artworkUrl} alt="" loading="lazy" />}
        <strong>{track.title}</strong>
      </div>
      <audio controls preload="none" src={`/api/public-media/${track.hexId}`} aria-label={track.title} />
    </div>
  );
}

export function SiteCreatorCanvas({ profile, site, content, videos, disabled, onReorder, onVisibility, onModuleBackground, onFrame, uploadingBackground, onUploadBackground, onRemoveBackground, onContactChange, onLinksChange }: {
  profile: {
    id: string; name: string; type: string; heroImage: string | null; headline: string | null;
    bio: string | null; aboutContent: string | null;
    merchUrl: string | null; merchContent: string | null;
  };
  site: SiteConfig;
  content: SitePreviewContent | null;
  videos: { id: string; title: string; isPublished: boolean }[];
  disabled: boolean;
  onReorder: (from: SiteSectionId, to: SiteSectionId) => void;
  onVisibility: (id: SiteSectionId, checked: boolean) => void;
  onModuleBackground: (id: SiteSectionId, background: SiteBackground) => void;
  onFrame: (target: SiteGraphicTarget, frame: SiteFrame) => void;
  uploadingBackground: SiteGraphicTarget | null;
  onUploadBackground: (target: SiteGraphicTarget, file: File) => Promise<void>;
  onRemoveBackground: (target: SiteGraphicTarget) => void;
  onContactChange: (value: string) => void;
  onLinksChange: (links: SiteConfig['links']) => void;
}) {
  const { locale, t } = useI18n();
  const canvas = useRef<HTMLDivElement>(null);
  const drag = useRef<SiteSectionId | null>(null);
  const [target, setTarget] = useState<SiteSectionId | null>(null);
  const order = orderedSiteSections(site.sectionOrder, profile.type);
  const label = (id: SiteSectionId) => id === 'shows' && profile.type === 'ARTIST'
    ? t('siteBuilder.upcomingTour', 'Upcoming tour') : siteSectionLabels[id];

  function dropTarget(event: PointerEvent<HTMLButtonElement>) {
    const card = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-site-module]');
    const id = card?.dataset.siteModule as SiteSectionId | undefined;
    return card && canvas.current?.contains(card) && id && order.includes(id) ? id : null;
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    const from = drag.current;
    const to = cancelled ? null : dropTarget(event);
    drag.current = null;
    setTarget(null);
    if (from && to) onReorder(from, to);
  }

  const updateLink = (index: number, field: 'label' | 'url', value: string) =>
    onLinksChange(site.links.map((link, i) => i === index ? { ...link, [field]: value } : link));

  const editProfile = `/app/me/profiles?profile=${encodeURIComponent(profile.id)}`;
  const displayDate = { month: 'short', day: 'numeric', year: 'numeric' } as const;
  const modules: Record<SiteSectionId, ReactNode> = {
    about: profile.aboutContent || profile.bio ? <p className="ih-site-copy">{profile.aboutContent || profile.bio}</p> : null,
    shows: content?.events.length ? (
      <ul className="ih-builder-canvas-list">
        {content.events.map(show => (
          <li key={`${show.kind}-${show.id}`}>
            <time dateTime={show.kind === 'show' ? show.startsAt : show.date}>{show.kind === 'show'
              ? formatDoorTime(locale, show.startsAt, show.timeZone, displayDate)
              : formatCalendarDay(locale, show.date, displayDate)}</time>{' '}
            {show.title || t('siteBuilder.tourDate', 'Tour date')}
          </li>
        ))}
      </ul>
    ) : null,
    music: content?.tracks.length ? <div className="ih-site-track-list">{content.tracks.map(track => <TrackCard key={track.hexId} track={track} />)}</div> : null,
    videos: videos.length ? <ul className="ih-builder-canvas-list">{videos.map(video => (
      <li key={video.id}>{video.title} <small>{video.isPublished ? t('siteBuilder.videoPublic', 'Public') : t('siteBuilder.videoPrivate', 'Private')}</small></li>
    ))}</ul> : null,
    merch: isSafeSiteUrl(profile.merchUrl) ? <><p className="ih-site-copy">{profile.merchContent}</p><a href={profile.merchUrl} target="_blank" rel="noopener noreferrer">{profile.merchUrl}</a></> : null,
    contact: (
      <label className="ih-builder-background">
        {t('siteBuilder.siteContactAddress', 'External contact address')}
        <input type="text" inputMode="url" maxLength={2048} value={site.contactUrl} disabled={disabled}
          onChange={event => onContactChange(event.target.value)} />
        <small>{t('siteBuilder.siteContactAddressHint', 'Use an HTTPS contact page, mailto: email address, or tel: phone number.')}</small>
      </label>
    ),
    release: content?.release ? <TrackCard track={content.release} /> : null,
    request: <p className="ih-site-copy">{t('siteBuilder.recommendModulePreview', 'A recommendation adds to artist and venue stats and sends a notification. Only the listener’s general area may be shared.')}</p>,
    hype: <p className="ih-site-copy">{t('siteBuilder.hypeModulePreview', 'Visitors can Hype this profile and see its live count.')}</p>,
    links: (
      <div className="ih-builder-links">
        {site.links.map((link, index) => (
          <div className="ih-builder-link" key={index}>
            <label>{t('siteBuilder.linkLabel', 'Link label')}
              <input type="text" maxLength={80} value={link.label} disabled={disabled} onChange={e => updateLink(index, 'label', e.target.value)} />
            </label>
            <label>{t('siteBuilder.linkAddress', 'HTTPS address')}
              <input type="url" maxLength={2048} value={link.url} disabled={disabled} onChange={e => updateLink(index, 'url', e.target.value)} />
            </label>
            <button type="button" disabled={disabled} onClick={() => onLinksChange(site.links.filter((_, i) => i !== index))}>
              {t('siteBuilder.removeLink', 'Remove link')}
            </button>
          </div>
        ))}
        <button type="button" disabled={disabled || site.links.length >= MAX_SITE_LINKS}
          onClick={() => onLinksChange([...site.links, { label: '', url: '' }])}>
          {t('siteBuilder.addExternalLink', 'Add outside link')}
        </button>
      </div>
    ),
  };

  return (
    <section className="ih-builder-preview" aria-labelledby="ih-builder-canvas-heading">
      <h2 id="ih-builder-canvas-heading">{t('siteBuilder.pageCanvas', 'Page canvas')}</h2>
      <p className="ih-builder-note">{t('siteBuilder.reorderModules', 'Drag a section by its handle or use the arrows. Hidden sections stay visible here while you edit.')}</p>
      <Link href={editProfile}>{t('siteBuilder.editProfileContent', 'Edit profile content and artwork')}</Link>
      {!content && <p role="status">{t('siteBuilder.previewContentUnavailable', 'Music and tour content could not be loaded. Reload to try again.')}</p>}
      <div className="ih-site ih-builder-canvas" data-site-background={site.pageBackground} ref={canvas} style={micrositeThemeVars(site.theme) as CSSProperties}>
        <SiteBackgroundArt site={site} profile={profile} target="page" />
        <header className="ih-site-hero" data-layout={site.heroLayout}>
          {profile.heroImage && <img className="ih-site-hero-image" src={profile.heroImage} alt="" />}
          <div className="ih-site-hero-shade" />
          <div className="ih-site-hero-text">
            <h3>{profile.name}</h3>
            {(site.tagline || profile.headline) && <p>{site.tagline || profile.headline}</p>}
          </div>
        </header>
        {order.map((id, index) => {
          const moduleArt = siteBackgroundImage(site, profile, id);
          return (
            <section key={id} data-site-module={id} data-drop-target={target === id || undefined}
              data-site-background={site.moduleBackgrounds[id] ?? 'theme'} className="ih-builder-module">
              <SiteBackgroundArt site={site} profile={profile} target={id} />
              <div className="ih-builder-module-toolbar">
                <button
                  type="button" disabled={disabled} className="ih-builder-drag"
                  aria-label={`${t('siteBuilder.dragSection', 'Drag section')}: ${label(id)}`}
                  onPointerDown={event => {
                    if (event.button !== 0 || !event.isPrimary) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    drag.current = id;
                    setTarget(id);
                  }}
                  onPointerMove={event => { if (drag.current) setTarget(dropTarget(event)); }}
                  onPointerUp={event => finishDrag(event)}
                  onLostPointerCapture={event => finishDrag(event, true)}
                >⠿</button>
                <h3>{label(id)}</h3>
                <label className="ih-builder-visibility">
                  <input type="checkbox" checked={site.sections[id]} disabled={disabled} onChange={e => onVisibility(id, e.target.checked)} />
                  {site.sections[id] ? t('siteBuilder.visibleSection', 'Visible') : t('siteBuilder.hiddenSection', 'Hidden')}
                </label>
                <button type="button" disabled={disabled || index === 0} aria-label={`${t('siteBuilder.moveUp', 'Move up')}: ${label(id)}`} onClick={() => onReorder(id, order[index - 1])}>↑</button>
                <button type="button" disabled={disabled || index === order.length - 1} aria-label={`${t('siteBuilder.moveDown', 'Move down')}: ${label(id)}`} onClick={() => onReorder(id, order[index + 1])}>↓</button>
              </div>
              <SiteBackgroundSelect
                label={t('siteBuilder.moduleBackground', 'Module background')}
                context={label(id)}
                value={site.moduleBackgrounds[id] ?? 'theme'}
                disabled={disabled}
                hasImage={Boolean(site.backgroundImages[id])}
                theme={site.theme}
                frame={moduleArt ? site.backgroundFrames[id] ?? DEFAULT_SITE_FRAME : undefined}
                onFrame={frame => onFrame(id, frame)}
                uploading={uploadingBackground === id}
                onUpload={file => onUploadBackground(id, file)}
                onRemove={() => onRemoveBackground(id)}
                onChange={background => onModuleBackground(id, background)}
              />
              {modules[id] ?? <p className="ih-site-copy">{t('siteBuilder.sectionEmpty', 'No content in this section yet.')}</p>}
            </section>
          );
        })}
      </div>
    </section>
  );
}
