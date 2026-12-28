import { NextRequest } from 'next/server';
import { db } from '@/lib/db';
import { verifyUnsubscribeToken } from '@/lib/unsubscribe';
import { standaloneHtmlPage } from '@/lib/standalone-html-page';

export const dynamic = 'force-dynamic';

/* Keep historical unsubscribe links working without muting in-app notices. */
const OPT_OUT = { followerEmail: false } as const;

// Must work logged-out: the token alone authorizes the change.
export async function GET(request: NextRequest) {
  const token = new URL(request.url).searchParams.get('token');
  const userId = verifyUnsubscribeToken(token);
  if (!userId) {
    return standaloneHtmlPage('Invalid link', 'This unsubscribe link is invalid. You can manage email preferences from Settings inside iHYPE.', 400);
  }

  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!user) {
    return standaloneHtmlPage('Invalid link', 'This unsubscribe link is no longer valid.', 400);
  }

  await db.notificationPreference.upsert({
    where: { userId },
    create: { userId, ...OPT_OUT },
    update: OPT_OUT
  });

  return standaloneHtmlPage(
    "You're unsubscribed.",
    'You will no longer receive follower email through your account. In-app notifications and essential account and transaction email remain available. You can change follower email in Settings.',
    200
  );
}

// RFC 8058 one-click unsubscribe: mail clients POST to the List-Unsubscribe URL.
export async function POST(request: NextRequest) {
  return GET(request);
}
