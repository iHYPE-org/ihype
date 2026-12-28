import { formatDoorTime } from '@/lib/format-locale';
import { isSupportedLocale, type Locale } from '@/lib/i18n/locales';
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { publicArtistMediaProfileWhere, publicPlayableMediaWhere } from '@/lib/public-media-access';
import { getDemoCreatorExclusion, shouldHideDemoContent, isDemoUser } from '@/lib/runtime-flags';
import { readProfileSiteConfig } from '@/lib/profile-site';
import { consumeRateLimit, rateLimitHeaders } from '@/lib/rate-limit';
import { readClientAddress } from '@/lib/request-meta';
import { log } from '@/lib/logger';
import type { Prisma } from '@prisma/client';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const kinds = ['all', 'artist', 'venue', 'song', 'show', 'genre', 'city', 'playlist'];
// The canonical public media predicate preserves verified passkey-only
// owners, as well as the exact runtime demo exclusion. Venues share the
// same identity/discovery/verification boundary with their own role.
const publicProfile = (type: 'ARTIST' | 'VENUE'): Prisma.ProfileWhereInput => ({ ...publicArtistMediaProfileWhere(), type });
const identitySelect = { email: true, username: true } as const;
const notDemo = (user: { email?: string | null; username?: string | null } | null | undefined) => !shouldHideDemoContent() || !user || !isDemoUser(user);
const liveSite: Prisma.ProfileWhereInput = { siteConfig: { path: ['published'], equals: true } };
const liveMusic: Prisma.ProfileWhereInput = { siteConfig: { path: ['sections', 'music'], equals: true } };
const publicPath = (profile: { slug: string; siteConfig: unknown }) => readProfileSiteConfig(profile.siteConfig).published
  ? `/site/${encodeURIComponent(profile.slug)}` : undefined;

/** Unified public catalog. Public results never read the viewer's account.
 * The pre-existing explicit playlist scope is separate and only returns the
 * authenticated caller's own playlists. Search words are never logged. */
export async function GET(request: NextRequest) {
  try {
    const rl = await consumeRateLimit(`search:ip:${readClientAddress(request)}`, { limit: 60, windowMs: 60_000 });
    if (!rl.allowed) return NextResponse.json({ error: 'Too many search requests.' }, { status: 429, headers: { ...headers, ...rateLimitHeaders(rl) } });
    const { searchParams } = new URL(request.url);
    const q = searchParams.get('q')?.trim() ?? '';
    const requestedLocale = searchParams.get('locale');
    const locale: Locale = isSupportedLocale(requestedLocale) ? requestedLocale : 'en';
    const type = searchParams.get('type') ?? 'all';
    const publicCatalog = searchParams.get('audience') === 'public-catalog';
    if ((publicCatalog && !['all', 'artist', 'venue', 'song', 'show'].includes(type)) || !kinds.includes(type) || q.length > 100) return NextResponse.json({ error: 'Invalid search.' }, { status: 400, headers });
    if (q.length < 2) return NextResponse.json({ results: [], genres: [], counts: {} }, { headers });
    const parsedLimit = parseInt(searchParams.get('limit') ?? '12', 10);
    // Separate bounded slices prevent a large artist catalog hiding venues,
    // tracks, and shows. Explicit historical callers may still request 60.
    const limit = Math.min(Math.max(1, Number.isFinite(parsedLimit) ? parsedLimit : 12), type === 'all' ? 12 : 60);
    const include = (kind: string) => (!publicCatalog || ['artist', 'venue', 'song', 'show'].includes(kind)) && (type === 'all' || type === kind);
    const needle = q.replace(/[\\%_]/g, '\\$&');
    const contains = { contains: needle, mode: 'insensitive' as const };
    const profileMatch = { OR: [{ name: contains }, { headline: contains }, { city: contains }, { stateRegion: contains }, { genres: { hasSome: [q, q.toLowerCase()] } }] };
    const profileSelect = { id: true, slug: true, type: true, name: true, city: true, stateRegion: true, genres: true, hypeCount: true, siteConfig: true, owner: { select: identitySelect } } as const;
    const searchProfiles = (role: 'ARTIST' | 'VENUE') => db.profile.findMany({
      where: { ...publicProfile(role), AND: [type === 'city' ? { city: contains } : profileMatch, ...(publicCatalog ? [liveSite] : [])] },
      select: profileSelect, orderBy: [{ hypeCount: 'desc' }, { id: 'asc' }], take: limit,
    });
    const derived = type === 'city' || type === 'genre';
    const now = new Date();
    const playable = publicPlayableMediaWhere(now);
    const playablePredicates = Array.isArray(playable.AND) ? playable.AND : [playable.AND ?? {}];
    const [artistRows, venueRows, songRows, showRows, playlists] = await Promise.all([
      include('artist') || derived ? searchProfiles('ARTIST') : Promise.resolve([]),
      include('venue') || derived ? searchProfiles('VENUE') : Promise.resolve([]),
      include('song') ? db.artistMediaAsset.findMany({
        where: {
          ...playable,
          profile: { is: { ...publicProfile('ARTIST'), ...(publicCatalog ? { AND: [liveSite, liveMusic] } : {}) } },
          AND: [...playablePredicates,
            { OR: [{ title: contains }, { profile: { name: contains } }, { profile: { genres: { hasSome: [q, q.toLowerCase()] } } }] },
          ],
        },
        select: { hexId: true, title: true, profile: { select: { name: true, slug: true, genres: true, siteConfig: true, owner: { select: identitySelect } } }, loudnessLufs: true, truePeakDbtp: true },
        orderBy: [{ createdAt: 'desc' }, { hexId: 'asc' }], take: limit,
      }) : Promise.resolve([]),
      include('show') ? db.show.findMany({
        where: {
          status: { in: ['SCHEDULED', 'LIVE'] }, moderationStatus: 'APPROVED', canceledAt: null, startsAt: { gte: now },
          venueProfile: { is: publicProfile('VENUE') }, ...getDemoCreatorExclusion(),
          AND: [{ OR: [{ endsAt: null }, { endsAt: { gt: now } }] }, { OR: [{ title: contains }, { venueProfile: { is: { ...publicProfile('VENUE'), name: contains } } }, { headlinerProfile: { is: { ...publicProfile('ARTIST'), name: contains } } }, { lineupSlots: { some: { status: 'ACCEPTED', profile: { is: { ...publicProfile('ARTIST'), name: contains } } } } }] }],
        },
        select: { id: true, slug: true, title: true, status: true, startsAt: true, timeZone: true, isTicketed: true, venueProfile: { select: { name: true, owner: { select: identitySelect } } }, creator: { select: identitySelect }, headlinerProfile: { select: { owner: { select: identitySelect } } } },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: limit,
      }) : Promise.resolve([]),
      type === 'playlist' ? (async () => {
        const session = await auth();
        if (!session?.user?.id) return [];
        return db.fanPlaylist.findMany({ where: { userId: session.user.id, name: contains }, orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }], take: limit, select: { id: true, name: true, _count: { select: { items: true } } } });
      })() : Promise.resolve([]),
    ]);
    // Exact identity checks complement the indexed known-email exclusion
    // (the canonical runtime rule also recognizes normalized usernames).
    const artists = artistRows.filter(p => notDemo(p.owner) && (!publicCatalog || Boolean(publicPath(p))));
    const venues = venueRows.filter(p => notDemo(p.owner) && (!publicCatalog || Boolean(publicPath(p))));
    const songs = songRows.filter(song => {
      if (!notDemo(song.profile.owner)) return false;
      if (!publicCatalog) return true;
      const site = readProfileSiteConfig(song.profile.siteConfig);
      return site.published && site.sections.music && /^0x[0-9a-f]{1,64}$/i.test(song.hexId);
    });
    const shows = showRows.filter(show => notDemo(show.creator) && notDemo(show.venueProfile?.owner) && notDemo(show.headlinerProfile?.owner));
    type Item = { type: string; id: string; name: string; subtitle: string; slug?: string; publicPath?: string; artistName?: string; loudnessLufs?: number | null; truePeakDbtp?: number | null; hypeCount?: number; genres?: string[]; status?: string };
    const results: Item[] = [];
    for (const p of [...artists, ...venues]) {
      const role = p.type === 'VENUE' ? 'venue' : 'artist';
      if (!include(role)) continue;
      results.push({ type: role, id: p.id, name: p.name, subtitle: [p.genres.slice(0, 2).join(' · '), [p.city, p.stateRegion].filter(Boolean).join(', ')].filter(Boolean).join(' · '), slug: p.slug, publicPath: publicPath(p), hypeCount: p.hypeCount, genres: p.genres });
    }
    for (const song of songs) {
      const site = readProfileSiteConfig(song.profile.siteConfig);
      const publicTrackPath = site.published && site.sections.music && /^0x[0-9a-f]{1,64}$/i.test(song.hexId) ? `/listen-first?track=${encodeURIComponent(song.hexId)}` : undefined;
      results.push({ type: 'song', id: song.hexId, name: song.title, subtitle: [song.profile.name, song.profile.genres.slice(0, 2).join(' · ')].filter(Boolean).join(' · '), slug: song.profile.slug, publicPath: publicTrackPath, artistName: song.profile.name, loudnessLufs: song.loudnessLufs, truePeakDbtp: song.truePeakDbtp });
    }
    for (const show of shows) results.push({ type: 'show', id: show.id, slug: show.slug, name: show.title, subtitle: [show.venueProfile?.name, formatDoorTime(locale, show.startsAt, show.timeZone, { month: 'short', day: 'numeric' })].filter(Boolean).join(' · '), publicPath: `/shows/${encodeURIComponent(show.slug)}`, status: show.status });
    const profiles = [...artists, ...venues];
    const genres = include('genre') ? [...new Set(profiles.flatMap(p => p.genres).filter(g => g.toLowerCase().includes(q.toLowerCase())))].slice(0, limit) : [];
    const cities = include('city') ? [...new Set(profiles.flatMap(p => p.city?.toLowerCase().includes(q.toLowerCase()) ? [p.city] : []))].slice(0, limit) : [];
    for (const genre of genres) results.push({ type: 'genre', id: 'genre-' + genre, name: genre, subtitle: '' });
    for (const city of cities) results.push({ type: 'city', id: 'city-' + city, name: city, subtitle: '' });
    for (const playlist of playlists) results.push({ type: 'playlist', id: playlist.id, name: playlist.name, subtitle: '', slug: playlist.id });
    return NextResponse.json({ results, genres, counts: { artists: include('artist') ? artists.length : 0, venues: include('venue') ? venues.length : 0, songs: songs.length, shows: shows.length, genres: genres.length, cities: cities.length, playlists: playlists.length } }, { headers });
  } catch {
    // No exception payload or user-entered terms in search logs.
    log.warn('[api/search] catalog read unavailable');
    return NextResponse.json({ error: 'Search unavailable.' }, { status: 503, headers });
  }
}
