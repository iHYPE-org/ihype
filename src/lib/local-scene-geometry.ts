import type { Prisma } from '@prisma/client';

export const RADIUS = 40;
const EARTH_MILES = 3958.8;
export type City = { city: string | null; stateRegion: string | null; country: string | null };
export type Point = { latitude: number | null; longitude: number | null };
export type Anchor = City & Point & { id: string };
export type Area = { label: string | null; radius: boolean; cityClauses: Prisma.ProfileWhereInput[]; venueIds: string[] };
export const EMPTY_SCENE_AREA: Area = { label: null, radius: false, cityClauses: [], venueIds: [] };
const rad = (degrees: number) => degrees * Math.PI / 180;
export function valid(point: Point): point is { latitude: number; longitude: number } {
  return point.latitude !== null && point.longitude !== null && Number.isFinite(point.latitude)
    && Number.isFinite(point.longitude) && Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180;
}
export function distanceMiles(a: Point, b: Point): number {
  if (!valid(a) || !valid(b)) return Infinity;
  const h = Math.sin(rad(b.latitude - a.latitude) / 2) ** 2
    + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(rad(b.longitude - a.longitude) / 2) ** 2;
  return 2 * EARTH_MILES * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
}
export const clean = (value: string | null) => value?.trim() || null;
export function cityClause(location: City): Prisma.ProfileWhereInput | null {
  const city = clean(location.city), region = clean(location.stateRegion), country = clean(location.country);
  // City alone is ambiguous: Portland ME and Portland OR are not neighbors.
  return city && region && country ? {
    city: { equals: city, mode: 'insensitive' },
    stateRegion: { equals: region, mode: 'insensitive' },
    country: { equals: country, mode: 'insensitive' },
  } : null;
}
export function assembleSceneArea(location: City, center: Point, anchors: Anchor[]): Area {
  const label = [clean(location.city), clean(location.stateRegion)].filter(Boolean).join(', ') || null;
  const radius = valid(center);
  const nearby = radius ? anchors.filter(anchor => distanceMiles(center, anchor) <= RADIUS) : [];
  const clauses = new Map<string, Prisma.ProfileWhereInput>();
  for (const place of [location, ...nearby]) {
    const clause = cityClause(place);
    if (clause) clauses.set([place.city, place.stateRegion, place.country].map(x => clean(x)?.toLowerCase()).join('|'), clause);
  }
  return { label, radius, cityClauses: [...clauses.values()], venueIds: nearby.map(anchor => anchor.id) };
}
export function radiusBounds(point: { latitude: number; longitude: number }) {
  const angle = RADIUS / EARTH_MILES;
  const deltaLat = angle * 180 / Math.PI;
  const south = Math.max(-90, point.latitude - deltaLat);
  const north = Math.min(90, point.latitude + deltaLat);
  const deltaLng = north === 90 || south === -90 ? 180
    : Math.asin(Math.min(1, Math.sin(angle) / Math.cos(rad(point.latitude)))) * 180 / Math.PI;
  const wrap = (value: number) => ((value + 540) % 360) - 180;
  return { south, north, west: deltaLng === 180 ? -180 : wrap(point.longitude - deltaLng),
    east: deltaLng === 180 ? 180 : wrap(point.longitude + deltaLng) };
}
