-- Additive only; historical signatures remain untouched.
ALTER TABLE "ShowLineupSlot" ADD COLUMN "agreementText" TEXT, ADD COLUMN "venueConsentAt" TIMESTAMP(3);
ALTER TABLE "ShowSplitAgreement" ADD COLUMN "venueConsentAt" TIMESTAMP(3), ADD COLUMN "artistConsentAt" TIMESTAMP(3);
ALTER TABLE "NotificationJob" ADD COLUMN "recipientEmail" TEXT, ADD COLUMN "recipientKind" TEXT, ADD COLUMN "firstAttemptAt" TIMESTAMP(3);

-- Agreements and delivery metadata are private server-side tables. Prisma
-- uses the table owner; anon/authenticated direct Data API roles may not read them.
ALTER TABLE "ShowLineupSlot" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ShowSplitAgreement" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "NotificationJob" ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."ShowLineupSlot", public."ShowSplitAgreement", public."NotificationJob" FROM %I', api_role);
    END IF;
  END LOOP;
END
$$;
