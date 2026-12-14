import { z } from 'zod';

// This is a standalone public microsite, not the retired AI page editor.
// Keeping the configuration small and enumerated prevents arbitrary HTML,
// external scripts, and surprising public disclosure of private profile fields.
export const siteThemes = ['spotlight', 'paper', 'electric'] as const;
export const siteSectionIds = ['about', 'shows', 'music', 'videos', 'merch', 'contact', 'links', 'release', 'request', 'hype'] as const;
export const siteHeroLayouts = ['banner', 'centered', 'poster', 'compact'] as const;
export const sitePrimaryActions = ['automatic', 'release', 'shows', 'music', 'contact', 'merch', 'none'] as const;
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
const siteGraphicTargets = ['page', 'share', ...siteSectionIds] as const;
export type SiteGraphicTarget = typeof siteGraphicTargets[number];
const siteFrameSchema = z.object({
  x: z.number().int().min(0).max(100),
  y: z.number().int().min(0).max(100),
  zoom: z.number().int().min(100).max(200),
}).strict();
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
  release: 'New release', request: 'Recommend', hype: 'Hype',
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
  heroLayout: z.enum(siteHeroLayouts).default('banner'),
  primaryAction: z.enum(sitePrimaryActions).default('automatic'),
  typography: z.enum(['theme', 'serif', 'condensed']).default('theme'),
  textAlign: z.enum(['theme', 'start', 'center']).default('theme'),
  spacing: z.enum(['theme', 'compact', 'roomy']).default('theme'),
  shareTitle: z.string().trim().max(70).default(''),
  shareDescription: z.string().trim().max(160).default(''),
  featuredShowId: z.string().max(120).regex(/^[a-z0-9_-]*$/i).default(''),
  featuredReleaseId: z.string().max(120).regex(/^[a-z0-9_-]*$/i).default(''),
  moduleLayouts: z.object({
    shows: z.enum(siteModuleLayouts.shows).default('list'),
    release: z.enum(siteModuleLayouts.release).default('artwork'),
    links: z.enum(siteModuleLayouts.links).default('cards'),
  }).strict().default({ shows: 'list', release: 'artwork', links: 'cards' }),
  pageBackground: z.enum(siteBackgrounds).default('theme'),
  moduleBackgrounds: z.partialRecord(z.enum(siteSectionIds), z.enum(siteBackgrounds)).default({}),
  backgroundImages: z.partialRecord(z.enum(siteGraphicTargets), siteGraphicFile).default({}),
  backgroundFrames: z.partialRecord(z.enum(siteGraphicTargets), siteFrameSchema).default({}),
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
  }).strict(),
}).strict();

export type SiteConfig = z.infer<typeof siteConfigSchema>;

export const DEFAULT_SITE_CONFIG: SiteConfig = {
  published: false,
  theme: 'spotlight',
  tagline: '',
  contactUrl: '',
  heroLayout: 'banner',
  primaryAction: 'automatic',
  typography: 'theme',
  textAlign: 'theme',
  spacing: 'theme',
  shareTitle: '',
  shareDescription: '',
  featuredShowId: '',
  featuredReleaseId: '',
  moduleLayouts: { shows: 'list', release: 'artwork', links: 'cards' },
  pageBackground: 'theme',
  moduleBackgrounds: {},
  backgroundImages: {},
  backgroundFrames: {},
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
    contact: false, // May contain a private phone/email — opt in to sharing.
  },
};

const storedSiteSchema = siteConfigSchema.extend({
  draft: siteConfigSchema.optional(),
  revision: z.string().uuid().optional(),
  hasPublished: z.boolean().optional(),
});

export type SiteAction = 'draft' | 'publish' | 'unpublish' | 'restore';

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

export function readSiteWorkspace(raw: unknown, type?: string) {
  const result = storedSiteSchema.safeParse(raw);
  if (!result.success) {
    const live = newProfileSite(type);
    return { live, draft: live, revision: null, hasPublished: false };
  }
  const { draft, revision, hasPublished, ...live } = result.data;
  return { live, draft: { ...(draft ?? live), published: live.published }, revision: revision ?? null, hasPublished: hasPublished ?? live.published };
}

export function readProfileSiteConfig(raw: unknown): SiteConfig {
  return readSiteWorkspace(raw).live;
}

export function siteHasChanges(site: SiteConfig, baseline: SiteConfig) {
  return JSON.stringify({ ...site, published: false }) !== JSON.stringify({ ...baseline, published: false });
}

export function siteBackgroundImage(
  site: SiteConfig,
  profile: { id: string; heroImage: string | null },
  target: SiteGraphicTarget,
) {
  if (target === 'share') return null;
  const mode = target === 'page' ? site.pageBackground : site.moduleBackgrounds[target];
  if (mode === 'artwork') return profile.heroImage;
  const file = site.backgroundImages[target];
  return mode === 'image' && file ? `/cdn/${siteGraphicKey(profile.id, file)}` : null;
}

export function profileSiteShareCard(site: SiteConfig, profile: {
  id: string; name: string; headline: string | null; bio?: string | null; heroImage: string | null;
}) {
  const image = site.backgroundImages.share;
  return {
    title: site.shareTitle.trim() || profile.name,
    description: (site.shareDescription.trim() || site.tagline || profile.headline || profile.bio || `Find ${profile.name} on iHYPE.`).slice(0, 160),
    image: image ? `/cdn/${siteGraphicKey(profile.id, image)}` : profile.heroImage,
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
    .filter((id) => type !== 'VENUE' || (id !== 'music' && id !== 'release'));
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
