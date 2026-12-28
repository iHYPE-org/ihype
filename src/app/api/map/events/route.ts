import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { Prisma } from '@prisma/client/edge';
import { mapDayCandidateWindows, parseMapDays } from '@/lib/map-dates';
import { bboxCrossesAntimeridian } from '@/lib/map-bbox';
import { log } from '@/lib/logger';
import { clusterPoints, isHotEvent } from '@/lib/map-bbox';
import { MAP_CACHE_HEADERS, bboxWhere, isMapRequestFailure, parseMapRequest } from '@/lib/map-query';
import { isPublicVenueCoordinate } from '@/lib/public-location';
import { areMapsEnabledRuntime } from '@/lib/runtime-flags';

export const dynamic = 'force-dynamic';

export type MapEventPin = {
  id: string;
  slug: string;
  title: string;
  venueName: string | null;
  venueSlug: string | null;
  venueCity: string | null;
  startsAt: string;
  /** The venue's clock — see `formatDoorTime()`. */
  timeZone: string | null;
  latitude: number;
  longitude: number;
  /** Face value in whole dollars — the pin IS the price pill. A show that is
   *  not ticketed through iHYPE has no face value, and the pill reads "Free"
   *  rather than "$0", which would look like a bug. */
  price: number | null;
  isTicketed: boolean;
  sold: number;
  capacity: number;
  hot: boolean;
  genre: string | null;
};

export type MapCluster = {
  latitude: number;
  longitude: number;
  count: number;
  label: string;
};

/**
 * Events inside a bounding box, for the Map module's event layer.
 *
 * A show has no coordinates of its own — it borrows its venue's, which is why
 * every row here goes through `isPublicVenueCoordinate`. That is the single
 * place iHYPE's location boundary is decided (venues may publish an exact
 * location when discoverable; artists and fans never do), and a show at a
 * non-discoverable venue therefore has no pin rather than a coarse one.
 */
export async function GET(request: Request) {
  try {
    if (!(await areMapsEnabledRuntime())) {
      return NextResponse.json(
        { error: 'Map lookups are temporarily paused.', code: 'MAPS_PAUSED' },
        { status: 503, headers: { 'Retry-After': '300' } },
      );
    }
    const parsed = parseMapRequest(request.url);
    if (isMapRequestFailure(parsed)) return parsed.error;
    const { queryBbox, genre, clustered, cellDegrees, limit } = parsed;

    const days = parseMapDays(new URL(request.url).searchParams.get('dates'));
    if (!days) return NextResponse.json({ error: 'Select up to 31 valid dates.', code: 'INVALID_DATES' }, { status: 400 });
    const now = new Date();
    let dateIds: string[] | null = null;
    if (days.length) {
      const windows = mapDayCandidateWindows(days);
      // Prisma stores startsAt as timestamp without time zone, containing UTC.
      // Match a discrete set of venue-local dates, before the ordered cap.
      // The broad timestamp intervals allow the existing startsAt/status
      // index to restrict the candidate set; unknown legacy zones use UTC,
      // the same clock the server renders for a show with no named zone.
      const longitude = bboxCrossesAntimeridian(queryBbox)
        ? Prisma.sql`(v."longitude" BETWEEN ${queryBbox.west} AND 180 OR v."longitude" BETWEEN -180 AND ${queryBbox.east})`
        : Prisma.sql`v."longitude" BETWEEN ${queryBbox.west} AND ${queryBbox.east}`;
      const genreClause = genre ? Prisma.sql`AND (${genre} = ANY(s."tags") OR EXISTS (
        SELECT 1 FROM "Profile" h WHERE h."id" = s."headlinerProfileId" AND ${genre} = ANY(h."genres")
      ))` : Prisma.empty;
      const rows = await db.$queryRaw<{ id: string }[]>`
        SELECT s.id FROM "Show" s
        JOIN "Profile" v ON v.id = s."venueProfileId"
        LEFT JOIN pg_timezone_names z ON z.name = s."timeZone"
        WHERE s.status = 'SCHEDULED' AND s."moderationStatus" = 'APPROVED'
          AND s."startsAt" >= ${now.toISOString()}::timestamp
          AND (${Prisma.join(windows.map(({ from, to }) => Prisma.sql`(s."startsAt" >= ${from.toISOString()}::timestamp AND s."startsAt" < ${to.toISOString()}::timestamp)`), ' OR ')})
          AND (s."startsAt" AT TIME ZONE 'UTC' AT TIME ZONE COALESCE(z.name, 'UTC'))::date IN (${Prisma.join(days.map(day => Prisma.sql`${day}::date`))})
          AND v.type = 'VENUE' AND v.discoverable = true
          AND v.latitude BETWEEN ${queryBbox.south} AND ${queryBbox.north}
          AND ${longitude}
          ${genreClause}
        ORDER BY s."hypeCount" DESC, s."startsAt" ASC, s.id ASC
        LIMIT ${limit}
      `;
      dateIds = rows.map(row => row.id);
    }

    const shows = await db.show.findMany({
      where: {
        status: 'SCHEDULED',
        moderationStatus: 'APPROVED',
        // Past days are never returned even when explicitly asked for: the strip
        // only offers future days, so a past date in the query is a stale client
        // or a hand-edited URL, not a request to browse history.
        startsAt: { gte: now },
        // AND, not a second top-level OR: `genre` below already uses `OR`, and
        // in an object literal the later spread would silently replace this one
        // — a genre-filtered map would quietly ignore the date strip.
        ...(dateIds ? { id: { in: dateIds } } : {}),
        venueProfile: { is: { type: 'VENUE', discoverable: true, ...bboxWhere(queryBbox) } },
        ...(genre
          ? { OR: [{ tags: { has: genre } }, { headlinerProfile: { is: { genres: { has: genre } } } }] }
          : {}),
      },
      // Hype-first so that when the cap bites it drops the least-wanted shows,
      // not an arbitrary page of them.
      orderBy: [{ hypeCount: 'desc' }, { startsAt: 'asc' }, { id: 'asc' }],
      take: limit,
      select: {
        id: true,
        slug: true,
        title: true,
        startsAt: true,
        timeZone: true,
        isTicketed: true,
        ticketPriceCents: true,
        ticketCapacity: true,
        ticketsSoldCount: true,
        tags: true,
        venueProfile: {
          select: {
            type: true, discoverable: true, name: true, slug: true, city: true,
            latitude: true, longitude: true,
          },
        },
      },
    });

    const pins: MapEventPin[] = [];
    for (const show of shows) {
      const venue = show.venueProfile;
      if (!venue || !isPublicVenueCoordinate(venue)) continue;
      const capacity = show.ticketCapacity ?? 0;
      const sold = show.ticketsSoldCount;
      pins.push({
        id: show.id,
        slug: show.slug,
        title: show.title,
        venueName: venue.name,
        venueSlug: venue.slug,
        venueCity: venue.city,
        startsAt: show.startsAt.toISOString(),
        timeZone: show.timeZone,
        latitude: venue.latitude!,
        longitude: venue.longitude!,
        price: show.isTicketed && show.ticketPriceCents > 0 ? Math.round(show.ticketPriceCents / 100) : null,
        isTicketed: show.isTicketed,
        sold,
        capacity,
        hot: isHotEvent(sold, capacity),
        genre: show.tags[0] ?? null,
      });
    }

    if (clustered) {
      const clusters: MapCluster[] = clusterPoints(pins, cellDegrees).map((cluster) => ({
        latitude: cluster.latitude,
        longitude: cluster.longitude,
        count: cluster.count,
        label: cluster.sample.venueCity ?? cluster.sample.venueName ?? 'Shows',
      }));
      return NextResponse.json({ layer: 'events', clustered: true, clusters, total: pins.length }, { headers: MAP_CACHE_HEADERS });
    }

    return NextResponse.json(
      { layer: 'events', clustered: false, pins, total: pins.length, capped: shows.length >= limit },
      { headers: MAP_CACHE_HEADERS },
    );
  } catch (error) {
    log.error('[api/map/events]', error instanceof Error ? error : { error: String(error) }, 'error');
    return NextResponse.json({ error: 'Map data is temporarily unavailable.' }, { status: 500 });
  }
}
