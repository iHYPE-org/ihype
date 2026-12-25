'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { formatDoorTime } from '@/lib/format-locale';
import { HypeButton } from '@/components/HypeButton';
import { ShareButton } from '@/components/ShareButton';
import type { SceneFeed } from '@/lib/local-scene-feed';
import './local-scene.css';

export function LocalScene({ feed }: { feed: SceneFeed | null }) {
  const { t, locale } = useI18n();
  const router = useRouter();
  const [retrying, retry] = useTransition();
  const sections = [
    ['shows', t('localScene.shows', 'Upcoming shows')],
    ['releases', t('localScene.releases', 'New releases')],
    ['artists', t('localScene.artists', 'Local artists')],
    ['venues', t('localScene.venues', 'Local venues')],
  ] as const;
  const available = feed && sections.some(([key]) => feed.groups[key].length);
  return (
    <section className="local-scene-feed" aria-labelledby="local-scene-heading">
      <h2 id="local-scene-heading">{t('localScene.title', 'Your local scene')}</h2>
      {!feed ? <p role="status">{t('localScene.unavailable', 'The local scene could not be loaded.')}</p>
        : !feed.label ? <p>{t('localScene.noLocation', 'Local area unavailable. Browse the map to find a scene.')}</p>
          : <p>{feed.radius ? t('localScene.radius', 'Around {place} · approximate 40-mile area, using public venue locations.').replace('{place}', feed.label)
            : t('localScene.city', 'Around {place} · city only, wider location unavailable.').replace('{place}', feed.label)}</p>}
      {feed?.label && !available && <p>{t('localScene.empty', 'No eligible public content in this area yet.')}</p>}
      {feed && sections.map(([key, heading]) => feed.groups[key].length ? (
        <section key={key} aria-label={heading}>
          <h3>{heading}</h3>
          <div className="local-scene-grid">
            {feed.groups[key].map(card => (
              <article key={card.id} className="local-scene-card">
                <Link href={card.href} className="local-scene-card-link">
                  {card.image ? <img src={card.image} alt="" loading="lazy" /> : <span aria-hidden="true" className="local-scene-initial">{card.title.charAt(0).toUpperCase()}</span>}
                  <strong>{card.title}</strong>
                  <span>{card.detail}</span>
                  {card.startsAt && <time dateTime={card.startsAt}>{formatDoorTime(locale, card.startsAt, card.timeZone)}</time>}
                </Link>
                <HypeButton targetType={card.targetType} targetId={card.targetId} entityLabel={key === 'releases' ? card.detail : card.title} initialCount={card.hypeCount} />
              </article>
            ))}
          </div>
        </section>
      ) : null)}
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
