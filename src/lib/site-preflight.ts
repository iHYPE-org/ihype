import { isSafeSiteContactUrl, isSafeSiteUrl, orderedSiteSections, resolveSitePrimaryAction, siteBackgroundImage, type SiteConfig } from '@/lib/profile-site';
import { siteArtworkContrast } from '@/lib/site-background-editor';

type Preview = {
  events: readonly ({ id: string; kind: 'show'; startsAt: string } | { id: string; kind: 'tour'; date: string })[];
  tracks: readonly { hexId: string }[];
  release: { hexId: string } | null;
  latestRelease: { hexId: string } | null;
};
type CheckCode = 'shows-empty' | 'show-unavailable' | 'release-empty' | 'release-unavailable' | 'contact' | 'primary' | 'contrast' | 'gallery-alt' | 'empty-link';
export type SiteCheck = { code: CheckCode; target: string };

export function checkSiteDraft(site: SiteConfig, profile: {
  id: string; type: string; heroImage: string | null; merchUrl: string | null;
}, content: Preview | null, now = new Date()) {
  const checks: SiteCheck[] = [];
  const upcoming = content?.events.filter(event => event.kind === 'show'
    ? new Date(event.startsAt) >= now
    : event.date.slice(0, 10) >= now.toISOString().slice(0, 10));
  if (site.sections.shows && upcoming) {
    if (site.featuredShowId && !upcoming.some(event => event.kind === 'show' && event.id === site.featuredShowId)) {
      checks.push({ code: 'show-unavailable', target: 'site-settings-shows' });
    } else if (!upcoming.length) checks.push({ code: 'shows-empty', target: 'site-settings-shows' });
  }
  if (site.sections.release && profile.type === 'ARTIST' && content) {
    const available = [content.release, content.latestRelease, ...content.tracks];
    if (site.featuredReleaseId && !available.some(track => track?.hexId === site.featuredReleaseId)) {
      checks.push({ code: 'release-unavailable', target: 'site-settings-release' });
    } else if (!available.some(Boolean)) checks.push({ code: 'release-empty', target: 'site-settings-release' });
  }
  const contact = site.sections.contact && isSafeSiteContactUrl(site.contactUrl.trim());
  if ((site.sections.contact || site.primaryAction === 'contact') && !contact) {
    checks.push({ code: 'contact', target: 'edit-site-contact' });
  }
  if (site.primaryAction !== 'automatic' && site.primaryAction !== 'none') {
    const availability = {
      contact,
      shows: site.sections.shows && Boolean(upcoming?.length),
      release: site.sections.release && Boolean(content?.release || content?.latestRelease),
      music: site.sections.music && Boolean(content?.tracks.length),
      merch: site.sections.merch && isSafeSiteUrl(profile.merchUrl),
    };
    const unknown = !content && ['shows', 'release', 'music'].includes(site.primaryAction);
    if (!unknown && resolveSitePrimaryAction(site.primaryAction, profile.type, availability) !== site.primaryAction) {
      checks.push({ code: 'primary', target: 'ih-builder-primary-action' });
    }
  }
  if (siteBackgroundImage(site, profile, 'page') && siteArtworkContrast(site.theme, site.backgroundFrames.page?.overlay) < 4.5) {
    checks.push({ code: 'contrast', target: 'ih-builder-appearance' });
  }
  for (const id of orderedSiteSections(site.sectionOrder, profile.type)) {
    if (site.sections[id] && siteBackgroundImage(site, profile, id) && siteArtworkContrast(site.theme, site.backgroundFrames[id]?.overlay) < 4.5) {
      checks.push({ code: 'contrast', target: `site-settings-${id}` });
    }
  }
  if (site.sections.gallery && site.galleryImages.some(file => !site.galleryDescriptions[file]?.alt.trim())) {
    checks.push({ code: 'gallery-alt', target: 'ih-builder-site-media' });
  }
  if (site.sections.links && site.links.some(link => !link.label.trim() || !isSafeSiteUrl(link.url.trim()))) {
    checks.push({ code: 'empty-link', target: 'edit-site-links' });
  }
  return checks;
}
