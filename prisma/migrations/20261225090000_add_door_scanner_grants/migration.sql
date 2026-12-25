CREATE TABLE "DoorScannerGrant" (
  "id" TEXT NOT NULL,
  "showId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "venueProfileId" TEXT NOT NULL,
  "venueOwnerId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DoorScannerGrant_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DoorScannerGrant_showId_userId_key" ON "DoorScannerGrant"("showId", "userId");
ALTER TABLE "DoorScannerGrant" ADD CONSTRAINT "DoorScannerGrant_showId_fkey" FOREIGN KEY ("showId") REFERENCES "Show"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DoorScannerGrant" ADD CONSTRAINT "DoorScannerGrant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "DoorScannerGrant_userId_idx" ON "DoorScannerGrant"("userId");
CREATE INDEX "DoorScannerGrant_venueOwnerId_idx" ON "DoorScannerGrant"("venueOwnerId");
ALTER TABLE "DoorScannerGrant" ADD CONSTRAINT "DoorScannerGrant_venueOwnerId_fkey" FOREIGN KEY ("venueOwnerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DoorScannerGrant" ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."DoorScannerGrant" FROM %I', api_role);
    END IF;
  END LOOP;
END
$$;
