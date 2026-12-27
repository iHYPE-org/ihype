import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { MmmMissing } from '@/components/mmm/MmmMissing';
import { MmmPlayHere } from '@/components/mmm/MmmPlayHere';
import { ReleasePlayButton } from '@/components/profile/ReleasePlayButton';
import { hasPlayableRow } from '@/lib/mmm-play';
import { getServerT } from '@/lib/i18n/server';
import { readSavedMedia, rehydrateSavedMedia } from '@/lib/saved-media';

export const dynamic = 'force-dynamic';

/**
 * A playlist, inside the shell.
 *
 * MUSIC's Playlists tab listed playlists and then sent each one to
 * `/playlist/<id>` in the legacy shell — the same leak as tracks, on the tab
 * whose entire purpose is playlists.
 *
 * Note the route is `/app/playlists/[id]` (plural), matching the MUSIC tab it
 * belongs to, while the legacy route is `/playlist/[slug]` (singular) and takes
 * a `FanPlaylist.id` despite the parameter's name. The legacy naming is left
 * alone: it is linked from elsewhere and renaming it buys nothing.
 */
export default async function MmmPlaylistPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await auth();
  if (!session?.user?.id) redirect(`/login?callbackUrl=/app/playlists/${id}`);

  const playlist = await db.fanPlaylist.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      userId: true,
      isPublic: true,
      user: { select: { username: true } },
      items: {
        orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
        /* `url`, `artworkUrl` and `artistProfileSlug` are selected so the dock's
           joystick can play the playlist. FanPlaylistItem already stores a fully
           playable row — this page simply was not asking for the audio, so a
           playlist could be opened and read but not heard. */
        select: {
          id: true,
          title: true,
          artistName: true,
          mediaId: true,
          url: true,
          artworkUrl: true,
          artistProfileSlug: true,
        },
      },
    },
  });

  // Returned, not thrown — see `MmmMissing`.
  if (!playlist) return <MmmMissing kind="playlist" />;
  /* A private playlist is its owner's alone, and "private" and "does not
     exist" are the SAME answer to everyone else on purpose: a distinct page
     would confirm that an id a caller could only guess is real. */
  const isOwner = playlist.userId === session.user.id;
  if (!playlist.isPublic && !isOwner) return <MmmMissing kind="playlist" />;

  const items = rehydrateSavedMedia(playlist.items, await readSavedMedia(playlist.items.map(item => item.mediaId)));
  const t = await getServerT();

  return (
    <div className="mmm-show">
      {/* No back link and no "Playlist" eyebrow (owner, 2026-08-24: "Don't
          need 2ndary playlist/header — already in the subnav backlit
          screen"): the dial reads out where you are, and a second header
          saying the same thing is the two-controls-for-one-value drift the
          one-dial rule exists to prevent. */}
      {/* Renders nothing; hands this playlist to the dock's transport. */}
      <MmmPlayHere rows={items} />
      <h1 className="mmm-show-title">{playlist.name}</h1>
      <div className="mmm-show-where">
        by @{playlist.user.username} · {items.length} {items.length === 1 ? 'track' : 'tracks'}
        {!playlist.isPublic && (
          /* Only the owner ever reaches this branch (see the gate above). */
          <> · <span className="mmm-profile-badge">{t('mmmPlaylistPane.private', 'Private — only you can open this')}</span></>
        )}
      </div>

      <section className="mmm-profile-section">
        {items.length === 0 ? (
          <p className="mmm-me-note">{t('mmmPlaylistPane.empty', 'This playlist is empty.')}</p>
        ) : (
          <ol className="mmm-playlist-items">
            {/* `mediaId`, `title` and `artistName` are all non-nullable on
                FanPlaylistItem, so every row links and none of them needs a
                fallback. */}
            {items.map((item, index) => (
              <li className="profile-release-entry" key={item.id}>
                <Link className="mmm-profile-show" href={`/app/tracks/${item.mediaId}`}>
                  <span className="mmm-playlist-index">{index + 1}</span>
                  <span className="mmm-profile-show-main">
                    <span className="mmm-profile-show-title">{item.title}</span>
                    <span className="mmm-profile-show-where">{item.artistName}</span>
                    {!hasPlayableRow(item) && <span className="mmm-profile-show-where">{t('mmmMusic.audioUnavailable', 'Audio unavailable')}</span>}
                  </span>
                </Link>
                {/* The row's own play key, playing it inside the whole list.
                    Until 2026-09-14 a shared playlist could be read and not
                    heard over silence: the page registered its items with the
                    dock and the dock had nothing to press (row 435). */}
                <ReleasePlayButton label={item.title} rows={items} track={item} />
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
