CREATE TABLE "ProfileWebsiteEngagement" (
  "profileId" TEXT NOT NULL,
  "pageViews" INTEGER NOT NULL DEFAULT 0,
  "shareCardClicks" INTEGER NOT NULL DEFAULT 0,
  "primaryButtonClicks" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "ProfileWebsiteEngagement_pkey" PRIMARY KEY ("profileId"),
  CONSTRAINT "ProfileWebsiteEngagement_profileId_fkey" FOREIGN KEY ("profileId")
    REFERENCES "Profile"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

ALTER TABLE "VenueConnectionRequest" ADD COLUMN "fromWebsite" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "VenueConnectionRequest_artistProfileId_fromWebsite_idx"
  ON "VenueConnectionRequest"("artistProfileId", "fromWebsite");
CREATE INDEX "VenueConnectionRequest_venueProfileId_fromWebsite_idx"
  ON "VenueConnectionRequest"("venueProfileId", "fromWebsite");
