import { NextRequest, NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { canDeliverAdWithinBudget, LEGACY_AD_IMPRESSION_CENTS } from '@/lib/ad-pricing';
import { db } from '@/lib/db';
import { consumeRateLimit } from '@/lib/rate-limit';
import { readClientAddress } from '@/lib/request-meta';
import { verifyAdPlayToken } from '@/lib/ad-play-token';
import { log } from '@/lib/logger';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const session = await auth();
  /* One charge per listener per ad per day (security sweep, 2026-09-02). An
     impression SPENDS an advertiser's authorized budget — `spentCents` is
     what the settlement cron captures — and `adId` is public in every station
     and sequence payload. Anonymous callers used to be rate-limited per IP
     and never deduplicated, so 100 POSTs an hour from each address drained a
     real campaign for plays nobody heard. Now a member is deduplicated on the
     impression rows and an anonymous listener on a 24-hour address+ad bucket
     (the public show page plays ads to signed-out visitors, so refusing them
     outright was free airtime), which caps what any one caller can cost an
     advertiser at nine cents per ad per day.

     That cap was the whole defence until 2026-09-09 and it capped the wrong
     thing: it bounded how much any one caller could cost a campaign, and never
     asked whether the ad had been served to them at all. The play token below
     is what asks. The dedup stays — it is what makes a legitimately held token
     unprofitable to replay, which is why the token does not need to be
     single-use. */
  const userId = session?.user?.id ?? null;
  const ip = readClientAddress(request);

  const rl = await consumeRateLimit(`ad-impression:${userId ?? `anon:${ip}`}`, { limit: 100, windowMs: 60 * 60 * 1000 });
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Rate limit exceeded.' }, { status: 429 });
  }

  let body: { adId?: unknown; playToken?: unknown };
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid JSON.' }, { status: 400 }); }

  /* THE CAMPAIGN COMES OUT OF THE TOKEN, NEVER OFF THE BODY. `adId` is public
     in every station payload and every show production plan, so a route that
     believed the body would spend a stranger's budget for anyone who could
     read one — the rate limit and the daily dedup only capped how MUCH, never
     whether the ad had been served at all. `playToken` is the server's own
     receipt for serving this spot to this listener; see
     `src/lib/ad-play-token.ts`, including why it fails towards not charging.

     `adId` is still read, purely as a cross-check: a client sending both and
     disagreeing is a bug worth surfacing rather than silently resolving in
     favour of one of them. */
  const verified = verifyAdPlayToken(typeof body.playToken === 'string' ? body.playToken : null, userId);
  if (!verified.ok) {
    if (verified.reason === 'unconfigured') {
      /* No signing secret means no impression can be proven, so none is
         charged. Loud, because it silently zeroes ad delivery. */
      log.error('[api/ads/impression]', { error: 'AUTH_SECRET unreadable; ad impressions cannot be verified' }, 'play token unconfigured');
      return NextResponse.json({ error: 'Impression reporting is unavailable.' }, { status: 503 });
    }
    if (verified.reason === 'expired') {
      // An honest late report from a queue served hours ago. Not an error, and
      // not a charge either.
      return NextResponse.json({ ok: true, skipped: true, reason: 'expired' });
    }
    return NextResponse.json({ error: 'A valid play token is required.', reason: verified.reason }, { status: 400 });
  }

  const adId = verified.adId;
  if (typeof body.adId === 'string' && body.adId !== adId) {
    return NextResponse.json({ error: 'The play token names a different campaign.', reason: 'ad_mismatch' }, { status: 400 });
  }

  // The anonymous daily bucket has no database identity by design. An
  // approximate fallback could count twice, so fail closed if the atomic
  // backend is unavailable. The reservation may be lost on a database error;
  // under-reporting is safer than duplicate delivery or spend.
  if (!userId) {
    const once = await consumeRateLimit(`ad-impression:play:${ip}:${adId}`, { limit: 1, windowMs: 24 * 60 * 60 * 1000, requireAtomic: true });
    if (!once.allowed) return NextResponse.json({ ok: true, skipped: true });
  }

  // The daily signed-member lookup, conditional campaign counter and delivery
  // row are one serializable transaction. A concurrent replay must either
  // see the existing row or lose serialization and retry from the start.
  // A failed insert rolls back the counter; never retry ambiguous failures.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const result = await db.$transaction(async tx => {
        const now = new Date();
        if (userId) {
          const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
          const existing = await tx.adImpression.findFirst({
            where: { adId, userId, createdAt: { gte: since } },
            select: { id: true },
          });
          if (existing) return { ok: true, skipped: true };
        }

        const ad = await tx.ad.findUnique({
          where: { id: adId },
          select: { status: true, startsAt: true, endsAt: true, budgetCents: true, spentCents: true, pricingModel: true },
        });
        if (!ad) return { ok: true, skipped: true, reason: 'unknown_ad' };
        if (ad.status !== 'APPROVED' || (ad.startsAt && ad.startsAt > now) || (ad.endsAt && ad.endsAt < now)) {
          return { ok: true, skipped: true, reason: 'not_active' };
        }

        // Sponsorships buy a term, not impressions. Only campaigns sold under
        // the legacy METERED model still spend the original 9c per impression.
        const metered = ad.pricingModel === 'METERED';
        const legacyPrice = LEGACY_AD_IMPRESSION_CENTS;
        const capped = metered && ad.budgetCents > 0;
        if (!canDeliverAdWithinBudget(ad)) {
          return { ok: true, skipped: true, reason: 'budget_exhausted' };
        }

        const charged = await tx.ad.updateMany({
          where: {
            id: adId,
            status: 'APPROVED',
            pricingModel: ad.pricingModel,
            budgetCents: ad.budgetCents,
            OR: [{ startsAt: null }, { startsAt: { lte: now } }],
            AND: [{ OR: [{ endsAt: null }, { endsAt: { gte: now } }] }],
            ...(capped ? { spentCents: { lte: ad.budgetCents - legacyPrice } } : {}),
          },
          data: metered
            ? { impressions: { increment: 1 }, spentCents: { increment: legacyPrice } }
            : { impressions: { increment: 1 } },
        });
        if (charged.count === 0) return { ok: true, skipped: true, reason: 'not_active' };
        await tx.adImpression.create({ data: { adId, userId: userId ?? undefined } });
        return { ok: true };
      }, { isolationLevel: 'Serializable' });
      return NextResponse.json(result);
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== 'P2034') {
        log.error('[api/ads/impression]', { error: 'Impression transaction failed' }, 'Impression reporting unavailable');
        return NextResponse.json({ error: 'Impression reporting is unavailable.' }, { status: 503 });
      }
    }
  }
  return NextResponse.json({ error: 'Impression reporting is unavailable.' }, { status: 503 });
}
