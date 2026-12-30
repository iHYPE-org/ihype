import { NextResponse } from 'next/server';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { recordAuditEvent } from '@/lib/audit';
import { consumeRateLimit, rateLimitKey } from '@/lib/rate-limit';

export const dynamic = 'force-dynamic';

const OMITTED_EXPORT_KEYS = new Set([
  'adminDeviceTokenHash',
  'storedPaymentTokenRef',
  'stripeCustomerId',
  'stripeConnectAccountId',
  'stripePaymentIntentId',
  'sessionToken',
  'refresh_token',
  'access_token',
  'id_token',
  'token',
  'tokenHash',
  'codeHash',
  'credentialId',
  'publicKey',
  'counter',
  'auth',
  'p256dh',
  'endpoint',
  'deviceToken',
  'fileDataBase64',
  'storageKey',
  // Defense in depth for records that can involve another person. The query
  // below already avoids loading third-party relation rows, but these fields
  // must never leak if a relation is added later.
  'holderName',
  'holderEmail',
  'buyerName',
  'buyerEmail',
  'followerId',
  'fromUserId',
  'requesterId',
  'reporterUserId',
]);

function sanitizeForExport(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(sanitizeForExport);
  if (typeof value !== 'object') return value;

  const result: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (OMITTED_EXPORT_KEYS.has(key)) continue;
    result[key] = sanitizeForExport(child);
  }
  return result;
}

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Login required' }, { status: 401 });
  }

  const userId = session.user.id;
  const rateLimit = await consumeRateLimit(
    rateLimitKey('privacy-export', userId, null),
    { limit: 5, windowMs: 60 * 60 * 1000 },
  );
  if (!rateLimit.allowed) {
    return NextResponse.json({ error: 'Too many requests. Try again later.' }, { status: 429 });
  }

  const userData = await db.user.findUnique({
    where: { id: userId },
    include: {
      accounts: true,
      sessions: true,
      profiles: {
        include: {
          mediaUploads: true,
          // Owner-visible metadata only. No Mux provider identifiers,
          // unpublished playback URLs in exports.
          videos: {
            select: {
              id: true, title: true, quality: true, status: true,
              isPublished: true, durationSecs: true, createdAt: true,
              updatedAt: true,
            },
          },
          accountsPayableEntries: true,
          setlistTemplates: true,
          availabilityDates: true,
          _count: {
            select: {
              hostedShows: true,
              headlinerShows: true,
              promotedShows: true,
              profileHypes: true,
              venueConnectionRequests: true,
              recommendedConnectionRequests: true,
              issuedTickets: true,
              affiliateTicketOrders: true,
              followers: true,
              receivedBookingRequests: true,
              newsletterSubscriptions: true,
            },
          },
        },
      },
      shows: {
        include: {
          advertisingConfig: true,
          _count: {
            select: {
              comments: true,
              rsvps: true,
              attendees: true,
              setlistVotes: true,
              ticketOrders: true,
              tickets: true,
            },
          },
        },
      },
      ticketOrders: {
        include: {
          tickets: true,
          accountsPayableEntries: true,
          show: {
            select: { id: true, slug: true, title: true, startsAt: true, status: true },
          },
        },
      },
      hypeEvents: true,
      hypeLedgerEntries: true,
      featureVotes: {
        include: {
          featureRequest: {
            select: { id: true, title: true, status: true, resultPublishedAt: true },
          },
        },
      },
      mediaListens: true,
      showListens: true,
      profileHypeEvents: true,
      passwordResetCodes: true,
      venueConnectionRequests: true,
      scannedTickets: {
        select: {
          id: true,
          serializedId: true,
          showId: true,
          venueProfileId: true,
          status: true,
          scannedAt: true,
          reassignedAt: true,
          reassignCount: true,
          createdAt: true,
          updatedAt: true,
        },
      },
      reassignedTickets: {
        select: {
          id: true,
          serializedId: true,
          showId: true,
          venueProfileId: true,
          status: true,
          scannedAt: true,
          reassignedAt: true,
          reassignCount: true,
          createdAt: true,
          updatedAt: true,
        },
      },
      fanPlaylists: { include: { items: true } },
      favoriteMedia: true,
      auditLogs: true,
      contentReports: true,
      seeds: true,
      passkeys: true,
      showComments: true,
      showRsvps: true,
      savedShows: { select: { showId: true, createdAt: true } },
      notificationPreference: true,
      follows: true,
      notifications: true,
      magicLinkTokens: true,
      pushSubscriptions: true,
      nativeDeviceTokens: true,
      badges: true,
      showAttendees: true,
      setlistVotes: true,
      sentBookingRequests: true,
      advertisedAds: true,
      doorScannerGrants: { select: { showId: true, createdAt: true } },
      grantedDoorScannerAccess: { select: { showId: true, createdAt: true } },
      /* The advertiser's own identity record — company, contact, website,
         category and pitch. The campaigns were already exported through
         `advertisedAds`, which made the omission easy to miss: the subject
         got everything they had BOUGHT and nothing about who we hold them to
         be. Erasure was missing it too (privacy-actions.ts), for the separate
         reason that its cascade from `User` never fires. */
      advertiserAccount: true,
    },
  });

  if (!userData) return NextResponse.json({ error: 'Not found' }, { status: 404 });

  await recordAuditEvent({
    actorUserId: userId,
    action: 'privacy_export_downloaded',
    entityType: 'user',
    entityId: userId,
  });

  const suggestions = await db.featureRequest.findMany({ where: { userId }, select: { id: true, title: true, description: true, status: true, createdAt: true } });
  const payload = {
    exportedAt: new Date().toISOString(),
    formatVersion: 3,
    notice:
      'Credential secrets, session tokens, payment processor identifiers, push credentials, raw binary media, and third-party personal details are intentionally excluded. Activity by other people is represented only by aggregate counts.',
    data: sanitizeForExport({ ...userData, suggestions }),
  };

  return new NextResponse(JSON.stringify(payload, null, 2), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="ihype-data-export-${userId}.json"`,
      'Cache-Control': 'no-store, private',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
