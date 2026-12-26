'use client';

import Link from 'next/link';
import { useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type MouseEvent } from 'react';
import { SiteDrawGeometry } from '@/components/SiteDrawGeometry';
import { geometryStyle, type SiteGeometry } from '@/lib/site-geometry';
import { SiteFeaturedShow } from '@/components/SiteFeaturedShow';
import { SiteFeaturedRelease } from '@/components/SiteFeaturedRelease';
import { SiteBackgroundArt } from '@/components/SiteBackgroundArt';
import { SiteBackgroundSelect } from '@/components/SiteBackgroundSelect';
import { useI18n } from '@/components/I18nProvider';
import { formatCalendarDay, formatDoorTime } from '@/lib/format-locale';
import { micrositeThemeVars } from '@/lib/profile-design';
import { DEFAULT_SITE_FRAME, MAX_SITE_LINKS, firstFeatured, isSafeSiteUrl, orderedSiteSections, siteHeroImage, siteHeroPosition, siteGraphicKey, siteBackgroundImage, siteModuleLayouts, siteSectionLabels, type SiteBackground, type SiteConfig, type SiteGraphicTarget, type SiteFrame, type SiteSectionId } from '@/lib/profile-site';

type PreviewTrack = { hexId: string; title: string; artworkUrl: string | null };
export type SitePreviewContent = {
  events: ({ id: string } & (
    { kind: 'show'; startsAt: string; title: string; timeZone: string | null; slug: string; isTicketed: boolean;
      venueProfile: { name: string; city: string | null; stateRegion: string | null } | null } | { kind: 'tour'; date: string; title: string | null }
  ))[];
  tracks: PreviewTrack[];
  release: PreviewTrack | null;
  latestRelease: PreviewTrack | null;
};

function TrackCard({ track, artwork = true }: { track: PreviewTrack; artwork?: boolean }) {
  return (
    <div className="ih-site-track">
      <div className="ih-site-track-heading">
        {artwork && (track.artworkUrl ? <img src={track.artworkUrl} alt="" loading="lazy" /> : <span className="ih-site-track-placeholder" aria-hidden="true">♫</span>)}
        <strong>{track.title}</strong>
      </div>
      <audio controls preload="none" src={`/api/media/${track.hexId}`} aria-label={track.title} />
    </div>
  );
}

export function SiteCreatorCanvas({ profile, site, content, videos, disabled, onReorder, onVisibility, onGeometry, featureSettings, onFeaturedShow, onFeaturedRelease, onModuleLayout, onModuleBackground, onFrame, uploadingBackground, onUploadBackground, onRemoveBackground, onContactChange, onHousePlaylistChange, onLinksChange, onLeave }: {
  profile: {
    id: string; name: string; type: string; heroImage: string | null; headline: string | null;
    capacity: number | null; roomType: string | null; addressLine1: string | null; city: string | null; stateRegion: string | null; country: string | null; postalCode: string | null; hoursText: string | null;
    bio: string | null; aboutContent: string | null;
    merchUrl: string | null; merchContent: string | null;
  };
  site: SiteConfig;
  content: SitePreviewContent | null;
  videos: { id: string; title: string; isPublished: boolean }[];
  disabled: boolean;
  onReorder: (from: SiteSectionId, to: SiteSectionId) => void;
  onVisibility: (id: SiteSectionId, checked: boolean) => void;
  onGeometry: (id: SiteSectionId, rect?: SiteGeometry) => void;
  featureSettings?: (section: 'shows' | 'release') => ReactNode;
  onFeaturedShow: (id: string) => void;
  onFeaturedRelease: (id: string) => void;
  onModuleLayout: <M extends keyof SiteConfig['moduleLayouts']>(module: M, layout: SiteConfig['moduleLayouts'][M]) => void;
  onModuleBackground: (id: SiteSectionId, background: SiteBackground) => void;
  onFrame: (target: SiteGraphicTarget, frame: SiteFrame) => void;
  uploadingBackground: SiteGraphicTarget | null;
  onUploadBackground: (target: SiteGraphicTarget, file: File) => Promise<void>;
  onRemoveBackground: (target: SiteGraphicTarget) => void;
  onContactChange: (value: string) => void;
  onHousePlaylistChange: (value: string) => void;
  onLinksChange: (links: SiteConfig['links']) => void;
  onLeave: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const { locale, t } = useI18n();
  const returnTo = useRef<{ element: HTMLButtonElement; scroller: Element; top: number } | null>(null);
  const drag = useRef<SiteSectionId | null>(null);
  const [canvasSize, setCanvasSize] = useState<'phone' | 'desktop'>('phone');
  const [announcement, setAnnouncement] = useState('');
  const [target, setTarget] = useState<{ id: SiteSectionId; list: 'organizer' | 'canvas' } | null>(null);
  const order = orderedSiteSections(site.sectionOrder, profile.type);
  const [chosen, setChosen] = useState<SiteSectionId>(order[0] ?? 'about');
  const [drawing, setDrawing] = useState<SiteSectionId | null>(null);
  const [draftGeometry, setDraftGeometry] = useState<SiteGeometry>();
  function selectDraw(id: SiteSectionId) {
    setDraftGeometry(undefined);
    setDrawing(id);
    if (!site.sections[id]) onVisibility(id, true);
    requestAnimationFrame(() => document.getElementById(`edit-site-${id}`)?.scrollIntoView({ block: 'start' }));
  }
  const label = (id: SiteSectionId) => id === 'shows' && profile.type === 'ARTIST'
    ? t('siteBuilder.upcomingTour', 'Upcoming tour') : siteSectionLabels[id];

  function dropTarget(event: PointerEvent<HTMLButtonElement>) {
    const card = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-sort-section]');
    const list = event.currentTarget.closest('[data-site-sort-list]');
    const id = card?.dataset.sortSection as SiteSectionId | undefined;
    return card && list && list === card.closest('[data-site-sort-list]') && id && order.includes(id) ? id : null;
  }

  function moveSection(from: SiteSectionId, to: SiteSectionId) {
    if (from === to) return;
    onReorder(from, to);
    setAnnouncement(t('siteBuilder.sectionMoved', 'Moved {section} near {target}.').replace('{section}', label(from)).replace('{target}', label(to)));
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    const from = drag.current;
    const to = cancelled ? null : dropTarget(event);
    drag.current = null;
    setTarget(null);
    if (from && to) moveSection(from, to);
  }

  function dragHandle(id: SiteSectionId, list: 'organizer' | 'canvas') {
    return (
      <button
        type="button" disabled={disabled} className="ih-builder-drag"
        aria-label={`${t('siteBuilder.dragSection', 'Drag section')}: ${label(id)}`}
        onPointerDown={event => {
          if (event.button !== 0 || !event.isPrimary) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = id;
          setTarget({ id, list });
        }}
        onPointerMove={event => {
          if (!drag.current) return;
          const next = dropTarget(event);
          setTarget(next ? { id: next, list } : null);
        }}
        onPointerUp={event => finishDrag(event)}
        onLostPointerCapture={event => finishDrag(event, true)}
      >⠿</button>
    );
  }

  function visibility(id: SiteSectionId) {
    return (
      <label className="ih-builder-visibility">
        <input aria-label={`${t('siteBuilder.showSection', 'Show section')}: ${label(id)}`} type="checkbox"
          checked={site.sections[id]} disabled={disabled} onChange={event => onVisibility(id, event.target.checked)} />
        <span>{site.sections[id] ? t('siteBuilder.visibleSection', 'Visible') : t('siteBuilder.hiddenSection', 'Hidden')}</span>
      </label>
    );
  }

  function arrows(id: SiteSectionId, index: number) {
    return (
      <>
        <button type="button" disabled={disabled || index === 0} aria-label={`${t('siteBuilder.moveUp', 'Move up')}: ${label(id)}`} onClick={() => moveSection(id, order[index - 1])}>↑</button>
        <button type="button" disabled={disabled || index === order.length - 1} aria-label={`${t('siteBuilder.moveDown', 'Move down')}: ${label(id)}`} onClick={() => moveSection(id, order[index + 1])}>↓</button>
      </>
    );
  }

  const events = content?.events ?? [];
  const eligibleShows = events.filter(event => event.kind === 'show');
  const featuredShow = eligibleShows.find(show => show.id === site.featuredShowId) ??
    eligibleShows.reduce<typeof eligibleShows[number] | undefined>((next, show) => !next || show.startsAt < next.startsAt ? show : next, undefined);
  const releaseOptions = [...new Map([...(content?.tracks ?? []), ...[content?.release, content?.latestRelease]
    .filter((track): track is PreviewTrack => Boolean(track))].map(track => [track.hexId, track])).values()];
  const featuredRelease = releaseOptions.find(track => track.hexId === site.featuredReleaseId) ?? content?.latestRelease ?? content?.release;
  const layouts = {
    shows: { list: t('siteBuilder.showLayoutList', 'List'), cards: t('siteBuilder.showLayoutCards', 'Cards') },
    release: { artwork: t('siteBuilder.releaseLayoutArtwork', 'Artwork-led'), compact: t('siteBuilder.releaseLayoutCompact', 'Compact player') },
    links: { cards: t('siteBuilder.linksLayoutCards', 'Cards'), buttons: t('siteBuilder.linksLayoutButtons', 'Buttons'), text: t('siteBuilder.linksLayoutText', 'Text links') },
  };

  function layoutControl<M extends keyof SiteConfig['moduleLayouts']>(id: M) {
    return (
      <label className="ih-builder-background">
        {t('siteBuilder.moduleLayout', 'Module layout')}
        <select aria-label={`${label(id)} · ${t('siteBuilder.moduleLayout', 'Module layout')}`} value={site.moduleLayouts[id]} disabled={disabled}
          onChange={event => onModuleLayout(id, event.target.value as SiteConfig['moduleLayouts'][M])}>
          {siteModuleLayouts[id].map(layout => <option key={layout} value={layout}>{(layouts[id] as Record<string, string>)[layout]}</option>)}
        </select>
      </label>
    );
  }

  const updateLink = (index: number, field: 'label' | 'url', value: string) =>
    onLinksChange(site.links.map((link, i) => i === index ? { ...link, [field]: value } : link));

  const editProfile = `/app/me/profiles?profile=${encodeURIComponent(profile.id)}&workspace=about`;
  const displayDate = { month: 'short', day: 'numeric', year: 'numeric' } as const;
  const layoutSettings: Partial<Record<SiteSectionId, ReactNode>> = {
    shows: (
      <>
        {layoutControl('shows')}
        <label className="ih-builder-background">
          {t('siteBuilder.featuredShow', 'Featured show')}
          <select value={site.featuredShowId} disabled={disabled} onChange={event => onFeaturedShow(event.target.value)}>
            <option value="">{t('siteBuilder.nextShowAuto', 'Next upcoming show')}</option>
            {site.featuredShowId && !eligibleShows.some(show => show.id === site.featuredShowId) && (
              <option value={site.featuredShowId}>{t('siteBuilder.showNoLongerUpcoming', 'Pinned show unavailable · using next show')}</option>
            )}
            {eligibleShows.map(show => (
              <option key={show.id} value={show.id}>{show.title} · {formatDoorTime(locale, show.startsAt, show.timeZone, displayDate)}</option>
            ))}
          </select>
        </label>
      </>
    ),
    release: (
      <>
        {layoutControl('release')}
        <label className="ih-builder-background">
          {t('siteBuilder.featuredRelease', 'Featured release')}
          <select value={site.featuredReleaseId} disabled={disabled} onChange={event => onFeaturedRelease(event.target.value)}>
            <option value="">{t('siteBuilder.latestReleaseAuto', 'Latest published release')}</option>
            {site.featuredReleaseId && !releaseOptions.some(track => track.hexId === site.featuredReleaseId) && (
              <option value={site.featuredReleaseId}>{t('siteBuilder.releaseUnavailable', 'Pinned release unavailable · using latest release')}</option>
            )}
            {releaseOptions.map(track => <option key={track.hexId} value={track.hexId}>{track.title}</option>)}
          </select>
        </label>
      </>
    ),
    links: layoutControl('links'),
  };

  const hero = siteHeroImage(site, profile);
  const bio = site.bio || profile.aboutContent || profile.bio;
  const modules: Record<SiteSectionId, ReactNode> = {
    gallery: site.galleryImages.length ? <div className="ih-site-gallery">
      {site.galleryImages.map((file, index) => <figure key={index}>
        <img loading="lazy" alt={site.galleryDescriptions[file]?.alt ?? ''} src={`/cdn/${siteGraphicKey(profile.id, file)}`} />
        {site.galleryDescriptions[file]?.caption && <figcaption>{site.galleryDescriptions[file].caption}</figcaption>}
      </figure>)}
    </div> : null,
    about: bio ? <p className="ih-site-copy">{bio}</p> : null,
    shows: (
      <>
        {events.length > 0 && (
          <div className="ih-site-show-list" data-layout={site.moduleLayouts.shows}>
            {firstFeatured(events, show => show.kind === 'show' && show.id === featuredShow?.id).map(show => {
              if (show.kind === 'show' && show.id === featuredShow?.id) {
                const place = [show.venueProfile?.city, show.venueProfile?.stateRegion].filter(Boolean).join(', ');
                return (
                  <SiteFeaturedShow key={`show-${show.id}`} title={show.title}
                    marker={show.id === site.featuredShowId ? t('siteBuilder.featuredShow', 'Featured show') : t('siteBuilder.nextShow', 'Next show')}
                    startsAt={show.startsAt}
                    doorTime={formatDoorTime(locale, show.startsAt, show.timeZone, { ...displayDate, hour: 'numeric', minute: '2-digit' })}
                    venue={[show.venueProfile?.name, place].filter(Boolean).join(' · ')}
                    href={`/shows/${show.slug}`} external
                    action={show.isTicketed ? t('siteBuilder.ticketsAndDetails', 'Tickets & details') : t('siteBuilder.showDetails', 'Show details')} />
                );
              }
              return (
                <div className="ih-site-show" key={`${show.kind}-${show.id}`}>
                  <time className="ih-site-show-date" dateTime={show.kind === 'show' ? show.startsAt : show.date}>
                    {show.kind === 'show'
                      ? formatDoorTime(locale, show.startsAt, show.timeZone, displayDate)
                      : formatCalendarDay(locale, show.date, displayDate)}
                  </time>
                  <span>{show.title || t('siteBuilder.tourDate', 'Tour date')}</span>
                </div>
              );
            })}
          </div>
        )}
      </>
    ),
    music: content?.tracks.length ? <div className="ih-site-track-list">{content.tracks.slice(0, 6).map(track => <TrackCard key={track.hexId} track={track} />)}</div> : null,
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
    release: (
      <>
        {featuredRelease && <SiteFeaturedRelease privatePreview track={featuredRelease} layout={site.moduleLayouts.release} />}
      </>
    ),
    request: <p className="ih-site-copy">{t('siteBuilder.recommendModulePreview', 'A recommendation adds to artist and venue stats and sends a notification. Only the listener’s general area may be shared.')}</p>,
    housePlaylist: <label className="ih-builder-background">
      {t('siteBuilder.housePlaylistAddress', 'Playlist address')}
      <input type="text" inputMode="url" maxLength={2048} value={site.housePlaylistUrl} disabled={disabled}
        onChange={event => onHousePlaylistChange(event.target.value)} />
      <small>{t('siteBuilder.housePlaylistHint', 'Paste a Spotify playlist URL or your public iHYPE playlist link. Visitors need a free iHYPE account to open iHYPE playlists. Private or unavailable playlists are hidden from visitors.')}</small>
    </label>,
    venueSpecs: <div className="ih-site-copy">
      <p>{t('siteBuilder.venueDetailsPreview', 'Shows the venue details below on your public site when this section is enabled and published.')}</p>
      {profile.capacity != null && <p>{t('siteBuilder.venueCapacity', 'Capacity')}: {profile.capacity}</p>}
      {profile.roomType && <p>{t('siteBuilder.venueRoom', 'Room')}: {profile.roomType}</p>}
      {profile.hoursText && <p>{t('siteBuilder.venueHours', 'Hours')}: {profile.hoursText}</p>}
      {profile.addressLine1 && <p>{t('siteBuilder.venueAddress', 'Address')}: {[profile.addressLine1, profile.city, profile.stateRegion, profile.postalCode, profile.country].filter(Boolean).join(', ')}</p>}
      <Link href={editProfile} onClick={onLeave}>{t('siteBuilder.editVenueDetails', 'Edit venue details in your profile')}</Link>
    </div>,
    pitch: <p className="ih-site-copy">{t('siteBuilder.pitchModulePreview', 'Artists and other signed-in visitors can send a show proposal to your booking inbox.')}</p>,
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
      <p className="ih-builder-sr-status" role="status" aria-live="polite">{announcement}</p>
      <h2 id="ih-builder-canvas-heading">{t('siteBuilder.pageCanvas', 'Page canvas')}</h2>
      <p className="ih-builder-note">{t('siteBuilder.reorderModules', 'Drag a section by its handle or use the arrows. Hidden sections stay visible here while you edit.')}</p>
      <Link href={editProfile} onClick={onLeave}>{t('siteBuilder.editProfileContent', 'Edit profile content and artwork')}</Link>
      <div className="ih-builder-canvas-controls" role="group" aria-label={t('siteBuilder.previewSize', 'Canvas size')}>
        <button type="button" aria-pressed={canvasSize === 'desktop'} onClick={() => setCanvasSize('desktop')}>{t('siteBuilder.desktopPreview', 'Desktop')}</button>
        <button type="button" aria-pressed={canvasSize === 'phone'} onClick={() => setCanvasSize('phone')}>{t('siteBuilder.phonePreview', 'Phone')}</button>
      </div>
      <div className="site-draw-chooser">
        <label>{t('siteDraw.component', 'Component')}<select value={chosen} onChange={event => setChosen(event.target.value as SiteSectionId)} disabled={disabled}>
          {order.map(id => <option value={id} key={id}>{label(id)}</option>)}
        </select></label>
        <button type="button" disabled={disabled} onClick={() => selectDraw(chosen)}>{t('siteDraw.draw', 'Draw component')}</button>
      </div>
      <details className="ih-builder-organizer">
        <summary>{t('siteBuilder.sectionOrganizer', 'Section organizer')}</summary>
      <div className="ih-builder-component-tray" aria-label={t('siteBuilder.sectionOrganizer', 'Section organizer')}>
        {order.map(id => <div key={id} className="ih-builder-component-card"><button type="button" className="ih-builder-component" onClick={() => {
          const section = document.getElementById(`edit-site-${id}`);
          section?.focus({ preventScroll: true });
          section?.scrollIntoView({ block: 'start', behavior: 'auto' });
        }}><span aria-hidden="true" className="ih-builder-component-icon">{({ music: '♫', videos: '▶︎', gallery: '▧', shows: '◷', release: '◉', links: '↗', about: '✦', contact: '✉', merch: '◇', request: '✎', hype: '♥' } as Partial<Record<SiteSectionId, string>>)[id] ?? '◇'}</span><span>{label(id)}<small>{site.sections[id] ? t('siteBuilder.visibleSection', 'Visible') : t('siteBuilder.hiddenSection', 'Hidden')}</small></span></button><button type="button" className="ih-builder-component-toggle" disabled={disabled} aria-pressed={site.sections[id]} aria-label={`${site.sections[id] ? t('siteBuilder.hideSection', 'Hide section') : t('siteBuilder.addSection', 'Add section')}: ${label(id)}`} onClick={() => onVisibility(id, !site.sections[id])}>{site.sections[id] ? '−' : '+'}</button></div>)}
      </div>
        <ol data-site-sort-list="organizer">
          {order.map((id, index) => (
            <li key={id} data-sort-section={id} data-drop-target={target?.list === 'organizer' && target.id === id || undefined}>
              <div className="ih-builder-module-toolbar">
                {dragHandle(id, 'organizer')}
                <button className="ih-builder-organizer-edit" type="button" onClick={() => {
                  const section = document.getElementById(`edit-site-${id}`);
                  section?.focus({ preventScroll: true });
                  section?.scrollIntoView({ block: 'start' });
                }}>{label(id)} <span>{t('siteBuilder.jumpToEdit', 'Edit')}</span></button>
                {visibility(id)}
                {arrows(id, index)}
              </div>
            </li>
          ))}
        </ol>
      </details>
      {!content && <p role="status">{t('siteBuilder.previewContentUnavailable', 'Music and tour content could not be loaded. Reload to try again.')}</p>}
      <div className="ih-site ih-builder-canvas" data-canvas-size={canvasSize} data-custom-accent={site.accentColor || undefined} data-site-background={site.pageBackground} data-typography={site.typography} data-align={site.textAlign} data-spacing={site.spacing} data-site-sort-list="canvas" style={{ ...micrositeThemeVars(site.theme), '--site-custom-accent': site.accentColor || undefined } as CSSProperties}>
        <SiteBackgroundArt site={site} profile={profile} target="page" />
        <header className="ih-site-hero" data-layout={site.heroLayout}>
          {hero && <img className="ih-site-hero-image" src={hero} alt="" style={siteHeroPosition(site)} />}
          <div className="ih-site-hero-shade" />
          <div className="ih-site-hero-text">
            <h3>{site.displayName || profile.name}</h3>
            {(site.tagline || profile.headline) && <p>{site.tagline || profile.headline}</p>}
          </div>
        </header>
        {order.map((id, index) => {
          const moduleArt = siteBackgroundImage(site, profile, id);
          return (
            <section key={id} id={`edit-site-${id}`} tabIndex={-1} data-site-module={id} data-sort-section={id}
              data-drop-target={target?.list === 'canvas' && target.id === id || undefined}
              data-hidden-section={!site.sections[id] || undefined}
              className="ih-builder-module">
              <div className="ih-builder-module-toolbar">
                {dragHandle(id, 'canvas')}
                <h3><button type="button" onClick={event => {
                  let scroller: Element | null = event.currentTarget.parentElement;
                  while (scroller && !/^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) {
                    scroller = scroller.parentElement;
                  }
                  scroller ??= document.scrollingElement;
                  if (scroller) returnTo.current = { element: event.currentTarget, scroller, top: scroller.scrollTop };
                  const settings = document.querySelector<HTMLDetailsElement>(`#site-settings-${id}`);
                  if (settings) settings.open = true;
                  settings?.querySelector('summary')?.focus({ preventScroll: true });
                  settings?.scrollIntoView({ block: 'center' });
                }}>{label(id)}</button></h3>
                {visibility(id)}
                {arrows(id, index)}
                <button type="button" disabled={disabled} aria-expanded={drawing === id} onClick={() => { if (drawing === id) { setDrawing(null); setDraftGeometry(undefined); } else selectDraw(id); }}>{t('siteDraw.draw', 'Draw component')}</button>
              </div>
              <details className="ih-builder-module-settings" id={`site-settings-${id}`}>
                <summary>{t('siteBuilder.moduleSettings', 'Settings')}</summary>
                <button type="button" onClick={event => {
                  const details = event.currentTarget.closest('details');
                  if (details) details.open = false;
                  if (returnTo.current?.element.closest('section')?.id === `edit-site-${id}`) {
                    returnTo.current.element.focus({ preventScroll: true });
                    returnTo.current.scroller.scrollTop = returnTo.current.top;
                    returnTo.current = null;
                  } else {
                    details?.querySelector('summary')?.focus({ preventScroll: true });
                  }
                }}>{t('siteBuilder.returnToCanvas', 'Back to section')}</button>
                {layoutSettings[id]}
                {(id === 'shows' || id === 'release') && featureSettings?.(id)}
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
              </details>
              {drawing === id && <SiteDrawGeometry key={id} value={site.sectionGeometry[id]} label={label(id)} disabled={disabled}
                onPreview={setDraftGeometry} onChange={rect => onGeometry(id, rect)} />}
              <div className="site-draw-content" data-drawing={drawing === id || undefined} data-site-background={site.moduleBackgrounds[id] ?? 'theme'}
                style={geometryStyle(drawing === id ? draftGeometry ?? site.sectionGeometry[id] : site.sectionGeometry[id])}>
                <SiteBackgroundArt site={site} profile={profile} target={id} />
                {modules[id] ?? <p className="ih-site-copy">{t('siteBuilder.sectionEmpty', 'No content in this section yet.')}</p>}
              </div>
            </section>
          );
        })}
      </div>
    </section>
  );
}

