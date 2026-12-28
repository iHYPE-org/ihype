import { publicProfileCopy } from '@/lib/profile-copy';
import type { OwnerEditTarget } from '@/lib/site-owner-edit';
import { geometryStyle } from '@/lib/site-geometry';
import Link from 'next/link';
import type { Metadata } from 'next';
import { cache, type CSSProperties } from 'react';
import { micrositeThemeVars } from '@/lib/profile-design';
import { readProfileSiteContent } from '@/lib/profile-site-content';
import { auth } from '@/lib/auth';
import { SiteFeaturedShow } from '@/components/SiteFeaturedShow';
import { SiteFeaturedRelease } from '@/components/SiteFeaturedRelease';
import { SitePrimaryLink, SiteVisitTracker } from '@/components/SiteEngagementTracking';
import { SiteBackgroundArt } from '@/components/SiteBackgroundArt';
import { canManageOwnedResource } from '@/lib/permissions';
import { SiteRecommend } from '@/components/SiteRecommend';
import { HypeButton } from '@/components/HypeButton';
import { SitePitchForm } from '@/components/SitePitchForm';
import { SiteQuickDock } from '@/components/SiteQuickDock';
import { getLocale, getServerT } from '@/lib/i18n/server';
import { formatCalendarDay, formatDate, formatDoorTime, formatNumber } from '@/lib/format-locale';
import { notFound } from 'next/navigation';
import { db } from '@/lib/db';
import { siteHeroImage, siteHeroPosition, siteGraphicKey, siteVideoEmbed, activeSiteFeatures, readProfileSiteConfig, readSiteWorkspace, isSafeSiteContactUrl, isSafeSiteUrl, parseHousePlaylistUrl, isPublicSiteEligible, orderedSiteSections, resolveSitePrimaryAction, profileSiteShareCard, siteSectionLabels, type SiteSectionId } from '@/lib/profile-site';
import { shouldHideDemoContent, isDemoUser } from '@/lib/runtime-flags';
import { SiteMusicPlayer } from '@/components/SiteMusicPlayer';
import { SitePublicFragment } from '@/components/SitePublicFragment';
import { PublicShareButton } from '@/components/PublicShareButton';
import { publicTrackAnchor } from '@/lib/public-share';
import { SiteVideoPlayer } from './SiteVideoPlayer';
import './site.css';

export const dynamic = 'force-dynamic';

// Share the eligibility lookup between metadata and rendering within a request.
const getSiteProfile = cache(async (slug: string) => {
  const profile = await db.profile.findUnique({
    where: { slug },
    select: {
      id: true, slug: true, name: true, type: true, headline: true, bio: true,
      aboutContent: true, links: true, city: true, stateRegion: true, heroImage: true, avatarImage: true,
      hypeCount: true, merchUrl: true, merchContent: true,
      capacity: true, roomType: true, addressLine1: true, postalCode: true, country: true, hoursText: true,
      ownerId: true, siteConfig: true, verificationStatus: true, discoverable: true,
      owner: { select: { email: true, username: true } },
    },
  });
  if (!profile || !['ARTIST', 'VENUE'].includes(profile.type)) return null;
  if (shouldHideDemoContent() && isDemoUser(profile.owner)) return null;
  return profile;
});

async function getPublishedSite(slug: string) {
  const profile = await getSiteProfile(slug);
  if (!profile || !isPublicSiteEligible(profile)) return null;
  const site = readProfileSiteConfig(profile.siteConfig);
  return site.published ? { profile, site } : null;
}

async function getDraftPreview(slug: string) {
  const session = await auth();
  if (!session?.user?.id) return null;
  const profile = await getSiteProfile(slug);
  if (!profile || !canManageOwnedResource(session, profile.ownerId)) return null;
  return { profile, site: readSiteWorkspace(profile.siteConfig, profile.type, profile).draft };
}

type SitePageProps = {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<{ preview?: string; embedded?: string; edit?: string; audience?: string; via?: string }>;
};

export async function generateMetadata({ params, searchParams }: SitePageProps): Promise<Metadata> {
  if ((await searchParams)?.preview === 'draft') return { title: 'Private website preview', robots: { index: false, follow: false } };
  const { slug } = await params;
  const page = await getPublishedSite(slug);
  if (!page) return { title: 'Page not found', robots: { index: false } };
  const share = profileSiteShareCard(page.site, page.profile);
  return {
    title: `${page.site.displayName || page.profile.name} | Official ${page.profile.type === 'VENUE' ? 'Venue' : 'Artist'} Website`,
    description: share.description,
    alternates: { canonical: `/site/${page.profile.slug}` },
    openGraph: {
      title: share.title,
      description: share.description,
      url: `/site/${page.profile.slug}`,
      images: share.image ? [{ url: share.image }] : undefined,
    },
    twitter: {
      card: share.image ? 'summary_large_image' : 'summary',
      title: share.title,
      description: share.description,
      images: share.image ? [share.image] : undefined,
    },
  };
}

export default async function ProfileSite({ params, searchParams }: SitePageProps) {
  const { slug } = await params;
  const query = await searchParams;
  const preview = query?.preview === 'draft';
  const embedded = preview && query?.embedded === '1';
  const ownerEditing = embedded && query?.edit === '1';
  const audience = preview ? query?.audience : undefined;
  const signedInPreview = audience === 'follower' || audience === 'creator';
  const result = preview ? await getDraftPreview(slug) : await getPublishedSite(slug);
  if (!result) notFound();
  const { profile, site } = result;
  // The edit capability is only emitted after the owner-authorized draft
  // lookup above. The parent additionally verifies this exact frame/document.
  const t = ownerEditing ? await getServerT() : null;
  const editLabels: Record<OwnerEditTarget, string> | null = t ? {
    artwork: t('siteOwnerEdit.artwork', 'Edit artwork'),
    bio: t('siteOwnerEdit.bio', 'Edit bio'),
    tracks: t('siteOwnerEdit.tracks', 'Edit tracks'),
    gallery: t('siteOwnerEdit.gallery', 'Edit gallery'),
    externalVideo: t('siteOwnerEdit.externalVideo', 'Edit video links'),
    videos: t('siteOwnerEdit.videos', 'Edit videos'),
  } : null;
  function editControl(target: OwnerEditTarget) {
    if (!editLabels) return null;
    return <button type="button" className="ih-site-owner-edit" data-site-owner-edit={target}>
      <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m15 5 4 4M4 20l5-1L20 8a2.8 2.8 0 0 0-4-4L5 15z" /></svg>
      <span>{editLabels[target]}</span>
    </button>;
  }
  const features = activeSiteFeatures(site);
  const [locale, { events, tracks, videos, release, featuredShowId }, session] = await Promise.all([
    getLocale(),
    readProfileSiteContent(profile, site.sections, features),
    !preview && (site.sections.hype || site.sections.request || site.sections.pitch) ? auth() : Promise.resolve(null),
  ]);

  const viewerId = session?.user?.id;
  const canHype = Boolean(viewerId && viewerId !== profile.ownerId);
  const viewerHype = viewerId && canHype ? await db.profileHypeEvent.findUnique({
    where: { userId_profileId: { userId: viewerId, profileId: profile.id } },
    select: { createdAt: true },
  }).catch(() => null) : null;
  const name = site.displayName || profile.name;
  const hero = siteHeroImage(site, profile);
  const externalVideos = site.sections.videos ? site.videoLinks.flatMap(link => {
    const embed = siteVideoEmbed(link);
    return embed ? [embed] : [];
  }) : [];
  const audio = site.stickyAudio && profile.type === 'ARTIST' && site.sections.music ? tracks[0] : undefined;
  const contactUrl = site.sections.contact && isSafeSiteContactUrl(site.contactUrl) ? site.contactUrl : '';
  const copy = publicProfileCopy(profile);
  const about = site.sections.about ? site.bio || copy.about : null;
  const tagline = site.tagline || copy.headline;
  const location = [profile.city, profile.stateRegion].filter(Boolean).join(', ');
  const venueAddress = profile.addressLine1 ? [profile.addressLine1, profile.city, profile.stateRegion, profile.postalCode, profile.country].filter(Boolean).join(', ') : '';
  const merchUrl = isSafeSiteUrl(profile.merchUrl) ? profile.merchUrl : null;

  const playlist = profile.type === 'VENUE' && site.sections.housePlaylist ? parseHousePlaylistUrl(site.housePlaylistUrl) : null;
  const availableHousePlaylist = playlist?.kind === 'ihype'
    ? await db.fanPlaylist.findFirst({ where: { id: playlist.id, userId: profile.ownerId, isPublic: true }, select: { id: true } })
    : playlist;
  const housePlaylistHref = availableHousePlaylist ? playlist?.href : undefined;

  const visible: Record<SiteSectionId, boolean> = {
    about: Boolean(about),
    shows: events.length > 0,
    music: tracks.length > 0,
    videos: videos.length > 0 || externalVideos.length > 0,
    gallery: site.sections.gallery && site.galleryImages.length > 0,
    merch: site.sections.merch && Boolean(merchUrl),
    contact: Boolean(contactUrl),
    links: site.sections.links && site.links.length > 0,
    release: Boolean(release),
    request: site.sections.request,
    hype: site.sections.hype,
    pitch: profile.type === 'VENUE' && site.sections.pitch,
    housePlaylist: Boolean(housePlaylistHref),
    venueSpecs: profile.type === 'VENUE' && site.sections.venueSpecs && Boolean(profile.capacity != null || profile.roomType || profile.hoursText || venueAddress),
  };
  const order = orderedSiteSections(site.sectionOrder, profile.type).filter((id) => visible[id]);

  const primary = resolveSitePrimaryAction(site.primaryAction, profile.type, visible);
  const primaryLinks = {
    release: { label: 'Listen to the featured release', href: '#release' },
    shows: { label: profile.type === 'ARTIST' ? 'See upcoming tour' : 'See upcoming shows', href: '#shows' },
    music: { label: 'Listen to music', href: '#music' },
    contact: { label: 'Contact us', href: contactUrl },
    merch: { label: 'Shop merch', href: merchUrl ?? '' },
  };
  const sectionLinks = order.map(id => (
    <a key={id} href={`#${id}`}>{id === 'shows' && profile.type === 'ARTIST' ? 'Upcoming tour' : siteSectionLabels[id]}</a>
  ));

  return (
    <main className={`ih-site ih-site--${site.theme}`} data-custom-accent={site.accentColor || undefined} data-site-background={site.pageBackground}
      data-embedded-preview={embedded || undefined} data-owner-edit-profile={ownerEditing ? profile.id : undefined} data-typography={site.typography} data-align={site.textAlign} data-spacing={site.spacing} style={{ ...micrositeThemeVars(site.theme), '--site-custom-accent': site.accentColor || undefined } as CSSProperties}>
      {!preview && <><SiteVisitTracker profileId={profile.id} viaShareCard={query?.via === 'share-card'} /><SitePublicFragment /></>}
      <SiteBackgroundArt site={site} profile={profile} target="page" />
      <div className="ih-site-inner">
        <nav className="ih-site-nav" aria-label="Website navigation">
          <Link prefetch={false} href="/" className="ih-site-brand">iHYPE<span> / Sites</span></Link>
          <div className="ih-site-nav-links ih-site-nav-desktop">{sectionLinks}</div>
          {order.length > 0 && (
            <details className="ih-site-nav-mobile">
              <summary>Sections</summary>
              <div className="ih-site-nav-links">{sectionLinks}</div>
            </details>
          )}
        </nav>

        <header className="ih-site-hero" data-layout={site.heroLayout}>
          {hero && <img className="ih-site-hero-image" src={hero} alt="" style={siteHeroPosition(site)} fetchPriority="high" />}
          <div className="ih-site-hero-shade" />
          <div className="ih-site-hero-text">
            {!hero && profile.avatarImage && site.heroLayout === 'compact' && <img className="ih-site-hero-avatar" src={profile.avatarImage} alt="" />}
            <span className="ih-site-eyebrow">{profile.type === 'VENUE' ? 'Live music venue' : 'Independent artist'}{location ? ` · ${location}` : ''}</span>
            <h1>{name}</h1>
            {tagline && <p>{tagline}</p>}
            {(primary || !preview) && (
              <div className="ih-site-hero-actions">
                {primary && <SitePrimaryLink destination={primary} profileId={preview ? undefined : profile.id} className="ih-site-button" href={primaryLinks[primary].href}
                  target={primary === 'merch' || (preview && primary === 'contact') ? '_blank' : undefined}
                  rel="noopener noreferrer">{primaryLinks[primary].label}</SitePrimaryLink>}
                {!preview && <PublicShareButton path={`/site/${profile.slug}`} title={name} />}
              </div>
            )}
            {ownerEditing && <div className="ih-site-owner-edit-row">
              {editControl('artwork')}
              {!visible.about && editControl('bio')}
              {profile.type === 'ARTIST' && !visible.music && !visible.release && editControl('tracks')}
              {profile.type === 'VENUE' && !visible.gallery && !visible.videos && editControl('gallery')}
            </div>}
          </div>
        </header>

        {audience === 'creator' && visible.request && <p className="ih-site-copy">Use Recommend to suggest a booking.</p>}
        {preview && !embedded && orderedSiteSections(site.sectionOrder, profile.type).some(id => site.sections[id] && !visible[id]) && (
          <details>
            <summary>Hidden empty sections</summary>
            <ul>{orderedSiteSections(site.sectionOrder, profile.type).filter(id => site.sections[id] && !visible[id])
              .map(id => <li key={id}>{siteSectionLabels[id]}</li>)}</ul>
          </details>
        )}
        {order.map((id) => {
          return (
            <section key={id} id={id} style={geometryStyle(site.sectionGeometry[id])} tabIndex={id === 'release' ? -1 : undefined} data-site-background={site.moduleBackgrounds[id] ?? 'theme'} className={id === 'merch' || id === 'contact' ? 'ih-site-section ih-site-contact' : 'ih-site-section'}>
              <SiteBackgroundArt site={site} profile={profile} target={id} />
              {id === 'about' && (<>
                  <h2>About {profile.name}</h2>
                  {editControl('bio')}
                  <p className="ih-site-copy">{about}</p>
              </>)}

              {id === 'shows' && (
                <details className="ih-site-tour" open={profile.type === 'VENUE' || site.moduleLayouts.shows === 'cards' || primary === 'shows' || Boolean(features.featuredShowId && featuredShowId === features.featuredShowId)}>
                  <summary><h2>{profile.type === 'ARTIST' ? 'Upcoming tour' : siteSectionLabels.shows}</h2></summary>
                  <div className="ih-site-show-list" data-layout={site.moduleLayouts.shows}>
                    {events.map(show => {
                      if (show.kind === 'tour') return (
                        <div className="ih-site-show" key={`tour-${show.id}`}>
                          <span className="ih-site-show-date">{formatCalendarDay(locale, show.date, { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                          <span>{show.title || 'Tour date'}</span>
                        </div>
                      );
                      if (show.id === featuredShowId) {
                        const venueLocation = [show.venueProfile?.city, show.venueProfile?.stateRegion].filter(Boolean).join(', ');
                        const venue = [show.venueProfile?.name, venueLocation].filter(Boolean).join(' · ');
                        return (
                          <SiteFeaturedShow key={`show-${show.id}`} title={show.title}
                            marker={show.id === features.featuredShowId ? 'Featured show' : 'Next show'}
                            startsAt={show.startsAt.toISOString()}
                            doorTime={formatDoorTime(locale, show.startsAt, show.timeZone, {
                              weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
                            })}
                            venue={venue} href={`/shows/${show.slug}`} action={show.isTicketed ? 'Tickets & details' : 'Show details'} />
                        );
                      }
                      return (
                        <Link prefetch={false} href={`/shows/${show.slug}`} className="ih-site-show" key={`show-${show.id}`}>
                          <span className="ih-site-show-date">{formatDoorTime(locale, show.startsAt, show.timeZone, { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                          <span>{show.title}</span>
                          <span aria-hidden="true">↗</span>
                        </Link>
                      );
                    })}
                  </div>
                </details>
              )}

              {id === 'music' && (<>
                  <h2>Music</h2>
                  {editControl('tracks')}
                  {audio ? <SiteMusicPlayer privatePreview={preview} tracks={tracks} quickActions={{ hype: visible.hype, shows: visible.shows, tickets: events.some(event => event.kind === 'show' && event.isTicketed), contact: visible.contact }} /> : <div className="ih-site-track-list">
                    {tracks.map(track => (
                      <div key={track.hexId} id={publicTrackAnchor(track.hexId) ?? undefined} tabIndex={-1} className="ih-site-track">
                        <div className="ih-site-track-heading">
                          {track.artworkUrl ? <img src={track.artworkUrl} alt="" loading="lazy" /> : <span className="ih-site-track-placeholder" aria-hidden="true">♫</span>}
                          <strong>{track.title}</strong>
                        </div>
                        <audio controls preload="none" src={preview ? `/api/media/${track.hexId}` : `/api/public-media/${track.hexId}`} aria-label={`Play ${track.title}`} />
                      </div>
                    ))}
                  </div>}
              </>)}

              {id === 'videos' && (<>
                  <h2>Videos</h2>
                  {editControl(videos.length ? 'videos' : 'externalVideo')}
                  <div className="ih-site-video-grid">
                    {externalVideos.map((src, index) => (
                      <figure className="ih-site-video" key={`external-${index}`}>
                        <SiteVideoPlayer title={`External video ${index + 1}`} embedUrl={src} />
                      </figure>
                    ))}
                    {videos.map(video => (
                      <figure className="ih-site-video" key={video.id}>
                        {video.muxPlaybackId && <SiteVideoPlayer title={video.title} playbackId={video.muxPlaybackId} />}
                        <figcaption>{video.title}</figcaption>
                      </figure>
                    ))}
                  </div>
              </>)}

              {id === 'gallery' && (<>
                  <h2>{siteSectionLabels.gallery}</h2>
                  {editControl('gallery')}
                  <div className="ih-site-gallery">
                    {site.galleryImages.map((file, index) => (
                      <figure key={index}>
                        <img src={`/cdn/${siteGraphicKey(profile.id, file)}`} alt={site.galleryDescriptions[file]?.alt ?? ''} loading="lazy" />
                        {site.galleryDescriptions[file]?.caption && <figcaption>{site.galleryDescriptions[file].caption}</figcaption>}
                      </figure>
                    ))}
                  </div>
              </>)}

              {id === 'merch' && (<>
                  <h2>Merchandise</h2>
                  {profile.merchContent && <p className="ih-site-copy">{profile.merchContent}</p>}
                  <a className="ih-site-button" href={merchUrl ?? undefined} rel="noopener noreferrer" target="_blank">Visit merch store ↗</a>
              </>)}

              {id === 'contact' && (
                <>
                  <h2>{siteSectionLabels.contact}</h2>
                  <a className="ih-site-button" href={contactUrl} target={preview ? '_blank' : undefined} rel="noopener noreferrer">Contact {profile.name} ↗</a>
                </>
              )}
              {id === 'release' && release && (
                <>
                  <h2>{siteSectionLabels.release}</h2>
                  {editControl('tracks')}
                  <SiteFeaturedRelease privatePreview={preview} key={release.hexId} track={release} layout={site.moduleLayouts.release}
                    date={formatDate(locale, release.publishAt ?? release.createdAt, { dateStyle: 'long' })} />
                </>
              )}
              {id === 'request' && (
                <details className="ih-site-tour">
                  <summary><h2>{profile.type === 'VENUE' ? 'Recommend an artist' : 'Recommend a venue'}</h2></summary>
                  <p className="ih-site-copy">Adds to the artist and venue’s stats and sends a notification. Only your saved city, state or province, and country may be shared.</p>
                  {signedInPreview ? (
                    <button className="ih-site-button" type="button" disabled>
                      {profile.type === 'VENUE' ? 'Find an artist' : 'Find a venue'}
                    </button>
                  ) : viewerId ? <SiteRecommend profileId={profile.id} kind={profile.type === 'VENUE' ? 'venue' : 'artist'} /> : (
                    <Link className="ih-site-button" target={preview ? '_blank' : undefined} rel="noopener noreferrer" href={`/login?callbackUrl=${encodeURIComponent(`/site/${profile.slug}#request`)}`}>
                      Sign in to recommend
                    </Link>
                  )}
                </details>
              )}
              {id === 'housePlaylist' && housePlaylistHref && (
                <>
                  <h2>{siteSectionLabels.housePlaylist}</h2>
                  <p className="ih-site-copy">Hear the music this venue wants to share.</p>
                  <a className="ih-site-button" href={housePlaylistHref} target="_blank" rel="noopener noreferrer">{playlist?.kind === 'ihype' ? 'Open playlist (iHYPE account required) ↗' : 'Open playlist ↗'}</a>
                </>
              )}
              {id === 'venueSpecs' && (
                <>
                  <h2>{siteSectionLabels.venueSpecs}</h2>
                  <dl className="ih-site-venue-details">
                    {profile.capacity != null && <div><dt>Capacity</dt><dd>{formatNumber(locale, profile.capacity)}</dd></div>}
                    {profile.roomType && <div><dt>Room</dt><dd>{profile.roomType}</dd></div>}
                    {profile.hoursText && <div><dt>Hours</dt><dd>{profile.hoursText}</dd></div>}
                    {venueAddress && <div><dt>Address</dt><dd>{venueAddress}</dd></div>}
                  </dl>
                  {venueAddress && <a className="ih-site-button" href={`https://www.openstreetmap.org/search?query=${encodeURIComponent(venueAddress)}`} target="_blank" rel="noopener noreferrer">Find on map ↗</a>}
                </>
              )}
              {id === 'pitch' && (
                <>
                  <h2>{siteSectionLabels.pitch}</h2>
                  <p className="ih-site-copy">Tell the venue about your show, including the date, expected draw, and links. Your request goes to their booking inbox.</p>
                  {preview ? <button className="ih-site-button" type="button" disabled>Pitch a show</button>
                    : viewerId && viewerId !== profile.ownerId ? <SitePitchForm profileId={profile.id} />
                    : !viewerId ? <Link className="ih-site-button" href={`/login?callbackUrl=${encodeURIComponent(`/site/${profile.slug}#pitch`)}`}>Sign in to pitch a show</Link>
                    : <p className="ih-site-copy">This is your venue.</p>}
                </>
              )}
              {id === 'hype' && (
                <>
                  <h2>{siteSectionLabels.hype}</h2>
                  {canHype ? (
                    <HypeButton targetType="profile" targetId={profile.id} initialCount={profile.hypeCount}
                      lastHypedAt={viewerHype?.createdAt.toISOString() ?? null}
                      entityLabel={profile.type === 'VENUE' ? 'venue' : 'artist'} />
                  ) : (
                    <>
                      <p className="ih-site-copy">{formatNumber(locale, profile.hypeCount)} Hypes</p>
                      {signedInPreview && <button className="ih-site-button" type="button" disabled>Hype</button>}
                      {!viewerId && !signedInPreview && (
                        <Link className="ih-site-button" target={preview ? '_blank' : undefined} rel="noopener noreferrer" href={`/login?callbackUrl=${encodeURIComponent(`/site/${profile.slug}#hype`)}`}>
                          Sign in to Hype
                        </Link>
                      )}
                    </>
                  )}
                </>
              )}
              {id === 'links' && (
                <>
                  <h2>{siteSectionLabels.links}</h2>
                  <ul className="ih-site-external-links" data-layout={site.moduleLayouts.links}>
                    {site.links.map((link, index) => (
                      <li key={index}>
                        <a href={link.url} target="_blank" rel="noopener noreferrer">
                          <strong>{link.label}</strong>
                          {site.moduleLayouts.links === 'cards' && <small>{new URL(link.url).hostname}</small>}
                          <span aria-hidden="true">↗</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          );
        })}
        <footer className="ih-site-footer">
          <span>Made with iHYPE</span>
          <Link prefetch={false} href="/">Discover iHYPE</Link>
        </footer>
      </div>
      {!audio && (visible.hype || visible.shows || visible.contact) && <div className="ih-site-bottom-controls">
        <SiteQuickDock hype={visible.hype} shows={visible.shows} tickets={events.some(event => event.kind === 'show' && event.isTicketed)} contact={visible.contact} />
      </div>}
    </main>
  );
}


