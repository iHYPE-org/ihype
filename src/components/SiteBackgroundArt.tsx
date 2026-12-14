import type { CSSProperties } from 'react';
import { DEFAULT_SITE_FRAME, siteBackgroundImage, type SiteConfig, type SiteGraphicTarget } from '@/lib/profile-site';

export function SiteBackgroundArt({ site, profile, target }: {
  site: SiteConfig;
  profile: { id: string; heroImage: string | null };
  target: SiteGraphicTarget;
}) {
  const src = siteBackgroundImage(site, profile, target);
  if (!src) return null;
  const { x, y, zoom, mobile, overlay = 87 } = site.backgroundFrames[target] ?? DEFAULT_SITE_FRAME;
  const style = {
    opacity: 1 - overlay / 100,
    '--crop-position': `${x}% ${y}%`,
    '--crop-scale': zoom / 100,
    '--mobile-crop-position': mobile ? `${mobile.x}% ${mobile.y}%` : undefined,
    '--mobile-crop-scale': mobile ? mobile.zoom / 100 : undefined,
  } as CSSProperties;
  return (
    <div className="ih-site-background-art" aria-hidden="true" style={style}>
      <img src={src} alt="" loading={target === 'page' ? undefined : 'lazy'} />
    </div>
  );
}
