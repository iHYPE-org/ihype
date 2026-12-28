-- RLS configured directly in production must also be reproducible in staging
-- and a disaster-recovery database. Later models added after the July 2026
-- RLS sweep did not all enable it in their migration.
--
-- All production and staging public app tables are owned by postgres; the
-- app connects as the owner via Hyperdrive. Do not FORCE RLS or grant client
-- roles access. No policy changes or data modifications. Migration metadata
-- is excluded, consistent with 20260727120000_enable_rls_all_tables.
DO $$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT c.relname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
      AND c.relname <> '_prisma_migrations'
      AND NOT c.relrowsecurity
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', 'public', target.relname);
  END LOOP;
END
$$;
