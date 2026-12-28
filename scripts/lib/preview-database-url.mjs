// This script may seed or remove synthetic records. Never accept an arbitrary
// remote DATABASE_URL (including production), even when NODE_ENV is unset.
export function previewDatabaseUrl(value) {
  const denied = () => { throw new Error('Preview seeding/removal is permitted only on a local scratch database or the dedicated iHYPE Staging database.'); };
  if (typeof value !== 'string' || !value || value !== value.trim()) return denied();
  let url;
  try { url = new URL(value); } catch { return denied(); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      !url.username || !url.password || !url.pathname || url.pathname === '/' || url.hash ||
      [...url.searchParams].some(([key, val]) =>
        !((key === 'sslmode' && ['require', 'disable'].includes(val)) ||
          (key === 'schema' && val === 'public')))) {
    return denied();
  }
  // A local scratch Postgres can use a nonstandard port. Do not use a tunnel
  // or port-forward to a hosted database when running this script.
  if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return value;
  const ref = 'rayldncrvaqvzygsdnjr';
  const direct = url.hostname === `db.${ref}.supabase.co` && url.username === 'postgres';
  const session = /^aws-\d+-us-east-1\.pooler\.supabase\.com$/.test(url.hostname)
    && url.username === `postgres.${ref}`;
  if ((!direct && !session) || (url.port && url.port !== '5432') ||
      url.pathname !== '/postgres' ||
      url.searchParams.getAll('sslmode').length !== 1 ||
      url.searchParams.get('sslmode') !== 'require') return denied();
  return value;
}
