import { NextResponse } from 'next/server';
import { z } from 'zod';
import { Prisma } from '@prisma/client/edge';
import { getDiscoverPathForType, getProfilePathForType } from '@/lib/account-routing';
import { recordAuditEvent } from '@/lib/audit';
import { localeFromCookieHeader } from '@/lib/i18n/locales';
import { db } from '@/lib/db';
import {
  generateUniqueProfileHexId,
  getProfileCopy,
  getProfileType,
  getVerificationStatusForType,
} from '@/lib/profile-creation';
import { profileAccentToneIds, profileBackdropToneIds, profileDesignPresetIds } from '@/lib/profile-design';
import { consumeRateLimit } from '@/lib/rate-limit';
import { readClientAddress } from '@/lib/request-meta';
import { verifyTurnstileToken } from '@/lib/turnstile';
import { areRegistrationsEnabledRuntime, isReservedPlatformEmail } from '@/lib/runtime-flags';
import { deriveUsernameCandidate, getUsernameValidationMessage, isValidUsername, normalizeUsername } from '@/lib/usernames';
import { generateUniqueNonwordSlug } from '@/lib/nonword-slug';
import { log } from '@/lib/logger';
import { runRegistrationPostProcessing } from '@/lib/registration-post-processing';
import { readReferralCookie } from '@/lib/referral-attribution';
import {
  createPasskeyBootstrapCapability,
  getPasskeyBootstrapCookieName,
  getPasskeyBootstrapCookieOptions,
} from '@/lib/passkey-bootstrap';

/** A handle for a member whose display name yields nothing legal — or none at
 *  all, which is the ordinary case now that a fan signup asks for no name. */
function randomHandle() {
  return `user${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`;
}

/**
 * The first free handle at or after `base`.
 *
 * Derived handles collide constantly, because display names do: the SECOND
 * "Sarah Smith" to sign up used to be refused outright with "An account with
 * those credentials already exists" — naming a credential she was never asked
 * for and could not change (measured 2026-08-31: first 200, second 409). Only
 * a handle the member CHOSE should ever produce that error.
 *
 * One prefix query, then an in-memory scan, rather than a probe per candidate.
 * The stem is shortened so numbered variants of a maximum-length base are
 * still inside the result set. The unique constraint on User.username remains
 * the arbiter: two concurrent signups can still pick the same free name, and
 * the P2002 branch in the catch below is what answers that.
 */
async function resolveAvailableUsername(base: string): Promise<string> {
  const MAX = 30;
  const stem = base.slice(0, 26);
  const rows = await db.user.findMany({
    where: { username: { startsWith: stem } },
    select: { username: true },
    take: 500,
  });
  const taken = new Set(rows.map((row) => row.username));
  if (!taken.has(base)) return base;

  for (let n = 2; n < 1000; n++) {
    const suffix = String(n);
    const candidate = `${base.slice(0, MAX - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return randomHandle();
}

const schema = z.object({
  name: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().min(2).optional(),
  ),
  email: z.string().email().optional(),
  phone: z.string().trim().max(30).optional(),
  username: z.string().min(3).max(30).optional(),
  // Every account starts as a fan. An artist or venue page is ADDED
  // afterwards from /pages (POST /api/profiles), which is where the role
  // actually gets decided now — so signup has no role to accept.
  //
  // Still parsed rather than dropped: recruiting kits link to
  // /register?role=ARTIST and old clients may post one. Coercing to FAN is
  // quieter than 400ing a signup over a parameter the user never saw, and it
  // cannot be used to mint a privileged account.
  role: z.literal('FAN').catch('FAN').default('FAN'),
  isThirteenOrOlder: z.boolean().optional().default(false),
  acceptedArtistUploadPolicy: z.boolean().optional().default(false),
  contactInfo: z.string().trim().max(200).optional(),
  hometown: z.string().trim().max(160).optional(),
  headline: z.string().trim().max(140).optional(),
  bio: z.string().trim().max(280).optional(),
  heroImage: z.string().trim().url().or(z.literal('')).optional(),
  aboutContent: z.string().trim().max(5000).optional(),
  requestContent: z.string().trim().max(5000).optional(),
  addressLine1: z.string().trim().max(200).optional(),
  hoursText: z.string().trim().max(200).optional(),
  city: z.string().trim().max(120).optional(),
  stateRegion: z.string().trim().max(120).optional(),
  postalCode: z.string().trim().max(32).optional(),
  country: z.string().trim().max(120).optional(),
  parkingDetails: z.string().trim().max(5000).optional(),
  stayRecommendations: z.string().trim().max(5000).optional(),
  upcomingContent: z.string().trim().max(5000).optional(),
  previousShowHighlights: z.string().trim().max(5000).optional(),
  themePreset: z.enum(profileDesignPresetIds).optional(),
  themeAccentTone: z.enum(profileAccentToneIds).optional(),
  themeBackdropTone: z.enum(profileBackdropToneIds).optional(),
  ref: z.string().trim().max(80).optional(),
  company: z.string().trim().max(120).optional(),
  passkeyFlow: z.boolean().optional().default(false),
  turnstileToken: z.string().optional(),
});

function getVenueProfileOverrides(body: z.infer<typeof schema>) {
  return {
    headline: body.headline || null,
    bio: body.bio || null,
    heroImage: body.heroImage || null,
    aboutContent: body.aboutContent || null,
    requestContent: body.requestContent || null,
    addressLine1: body.addressLine1 || null,
    contactInfo: body.contactInfo || null,
    hometown: body.hometown || null,
    hoursText: body.hoursText || null,
    city: body.city || null,
    stateRegion: body.stateRegion || null,
    postalCode: body.postalCode || null,
    country: body.country || null,
    parkingDetails: body.parkingDetails || null,
    stayRecommendations: body.stayRecommendations || null,
    upcomingContent: body.upcomingContent || null,
    previousShowHighlights: body.previousShowHighlights || null,
    themePreset: body.themePreset ?? undefined,
    themeAccentTone: body.themeAccentTone ?? undefined,
    themeBackdropTone: body.themeBackdropTone ?? undefined,
  };
}

export async function POST(request: Request) {
  try {
    if (!(await areRegistrationsEnabledRuntime())) {
      return NextResponse.json(
        { error: 'New registrations are temporarily paused. Please try again soon.' },
        { status: 503, headers: { 'Retry-After': '900' } },
      );
    }

    const clientAddress = readClientAddress(request);
    const rateLimit = await consumeRateLimit(`register:${clientAddress}`, {
      limit: 8,
      windowMs: 15 * 60 * 1000,
    });
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { error: 'Too many signup attempts. Please wait a few minutes and try again.' },
        { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } },
      );
    }

    const body = schema.parse(await request.json());
    if (!(await verifyTurnstileToken(body.turnstileToken, clientAddress))) {
      return NextResponse.json({ error: 'Bot check failed. Please try again.' }, { status: 400 });
    }

    const trimmedName = body.name?.trim() ?? '';
    const normalizedEmail = body.email ? body.email.toLowerCase() : null;
    const normalizedPhone = body.phone ? body.phone.replace(/\s+/g, '').toLowerCase() : null;

    /* Whether the member CHOSE this handle decides how a problem with it is
       reported. A username they typed is theirs to fix, so an invalid or taken
       one is a 400/409 they can act on. A username DERIVED from their display
       name is not something they can see or correct, so it is sanitised and
       de-duplicated instead of refused. */
    const usernameWasChosen = Boolean(body.username);
    let normalizedUsername: string;
    if (body.username) {
      normalizedUsername = normalizeUsername(body.username);
    } else {
      normalizedUsername =
        (trimmedName ? deriveUsernameCandidate(trimmedName) : null) ?? randomHandle();
    }

    if (!body.passkeyFlow && !normalizedEmail && !normalizedPhone) {
      return NextResponse.json(
        { error: 'An email address or phone number is required to create an account.' },
        { status: 400 },
      );
    }

    if (body.company) {
      await recordAuditEvent({
        action: 'bot_trap_triggered',
        entityType: 'register',
        ipAddress: clientAddress,
        metadata: { field: 'company' },
      });
      return NextResponse.json({ error: 'Invalid registration payload' }, { status: 400 });
    }

    /* Only for a handle the member actually typed. A derived one has already
       been sanitised into something legal, and refusing THAT told people with
       an apostrophe, an accent, a short name or a non-Latin name that their
       "username" was invalid — a field the signup form never showed them. */
    if (usernameWasChosen && !isValidUsername(normalizedUsername)) {
      return NextResponse.json({ error: getUsernameValidationMessage() }, { status: 400 });
    }

    if (!body.isThirteenOrOlder) {
      return NextResponse.json(
        { error: 'You must attest that you are 13 or older before creating an account.' },
        { status: 400 },
      );
    }

    if (normalizedEmail && isReservedPlatformEmail(normalizedEmail)) {
      return NextResponse.json(
        { error: 'Please use an email address you control. @ihype.org email addresses are reserved.' },
        { status: 400 },
      );
    }

    if (body.role !== 'FAN' && trimmedName.length < 2) {
      return NextResponse.json({ error: 'Name is required for this account type.' }, { status: 400 });
    }

    /* Resolve a derived handle to a free one BEFORE the collision check below,
       so a shared display name never reaches it. A CHOSEN handle is left
       exactly as typed — if it is taken, the 409 is the correct answer. */
    if (!usernameWasChosen) {
      normalizedUsername = await resolveAvailableUsername(normalizedUsername);
    }

    const orConditions: Array<{ email: string } | { phone: string } | { username: string }> = [
      { username: normalizedUsername },
    ];
    if (normalizedEmail) orConditions.push({ email: normalizedEmail });
    if (normalizedPhone) orConditions.push({ phone: normalizedPhone });

    const existing = await db.user.findFirst({
      where: { OR: orConditions },
      select: { id: true, email: true },
    });
    if (existing) {
      return NextResponse.json(
        {
          error:
            normalizedEmail && existing.email === normalizedEmail
              ? 'An account with that email already exists'
              : 'An account with those credentials already exists',
        },
        { status: 409 },
      );
    }

    const profileType = getProfileType(body.role);
    const hexId = await generateUniqueProfileHexId();
    const slug = await generateUniqueNonwordSlug(db);
    /* A FAN'S PAGE IS TITLED WITH THEIR HANDLE, NOT WITH ITS HEX ID.
       This line read `? hexId :` and wrote a 34-character `0x…` string into
       Profile.name — the title every fan page, every Pages card and every
       avatar monogram renders, because no display-name resolver exists
       anywhere and every consumer renders Profile.name raw. It was not a
       fallback: it was an assignment, and the correct value was already
       computed on the next line for the bio. The line predates 2026-08-05,
       when a fan signup stopped asking for a name — until then `trimmedName`
       was normally supplied and the hex was a placeholder a real name
       replaced. `normalizedUsername` is what User.name already gets below,
       so the page and the account now agree. hexId and slug are untouched,
       so no URL moves. */
    const profileName = profileType === 'LISTENER' ? normalizedUsername : trimmedName;
    const profileCopyName = profileType === 'LISTENER' ? normalizedUsername : trimmedName;
    const passkeyBootstrap = body.passkeyFlow ? createPasskeyBootstrapCapability() : null;

    const { user, profile } = await db.$transaction(async (tx) => {
      const createdUser = await tx.user.create({
        data: {
          name: body.role === 'FAN' ? normalizedUsername : trimmedName,
          email: normalizedEmail ?? undefined,
          phone: normalizedPhone ?? undefined,
          username: normalizedUsername,
          isThirteenOrOlder: body.isThirteenOrOlder,
          // The Terms are what the account is created under, so the moment of
          // creation IS the moment of acceptance — the submit button now says
          // so explicitly (AuthRegister's trust row used to be three bare
          // links with no statement of agreement anywhere).
          //
          // This column and its migration have existed since
          // 20260602000000_add_user_security_fields and were written by
          // nothing, so every account on the platform has a null here and
          // there is no record of anyone accepting anything. Backfilling old
          // rows would be inventing consent that was never given; they stay
          // null, and null now means "signed up before this was recorded"
          // rather than "unknown".
          tosAcceptedAt: new Date(),
          // The language the signup form was read in, so the account speaks it
          // from the first email on. Null when no cookie reached this request.
          locale: localeFromCookieHeader(request.headers.get('cookie')) ?? undefined,
          role: body.role,
        },
        select: { id: true, email: true, username: true, role: true },
      });

      const createdProfile = await tx.profile.create({
        data: {
          slug,
          hexId,
          type: profileType,
          name: profileName,
          ownerId: createdUser.id,
          contactInfo: body.contactInfo || null,
          // A fan's location is never stored (public-location.ts: fan profiles
          // publish no location, and the editor already sanitises on edit —
          // signup did not). Second security scan, 2026-09-02.
          hometown: profileType === 'LISTENER' ? null : body.hometown || null,
          city: profileType === 'LISTENER' ? null : body.city || body.hometown || null,
          postalCode: profileType === 'VENUE' ? body.postalCode || null : null,
          verificationStatus: getVerificationStatusForType(profileType),
          // Not stamped at signup. This field records when a real submission
          // arrived; POST /api/verify sets it. Filling it in here claimed a
          // review had been requested when nothing had been sent.
          verificationSubmittedAt: null,
          ...getProfileCopy(profileType, profileCopyName),
          ...(profileType === 'VENUE' ? getVenueProfileOverrides(body) : {}),
        },
      });

      if (passkeyBootstrap) {
        await tx.passkeyBootstrapToken.create({
          data: {
            userId: createdUser.id,
            tokenHash: passkeyBootstrap.tokenHash,
            expiresAt: passkeyBootstrap.expiresAt,
          },
        });
      }

      return { user: createdUser, profile: createdProfile };
    });

    await recordAuditEvent({
      actorUserId: user.id,
      action: 'account_registered',
      entityType: 'user',
      entityId: user.id,
      ipAddress: clientAddress,
      metadata: {
        role: user.role,
        profileType: profile.type,
        profileId: profile.id,
      },
    }).catch((error) => {
      log.error('[register]', error instanceof Error ? error : null, 'Registration audit event failed');
    });

    const spamText = [body.name, body.bio, body.headline, body.aboutContent]
      .filter(Boolean)
      .join('\n')
      .trim();
    await runRegistrationPostProcessing({
      user,
      clientAddress,
      spamText,
      referral: body.ref ?? (await readReferralCookie()) ?? undefined,
    });

    const response = NextResponse.json({
      id: user.id,
      email: user.email,
      username: user.username,
      mfaRequired: false,
      profileId: profile.id,
      profileHexId: profile.hexId,
      profileSlug: profile.slug,
      publicProfilePath: getProfilePathForType(profile.type, profile.slug),
      profilePath: getDiscoverPathForType(profile.type),
    });

    if (passkeyBootstrap) {
      response.cookies.set(
        getPasskeyBootstrapCookieName(),
        passkeyBootstrap.token,
        getPasskeyBootstrapCookieOptions(),
      );
      response.cookies.delete('pk_reg_first_uid');
      response.cookies.delete('pk_reg_first_challenge');
    }

    return response;
  } catch (error) {
    if (error instanceof z.ZodError) {
      return NextResponse.json(
        { error: error.issues[0]?.message ?? 'Invalid registration payload' },
        { status: 400 },
      );
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return NextResponse.json({ error: 'Username or email already taken.' }, { status: 409 });
    }
    log.error('[register]', error instanceof Error ? error : null, 'Registration failed');
    return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 });
  }
}
