import { formatDate } from '@/lib/format-locale';
import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { buildUnsubscribeUrl, sendGenericEmail } from '@/lib/mailer';
import { newsletterUnsubscribeUrl } from '@/lib/newsletter-unsubscribe';
import { escapeHtml } from '@/lib/html-escape';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const session = await auth();
  if (!session?.user?.id) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });

  const { slug } = await params;

  // Verify profile ownership
  const profile = await db.profile.findUnique({
    where: { id: slug, ownerId: session.user.id },
    select: { id: true, name: true, type: true, fanMailLastSentAt: true, owner: { select: { email: true, emailVerified: true } } },
  });
  if (!profile || !['ARTIST', 'VENUE'].includes(profile.type)) return NextResponse.json({ error: 'Profile not found or not yours.' }, { status: 403 });
  const replyTo = profile.owner.emailVerified ? profile.owner.email : null;
  if (!replyTo) return NextResponse.json({ error: 'Verify your account email before sending a message to followers.' }, { status: 400 });

  // Rate limit: 1 per 7 days
  if (profile.fanMailLastSentAt) {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    if (profile.fanMailLastSentAt > sevenDaysAgo) {
      const nextAllowed = new Date(profile.fanMailLastSentAt.getTime() + 7 * 24 * 60 * 60 * 1000);
      // The sentence is English, so the date is too.
      return NextResponse.json({ error: `You can send fan mail again after ${formatDate('en', nextAllowed, { year: 'numeric', month: 'numeric', day: 'numeric' })}.` }, { status: 429 });
    }
  }

  let body: { subject?: unknown; content?: unknown };
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid JSON.' }, { status: 400 }); }

  const subject = typeof body.subject === 'string' ? body.subject.slice(0, 100).trim() : '';
  const content = typeof body.content === 'string' ? body.content.slice(0, 2000).trim() : '';
  if (!subject || !content) {
    return NextResponse.json({ error: 'subject and content are required.' }, { status: 400 });
  }

  /* Two ways to be on this list, and both are an explicit opt-in.
     
     A FOLLOWER with `notifyShows` ticked has an account and said yes inside the
     app. A NEWSLETTER SUBSCRIBER came in from a public page, has no account,
     and completed a double opt-in — the row only counts once `confirmedAt` is
     set by the emailed link, so an address nobody confirmed is never written
     to. Until now only the first group was read: `NewsletterSubscription` was
     collected, confirmed, and sent NOTHING, ever, by anything. A confirmation
     email that leads to no email is a promise the product was not keeping. */
  const [follows, subscribers] = await Promise.all([
    db.follow.findMany({
      where: { followeeProfileId: slug, notifyShows: true },
      include: { follower: { select: { id: true, email: true, emailBounced: true, notificationPreference: { select: { followerEmail: true } } } } },
    }),
    db.newsletterSubscription.findMany({
      where: { profileId: slug, confirmedAt: { not: null } },
      select: { id: true, email: true },
    }),
  ]);

  type Recipient = { email: string; because: 'follow' | 'newsletter'; unsubscribeUrl: string };
  const byAddress = new Map<string, Recipient>();
  const suppressed = new Set<string>();
  for (const follow of follows) {
    const email = follow.follower.email;
    if (!email) continue;
    if (follow.follower.emailBounced || follow.follower.notificationPreference?.followerEmail === false) {
      suppressed.add(email.toLowerCase());
      continue;
    }
    // Explicit follower-email opt-out, independent of in-app notifications.
    // The migration keeps every existing fully muted account opted out.
    byAddress.set(email.toLowerCase(), { email, because: 'follow', unsubscribeUrl: buildUnsubscribeUrl(follow.follower.id) });
  }
  // A confirmed public subscription can predate the member account. Respect a
  // later account-level opt-out or hard bounce even without a matching follow.
  // Read only suppression-matching addresses in bounded batches; nothing is
  // returned to the sender.
  for (let i = 0; i < subscribers.length; i += 250) {
    const addresses = subscribers.slice(i, i + 250).map(s => s.email.toLowerCase());
    const blocked = await db.user.findMany({
      where: {
        email: { in: addresses, mode: 'insensitive' },
        OR: [{ emailBounced: true }, { notificationPreference: { is: { followerEmail: false } } }],
      },
      select: { email: true },
    });
    for (const user of blocked) {
      if (!user.email) continue;
      const key = user.email.toLowerCase();
      suppressed.add(key);
      byAddress.delete(key);
    }
  }
  for (const subscriber of subscribers) {
    // Keyed by address so someone who both follows and subscribed gets ONE
    // email, and the follower wording wins because it is the closer relationship.
    const key = subscriber.email.toLowerCase();
    if (byAddress.has(key) || suppressed.has(key)) continue;
    byAddress.set(key, { email: subscriber.email, because: 'newsletter', unsubscribeUrl: newsletterUnsubscribeUrl(subscriber.id) });
  }

  if (byAddress.size === 0) return NextResponse.json({ ok: true, sent: 0, recipients: 0 });

  /* THE WEEK IS CLAIMED BEFORE THE FIRST SEND, AS ONE CONDITIONAL WRITE
     (2026-09-24, DESIGN_SYNC row 513). The cap was checked at the top and
     recorded after the loop — one sequential provider call per fan — so a
     second press, a retry or a request cut off mid-loop mailed the whole
     audience again. Only one request can match this write. */
  const sentAt = new Date();
  const weekAgo = new Date(sentAt.getTime() - 7 * 24 * 60 * 60 * 1000);
  const claimed = await db.profile.updateMany({
    where: { id: slug, OR: [{ fanMailLastSentAt: null }, { fanMailLastSentAt: { lte: weekAgo } }] },
    data: { fanMailLastSentAt: sentAt },
  });
  if (claimed.count === 0) {
    return NextResponse.json({ error: 'Fan mail was just sent from this profile. You can send again in seven days.' }, { status: 429 });
  }

  let sent = 0;
  for (const recipient of byAddress.values()) {
    // The reason line has to match how they actually got here, or the
    // unsubscribe instruction points at a control they do not have.
    const because = recipient.because === 'follow'
      ? `You received this because you follow ${escapeHtml(profile.name)} on iHYPE.`
      : `You received this because you confirmed email updates from ${escapeHtml(profile.name)} on iHYPE.`;
    try {
      await sendGenericEmail({
        to: recipient.email,
        replyTo,
        subject: `${profile.name}: ${subject}`,
        text: `A message from ${profile.name} via iHYPE. Replies go directly to ${replyTo}.\n\n${content}\n\n—\n${recipient.because === 'follow' ? `You follow ${profile.name} on iHYPE.` : `You confirmed email updates from ${profile.name}.`}\nUnsubscribe: ${recipient.unsubscribeUrl}`,
        html: `<p>A message from ${escapeHtml(profile.name)} via iHYPE. Replies go directly to ${escapeHtml(replyTo)}.</p><p style="white-space:pre-wrap">${content.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p><hr><p><small>${because} <a href="${recipient.unsubscribeUrl}">Unsubscribe</a></small></p>`,
        /* Every recipient can now leave from inside the message, which is
           what the header promises mail clients — and for a newsletter
           subscriber it is the ONLY control that exists. */
        headers: {
          'List-Unsubscribe': `<${recipient.unsubscribeUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
        },
        deliveryType: 'fan-mail',
      });
      sent++;
    } catch { /* continue */ }
  }

  // Nothing reached anyone (the provider refused every send): give the week
  // back, so a mail outage does not cost the owner their broadcast.
  if (sent === 0 && byAddress.size > 0) {
    await db.profile.updateMany({
      where: { id: slug, fanMailLastSentAt: sentAt },
      data: { fanMailLastSentAt: profile.fanMailLastSentAt },
    }).catch(() => undefined);
  }

  /* Both numbers. `sent` counts deliveries the provider accepted; `recipients`
     is how many the list resolved to. They differ whenever mail is degraded —
     and reporting only `sent` made that indistinguishable from an empty list,
     which is exactly what an owner needs to tell apart after pressing send. */
  return NextResponse.json({ ok: true, sent, recipients: byAddress.size });
}
