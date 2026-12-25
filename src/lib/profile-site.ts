import { z } from 'zod';

// This is a standalone public microsite, not the retired AI page editor.
// Keeping the configuration small and enumerated prevents arbitrary HTML,
// external scripts, and surprising public disclosure of private profile fields.
export const siteThemes = ['spotlight', 'paper', 'electric'] as const;
export const siteSectionIds = ['about', 'shows', 'music', 'videos', 'merch', 'contact', 'links', 'release', 'request', 'hype', 'gallery', 'pitch', 'venueSpecs', 'housePlaylist'] as const;
export const siteHeroLayouts = ['banner', 'centered', 'poster', 'compact'] as const;
export const sitePrimaryDestinations = ['release', 'shows', 'music', 'contact', 'merch'] as const;
export const sitePrimaryActions = ['automatic', ...sitePrimaryDestinations, 'none'] as const;
export type SitePrimaryDestination = typeof sitePrimaryDestinations[number];
export type SitePrimaryAction = typeof sitePrimaryActions[number];
export const siteModuleLayouts = {
  shows: ['list', 'cards'],
  release: ['artwork', 'compact'],
  links: ['cards', 'buttons', 'text'],
} as const;
export const siteBackgrounds = ['theme', 'solid', 'gradient', 'artwork', 'image'] as const;
export type SiteBackground = typeof siteBackgrounds[number];
export const MAX_SITE_LINKS = 12;
export type SiteSectionId = typeof siteSectionIds[number];
const siteGraphicTargets = ['page', 'share', 'hero', ...siteSectionIds] as const;
export type SiteGraphicTarget = typeof siteGraphicTargets[number];
const siteCropSchema = z.object({
  x: z.number().int().min(0).max(100),
  y: z.number().int().min(0).max(100),
  zoom: z.number().int().min(100).max(200),
}).strict();
const siteFrameSchema = siteCropSchema.extend({
  mobile: siteCropSchema.optional(),
  overlay: z.number().int().min(50).max(100).optional(),
});
const featureScheduleSchema = z.object({
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
}).strict().refine(({ startsAt, endsAt }) => Date.parse(startsAt) < Date.parse(endsAt));
export const sitePreviewAudiences = ['visitor', 'follower', 'creator'] as const;
export type SiteFrame = z.infer<typeof siteFrameSchema>;
export const DEFAULT_SITE_FRAME: SiteFrame = { x: 50, y: 50, zoom: 100 };
export const SITE_GRAPHIC_FIELD = 'siteBackgroundImage';
const siteGraphicFile = z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.(jpeg|png|gif|webp)$/);

export function siteGraphicKey(profileId: string, file: string) {
  return `profile/${encodeURIComponent(profileId)}/site-backgrounds/${file}`;
}

export const siteSectionLabels = {
  about: 'About', shows: 'Upcoming shows', music: 'Music', videos: 'Videos',
  merch: 'Merchandise', contact: 'Contact us', links: 'Links',
  release: 'New release', request: 'Recommend', hype: 'Hype', gallery: 'Gallery', pitch: 'Pitch a show', venueSpecs: 'Venue details', housePlaylist: 'House playlist',
} satisfies Record<SiteSectionId, string>;

const siteLinkSchema = z.object({
  label: z.string().trim().min(1).max(80),
  url: z.string().trim().max(2048).refine(isSafeSiteUrl),
}).strict();

export const siteConfigSchema = z.object({
  published: z.boolean(),
  theme: z.enum(siteThemes),
  tagline: z.string().trim().max(180),
  contactUrl: z.string().trim().max(2048).refine(value => !value || isSafeSiteContactUrl(value)).default(''),
  housePlaylistUrl: z.string().trim().max(2048).refine(value => !value || Boolean(parseHousePlaylistUrl(value))).default(''),
  heroLayout: z.enum(siteHeroLayouts).default('banner'),
  primaryAction: z.enum(sitePrimaryActions).default('automatic'),
  typography: z.enum(['theme', 'serif', 'condensed']).default('theme'),
  textAlign: z.enum(['theme', 'start', 'center']).default('theme'),
  spacing: z.enum(['theme', 'compact', 'roomy']).default('theme'),
  displayName: z.string().trim().max(100).default(''),
  bio: z.string().trim().max(5000).default(''),
  accentColor: z.string().regex(/^(?:#[0-9a-f]{6})?$/i).default(''),
  galleryImages: z.array(siteGraphicFile).max(12).default([]),
  galleryDescriptions: z.record(siteGraphicFile, z.object({
    alt: z.string().trim().max(240),
    caption: z.string().trim().max(240),
  }).strict()).refine(value => Object.keys(value).length <= 12).default({}),
  videoLinks: z.array(z.string().trim().max(2048).refine(value => Boolean(siteVideoEmbed(value)))).max(8).default([]),
  stickyAudio: z.boolean().default(false),
  shareTitle: z.string().trim().max(70).default(''),
  shareDescription: z.string().trim().max(160).default(''),
  featuredShowId: z.string().max(120).regex(/^[a-z0-9_-]*$/i).default(''),
  featuredReleaseId: z.string().max(120).regex(/^[a-z0-9_-]*$/i).default(''),
  featureSchedules: z.partialRecord(z.enum(['shows', 'release']), featureScheduleSchema).default({}),
  moduleLayouts: z.object({
    shows: z.enum(siteModuleLayouts.shows).default('list'),
    release: z.enum(siteModuleLayouts.release).default('artwork'),
    links: z.enum(siteModuleLayouts.links).default('cards'),
  }).strict().default({ shows: 'list', release: 'artwork', links: 'cards' }),
  pageBackground: z.enum(siteBackgrounds).default('theme'),
  moduleBackgrounds: z.partialRecord(z.enum(siteSectionIds), z.enum(siteBackgrounds)).default({}),
  backgroundImages: z.partialRecord(z.enum(siteGraphicTargets), siteGraphicFile).default({}),
  backgroundFrames: z.partialRecord(z.enum(siteGraphicTargets), siteFrameSchema).default({}),
  sectionGeometry: z.partialRecord(z.enum(siteSectionIds), z.object({
    x: z.number().int().min(0).max(40),
    width: z.number().int().min(60).max(100),
    height: z.number().int().min(96).max(640),
    gap: z.number().int().min(0).max(160),
  }).strict().refine(rect => rect.x + rect.width <= 100)).default({}),
  sectionOrder: z.array(z.enum(siteSectionIds)).max(siteSectionIds.length)
    .refine((ids) => new Set(ids).size === ids.length).default([...siteSectionIds]),
  links: z.array(siteLinkSchema).max(MAX_SITE_LINKS).default([]),
  sections: z.object({
    about: z.boolean(),
    shows: z.boolean(),
    music: z.boolean(),
    videos: z.boolean(),
    merch: z.boolean(),
    contact: z.boolean(),
    links: z.boolean().default(true),
    release: z.boolean().default(false),
    request: z.boolean().default(false),
    hype: z.boolean().default(false),
    gallery: z.boolean().default(false),
    pitch: z.boolean().default(false),
    venueSpecs: z.boolean().default(false),
    housePlaylist: z.boolean().default(false),
  }).strict(),
}).strict();

export type SiteConfig = z.infer<typeof siteConfigSchema>;

export const DEFAULT_SITE_CONFIG: SiteConfig = {
  published: false,
  theme: 'spotlight',
  tagline: '',
  contactUrl: '',
  housePlaylistUrl: '',
  heroLayout: 'banner',
  primaryAction: 'automatic',
  typography: 'theme',
  textAlign: 'theme',
  spacing: 'theme',
  displayName: '',
  bio: '',
  accentColor: '',
  galleryImages: [],
  galleryDescriptions: {},
  videoLinks: [],
  stickyAudio: false,
  shareTitle: '',
  shareDescription: '',
  featuredShowId: '',
  featuredReleaseId: '',
  featureSchedules: {},
  moduleLayouts: { shows: 'list', release: 'artwork', links: 'cards' },
  pageBackground: 'theme',
  moduleBackgrounds: {},
  backgroundImages: {},
  backgroundFrames: {},
  sectionGeometry: {},
  sectionOrder: [...siteSectionIds],
  links: [],
  sections: {
    about: true,
    shows: true,
    music: true,
    videos: true,
    merch: false,
    links: true,
    release: false,
    request: false,
    hype: false,
    gallery: false,
    pitch: false,
    venueSpecs: false,
    housePlaylist: false,
    contact: false, // May contain a private phone/email — opt in to sharing.
  },
};

export const MAX_SITE_HISTORY = 6;
const siteDraftVersion = z.object({ id: z.string().uuid(), savedAt: z.iso.datetime(), site: siteConfigSchema });
const storedSiteSchema = siteConfigSchema.extend({
  draftSavedAt: z.iso.datetime().optional(),
  draftHistory: z.array(siteDraftVersion).max(MAX_SITE_HISTORY).default([]),
  draft: siteConfigSchema.optional(),
  previousLive: siteConfigSchema.optional(),
  revision: z.string().uuid().optional(),
  hasPublished: z.boolean().optional(),
});

export type SiteAction = 'draft' | 'publish' | 'unpublish' | 'restore' | 'publish-section' | 'undo' | 'restore-version';

export function newProfileSite(type?: string): SiteConfig {
  const leading: SiteSectionId[] = type === 'VENUE' ? ['shows', 'contact']
    : type === 'ARTIST' ? ['release', 'shows'] : [];
  return {
    ...DEFAULT_SITE_CONFIG,
    moduleBackgrounds: {},
    backgroundImages: {},
    backgroundFrames: {},
    sections: { ...DEFAULT_SITE_CONFIG.sections, release: type === 'ARTIST', contact: type === 'VENUE' },
    sectionOrder: [...new Set([...leading, ...siteSectionIds])],
    links: [],
  };
}

/** Only the first unsaved workspace receives an automatic composition.
 * Never regenerate an existing draft/live config or copy private contact fields. */
export function automaticProfileSite(profile: { type: string; heroImage?: string | null; links?: string | null }): SiteConfig {
  const venue = profile.type === 'VENUE';
  const layout = newProfileSite(profile.type);
  const leading: SiteSectionId[] = venue
    ? ['shows', 'venueSpecs', 'about', 'links', 'videos', 'merch']
    : ['release', 'shows', 'music', 'about', 'links', 'videos', 'merch'];
  const links = [...new Set((profile.links ?? '').split(/\r?\n/).map(line => line.trim()))]
    .filter(url => url.length <= 2048 && isSafeSiteUrl(url))
    .slice(0, MAX_SITE_LINKS)
    .map(url => ({ label: new URL(url).hostname.replace(/^www\./, '').slice(0, 80), url }));
  return {
    ...layout,
    heroLayout: profile.heroImage ? 'banner' : 'compact',
    spacing: 'compact',
    sectionOrder: [...new Set([...leading, ...siteSectionIds])],
    moduleLayouts: { ...layout.moduleLayouts, shows: 'cards' },
    sections: { ...layout.sections, venueSpecs: venue, contact: false, merch: true },
    links,
  };
}

export function readSiteWorkspace(raw: unknown, type?: string, profile?: { type: string; heroImage?: string | null; links?: string | null }) {
  const result = storedSiteSchema.safeParse(raw);
  if (!result.success) {
    const live = raw == null && profile ? automaticProfileSite(profile) : newProfileSite(type);
    return { live, draft: live, revision: null, hasPublished: false, previousLive: undefined, draftHistory: [], draftSavedAt: undefined };
  }
  const { draft, revision, hasPublished, previousLive, draftHistory, draftSavedAt, ...live } = result.data;
  return { live, draft: { ...(draft ?? live), published: live.published }, revision: revision ?? null, previousLive, draftHistory, draftSavedAt, hasPublished: hasPublished ?? live.published };
}

export function readProfileSiteConfig(raw: unknown): SiteConfig {
  return readSiteWorkspace(raw).live;
}

export function siteHasChanges(site: SiteConfig, baseline: SiteConfig) {
  return JSON.stringify({ ...site, published: false }) !== JSON.stringify({ ...baseline, published: false });
}

export function publishSiteSection(live: SiteConfig, draft: SiteConfig, section: SiteSectionId): SiteConfig {
  const next = {
    ...live,
    sections: { ...live.sections, [section]: draft.sections[section] },
    moduleBackgrounds: { ...live.moduleBackgrounds },
    backgroundImages: { ...live.backgroundImages },
    backgroundFrames: { ...live.backgroundFrames },
    moduleLayouts: { ...live.moduleLayouts },
    sectionGeometry: { ...live.sectionGeometry },
    featureSchedules: { ...live.featureSchedules },
  };
  delete next.sectionGeometry[section];
  const geometry = draft.sectionGeometry[section];
  if (geometry) next.sectionGeometry[section] = geometry;
  for (const key of ['moduleBackgrounds', 'backgroundImages', 'backgroundFrames'] as const) {
    delete next[key][section];
    const value = draft[key][section];
    if (value !== undefined) Object.assign(next[key], { [section]: value });
  }
  if (section === 'gallery') {
    next.galleryImages = draft.galleryImages;
    next.galleryDescriptions = draft.galleryDescriptions;
  }
  if (section === 'videos') next.videoLinks = draft.videoLinks;
  if (section === 'about') next.bio = draft.bio;
  if (section === 'music') next.stickyAudio = draft.stickyAudio;
  if (section === 'contact') next.contactUrl = draft.contactUrl;
  if (section === 'housePlaylist') next.housePlaylistUrl = draft.housePlaylistUrl;
  if (section === 'links') {
    next.links = draft.links;
    next.moduleLayouts.links = draft.moduleLayouts.links;
  }
  if (section === 'shows' || section === 'release') {
    next.moduleLayouts = { ...next.moduleLayouts, [section]: draft.moduleLayouts[section] };
    delete next.featureSchedules[section];
    const schedule = draft.featureSchedules[section];
    if (schedule) next.featureSchedules[section] = schedule;
    if (section === 'shows') next.featuredShowId = draft.featuredShowId;
    else next.featuredReleaseId = draft.featuredReleaseId;
  }
  return next;
}

export function activeSiteFeatures(site: SiteConfig, now = Date.now()) {
  function active(section: 'shows' | 'release') {
    const schedule = site.featureSchedules[section];
    return !schedule || (Date.parse(schedule.startsAt) <= now && now < Date.parse(schedule.endsAt));
  }
  return {
    featuredShowId: active('shows') ? site.featuredShowId : '',
    featuredReleaseId: active('release') ? site.featuredReleaseId : '',
  };
}

export function siteBackgroundImage(
  site: SiteConfig,
  profile: { id: string; heroImage: string | null },
  target: SiteGraphicTarget,
) {
  if (target === 'share' || target === 'hero') return null;
  const mode = target === 'page' ? site.pageBackground : site.moduleBackgrounds[target];
  if (mode === 'artwork') return profile.heroImage;
  const file = site.backgroundImages[target];
  return mode === 'image' && file ? `/cdn/${siteGraphicKey(profile.id, file)}` : null;
}

export function siteHeroPosition(site: SiteConfig) {
  const frame = site.backgroundFrames.hero ?? DEFAULT_SITE_FRAME;
  return { objectPosition: `${frame.x}% ${frame.y}%` };
}

export function siteHeroImage(site: SiteConfig, profile: { id: string; heroImage: string | null }) {
  return site.backgroundImages.hero
    ? `/cdn/${siteGraphicKey(profile.id, site.backgroundImages.hero)}` : profile.heroImage;
}

export function siteVideoEmbed(value: string) {
  if (!isSafeSiteUrl(value)) return null;
  const url = new URL(value);
  const [, route, id] = url.pathname.split('/');
  if (['youtu.be', 'youtube.com', 'www.youtube.com', 'm.youtube.com', 'www.youtube-nocookie.com'].includes(url.hostname)) {
    const videoId = url.hostname === 'youtu.be' ? route
      : route === 'watch' ? url.searchParams.get('v')
      : ['shorts', 'embed', 'live'].includes(route) ? id : null;
    return videoId && /^[\w-]{11}$/.test(videoId) ? `https://www.youtube-nocookie.com/embed/${videoId}` : null;
  }
  const match = url.hostname === 'player.vimeo.com'
    ? url.pathname.match(/^\/video\/(\d+)\/?$/)
    : ['vimeo.com', 'www.vimeo.com'].includes(url.hostname)
      ? url.pathname.match(/^\/(\d+)(?:\/([\da-z]+))?\/?$/i) : null;
  if (!match) return null;
  const embed = new URL(`https://player.vimeo.com/video/${match[1]}`);
  const hash = match[2] ?? url.searchParams.get('h');
  if (hash && /^[\da-z]+$/i.test(hash)) embed.searchParams.set('h', hash);
  return embed.href;
}

export function profileSiteShareCard(site: SiteConfig, profile: {
  id: string; name: string; headline: string | null; bio?: string | null; heroImage: string | null;
}) {
  const image = site.backgroundImages.share;
  return {
    title: site.shareTitle.trim() || site.displayName || profile.name,
    description: (site.shareDescription.trim() || site.tagline || site.bio || profile.headline || profile.bio || `Find ${profile.name} on iHYPE.`).slice(0, 160),
    image: image ? `/cdn/${siteGraphicKey(profile.id, image)}` : siteHeroImage(site, profile),
  };
}

export function resolveSitePrimaryAction(
  choice: SitePrimaryAction,
  type: string,
  available: Record<Exclude<SitePrimaryAction, 'automatic' | 'none'>, boolean>,
) {
  if (choice === 'none') return null;
  if (choice !== 'automatic' && available[choice]) return choice;
  const preferred = type === 'VENUE'
    ? ['shows', 'contact', 'merch'] as const
    : ['release', 'shows', 'music', 'contact', 'merch'] as const;
  return preferred.find(action => available[action]) ?? null;
}

export function firstFeatured<T>(items: readonly T[], match: (item: T) => boolean) {
  const index = items.findIndex(match);
  return index > 0 ? [items[index], ...items.slice(0, index), ...items.slice(index + 1)] : items;
}

export function orderedSiteSections(order: readonly SiteSectionId[], type: string) {
  return [...new Set([...order, ...siteSectionIds])]
    .filter((id) => (type !== 'VENUE' || (id !== 'music' && id !== 'release')) && (type === 'VENUE' || (id !== 'pitch' && id !== 'venueSpecs' && id !== 'housePlaylist')));
}

export function moveSiteSection(order: SiteSectionId[], from: SiteSectionId, to: SiteSectionId) {
  const start = order.indexOf(from);
  const end = order.indexOf(to);
  if (start < 0 || end < 0 || start === end) return order;
  const next = [...order];
  next.splice(start, 1);
  next.splice(end, 0, from);
  return next;
}

/** A standalone page is never a way to bypass existing profile privacy. */
export function isPublicSiteEligible(profile: {
  type: string;
  verificationStatus: string;
  discoverable: boolean;
}): boolean {
  return (profile.type === 'ARTIST' || profile.type === 'VENUE')
    && profile.verificationStatus === 'VERIFIED'
    && profile.discoverable === true;
}

export function isSafeSiteUrl(value: string | null | undefined): value is string {
  if (!value || !/^https:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function isSafeSiteContactUrl(value: string) {
  return isSafeSiteUrl(value)
    || /^mailto:[a-z0-9.!$&'*+=_~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value)
    || /^tel:\+?[0-9][0-9(). -]{5,24}[0-9]$/i.test(value);
}

/** Accept a Spotify playlist or a local iHYPE playlist without arbitrary links. */
export function parseHousePlaylistUrl(value: string): { kind: 'ihype'; id: string; href: string } | { kind: 'spotify'; href: string } | null {
  const trimmed = value.trim();
  const local = /^\/app\/playlists\/([a-z0-9_-]{1,120})$/i.exec(trimmed);
  if (local) return { kind: 'ihype', id: local[1], href: `/app/playlists/${local[1]}` };
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (url.hostname === 'ihype.org' || url.hostname === 'www.ihype.org') {
      const match = /^\/app\/playlists\/([a-z0-9_-]{1,120})\/?$/i.exec(url.pathname);
      return match ? { kind: 'ihype', id: match[1], href: `/app/playlists/${match[1]}` } : null;
    }
    if (url.hostname === 'open.spotify.com' && /^\/playlist\/[a-z0-9]{22}\/?$/i.test(url.pathname)) {
      return { kind: 'spotify', href: `https://open.spotify.com${url.pathname.replace(/\/$/, '')}` };
    }
  } catch { /* Invalid or unfinished address. */ }
  return null;
}
