import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { MmmSearch } from '@/components/mmm/MmmSearch';
import { getServerT } from '@/lib/i18n/server';

export const metadata: Metadata = { title: 'Search local music', robots: { index: false, follow: true } };

export default async function PublicSearchPage({ searchParams }: { searchParams?: Promise<{ q?: string | string[] }> }) {
  const raw = (await searchParams)?.q;
  const query = (typeof raw === 'string' ? raw : '').trim().slice(0, 100);
  const session = await auth();
  if (session?.user?.id) {
    const params = new URLSearchParams({ focus: 'search', ...(query ? { q: query } : {}) });
    redirect(`/app/music/discover?${params}`);
  }
  const t = await getServerT();
  return <section className="public-search-page">
    <h1>{t('unifiedSearch.title', 'Find local music')}</h1>
    <MmmSearch publicMode initialQuery={query} />
  </section>;
}
