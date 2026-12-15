'use client';

import { formatNumber } from '@/lib/format-locale';
import { useI18n } from '@/components/I18nProvider';
import { useState } from 'react';
import type { getSiteEngagement } from '@/lib/site-engagement';
import styles from './WebsiteEngagementStats.module.css';

export function WebsiteEngagementStats({ stats }: {
  stats: Awaited<ReturnType<typeof getSiteEngagement>> | null;
}) {
  const { t, locale } = useI18n();
  const [range, setRange] = useState<'all' | 'week' | 'month'>('all');
  const counts = range === 'all' ? stats : stats?.[range];
  const breakdown = range === 'all' ? undefined : stats?.[range].breakdown;
  const destinations = {
    release: t('websiteEngagement.releaseClicks', 'Featured release'),
    shows: t('websiteEngagement.showsClicks', 'Shows and tickets'),
    music: t('websiteEngagement.musicClicks', 'Music'),
    contact: t('websiteEngagement.contactClicks', 'Contact'),
    merch: t('websiteEngagement.merchClicks', 'Merchandise'),
  };
  const title = t('websiteEngagement.title', 'Website engagement');
  const metrics = [
    [t('websiteEngagement.pageViews', 'Page views'), counts?.pageViews],
    [t('websiteEngagement.shareCardClicks', 'Share-card clicks'), counts?.shareCardClicks],
    [t('websiteEngagement.primaryButtonClicks', 'Primary button clicks'), counts?.primaryButtonClicks],
    [t('websiteEngagement.recommendations', 'Website recommendations'), counts?.recommendations],
  ] as const;

  return (
    <section className={styles.section} aria-label={title}>
      <h2>{title}</h2>
      {stats ? (
        <>
          <label className={styles.range}>
            {t('websiteEngagement.range', 'Reporting period')}
            <select value={range} onChange={event => setRange(event.currentTarget.value as typeof range)}>
              <option value="all">{t('websiteEngagement.lifetime', 'Lifetime')}</option>
              <option value="week">{t('websiteEngagement.last7Days', 'Last 7 days')}</option>
              <option value="month">{t('websiteEngagement.last30Days', 'Last 30 days')}</option>
            </select>
          </label>
          <dl className={styles.grid}>
            {metrics.map(([label, count]) => (
              <div key={label} className={styles.card}>
                <dt>{label}</dt>
                <dd>{formatNumber(locale, count ?? 0)}</dd>
              </div>
            ))}
          </dl>
          {breakdown && <>
            <h3>{t('websiteEngagement.destinationBreakdown', 'Primary button clicks by destination')}</h3>
            <dl className={styles.grid}>
              {breakdown.map(({ destination, clicks }) => (
                <div key={destination} className={styles.card}>
                  <dt>{destinations[destination]}</dt><dd>{formatNumber(locale, clicks)}</dd>
                </div>
              ))}
            </dl>
            <p>{t('websiteEngagement.dailyScope', 'Recent traffic totals use UTC days and include activity recorded since daily tracking started.')}</p>
          </>}
          <p>{t('websiteEngagement.scope', 'Share-card clicks count visits from links copied in the website builder.')}</p>
        </>
      ) : <p>{t('websiteEngagement.unavailable', 'Website engagement is temporarily unavailable.')}</p>}
    </section>
  );
}
