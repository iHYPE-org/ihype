import { formatNumber } from '@/lib/format-locale';
import { getServerI18n } from '@/lib/i18n/server';
import type { getSiteEngagement } from '@/lib/site-engagement';
import styles from './WebsiteEngagementStats.module.css';

export async function WebsiteEngagementStats({ stats }: {
  stats: Awaited<ReturnType<typeof getSiteEngagement>> | null;
}) {
  const { t, locale } = await getServerI18n();
  const title = t('websiteEngagement.title', 'Website engagement');
  const metrics = [
    [t('websiteEngagement.pageViews', 'Page views'), stats?.pageViews],
    [t('websiteEngagement.shareCardClicks', 'Share-card clicks'), stats?.shareCardClicks],
    [t('websiteEngagement.primaryButtonClicks', 'Primary button clicks'), stats?.primaryButtonClicks],
    [t('websiteEngagement.recommendations', 'Website recommendations'), stats?.recommendations],
  ] as const;

  return (
    <section className={styles.section} aria-label={title}>
      <h2>{title}</h2>
      {stats ? (
        <>
          <dl className={styles.grid}>
            {metrics.map(([label, count]) => (
              <div key={label} className={styles.card}>
                <dt>{label}</dt>
                <dd>{formatNumber(locale, count ?? 0)}</dd>
              </div>
            ))}
          </dl>
          <p>{t('websiteEngagement.scope', 'All recorded activity. Share-card clicks count visits from links copied in the website builder.')}</p>
        </>
      ) : <p>{t('websiteEngagement.unavailable', 'Website engagement is temporarily unavailable.')}</p>}
    </section>
  );
}
