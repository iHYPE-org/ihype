CREATE TABLE "ProfileWebsiteEngagementDay" (
  "profileId" TEXT NOT NULL,
  "day" DATE NOT NULL,
  "pageViews" INTEGER NOT NULL DEFAULT 0,
  "shareCardClicks" INTEGER NOT NULL DEFAULT 0,
  "primaryButtonClicks" INTEGER NOT NULL DEFAULT 0,
  "releaseClicks" INTEGER NOT NULL DEFAULT 0,
  "showsClicks" INTEGER NOT NULL DEFAULT 0,
  "musicClicks" INTEGER NOT NULL DEFAULT 0,
  "contactClicks" INTEGER NOT NULL DEFAULT 0,
  "merchClicks" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "ProfileWebsiteEngagementDay_pkey" PRIMARY KEY ("profileId", "day"),
  CONSTRAINT "ProfileWebsiteEngagementDay_profileId_fkey" FOREIGN KEY ("profileId")
    REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
