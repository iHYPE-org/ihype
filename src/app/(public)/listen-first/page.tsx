import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { getServerI18n } from '@/lib/i18n/server';
import { formatDoorTime } from '@/lib/format-locale';
import { readPublicListen, readPublicListenSharePath } from '@/lib/public-listen';
import { publicListenJoinPath } from '@/lib/public-listen-paths';
import { PublicShareButton } from '@/components/PublicShareButton';
import { PublicListenPlayer } from '@/components/PublicListenPlayer';
import './public-listen.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Listen before joining · iHYPE', description: 'Listen to published music and explore upcoming shows from the iHYPE community without an account.' };

export default async function ListenPage({ searchParams }: { searchParams?: Promise<{ track?: string | string[] }> }) {
  // Members already have their persistent radio/music player; never mount a
  // competing second player in the signed-in shell.
  const query = await searchParams;
  const selectedHex = typeof query?.track === 'string' ? query.track : undefined;
  if ((await auth())?.user?.id) {
    if (selectedHex && await readPublicListenSharePath(selectedHex).catch(() => null)) redirect(`/app/tracks/${selectedHex}`);
    redirect('/app/music/discover');
  }
  const { locale, t } = await getServerI18n();
  const feed = await readPublicListen(typeof query?.track === 'string' ? query.track : undefined).catch(() => null);
  return (
    <section className="public-listen" aria-labelledby="public-listen-heading">
      <div className="public-listen-heading">
        <h1 id="public-listen-heading">{t('publicListen.title', 'Listen before joining')}</h1>
        <p>{t('publicListen.intro', 'Hear music shared by artists and find upcoming shows. No account or location required.')}</p>
        <div className="public-listen-heading-actions">
        <Link className="public-listen-action" href="/find-music" prefetch={false}>{t('unifiedSearch.title', 'Find local music')}</Link>
        {selectedHex && feed && !feed.selectedUnavailable && <Link className="public-listen-primary" href={publicListenJoinPath(`/app/tracks/${selectedHex}`)} prefetch={false}>{t('headerAuthLinks.joinFree', 'Join free')}</Link>}
        </div>
      </div>
      {!feed ? <p role="status">{t('publicListen.unavailable', 'Could not load public music and shows. Try again.')}</p> : <>
        {feed.selectedUnavailable && <p role="status">{t('publicListen.selectedUnavailable', 'That track is not available to play right now.')}</p>}
        <h2>{t('publicListen.tracks', 'Listen to a track')}</h2>
        {feed.tracks.length ? <PublicListenPlayer tracks={feed.tracks} selectedHex={feed.selectedUnavailable ? undefined : selectedHex} /> : <p>{t('publicListen.emptyTracks', 'No published playable tracks yet. Check back as artists join.')}</p>}
        <h2>{t('localScene.shows', 'Upcoming shows')}</h2>
        {feed.shows.length ? <ul className="public-listen-shows">
          {feed.shows.map(show => <li key={show.slug}>
            <Link className="public-listen-show-main" href={`/shows/${show.slug}`} prefetch={false}>
              <strong>{show.title}</strong>
              <span>{formatDoorTime(locale, show.startsAt, show.timeZone)}</span>
              <span>{[show.venueName, show.city].filter(Boolean).join(' · ')}</span>
            </Link>
            <PublicShareButton path={`/shows/${show.slug}`} title={show.title} />
            {show.canSave && <Link className="public-listen-action" prefetch={false} href={publicListenJoinPath('/app/shows/' + show.slug + '?from=listen#save-show')}>{t('publicListen.joinSave', 'Join to save show')}</Link>}
          </li>)}
        </ul> : <p>{t('mmmPlayerScene.none', 'No approved upcoming shows listed.')}</p>}
      </>}
      {(!selectedHex || !feed || feed.selectedUnavailable) && <p className="public-listen-join"><Link className="public-listen-primary" href="/register" prefetch={false}>{t('headerAuthLinks.joinFree', 'Join free')}</Link></p>}
    </section>
  );
}
