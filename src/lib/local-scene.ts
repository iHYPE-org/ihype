import type { Prisma } from '@prisma/client';
import { headers } from 'next/headers';
import { db } from '@/lib/db';
import { bboxWhere } from '@/lib/map-query';
import { getDemoOwnerExclusion } from '@/lib/runtime-flags';

import { assembleSceneArea, cityClause, clean, EMPTY_SCENE_AREA as empty, radiusBounds, valid, type Area, type City, type Point } from '@/lib/local-scene-geometry';

function number(value: string | null): number | null {
  return value?.trim() ? Number(value) : null;
}

/**
 * Only coarse edge-inferred city coordinates and already-public venue points.
 * Never consult an artist's or fan's stored exact location, request GPS,
 * forward an IP to a geocoder, store/log an inferred place or return points.
 * The venue anchor supplies evidence for the artist's public city label.
 */
export async function resolveLocalSceneArea(userId: string | null): Promise<Area> {
  if (!userId) return empty;
  const h = await headers();
  const edge: City = { city: clean(h.get('cf-ipcity')), stateRegion: clean(h.get('cf-region-code') ?? h.get('cf-region')), country: clean(h.get('cf-ipcountry')) };
  const center: Point = { latitude: number(h.get('cf-iplatitude')), longitude: number(h.get('cf-iplongitude')) };
  if (edge.city && valid(center)) {
    const anchors = await db.profile.findMany({
      where: { type: 'VENUE', discoverable: true, ...getDemoOwnerExclusion(), ...bboxWhere(radiusBounds(center)) },
      select: { id: true, city: true, stateRegion: true, country: true, latitude: true, longitude: true },
      orderBy: { id: 'asc' }, take: 400,
    });
    return assembleSceneArea(edge, center, anchors);
  }
  // The existing user-authored broad profile location is a city-only fallback,
  // never an imagined radius or a viewer's exact address.
  const profile = await db.profile.findFirst({
    where: { ownerId: userId, city: { not: null }, stateRegion: { not: null }, country: { not: null } },
    select: { city: true, stateRegion: true, country: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const fallback = cityClause(edge) ? edge : profile;
  return fallback ? assembleSceneArea(fallback, { latitude: null, longitude: null }, []) : empty;
}
export function sceneProfileWhere(area: Area, type: 'ARTIST' | 'VENUE'): Prisma.ProfileWhereInput {
  return { type, discoverable: true, ...getDemoOwnerExclusion(), OR: type === 'VENUE' && area.radius
    ? [{ id: { in: area.venueIds } }]
    : area.cityClauses.length ? area.cityClauses : [{ id: { in: [] } }] };
}
export type SceneT = (key: string, fallback: string) => string;
export function localSceneSubtitle(area: Area, t: SceneT): string {
  if (!area.label) return t('localScene.stationUnavailable', 'Local area unavailable');
  return area.radius ? t('localScene.stationRadius', 'Your city and towns with public venues within about 40 miles') : t('localScene.stationCity', 'Artists in your available city');
}
export function localSceneTitle(area: Area, t: SceneT): string {
  const local = t('localScene.stationLocal', 'Local');
  return area.label ? `${local} · ${area.label}` : local;
}
