'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { useEffect, useLayoutEffect, useRef, useState, useTransition } from 'react';
import { useMediaPlayer } from '@/components/GlobalMediaPlayer';
import { localStationQueue } from '@/lib/mmm-play';
import { useI18n } from '@/components/I18nProvider';
import { formatDoorTime, isValidTimeZone } from '@/lib/format-locale';
import { HypeButton } from '@/components/HypeButton';
import { ShareButton } from '@/components/ShareButton';
import { ReleasePlayButton } from '@/components/profile/ReleasePlayButton';
import type { SceneFeed } from '@/lib/local-scene-feed';
import './local-scene.css';

/** One deliberate tap starts the real Local station, without replacing a
 * queue already loaded by the listener. The player owns continuous advance
 * and the existing autoplay/repeat preferences. Never guess a wider station. */
function LocalListen({ hasSceneContent }: { hasSceneContent: boolean }) {
  const { t } = useI18n();
  const { currentTrack, playTrack } = useMediaPlayer();
  const { data: session, status: sessionStatus } = useSession();
  const memberId = session?.user?.id;
  const [status, setStatus] = useState<'idle' | 'loading' | 'empty' | 'failed'>('idle');
  const request = useRef<AbortController | null>(null);
  // Never let a station response requested under a previous session reach
  // the player, including an account switch before this pane unmounts.
  useLayoutEffect(() => {
    setStatus('idle');
    return () => { request.current?.abort(); request.current = null; };
  }, [memberId, sessionStatus]);
  useLayoutEffect(() => {
    if (currentTrack && request.current) {
      request.current.abort();
      request.current = null;
      setStatus('idle');
    }
  }, [currentTrack]);
  const start = async () => {
    if (currentTrack || request.current || sessionStatus !== 'authenticated' || !memberId) return;
    const controller = new AbortController();
    request.current = controller;
    const timer = setTimeout(() => controller.abort(), 15_000);
    setStatus('loading');
    try {
      const response = await fetch('/api/stations/local/tracks', { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('Local station unavailable');
      const queue = localStationQueue(await response.json());
      if (request.current !== controller) return;
      if (controller.signal.aborted) throw new Error('Local station timed out');
      if (!queue.length) setStatus('empty');
      else {
        setStatus('idle');
        playTrack(queue[0], queue);
      }
    } catch {
      if (request.current === controller) setStatus('failed');
    } finally {
      clearTimeout(timer);
      if (request.current === controller) request.current = null;
    }
  };
  if (currentTrack || sessionStatus !== 'authenticated' || !memberId) return null;
  return <>
    <button className="local-scene-action local-scene-listen" type="button"
      disabled={status === 'loading'} aria-busy={status === 'loading'} onClick={() => void start()}>
      <span aria-hidden="true">▶︎</span>
      {status === 'loading' ? t('mmmMusic.loading', 'Loading…') : t('localScene.listen', 'Play local music')}
    </button>
    {status === 'empty' && <p role="status">{t('localScene.listenEmpty', 'No playable local tracks yet.')}</p>}
    {status === 'failed' && <p role="status">{t('localScene.listenFailed', 'Local radio could not be loaded. Try again.')}</p>}
    {hasSceneContent && (status === 'empty' || status === 'failed') && <Link className="local-scene-map" href="/app/music/radio" prefetch={false}>
      {t('localScene.exploreRadio', 'Explore wider radio')}
    </Link>}
  </>;
}

export function LocalScene({ feed: suppliedFeed }: { feed: SceneFeed | null }) {
  const { data: session, status } = useSession();
  // RSC data from the last account may briefly survive an auth refresh.
  const feed = status === 'authenticated' && session?.user?.id === suppliedFeed?.viewerId ? suppliedFeed : null;
  const { t, locale } = useI18n();
  const router = useRouter();
  const [retrying, retry] = useTransition();
  const stale = status === 'authenticated' && Boolean(suppliedFeed && suppliedFeed.viewerId !== session?.user?.id);
  useEffect(() => { if (stale) router.refresh(); }, [stale, router]);
  const [tonightOnly, setTonightOnly] = useState(false);
  const tonight = feed?.groups.shows.filter(show => {
    if (!show.startsAt || !isValidTimeZone(show.timeZone)) return false;
    const date = new Date(show.startsAt);
    const now = new Date();
    const local = new Intl.DateTimeFormat('en-CA', { timeZone: show.timeZone!, year: 'numeric', month: 'numeric', day: 'numeric' });
    return date >= now && local.format(now) === local.format(date);
  }) ?? [];
  const sections = [
    ['releases', t('localScene.releases', 'New releases')],
    ['shows', t('localScene.shows', 'Upcoming shows')],
    ['followed', t('mmmLibrary.followed', 'Followed artists')],
    ['artists', t('localScene.artists', 'Local artists')],
    ['venues', t('localScene.venues', 'Local venues')],
  ] as const;
  const available = feed?.localAvailable ?? false;
  const releaseQueue = feed?.groups.releases.flatMap(card => card.play ? [card.play] : []) ?? [];
  const sceneStatus = stale || status === 'loading' ? t('mmmMusic.loading', 'Loading…')
    : !feed ? t('localScene.unavailable', 'The local scene could not be loaded.')
    : !feed.label ? t('localScene.noLocation', 'Local area unavailable. Browse the map to find a scene.')
    : (feed.radius ? t('localScene.radius', 'Around {place} · approximate 40-mile area, using public venue locations.')
      : t('localScene.city', 'Around {place} · city only, wider location unavailable.')).replace('{place}', feed.label);
  return (
    <section className="local-scene-feed" aria-labelledby="local-scene-heading">
      <h2 id="local-scene-heading">{t('localScene.title', 'Your local scene')}</h2>
      <p role={!feed ? "status" : undefined}>{sceneStatus}</p>
      {feed?.label && <div className="local-scene-actions"><LocalListen hasSceneContent={Boolean(available)} />
        {tonight.length > 0 && <button className="local-scene-action" aria-pressed={tonightOnly} type="button" onClick={() => { setTonightOnly(value => !value); }}>{tonightOnly ? t('localScene.shows', 'Upcoming shows') : t('localScene.tonight', 'Tonight’s shows')}</button>}
      </div>}
      {feed?.label && !available && <p>{t('localScene.empty', 'No eligible public content in this area yet.')}</p>}
      {feed && sections.map(([key, heading]) => feed.groups[key].length ? (
        <section key={key} aria-label={key === 'shows' && tonightOnly && tonight.length ? t('localScene.tonight', 'Tonight’s shows') : heading}>
          <h3>{key === 'shows' && tonightOnly && tonight.length ? t('localScene.tonight', 'Tonight’s shows') : heading}</h3>
          {key === 'releases' && <p>{t('localScene.releaseScope', 'Recent releases from nearby or followed artists.')}</p>}
          <div className="local-scene-grid" data-compact={key === 'releases' || key === 'followed' || key === 'shows'}>
            {(key === 'shows' && tonightOnly && tonight.length ? tonight : feed.groups[key]).map(card => (
              <article key={card.id} className="local-scene-card" data-playable={Boolean(card.play)}>
                <Link href={card.href} className="local-scene-card-link" prefetch={false}>
                  {card.image ? <img src={card.image} alt="" loading="lazy" /> : <span aria-hidden="true" className="local-scene-initial">{card.title.charAt(0).toUpperCase()}</span>}
                  <div className="local-scene-card-copy"><strong>{card.title}</strong>
                  <span>{card.detail}</span>
                  {card.followed && <span>{t('mmmLibrary.followed', 'Followed artists')}</span>}
                  {card.startsAt && <time dateTime={card.startsAt}>{formatDoorTime(locale, card.startsAt, card.timeZone)}</time>}</div>
                </Link>
                {card.play && <ReleasePlayButton label={card.title} rows={releaseQueue} track={card.play} />}
                <HypeButton targetType={card.targetType} targetId={card.targetId} entityLabel={key === 'releases' ? card.detail : card.title} initialCount={card.hypeCount} />
              </article>
            ))}
          </div>
        </section>
      ) : null)}
      {feed && !feed.groups.followed.length && <p>{t('mmmLibrary.noFollows', 'No followed artists yet.')}</p>}
      {available ? (
        <Link className="local-scene-map" href="/app/map" prefetch={false}>{t('localScene.map', 'Explore the map')}</Link>
      ) : (
        <div className="local-scene-actions">
          {!feed && (
            <button className="local-scene-action" type="button" disabled={retrying} aria-busy={retrying}
              onClick={() => retry(() => router.refresh())}>
              {retrying ? t('mmmMusic.loading', 'Loading…') : t('localScene.retry', 'Try again')}
            </button>
          )}
          {/* These are deliberate wider choices, never substitute local results.
              A share is an ordinary public registration link, not a forwarded
              location or a referral-code lookup. The member picks the recipient
              in their OS share sheet (or copies the link). */}
          <Link className="local-scene-action" href="/app/music/radio" prefetch={false}>
            {t('localScene.exploreRadio', 'Explore wider radio')}
          </Link>
          <Link className="local-scene-action" href="/app/map?layer=events" prefetch={false}>
            {t('localScene.findShows', 'Find shows on the map')}
          </Link>
          {feed && (
            <ShareButton
              className="local-scene-action"
              path="https://ihype.org/register"
              title={t('localScene.inviteLocalTitle', 'Join iHYPE and grow your local music scene')}
              label={t('localScene.inviteLocal', 'Invite a band or venue')}
              includeReferral={false}
            />
          )}
        </div>
      )}
    </section>
  );
}
