CREATE TABLE "SavedShow" (
  "userId" TEXT NOT NULL,
  "showId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SavedShow_pkey" PRIMARY KEY ("userId", "showId"),
  CONSTRAINT "SavedShow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SavedShow_showId_fkey" FOREIGN KEY ("showId") REFERENCES "Show"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "SavedShow_showId_idx" ON "SavedShow"("showId");
ALTER TABLE "SavedShow" ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."SavedShow" FROM %I', api_role);
    END IF;
  END LOOP;
END
$$;
