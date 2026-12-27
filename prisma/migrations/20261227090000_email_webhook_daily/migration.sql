-- Aggregate provider events only: no recipient, message ID or payload.
CREATE TABLE "EmailWebhookDaily" (
  "day" DATE NOT NULL,
  "outcome" TEXT NOT NULL,
  "count" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "EmailWebhookDaily_pkey" PRIMARY KEY ("day", "outcome")
);
ALTER TABLE "EmailWebhookDaily" ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE api_role text;
BEGIN
  FOREACH api_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = api_role) THEN
      EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public."EmailWebhookDaily" FROM %I', api_role);
    END IF;
  END LOOP;
END
$$;
