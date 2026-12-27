import { wallClockCandidates } from '@/lib/zoned-time';
import { Prisma } from '@prisma/client/edge';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { auth } from '@/lib/auth';
import { db, withDbRetry } from '@/lib/db';
import { canManageOwnedResource, isAdminSession } from '@/lib/permissions';
import { showProductionPlanSchema } from '@/lib/show-composer';
import { resolveAdBreakClips } from '@/lib/ad-clip-selection';
import { slugify } from '@/lib/utils';
import { isValidTimeZone } from '@/lib/format-locale';
import { consumeRateLimit, rateLimitHeaders, rateLimitKey } from '@/lib/rate-limit';
import { sanitizeShowInput } from '@/lib/sanitize';
import { checkContent } from '@/lib/auto-mod';
import { readClientAddress } from '@/lib/request-meta';
import { log } from '@/lib/logger';

/* Columns the public feed must not ship (second security scan, 2026-09-02).
   Both list branches returned whole rows under `Cache-Control: public`, so
   every show's organiser notes, moderation state, cancellation message, DMCA
   fields and production plan were public. The single-show GET already
   selects an explicit public set; the list keeps its shape minus these. */
const PRIVATE_SHOW_COLUMNS = {
  bookingLegalNotes: true,
  moderationStatus: true,
  cancellationMessage: true,
  productionPlan: true,
  dmcaStatus: true,
  dmcaDeadline: true,
  capacityAlertSentAt: true,
} as const;

const schema = z.object({
  title: z.string().min(3),
  description: z.string().optional(),
  status: z.enum(['DRAFT', 'SCHEDULED', 'LIVE']).default('SCHEDULED'),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
  /* The IANA zone the organiser's browser reported when they picked the door
     time. Refused rather than coerced: a zone Intl cannot resolve would be
     stored and then silently ignored by every reader, which is worse than not
     having one, because the show would look like it knew its clock. */
  timeZone: z.string().refine(isValidTimeZone, 'Unknown time zone').optional(),
  wallClock: z.string().max(16).optional(),
  venueProfileId: z.string().cuid().optional(),
  headlinerProfileId: z.string().cuid().optional(),
  promoterProfileId: z.string().cuid().optional(),
  isTicketed: z.boolean().default(false),
  ticketingOpensAt: z.string().datetime().optional(),
  bookingLegalNotes: z.string().optional(),
  ticketPriceCents: z.coerce.number().int().nonnegative().optional(),
  ticketCapacity: z.coerce.number().int().positive().optional(),
  tags: z.array(z.string()).default([]),
  productionPlan: showProductionPlanSchema.optional()
});

function isUniqueSlugViolation(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false;
  const target = error.meta?.target;
  if (Array.isArray(target)) return target.includes('slug');
  return typeof target === 'string' ? target.includes('slug') : true;
}

// The pre-check + create is racy: two concurrent creates can both pass the
// findUnique check and pick the same slug, so the loser's P2002 gets retried
// with a fresh suffix instead of surfacing as "Invalid show payload".
async function createShowWithUniqueSlug<T>(title: string, create: (slug: string) => Promise<T>): Promise<T> {
  const baseSlug = slugify(title);
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const slug = `${baseSlug}-${crypto.randomUUID().replaceAll('-', '').slice(0, 5)}`;
    if (await db.show.findUnique({ where: { slug }, select: { id: true } })) continue;
    try {
      return await create(slug);
    } catch (error) {
      if (!isUniqueSlugViolation(error)) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error('Could not allocate a unique show slug');
}

export async function POST(request: NextRequest) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Login required' }, { status: 401 });
  }
  const isAdmin = isAdminSession(session);

  // 10 show creations per hour per user — prevents automated abuse
  const rl = await consumeRateLimit(
    rateLimitKey('show-create', session.user.id, readClientAddress(request)),
    { limit: 10, windowMs: 60 * 60_000 }
  );
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'Too many show creation requests. Try again later.' },
      { status: 429, headers: rateLimitHeaders(rl) }
    );
  }

  try {
    const rawBody = await request.json();
    sanitizeShowInput(rawBody as Record<string, unknown>);
    const body = schema.parse(rawBody);

    const modCheck = checkContent(`${body.title} ${body.description ?? ''}`);
    const moderationStatus = modCheck.flagged ? 'FLAGGED' : 'APPROVED';

    // A DJ can toggle "advertising enabled" on without ever manually
    // previewing/confirming an ad break in the timeline — that used to leave
    // advertising.clips empty, so buildResolvedSequence's frequency-based
    // auto-injection (src/lib/show-composer.ts) had nothing to inject and
    // silently never ran despite the toggle being on. Fill it here so
    // "auto" actually means automatic — prefers real marketplace campaigns,
    // falls back to the placeholder catalog.
    if (body.productionPlan?.advertising?.enabled && body.productionPlan.advertising.clips.length === 0) {
      body.productionPlan.advertising.clips = await resolveAdBreakClips(body.productionPlan.advertising.scope);
    }

    // Broadcast creation is OUT. Both paths that built one — the
    // production-plan authoring flow and the older flat tracklist flow —
    // went with the DJ role, and the format flag they set is no
    // longer in the schema above, so nothing can set it.
    //
    // Listening is COMPUTED now, not authored: `stations.ts` builds a
    // rotation per listener and `radioStation.ts` runs the always-on
    // station, with ad breaks interleaved every fifteen minutes of music.

    if (!body.startsAt) {
      return NextResponse.json({ error: 'A start date/time is required for live events.' }, { status: 400 });
    }

    if (body.wallClock !== undefined && (!body.timeZone || !wallClockCandidates(body.wallClock, body.timeZone).some(candidate => candidate.getTime() === new Date(body.startsAt!).getTime()))) {
      return NextResponse.json({ error: 'The selected time does not match the venue clock.', code: 'INVALID_WALL_CLOCK' }, { status: 400 });
    }

    const [venueProfile, headlinerProfile, promoterProfile] = await Promise.all([
      body.venueProfileId
        ? db.profile.findUnique({
            where: { id: body.venueProfileId }
          })
        : Promise.resolve(null),
      body.headlinerProfileId
        ? db.profile.findUnique({
            where: { id: body.headlinerProfileId }
          })
        : Promise.resolve(null),
      body.promoterProfileId
        ? db.profile.findUnique({
            where: { id: body.promoterProfileId }
          })
        : Promise.resolve(null)
    ]);
    const canManageVenueProfile = Boolean(
      venueProfile && canManageOwnedResource(session, venueProfile.ownerId)
    );
    const canManagePromoterProfile = Boolean(
      promoterProfile && (isAdmin || promoterProfile.ownerId === session.user.id)
    );
    const canManageHeadlinerProfile = Boolean(
      headlinerProfile && (isAdmin || headlinerProfile.ownerId === session.user.id)
    );
    /* An event REQUEST at someone else's venue: a private, unticketed DRAFT the
       venue reviews. This used to be open to promoters only, which left an
       artist with no way to propose a date at all — the picker searches every
       venue and the publish then 403'd, so the whole creator flow dead-ended
       for the role the product is built around. An artist proposing themselves
       (they own the headliner profile) is the same act as anyone else
       proposing one, under the same three restrictions: draft, unticketed, and the
       venue owner decides. */
    const isRequestedVenueDraft = Boolean(
      body.venueProfileId &&
        body.status === 'DRAFT' &&
        !body.isTicketed &&
        (canManagePromoterProfile || canManageHeadlinerProfile)
    );

    if (body.venueProfileId) {
      if (!venueProfile || venueProfile.type !== 'VENUE') {
        return NextResponse.json({ error: 'Venue profile not found' }, { status: 404 });
      }

      if (!canManageVenueProfile && !isRequestedVenueDraft) {
        return NextResponse.json(
          { error: 'Only the venue owner can schedule events for this venue. Anyone else can save a draft event request for venue review.' },
          { status: 403 }
        );
      }
    }

    if (body.headlinerProfileId && (!headlinerProfile || !['ARTIST'].includes(headlinerProfile.type))) {
      return NextResponse.json({ error: 'Headliner must be an artist profile' }, { status: 400 });
    }

    /* The profile credited with the 10% promoter share. That share is the
       charter's and is real; a PROMOTER profile TYPE is not and never was —
       `ProfileType` is ARTIST | VENUE | LISTENER, so this used to refuse a
       request by naming a type nothing could satisfy. Anyone can promote
       with a HYPE Link, so any profile may be credited and the only
       question is whether the caller is allowed to attach it. */
    if (body.promoterProfileId && !promoterProfile) {
      return NextResponse.json({ error: 'The profile to credit as promoter was not found' }, { status: 400 });
    }

    if (body.promoterProfileId && !canManagePromoterProfile && !canManageVenueProfile) {
      return NextResponse.json(
        { error: 'Only that profile\'s owner or the venue owner can credit it as promoter on a show' },
        { status: 403 }
      );
    }

    if (body.productionPlan && !body.promoterProfileId) {
      return NextResponse.json({ error: 'A profile to credit as promoter is required when saving a production plan' }, { status: 400 });
    }

    if (body.isTicketed) {
      if (body.venueProfileId && !canManageVenueProfile) {
        return NextResponse.json({ error: 'Only the venue owner can open ticketing for venue events' }, { status: 403 });
      }

      if (!body.ticketPriceCents || !body.ticketCapacity) {
        return NextResponse.json({ error: 'Ticket price and capacity are required for ticketed events' }, { status: 400 });
      }

      /* A ticketed show is sold by a VENUE, and cannot go on sale until every
         act has signed the Show Revenue Split Agreement with it (2026-09-27,
         DESIGN_SYNC row 528). So it is always created as a DRAFT; the last
         signature in /api/shows/[showId]/lineup/respond schedules it and opens
         sales. What each act is paid is set by the signed offer, never here. */
      if (!body.venueProfileId) {
        return NextResponse.json({ error: 'A ticketed event needs a venue — the venue sells the tickets.' }, { status: 400 });
      }
      body.status = 'DRAFT';
    }

    const show = await createShowWithUniqueSlug(body.title, (slug) => withDbRetry(() => db.show.create({
      data: {
        slug,
        title: body.title,
        description: body.description,
        startsAt: new Date(body.startsAt!),
        timeZone: body.timeZone ?? null,
        endsAt: body.endsAt ? new Date(body.endsAt) : undefined,
        creatorId: session.user.id,
        venueProfileId: body.venueProfileId,
        headlinerProfileId: body.headlinerProfileId,
        promoterProfileId: body.promoterProfileId,
        tags: body.tags,
        ticketingOpensAt: body.isTicketed && body.ticketingOpensAt ? new Date(body.ticketingOpensAt) : null,
        bookingLegalNotes: body.bookingLegalNotes,
        isTicketed: body.isTicketed,
        ticketPriceCents: body.isTicketed ? body.ticketPriceCents : 0,
        ticketCapacity: body.isTicketed ? body.ticketCapacity : null,
        /* No fixed split is stamped on a show (2026-09-29, DESIGN_SYNC row
           533). Since row 528 each act's share is the percentage it signs in
           its own Show Revenue Split Agreement, so a show-level 75/25 here was
           a number no sale read and every reader of these columns survives a
           null. They stay in the schema for orders sold under the older modes,
           whose payables split by them. */
        venuePayoutPercent: null,
        artistPayoutPercent: null,
        promoterPayoutPercent: 0,
        productionPlan: body.productionPlan,
        status: body.status,
        moderationStatus,
        ...(body.productionPlan?.advertising !== undefined && {
          advertisingConfig: {
            create: {
              enabled: body.productionPlan.advertising.enabled ?? true,
              scope: body.productionPlan.advertising.scope ?? 'local',
              frequency: body.productionPlan.advertising.frequency ?? 3
            }
          }
        })
      }
    })));

    return NextResponse.json(show, { status: 201 });
  } catch (err) {
    log.error('[shows]', err instanceof Error ? err : { error: String(err) });
    const msg = err instanceof Error && (err.message.includes('unavailable') || err.message.includes('timeout') || err.message.includes('connect'))
      ? 'Database unavailable — please try again in a moment.'
      : 'Invalid show payload';
    const status = msg.includes('Database') ? 503 : 400;
    return NextResponse.json({ error: msg }, { status });
  }
}
