import { z } from 'zod';

// This is a standalone public microsite, not the retired AI page editor.
// Keeping the configuration small and enumerated prevents arbitrary HTML,
// external scripts, and surprising public disclosure of private profile fields.
export const siteThemes = ['spotlight', 'paper', 'electric'] as const;
export const siteSectionIds = ['about', 'shows', 'music', 'videos', 'merch', 'contact', 'links', 'release', 'request', 'hype'] as const;
export const siteHeroLayouts = ['banner', 'centered', 'poster'] as const;
export const siteBackgrounds = ['theme', 'solid', 'gradient', 'artwork', 'image'] as const;
export type SiteBackground = typeof siteBackgrounds[number];
export const MAX_SITE_LINKS = 12;
export type SiteSectionId = typeof siteSectionIds[number];
const siteGraphicTargets = ['page', ...siteSectionIds] as const;
export type SiteGraphicTarget = typeof siteGraphicTargets[number];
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
  pageBackground: z.enum(siteBackgrounds).default('theme'),
  moduleBackgrounds: z.partialRecord(z.enum(siteSectionIds), z.enum(siteBackgrounds)).default({}),
  backgroundImages: z.partialRecord(z.enum(siteGraphicTargets), siteGraphicFile).default({}),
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
  pageBackground: 'theme',
  moduleBackgrounds: {},
  backgroundImages: {},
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

export function readProfileSiteConfig(raw: unknown): SiteConfig {
  const result = siteConfigSchema.safeParse(raw);
  return result.success ? result.data : {
    ...DEFAULT_SITE_CONFIG,
    moduleBackgrounds: {},
    backgroundImages: {},
    sections: { ...DEFAULT_SITE_CONFIG.sections },
    sectionOrder: [...siteSectionIds],
    links: [],
  };
}

export function siteBackgroundImage(
  site: SiteConfig,
  profile: { id: string; heroImage: string | null },
  target: SiteGraphicTarget,
) {
  const mode = target === 'page' ? site.pageBackground : site.moduleBackgrounds[target];
  if (mode === 'artwork') return profile.heroImage;
  const file = site.backgroundImages[target];
  return mode === 'image' && file ? `/cdn/${siteGraphicKey(profile.id, file)}` : null;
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
