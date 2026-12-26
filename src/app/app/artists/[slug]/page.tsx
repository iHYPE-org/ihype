import { showTrailLabel, ticketPriceLabel } from '@/lib/i18n-enum-labels';
import { formatCalendarDay, formatDate, formatDoorTime } from '@/lib/format-locale';
import Link from 'next/link';
import { getSimilarArtists, type SimilarArtist } from '@/lib/sounds-like';
import { SimilarArtistsRow } from '@/components/SimilarArtistsRow';
import { NewsletterSignup } from '@/components/NewsletterSignup';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { HypeButton } from '@/components/HypeButton';
import { MusicRecommendAction } from '@/components/MusicRecommendAction';
import { PublicShareButton } from '@/components/PublicShareButton';
import { publicSiteSharePath, publicTrackSharePaths } from '@/lib/public-share-targets';
import { MmmLikeButton } from '@/components/mmm/MmmLikeButton';
import { FollowButton } from '@/components/FollowButton';
import { ReportButton } from '@/components/ReportButton';
import { MmmMissing } from '@/components/mmm/MmmMissing';
import { MmmPlayHere } from '@/components/mmm/MmmPlayHere';
import { getDemoCreatorExclusion, isDemoUser, shouldHideDemoContent } from '@/lib/runtime-flags';
import { loadArtistTourCalendar, upcomingShowWhere } from '@/lib/profile-detail';
import { ProfileQuickActions } from '@/components/profile/ProfileQuickActions';
import { ProfileTabs } from '@/components/profile/ProfileTabs';
import { ARTIST_TABS, resolveTab } from '@/lib/profile-tabs';
import { getServerI18n } from '@/lib/i18n/server';
import { readList } from '@/lib/read-list';
import { ProfilePanel, RichContent, unwrap } from '@/components/profile/ProfilePanel';
import { ProfileCounters, ProfileRow } from '@/components/profile/ProfileRow';
import { formatShowClock, formatTicketPrice, showRowTrail, type RowTrail } from '@/lib/show-row';
import { TrackUploadPanel } from '@/components/TrackUploadPanel';
import { ReleasePlayButton } from '@/components/profile/ReleasePlayButton';
import { ArtistRadioButton } from '@/components/profile/ArtistRadioButton';
import { ArtistRequestForm } from '@/components/ArtistRequestForm';

export const dynamic = 'force-dynamic';

/**
 * An artist profile, inside the Music · Map · Me shell.
 *
 * ## Why this exists
 *
 * MUSIC's chart rows and the in-shell show pane both linked at
 * `/artists/<slug>`, which renders in the LEGACY shell. Tapping a chart row
 * therefore dropped a member out of MMM — different header, different player —
 * and the only way back was a drawer row they had no reason to look for. Ten
 * such doors were open; this closes the most-trafficked one.
 *
 * ## What it deliberately does NOT do
 *
 * It is not a copy of the legacy artist page. That page also carries the media
 * playlist, the upload panel, insights, the booking inbox, pinned stat tiles,
 * similar-artists and Connect onboarding — owner tooling and long-tail surfaces
 * whose logic must not exist twice, which is the failure the LISTEN deck was
 * retired for. This pane carries who the artist is, the two things a listener
 * does (hype, follow) and what is coming up; everything else is one link away
 * and the link says so rather than pretending the extras are gone.
 *
 * Same split of responsibility `/app/shows/[slug]` already follows.
 */
export default async function MmmArtistPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { slug } = await params;
  const { tab: requestedTab } = await searchParams;
  const session = await auth();
  // The layout gates this too; every destination keeps its own check.
  if (!session?.user?.id) redirect(`/login?callbackUrl=/app/artists/${slug}`);

  const profile = await db.profile.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      name: true,
      type: true,
      headline: true,
      bio: true,
      heroImage: true,
      avatarImage: true,
      logoImage: true,
      genres: true,
      city: true,
      stateRegion: true,
      hypeCount: true,
      verificationStatus: true,
      discoverable: true,
      siteConfig: true,
      /* The fixed subnav's content. All existing columns — this is a
         presentation change, not a schema one. */
      tourContent: true,
      merchContent: true,
      pressKitContent: true,
      contactInfo: true,
      ownerId: true,
      owner: { select: { email: true, username: true } },
      _count: { select: { followers: true } },
    },
  });

  // Returned, not thrown — `notFound()` renders the shell twice here, because
  // this route's layout is async and has already flushed. See `MmmMissing`.
  if (!profile || profile.type !== 'ARTIST') return <MmmMissing kind="artist" />;
  if (shouldHideDemoContent() && isDemoUser(profile.owner)) return <MmmMissing kind="artist" />;
  const { locale, t } = await getServerI18n();
  // `show-row.ts` answers English keys (its tests pin the words); the pane
  // translates at the draw, the row-352 rule.
  const localiseTrail = (trail: RowTrail | null) => (trail ? { ...trail, label: showTrailLabel(t, trail.label) } : null);
  const priceLabel = (value: string | null) => (value ? ticketPriceLabel(t, value) : null);

  const activeTab = resolveTab(ARTIST_TABS, requestedTab);
  const siteSharePath = publicSiteSharePath(profile);
  const isOwner = profile.ownerId === session.user.id;

  const now = new Date();
  /* The calendar's dates are stored at UTC midnight (the editor posts the
     date input as an ISO instant). A date is a calendar day, so it stays on
     the page through that day — and twelve hours past it, because a Portland
     artist's "tonight" is still today at 3am UTC and dropping the gig while
     the band is on stage would be the wrong kind of precise. */
  const calendarFloor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 12 * 3_600_000);
  const [userHype, upcomingRead, releasesRead, calendarRead, albumsRead, listeners, similarArtists, trackSharePaths] = await Promise.all([
    /* The four list reads go through `readList()` so a FAILED read reaches
       the render as `null` rather than as an empty array — the panels below
       must not tell a fan the artist has published nothing when the query
       never landed. */
    db.profileHypeEvent
      .findUnique({
        where: { userId_profileId: { userId: session.user.id, profileId: profile.id } },
        select: { createdAt: true },
      })
      .catch(() => null),
    readList(
      db.show
      .findMany({
        where: {
          headlinerProfileId: profile.id,
          /* `upcomingShowWhere` rather than `status in (...) AND startsAt >=
             now`, which is what stood here and which silently dropped the one
             show a member is most likely looking for: a LIVE show that started
             an hour ago fails the clock test. See `@/lib/profile-detail`. */
          ...upcomingShowWhere(now),
          ...getDemoCreatorExclusion(),
        },
        orderBy: { startsAt: 'asc' },
        take: 6,
        select: {
          id: true,
          slug: true,
          title: true,
          startsAt: true,
          timeZone: true,
          hypeCount: true,
          /* For the row's trail and price — the same fields the show page
             decides "on sale" from, so the row cannot disagree with it. */
          status: true,
          isTicketed: true,
          ticketingOpensAt: true,
          ticketPriceCents: true,
          venueProfile: { select: { name: true, city: true } },
        },
      })
    ),
    /* Albums. Published assets only — an unpublished upload is one the artist
       or a moderator has pulled, and the public profile is exactly where that
       must be honoured. Independently `.catch()`'d like its siblings, so a
       failure here empties one tab rather than 500-ing the profile. */
    readList(
      db.artistMediaAsset
      .findMany({
        where: {
          profileId: profile.id,
          isPublished: true,
          /* `publishAt` is a scheduled release date. A row can be published
             AND dated forward; showing it early would leak an unannounced
             release from the one page fans watch. Null means "no embargo". */
          OR: [{ publishAt: null }, { publishAt: { lte: now } }],
        },
        // The artist's own ordering first — sortOrder is what the upload panel
        // lets them drag — and newest first only to break ties.
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'desc' }],
        take: 24,
        select: {
          id: true,
          hexId: true,
          title: true,
          artworkUrl: true,
          durationSecs: true,
          createdAt: true,
          albumId: true,
          /* Selected so the dock's joystick can play this artist. The page
             listed their releases and offered no way to hear one. Nullable: an
             asset can be published before its audio is stored, and `toQueue`
             drops those rather than stalling the player on a dead entry. */
          storageUrl: true,
          loudnessLufs: true,
          truePeakDbtp: true,
        },
      })
    ),
    /* The tour calendar — `AvailabilityDate` rows the artist entered in the
       editor. Two kinds on one calendar: TOUR is a date they are playing that
       is not ticketed here (a ticketed one is a Show and is already in
       `upcoming`); AVAILABLE is a date they are open to be booked, which the
       schema has always said venues see on the public page and which, until
       this query, nothing rendered. Both are what the editor's hint promises
       will appear here. */
    loadArtistTourCalendar(activeTab, () => readList(
      db.availabilityDate
      .findMany({
        where: { profileId: profile.id, date: { gte: calendarFloor } },
        orderBy: { date: 'asc' },
        take: 24,
        select: { id: true, date: true, note: true, kind: true },
      })
    )),
    /* The artist's album folders (2026-09-02). Tracks are grouped under them
       on the Albums tab; tracks in no folder list as singles below. A track's
       own cover wins; the album's fills in where a track has none. */
    readList(
      db.album
      .findMany({
        where: { profileId: profile.id },
        orderBy: [{ sortOrder: 'asc' }, { releasedOn: 'desc' }, { createdAt: 'desc' }],
        select: { id: true, title: true, artworkUrl: true, releasedOn: true },
      })
    ),
    /* Distinct accounts that have played any of this artist's tracks — the
       public stat catalogue's listener figure, computed the way the owner's
       insights compute it (MediaListen is one row per listener per track).
       Null, not 0, when the read fails: a zero is a claim about the artist. */
    /* One counted round trip (2026-09-24, DESIGN_SYNC row 513). This read
       the artist's hexIds, then fetched one row per distinct listener just to
       take the array's length, on every view of the pane; the database counts
       now, over the new MediaListen(mediaId) index. */
    db.$queryRaw<Array<{ n: number }>>`
      SELECT COUNT(DISTINCT ml."userId")::int AS n
      FROM "MediaListen" ml
      JOIN "ArtistMediaAsset" a ON a."hexId" = ml."mediaId"
      WHERE a."profileId" = ${profile.id}`
      .then((rows) => Number(rows[0]?.n ?? 0))
      .catch((): number | null => null),
    /* Same-genre acts, ranked. Independently caught like every other read on
       this page: a similarity lookup that fails must cost the Bio tab a row,
       never the whole profile. Read ONLY on the Bio tab, the one tab that
       draws it: it runs a model generation, and every tab switch is a server
       render, so the Albums, Tour, Contact and Press tabs each used to wait on
       an answer they threw away (2026-09-24, DESIGN_SYNC row 513). */
    activeTab === 'bio'
      ? getSimilarArtists(profile.slug, 6, { name: profile.name, genres: profile.genres, bio: profile.bio })
        .catch((): SimilarArtist[] => [])
      : Promise.resolve([] as SimilarArtist[]),
    // The public share-path lookup is independent of the other pane reads.
    activeTab === 'albums' && siteSharePath ? publicTrackSharePaths(profile) : Promise.resolve(new Map<string, string>()),
  ]);
  const upcoming = upcomingRead ?? [];
  const releases = releasesRead ?? [];
  const calendar = calendarRead ?? [];
  const albums = albumsRead ?? [];
  /* One sentence per panel when a read it draws from failed; null otherwise. */
  const albumsUnavailable = releasesRead === null || albumsRead === null ? t('profilePane.unavailable', 'This section could not be loaded just now. Refresh to try again.') : null;
  const tourUnavailable = upcomingRead === null || calendarRead === null ? t('profilePane.unavailable', 'This section could not be loaded just now. Refresh to try again.') : null;
  const albumById = new Map(albums.map((album) => [album.id, album]));
  const coverFor = (release: { artworkUrl: string | null; albumId: string | null }) =>
    release.artworkUrl ?? (release.albumId ? albumById.get(release.albumId)?.artworkUrl ?? null : null);
  const albumGroups = albums
    .map((album) => ({ album, tracks: releases.filter((release) => release.albumId === album.id) }))
    .filter((group) => group.tracks.length > 0);
  const singles = releases.filter((release) => !release.albumId || !albumById.has(release.albumId));
  /* One queue, shared by the dock's transport and every row's play key, so
     pressing a row plays it in the same order the transport would. */
  const playableRows = releases.map((release) => ({
    hexId: release.hexId,
    title: release.title,
    artistName: profile.name,
    artistSlug: profile.slug,
    mediaUrl: release.storageUrl,
    loudnessLufs: release.loudnessLufs,
    truePeakDbtp: release.truePeakDbtp,
    artworkUrl: coverFor(release),
  }));
  const firstPlayable = playableRows.find(row => row.mediaUrl && row.hexId);
  const playableById = new Map(playableRows.map((row) => [row.hexId, row]));

  const where = [profile.city, profile.stateRegion].filter(Boolean).join(', ');
  const sub = [profile.genres.slice(0, 3).join(' · ') || null, where || null].filter(Boolean).join(' · ');

  /* ── S6 · Profile · artist ──────────────────────────────────────────────
     Translated from design/handoff-console/reference/s6-profile-artist.html.
     Colour comes from tokens only. The reference paints the hero gradient's
     mid stop as a raw literal; that value's role is `--accent-deep`, the
     token globals.css already defines as the accent's gradient partner, and
     naming the literal here would trip the adherence check on its own. Type
     is rem, not the reference's px: `shell.css` scales the ROOT font size for
     the Text size accessibility setting, and px cannot follow it.

     Three things in the reference are deliberately NOT reproduced here, each
     because it belongs to something the app already owns:
       · the 430px card frame — a specimen chrome; the pane sets the width
       · the walnut dock along its bottom edge — retired 2026-09-22; the
         shell's navigation is the site header and its only chrome is the
         now-playing pill (`MmmNowPlaying`, rendered once by `MmmShell`)
       · the 3-tab strip (Shows/Tracks/About) — the real tab set is
         `ARTIST_TABS` (6), routed by `ProfileTabs`; cutting it to three
         would delete four panels' worth of content */
  return (
    <div className="mmm-show mmm-public-profile" data-profile-type="artist">
      <div className="mmm-profile-card" data-hero={profile.heroImage ? 'true' : 'false'}>
        <div className="mmm-profile-band">
          {/* The artist's own cover art still wins when they have uploaded one —
              the gradient is the ground beneath it, not a replacement for it. */}
          {profile.heroImage && <img alt="" src={profile.heroImage} />}
          <span aria-hidden="true" className="mmm-profile-band-glare" />
        </div>

        <div className="mmm-profile-body">
          <div className="mmm-profile-head">
            <div className="mmm-profile-art">
              {profile.avatarImage || profile.logoImage ? (
                <img alt="" src={profile.avatarImage || profile.logoImage || ''} />
              ) : (
                <span>{profile.name.charAt(0)}</span>
              )}
            </div>
            <div className="mmm-profile-head-label">
              {/* Keeps the `.mmm-show-eyebrow` hook: `e2e/mmm-panes.spec.ts`
                  reads it to tell the artist pane from the venue pane, and in
                  S6 this pill is what carries that label. */}
              <span className="mmm-show-eyebrow">
                {profile.verificationStatus === 'VERIFIED' ? t('artistPane.eyebrowVerified', 'ARTIST · VERIFIED') : t('artistPane.eyebrow', 'ARTIST')}
              </span>
              <h1 className="mmm-show-title">{profile.name}</h1>
              {sub && <div className="mmm-profile-sub">{sub}</div>}
            </div>
            <Link className="mmm-profile-return" href="/app/music/charts" title={t('artistPane.backMusic', 'Music')} aria-label={`← ${t('artistPane.backMusic', 'Music')}`}><span aria-hidden="true">←</span></Link>
          </div>


          {/* The two things a listener actually does here. Both are the real
              components the legacy page mounts — the hype cooldown, the optimistic
              count and the follow state are rules someone learned the hard way, and
              a second implementation of either would drift. The reference draws
              them as two equal pills; that is this row, not a reimplementation. */}
          <div className="mmm-profile-actions">
            <HypeButton
              entityLabel="artist"
              initialCount={profile.hypeCount}
              lastHypedAt={userHype?.createdAt?.toISOString() ?? null}
              targetId={profile.id}
              targetType="profile"
            />
            <FollowButton profileId={profile.id} />
            <PublicShareButton path={siteSharePath} title={profile.name} />
            {/* The third act: remember this artist. One like per account,
                held until unliked — /api/likes holds the rule. */}
            <MmmLikeButton name={profile.name} targetId={profile.id} targetType="ARTIST" />
            {!isOwner && <ReportButton entityLabel="profile" targetId={profile.id} targetType="profile" />}
          </div>

          <ProfileQuickActions
            shows={upcomingRead === null ? null : upcoming.slice(0, 3).map(show => ({ id: show.id, title: show.title, href: `/app/shows/${show.slug}`, dateTime: show.startsAt.toISOString(), date: formatDoorTime(locale, show.startsAt, show.timeZone, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }))}
            emptyLabel={t('profilePane.noUpcomingShows', 'No upcoming shows yet.')}
            unavailableLabel={t('profilePane.unavailable', 'This section could not be loaded just now. Refresh to try again.')}
            showsLabel={t('venuesSlugCalendarPage.upcomingShowsHeading', 'Upcoming shows')}
            ownerActions={isOwner ? { editHref: `/app/me/profiles?profile=${profile.id}`, editLabel: t('pagesHome.editPage', 'Edit page'), analyticsHref: `/app/me/artists/${profile.slug}/analytics`, analyticsLabel: t('pageRoleModules.analyticsTitle', 'Analytics') } : undefined}
          >
            {firstPlayable && <ReleasePlayButton label={firstPlayable.title} rows={playableRows} track={firstPlayable} variant="hero" />}
            {firstPlayable && profile.discoverable && profile.verificationStatus === 'VERIFIED' && <ArtistRadioButton slug={profile.slug} />}
          </ProfileQuickActions>

          {(profile.headline || profile.bio) && (
            <p className="mmm-profile-lede">{profile.headline || profile.bio}</p>
          )}

          {/* The public stat catalogue's three artist figures, as the console
              template draws them. "70% KEEPS" used to sit here — a charter
              constant that read the same on every artist, so it said nothing
              about this one — while the follower count was fetched and never
              shown. Listeners is distinct accounts that have played a track;
              a figure that could not be read is a dash, not a zero. */}
          <ProfileCounters locale={locale}
            counters={[
              { label: t('profilePane.counterHypes', 'Hypes'), value: profile.hypeCount },
              { label: t('profilePane.counterFollowers', 'Followers'), value: profile._count.followers },
              { label: t('artistPane.counterListeners', 'Listeners'), value: listeners },
            ]}
          />
        </div>
      </div>

      {/* Renders nothing; hands this artist's published releases to the dock's
          transport, in the artist's own order. Registered outside the tab
          condition on purpose: the joystick should play them whichever section
          of the profile is showing. */}
      <MmmPlayHere rows={playableRows} />

      <ProfileTabs active={activeTab} label={t('artistPane.sectionsAria', 'Artist sections')} tabs={ARTIST_TABS} />

      {activeTab === 'albums' && isOwner && (
        /* The upload form, for the artist's own eyes.

           `TrackUploadPanel` is the ONLY client anywhere that posts to
           `/api/artist-media`, and nothing had mounted it since the legacy
           artist page was retired — so no artist could add a track at all,
           on a music platform, while the API and the four-layer copyright scan
           behind it kept working. DESIGN_SYNC row 311 kept the file for exactly
           this reason: the component IS the fix, and deleting it would have
           turned a re-mount into a rebuild.

           Here rather than in ME, because this is where an artist's releases
           are listed: the panel sits directly above the list it adds to, and a
           listener never sees it. */
        <ProfilePanel empty="" isEmpty={false} tabId="albums" title={t('artistPane.uploadTitle', 'Upload a track')}>
          <TrackUploadPanel profileId={profile.id} verificationStatus={profile.verificationStatus} />
        </ProfilePanel>
      )}

      {activeTab === 'albums' && (
        <ProfilePanel
          tabId="albums"
          empty={t('artistPane.albumsEmpty', '{name} has not published any releases yet.').replace('{name}', profile.name)}
          isEmpty={releases.length === 0}
          title={t('mmmStrip.albums', 'Albums')}
          unavailable={albumsUnavailable}
        >
          {albumGroups.map(({ album, tracks }) => (
            <section className="profile-album" key={album.id}>
              <header className="profile-album-lead">
                {album.artworkUrl
                  ? <img alt="" className="profile-release-art" decoding="async" loading="lazy" src={album.artworkUrl} />
                  : <span aria-hidden="true" className="profile-release-art" />}
                <span className="profile-release-body">
                  <span className="profile-release-title">{album.title}</span>
                  <MusicRecommendAction kind="album" id={album.id} title={album.title} sharePath={null} />
                  <span className="profile-release-meta">
                    {[
                      album.releasedOn ? album.releasedOn.getUTCFullYear() : null,
                      tracks.length === 1 ? t('artistPane.oneTrack', '1 track') : t('artistPane.nTracks', '{n} tracks').replace('{n}', String(tracks.length)),
                    ].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </header>
              <ul className="profile-releases">
                {tracks.map((release) => (
              <li className="profile-release-entry" key={release.id}>
                    <Link className="profile-release" href={`/app/tracks/${release.hexId}`}>
                      {coverFor(release)
                        ? <img alt="" className="profile-release-art" decoding="async" loading="lazy" src={coverFor(release) ?? undefined} />
                        : <span aria-hidden="true" className="profile-release-art" />}
                      <span className="profile-release-body">
                        <span className="profile-release-title">{release.title}</span>
                        <span className="profile-release-meta">
                          {[
                            release.durationSecs
                              ? `${Math.floor(release.durationSecs / 60)}:${String(release.durationSecs % 60).padStart(2, '0')}`
                              : null,
                            release.createdAt.getFullYear(),
                          ].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                    </Link>
                    <ReleasePlayButton label={release.title} rows={playableRows} track={playableById.get(release.hexId)!} />
                    <MusicRecommendAction kind="track" id={release.id} title={release.title} sharePath={trackSharePaths.get(release.hexId) ?? null} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {singles.length > 0 && (
            <section className="profile-album">
              {albumGroups.length > 0 && (
                <header className="profile-album-lead">
                  <span className="profile-release-body">
                    <span className="profile-release-title">{t('artistPane.singles', 'Singles')}</span>
                  </span>
                </header>
              )}
              <ul className="profile-releases">
                {singles.map((release) => (
              <li className="profile-release-entry" key={release.id}>
                    <Link className="profile-release" href={`/app/tracks/${release.hexId}`}>
                      {coverFor(release)
                        ? <img alt="" className="profile-release-art" decoding="async" loading="lazy" src={coverFor(release) ?? undefined} />
                        : <span aria-hidden="true" className="profile-release-art" />}
                      <span className="profile-release-body">
                        <span className="profile-release-title">{release.title}</span>
                        <span className="profile-release-meta">
                          {[
                            release.durationSecs
                              ? `${Math.floor(release.durationSecs / 60)}:${String(release.durationSecs % 60).padStart(2, '0')}`
                              : null,
                            release.createdAt.getFullYear(),
                          ].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                    </Link>
                    <ReleasePlayButton label={release.title} rows={playableRows} track={playableById.get(release.hexId)!} />
                    <MusicRecommendAction kind="track" id={release.id} title={release.title} sharePath={trackSharePaths.get(release.hexId) ?? null} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </ProfilePanel>
      )}

      {activeTab === 'tour' && (
        <ProfilePanel
          tabId="tour"
          empty={t('artistPane.tourEmpty', 'No dates announced yet.')}
          isEmpty={upcoming.length === 0 && calendar.length === 0 && !unwrap(profile.tourContent)}
          title={t('mmmStrip.tour', 'Tour')}
          unavailable={tourUnavailable}
        >
          {/* Legacy free text. The editor no longer writes it; a profile that
              set it before the calendar existed keeps its paragraph. */}
          <RichContent value={profile.tourContent} />
          {upcoming.length > 0 && (
            <ul className="mmm-profile-rows">
              {upcoming.map((show) => (
                <ProfileRow locale={locale}
                  key={show.id}
                  date={show.startsAt}
                  timeZone={show.timeZone}
                  href={`/app/shows/${show.slug}`}
                  meta={[show.venueProfile?.name, show.venueProfile?.city, formatShowClock(show.startsAt, locale, show.timeZone), priceLabel(formatTicketPrice(show, locale))]
                    .filter(Boolean)
                    .join(' · ')}
                  title={show.title}
                  trail={localiseTrail(showRowTrail(show, now))}
                />
              ))}
            </ul>
          )}
          {calendar.length > 0 && (
            <ul className="mmm-profile-rows">
              {calendar.map((entry) => (
                /* UTC on purpose: the row IS a UTC-midnight day, and a local-time
                   read shifts it to the evening before for everyone west of
                   Greenwich. */
                <ProfileRow locale={locale}
                  key={entry.id}
                  date={entry.date}
                  meta={[
                    entry.kind === 'TOUR' ? t('artistPane.calendarPlaying', 'Playing') : t('artistPane.calendarOpen', 'Open to book'),
                    formatCalendarDay(locale, entry.date, { weekday: 'long' }),
                  ].join(' · ')}
                  title={entry.note || (entry.kind === 'TOUR' ? t('artistPane.calendarPlaying', 'Playing') : t('artistPane.calendarOpen', 'Open to book'))}
                  utc
                />
              ))}
            </ul>
          )}
        </ProfilePanel>
      )}

      {activeTab === 'tour' && (
        /* The fan's side of the artist's demand: ask this act to come to a
           venue near the fan, or one they follow. Same request row the venue
           page's form files, entered from here, so it lands on the venue's
           radar AND in this artist's analytics. On Tour because that is where
           a fan looks for a date near them and finds none. */
        <ProfilePanel empty="" isEmpty={false} tabId="tour" title={isOwner ? t('artistPane.demandOwnerTitle', 'Where fans want you') : t('artistPane.demandTitle', 'Want them near you?')}>
          {isOwner ? (
            <p className="profile-standfirst">
              {t('artistPane.demandOwnerBody', 'Fans can ask a venue to book you from here. Every ask ranks on that venue’s demand radar and on your')}{' '}
              <Link href={`/app/me/artists/${profile.slug}/analytics`}>{t('artistPane.demandOwnerAnalytics', 'analytics')}</Link>{t('artistPane.demandOwnerBodyTail', ', weighed by how recently, how many, and how close they are.')}
            </p>
          ) : (
            <>
              <p className="profile-standfirst">
                {t('artistPane.demandBody', 'Pick a venue near you, or one you follow, and {name} and the venue both see the ask.').replace('{name}', profile.name)}
              </p>
              <ArtistRequestForm artistName={profile.name} artistProfileId={profile.id} />
            </>
          )}
        </ProfilePanel>
      )}

      {activeTab === 'bio' && (
        <ProfilePanel
          tabId="bio"
          empty={t('artistPane.bioEmpty', '{name} has not written a bio yet.').replace('{name}', profile.name)}
          isEmpty={!profile.headline && !profile.bio}
          title={t('mmmStrip.bio', 'Bio')}
        >
          {profile.headline && <p className="profile-standfirst">{profile.headline}</p>}
          <RichContent value={profile.bio} />
        </ProfilePanel>
      )}

      {/* "Sounds like" — `getSimilarArtists` narrows to same-genre acts in the
          database and asks the model to rank them, falling back to the
          most-hyped candidates when the binding is absent. Both it and this row
          were built and called by nothing; the lib's own docstring claimed
          "artist profile pages call this directly", and none did.

          OUTSIDE the panel, not inside it. `ProfilePanel` renders its empty
          sentence INSTEAD of its children, so a bio nobody has written yet took
          the row down with it — and an artist with no bio is exactly the one a
          reader most needs a way onward from. Caught by walk item 34. */}
      {activeTab === 'bio' && (
        <SimilarArtistsRow accent="var(--accent)" artists={similarArtists} heading={t('artistPane.soundsLike', 'Sounds like')} />
      )}

      {activeTab === 'merch' && (
        <ProfilePanel
          tabId="merch"
          empty={t('artistPane.merchEmpty', '{name} is not selling merch through iHYPE yet.').replace('{name}', profile.name)}
          isEmpty={!unwrap(profile.merchContent)}
          title={t('mmmStrip.merch', 'Merch')}
        >
          <RichContent value={profile.merchContent} />
        </ProfilePanel>
      )}

      {activeTab === 'contact' && (
        /* Contact is also the coordination sheet (owner, 2026-09-02: "paperwork
           legally bound and ready for event coordination"): the owner's own
           words first, then the facts a venue or promoter needs before a date
           is agreed — where booking happens, the press kit, the split
           agreement every show is sold under, the ticket terms, and whether iHYPE has verified
           who this is. Every line points at something the product already
           holds; nothing here is a new document. */
        <ProfilePanel empty="" isEmpty={false} tabId="contact" title={t('mmmStrip.contact', 'Contact')}>
          {unwrap(profile.contactInfo)
            ? <RichContent value={profile.contactInfo} />
            : <p className="profile-standfirst">{t('artistPane.contactEmpty', '{name} has not added contact details. Hype the profile and they will see the interest.').replace('{name}', profile.name)}</p>}
          <dl className="profile-facts profile-facts-coordination">
            <div>
              <dt>{t('profilePane.factBooking', 'Booking')}</dt>
              <dd>
                {t('artistPane.factBookingLead', 'Venues book from their')} <Link href="/app/me/booking">{t('profilePane.demandRadar', 'demand radar')}</Link>; {t('artistPane.factBookingFans', 'fans')} <Link href="?tab=tour">{t('artistPane.factBookingAsk', 'ask a venue')}</Link> {t('artistPane.factBookingTail', 'from Tour.')}
              </dd>
            </div>
            <div><dt>{t('artistPane.factPress', 'Press')}</dt><dd><Link href="?tab=press">{t('mmmStrip.pressKitLower', 'Press kit')}</Link></dd></div>
            <div>
              <dt>{t('profilePane.factSplit', 'Split')}</dt>
              <dd>{t('profilePane.factSplitBodyAgreement', 'Set per show in a signed split agreement between the venue and each act; the venue pays acts directly. See the')} <Link href="/info?tab=charter">{t('profilePane.charter', 'charter')}</Link>.</dd>
            </div>
            <div>
              <dt>{t('profilePane.factTickets', 'Tickets')}</dt>
              <dd>{t('profilePane.factTicketsBody', 'All sales are final; a cancelled show refunds every ticket.')} <Link href="/ticket-policy">{t('profilePane.ticketPolicy', 'Ticket policy')}</Link>.</dd>
            </div>
            <div>
              <dt>{t('profilePane.factIdentity', 'Identity')}</dt>
              <dd>{profile.verificationStatus === 'VERIFIED' ? t('profilePane.verifiedByIhype', 'Verified by iHYPE') : t('profilePane.notVerifiedByIhype', 'Not yet verified by iHYPE')}</dd>
            </div>
          </dl>
          {/* Updates by email, for someone who does not want an account. The
              double opt-in is the route's; the confirmed row is now a real
              recipient of this profile's fan mail, which it was not before —
              the subscription existed and nothing ever sent to it. The picker
              is skipped: on this page the answer is this page. */}
          <div className="profile-newsletter">
            <h3 className="profile-panel-subhead">{t('profilePane.newsletterHead', 'Get updates by email')}</h3>
            <NewsletterSignup fixedProfile={{ id: profile.id, name: profile.name, type: profile.type }} />
          </div>
        </ProfilePanel>
      )}

      {activeTab === 'press' && (
        <ProfilePanel
          tabId="press"
          empty={t('artistPane.pressEmpty', '{name} has not published a press kit yet.').replace('{name}', profile.name)}
          isEmpty={!unwrap(profile.pressKitContent)}
          title={t('mmmStrip.pressKit', 'Press Kit')}
        >
          <RichContent value={profile.pressKitContent} />
        </ProfilePanel>
      )}

    </div>
  );
}
