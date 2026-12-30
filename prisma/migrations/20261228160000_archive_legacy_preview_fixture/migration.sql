-- Archive the exact prelaunch preview fixture. Approved by the operator,
-- December 28, 2026. Retain all IDs, member history, follows, votes, HYPE and
-- financial records. No deletes, cascades, verification revocations or new tables.
-- Production inventory before drafting: 13 matching profiles, 26 zero-byte
-- media rows, 8 expired synthetic shows and no associated ticket orders/tickets.
-- Real profiles with a similar slug but a different owner must be untouched.
BEGIN;

UPDATE "Profile" AS p
SET discoverable = false
FROM "User" AS u
WHERE p."ownerId" = u.id AND p.discoverable = true
    AND u.email IN (
      'state-theatre@preview.ihype.org',
      'port-city-music-hall@preview.ihype.org',
      'sun-tiki-studios@preview.ihype.org',
      'blue@preview.ihype.org',
      'oxbow-blending@preview.ihype.org',
      'harbor-lights@preview.ihype.org',
      'the-longshoremen@preview.ihype.org',
      'casco-static@preview.ihype.org',
      'maren-vale@preview.ihype.org',
      'north-atlantic-drift@preview.ihype.org',
      'the-brine@preview.ihype.org',
      'ada-quinn@preview.ihype.org',
      'fathom-line@preview.ihype.org'
    )
    AND p.slug = 'preview-' || split_part(u.email, '@', 1)
    AND p.type IN ('ARTIST', 'VENUE');

UPDATE "ArtistMediaAsset" AS m
SET "isPublished" = false
FROM "Profile" AS p
JOIN "User" AS u ON u.id = p."ownerId"
WHERE m."profileId" = p.id AND m."isPublished" = true
    AND u.email IN (
      'state-theatre@preview.ihype.org',
      'port-city-music-hall@preview.ihype.org',
      'sun-tiki-studios@preview.ihype.org',
      'blue@preview.ihype.org',
      'oxbow-blending@preview.ihype.org',
      'harbor-lights@preview.ihype.org',
      'the-longshoremen@preview.ihype.org',
      'casco-static@preview.ihype.org',
      'maren-vale@preview.ihype.org',
      'north-atlantic-drift@preview.ihype.org',
      'the-brine@preview.ihype.org',
      'ada-quinn@preview.ihype.org',
      'fathom-line@preview.ihype.org'
    )
    AND p.slug = 'preview-' || split_part(u.email, '@', 1)
    AND p.type IN ('ARTIST', 'VENUE')
    -- Only the fixture's metadata-only rows, not a real recorded upload.
    AND m."fileSizeBytes" = 0 AND m."storageProvider" = 'database'
    AND m."fileDataBase64" IS NULL AND m."storageKey" IS NULL AND m."storageUrl" IS NULL
    AND m."originalFileName" ~ ('^' || p.slug || '-[0-9]+[.]mp3$');

-- Preserve ended status/history. PREVIEW_ARCHIVED is a non-public marker,
-- not an allegation of artist misconduct. Never touch an event with a ticket
-- or an order, or a show created by someone other than the known fixture owner.
UPDATE "Show" AS s
SET "moderationStatus" = 'PREVIEW_ARCHIVED', featured = false
FROM "User" AS u,
    (VALUES
      ('preview-show-0', 'state-theatre@preview.ihype.org'),
      ('preview-show-1', 'port-city-music-hall@preview.ihype.org'),
      ('preview-show-2', 'sun-tiki-studios@preview.ihype.org'),
      ('preview-show-3', 'blue@preview.ihype.org'),
      ('preview-show-4', 'oxbow-blending@preview.ihype.org'),
      ('preview-show-5', 'state-theatre@preview.ihype.org'),
      ('preview-show-6', 'port-city-music-hall@preview.ihype.org'),
      ('preview-show-7', 'sun-tiki-studios@preview.ihype.org')
    ) AS known(slug, email)
WHERE s."creatorId" = u.id AND s.slug = known.slug AND u.email = known.email
  AND s.status = 'ENDED' AND s."moderationStatus" = 'APPROVED'
  AND NOT EXISTS (SELECT 1 FROM "TicketOrder" o WHERE o."showId" = s.id)
  AND NOT EXISTS (SELECT 1 FROM "Ticket" t WHERE t."showId" = s.id);

COMMIT;
