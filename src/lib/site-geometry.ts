/** Page geometry is a responsive vertical flow, never an overlapping layer.
 * Width/x are fractions of the available content width; vertical sizes use
 * design pixels. Content may grow beyond its minimum height. */
export type SiteGeometry = { x: number; width: number; height: number; gap: number };
export const DEFAULT_SITE_GEOMETRY: SiteGeometry = { x: 0, width: 100, height: 160, gap: 0 };
export const SITE_GEOMETRY_HEIGHT = 800;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(Number.isFinite(value) ? value : min)));
export function normalizeSiteGeometry(value: SiteGeometry): SiteGeometry {
  const width = clamp(value.width, 60, 100);
  return { x: clamp(value.x, 0, 100 - width), width, height: clamp(value.height, 96, 640), gap: clamp(value.gap, 0, 160) };
}

export function geometryStyle(geometry: SiteGeometry | undefined) {
  if (!geometry) return undefined;
  const g = normalizeSiteGeometry(geometry);
  // Never narrow a readable section below 260px when space permits. Clamp
  // its offset too, so a phone and zoomed text cannot push it off the page.
  const width = `min(100%, max(260px, ${g.width}%))`;
  return { width, marginLeft: `max(0px, min(${g.x}%, calc(100% - ${width})))`, minHeight: `${g.height}px`, marginTop: `${g.gap}px`, boxSizing: 'border-box' as const };
}
