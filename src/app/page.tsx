import type { Metadata } from 'next';
import { auth } from '@/lib/auth';
import { redirect } from 'next/navigation';
import { FanFirstLanding } from '@/components/FanFirstLanding';
import { getBaseUrl } from '@/lib/utils';
import { WORKBENCH_PATH } from '@/lib/auth-redirects';

// Says what the app is, not what it makes you feel. The old title named three
// verbs and never the noun, so a search result for "local music app" had
// nothing to match on. Access is by invite while the product is pre-beta —
// the description must not imply an open signup the invite gate then refuses.
const TITLE = 'iHYPE — the free app for local music';
const DESCRIPTION = 'Hear local artists, find nearby shows, and HYPE the music you love. Free and nonprofit.';

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: getBaseUrl() },
  openGraph: {
    type: 'website',
    siteName: 'iHYPE',
    title: TITLE,
    description: DESCRIPTION,
    url: getBaseUrl(),
  },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION },
};

export default async function RootPage() {
  const session = await auth();
  if (session?.user?.id) redirect(WORKBENCH_PATH);

  return <FanFirstLanding />;
}
