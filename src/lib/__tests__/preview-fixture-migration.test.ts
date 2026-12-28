import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

describe('archive legacy preview fixture migration', () => {
  it('changes only exact synthetic visibility flags, preserves real references, and is idempotent', async () => {
    const pg = new PGlite();
    try {
      await pg.exec(`
        CREATE TABLE "User" (id text PRIMARY KEY, email text);
        CREATE TABLE "Profile" (id text PRIMARY KEY, slug text, "ownerId" text REFERENCES "User", type text, discoverable boolean);
        CREATE TABLE "ArtistMediaAsset" (id text PRIMARY KEY, "profileId" text REFERENCES "Profile", "isPublished" boolean,
          "fileSizeBytes" int, "storageProvider" text, "fileDataBase64" text, "storageKey" text, "storageUrl" text, "originalFileName" text);
        CREATE TABLE "Show" (id text PRIMARY KEY, slug text, "creatorId" text REFERENCES "User", status text, "moderationStatus" text, featured boolean);
        CREATE TABLE "TicketOrder" (id text PRIMARY KEY, "showId" text REFERENCES "Show");
        CREATE TABLE "Ticket" (id text PRIMARY KEY, "showId" text REFERENCES "Show");
        CREATE TABLE "Follow" (id text PRIMARY KEY, "followerId" text REFERENCES "User", "followeeProfileId" text REFERENCES "Profile");
        CREATE TABLE "Seed" (id text PRIMARY KEY, "userId" text REFERENCES "User", "mediaId" text REFERENCES "ArtistMediaAsset");
        CREATE TABLE "ProfileHypeEvent" (id text PRIMARY KEY, "userId" text REFERENCES "User", "profileId" text REFERENCES "Profile");
        INSERT INTO "User" VALUES ('artistFixture','harbor-lights@preview.ihype.org'),('venueFixture','state-theatre@preview.ihype.org'),
          ('venueWithOrder','port-city-music-hall@preview.ihype.org'),('real','real@example.com'),('phoneOnly',NULL);
        INSERT INTO "Profile" VALUES
          ('sample','preview-harbor-lights','artistFixture','ARTIST',true),
          ('venue','preview-state-theatre','venueFixture','VENUE',true),
          ('real','preview-maren-vale','real','ARTIST',true),
          ('realPhone','phone-artist','phoneOnly','ARTIST',true),
          ('otherSlug','different-profile','artistFixture','ARTIST',true);
        INSERT INTO "ArtistMediaAsset" VALUES
          ('sampleTrack','sample',true,0,'database',NULL,NULL,NULL,'preview-harbor-lights-0.mp3'),
          ('realUpload','sample',true,1200,'r2',NULL,'key','https://example.test/song','preview-harbor-lights-1.mp3'),
          ('realTrack','real',true,0,'database',NULL,NULL,NULL,'preview-maren-vale-0.mp3');
        INSERT INTO "Show" VALUES
          ('sampleShow','preview-show-0','venueFixture','ENDED','APPROVED',true),
          ('withOrder','preview-show-1','venueWithOrder','ENDED','APPROVED',true),
          ('realShow','preview-show-2','real','ENDED','APPROVED',true),
          ('otherShow','not-a-preview-show','venueFixture','ENDED','APPROVED',true);
        INSERT INTO "TicketOrder" VALUES ('order','withOrder');
        INSERT INTO "Ticket" VALUES ('ticket','withOrder');
        INSERT INTO "Follow" VALUES ('follow','real','sample');
        INSERT INTO "Seed" VALUES ('seed','real','sampleTrack');
        INSERT INTO "ProfileHypeEvent" VALUES ('hype','real','sample');
      `);
      const sql = readFileSync('prisma/migrations/20261228160000_archive_legacy_preview_fixture/migration.sql', 'utf8');
      await pg.exec(sql);
      await pg.exec(sql);
      expect((await pg.query('SELECT id FROM "Profile" WHERE NOT discoverable ORDER BY id')).rows).toEqual([{ id: 'sample' }, { id: 'venue' }]);
      expect((await pg.query('SELECT id FROM "ArtistMediaAsset" WHERE NOT "isPublished"')).rows).toEqual([{ id: 'sampleTrack' }]);
      expect((await pg.query('SELECT id FROM "Show" WHERE "moderationStatus" = \'PREVIEW_ARCHIVED\' AND NOT featured AND status = \'ENDED\'')).rows).toEqual([{ id: 'sampleShow' }]);
      expect((await pg.query('SELECT count(*)::int AS count FROM "Follow"')).rows).toEqual([{ count: 1 }]);
      expect((await pg.query('SELECT count(*)::int AS count FROM "Seed"')).rows).toEqual([{ count: 1 }]);
      expect((await pg.query('SELECT count(*)::int AS count FROM "ProfileHypeEvent"')).rows).toEqual([{ count: 1 }]);
      expect((await pg.query('SELECT count(*)::int AS count FROM "TicketOrder"')).rows).toEqual([{ count: 1 }]);
      expect((await pg.query('SELECT count(*)::int AS count FROM "Ticket"')).rows).toEqual([{ count: 1 }]);
      expect((await pg.query('SELECT count(*)::int AS count FROM "User"')).rows).toEqual([{ count: 5 }]);
    } finally {
      await pg.close();
    }
  }, 30_000);
});
