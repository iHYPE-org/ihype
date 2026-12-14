import { DEFAULT_SITE_FRAME, siteBackgroundImage, type SiteConfig, type SiteGraphicTarget } from '@/lib/profile-site';

export function SiteBackgroundArt({ site, profile, target }: {
  site: SiteConfig;
  profile: { id: string; heroImage: string | null };
  target: SiteGraphicTarget;
}) {
  const src = siteBackgroundImage(site, profile, target);
  if (!src) return null;
  const { x, y, zoom } = site.backgroundFrames[target] ?? DEFAULT_SITE_FRAME;
  return (
    <div className="ih-site-background-art" aria-hidden="true">
      <img src={src} alt="" loading={target === 'page' ? undefined : 'lazy'}
        style={{ objectPosition: `${x}% ${y}%`, transformOrigin: `${x}% ${y}%`, transform: `scale(${zoom / 100})` }} />
    </div>
  );
}
