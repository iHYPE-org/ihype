-- Preserve the historic one-click opt-out; this toggle is now independent of in-app preferences.
ALTER TABLE "NotificationPreference" ADD COLUMN "followerEmail" BOOLEAN NOT NULL DEFAULT true;
UPDATE "NotificationPreference" SET "followerEmail" = false WHERE NOT "newShows" AND NOT "milestones" AND NOT "weeklyDigest";
