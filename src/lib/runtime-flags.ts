import { kvGet } from '@/lib/kv';
import { isAllowedAdminEmail } from '@/lib/admin-allowlist';
import { log } from '@/lib/logger';
import { readRuntimeEnv } from '@/lib/runtime-env';

function parseBooleanFlag(value: unknown, defaultValue: boolean) {
  if (value == null) return defaultValue;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (value === 1) return true;
    if (value === 0) return false;
    return defaultValue;
  }
  if (typeof value !== 'string') return defaultValue;

  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
  return defaultValue;
}

/* `demo_logins` and `hide_demo_content` were KV keys here until 2026-09-06 and
   were read by NOTHING that enforced them: every demo gate calls the
   synchronous `shouldHideDemoContent()`, which reads the environment only. The
   admin panel offered two toggles that changed the dashboard's own display and
   nothing else. Demo visibility is `NODE_ENV` + `FEATURE_ENABLE_DEMO_LOGINS`,
   one switch, and the panel no longer pretends otherwise.

   `ticket_payment_capture` went the same way on 2026-09-14. The console drew
   it as "Ticket payment capture", the flags route wrote it to KV and recorded
   the override in the audit log, and the only reader was the console itself —
   nothing on the purchase or capture path ever consulted it. An operator who
   pressed Off in an incident saw Off, and tickets kept selling. The brakes that
   exist are `payments_enabled` and `tickets_enabled`; `runtime-flag-readers.test.ts`
   now refuses a flag the console offers that nothing outside the console reads. */
export type RuntimeFlagKey =
  | 'blob_media_storage'
  | 'registrations_enabled'
  | 'uploads_enabled'
  | 'outbound_email_enabled'
  | 'advertising_enabled'
  | 'payments_enabled'
  | 'tickets_enabled'
  | 'radio_enabled'
  | 'maps_enabled';

async function readRuntimeOverride(key: RuntimeFlagKey) {
  try {
    const value = await kvGet<unknown>(`flags:${key}`);
    if (value == null) return null;
    return parseBooleanFlag(value, false);
  } catch (error) {
    log.error('[runtime-flags]', error instanceof Error ? error : { error: String(error) }, 'flag read failed');
    return null;
  }
}

export async function getRuntimeFlag(key: RuntimeFlagKey, fallback: boolean) {
  const override = await readRuntimeOverride(key);
  return override ?? fallback;
}

export const areRegistrationsEnabledRuntime = () => getRuntimeFlag('registrations_enabled', true);
export const areUploadsEnabledRuntime = () => getRuntimeFlag('uploads_enabled', true);
export const isOutboundEmailEnabledRuntime = () => getRuntimeFlag('outbound_email_enabled', true);
export const isAdvertisingEnabledRuntime = () => getRuntimeFlag('advertising_enabled', true);
export const arePaymentsEnabledRuntime = () => getRuntimeFlag(
  'payments_enabled',
  // This is an independent emergency brake. Payment readiness continues to
  // fail closed through FEATURE_ENABLE_TICKET_PAYMENTS and Stripe validation.
  parseBooleanFlag(readRuntimeEnv('FEATURE_ENABLE_PAYMENTS'), true),
);
export const isTicketingEnabledRuntime = () => getRuntimeFlag(
  'tickets_enabled',
  parseBooleanFlag(readRuntimeEnv('FEATURE_ENABLE_TICKETING'), true),
);
export const isRadioEnabledRuntime = () => getRuntimeFlag(
  'radio_enabled',
  parseBooleanFlag(readRuntimeEnv('FEATURE_ENABLE_RADIO'), true),
);
export const areMapsEnabledRuntime = () => getRuntimeFlag(
  'maps_enabled',
  parseBooleanFlag(readRuntimeEnv('FEATURE_ENABLE_MAPS'), true),
);

const demoIdentifiers = new Set([
  'fan',
  'fan@ihype.org',
  'artist',
  'artist@ihype.org',
  'promoter',
  'promoter@ihype.org',
  'venue',
  'venue@ihype.org',
]);

// Exact, deterministic accounts created by seed-preview-content.mjs before launch.
// Do not infer that a normal account or profile is fake from a slug prefix.
const previewSeedEmails = [
  'state-theatre', 'port-city-music-hall', 'sun-tiki-studios', 'blue', 'oxbow-blending',
  'harbor-lights', 'the-longshoremen', 'casco-static', 'maren-vale', 'north-atlantic-drift',
  'the-brine', 'ada-quinn', 'fathom-line',
].map(slug => `${slug}@preview.ihype.org`);

export const demoUserEmails = [
  'fan@ihype.org',
  'artist@ihype.org',
  'promoter@ihype.org',
  'venue@ihype.org',
  ...previewSeedEmails,
];

function areDemoLoginsEnabled() {
  return parseBooleanFlag(
    process.env.FEATURE_ENABLE_DEMO_LOGINS,
    process.env.NODE_ENV !== 'production',
  );
}


function isDemoIdentifier(identifier: string | null | undefined) {
  if (!identifier) return false;
  const normalized = identifier.trim().toLowerCase();
  return demoIdentifiers.has(normalized) || previewSeedEmails.includes(normalized);
}

export function isDemoUser(user: { email?: string | null; username?: string | null }) {
  return isDemoIdentifier(user.email) || isDemoIdentifier(user.username);
}

export function shouldHideDemoContent() {
  return process.env.NODE_ENV === 'production' && !areDemoLoginsEnabled();
}


// A phone-only member has no email. SQL NOT IN does not include NULL, so
// preserve those legitimate owners explicitly wherever a demo exclusion is used.
function nonDemoEmail() {
  return { OR: [{ email: null }, { email: { notIn: demoUserEmails } }] };
}

export function getDemoOwnerExclusion() {
  return shouldHideDemoContent() ? { owner: nonDemoEmail() } : {};
}

export function getDemoCreatorExclusion() {
  return shouldHideDemoContent() ? { creator: nonDemoEmail() } : {};
}

export function getDemoProfileRelationExclusion() {
  return shouldHideDemoContent()
    ? { profile: { owner: nonDemoEmail() } }
    : {};
}

export function getDemoShowRelationExclusion() {
  return shouldHideDemoContent()
    ? { show: { creator: nonDemoEmail() } }
    : {};
}

export function isReservedPlatformEmail(email: string | null | undefined) {
  if (!email) return false;
  const normalized = email.trim().toLowerCase();
  return normalized.endsWith('@preview.ihype.org') || isAllowedAdminEmail(normalized, readRuntimeEnv('ADMIN_ALLOWED_EMAILS'));
}

/** Read by `prisma/seed.ts` only — the guard that keeps the seed off production. */
export function isProductionSeedingAllowed() {
  return parseBooleanFlag(process.env.ALLOW_PRODUCTION_SEEDING, false);
}

function areDatabaseMediaUploadsEnabled() {
  return parseBooleanFlag(
    process.env.FEATURE_ALLOW_DATABASE_MEDIA_STORAGE,
    process.env.NODE_ENV !== 'production',
  );
}

/**
 * Whether an upload may be stored INLINE IN POSTGRES when the R2 binding is
 * absent — the temporary fallback row 322 of DESIGN_SYNC retired from
 * production use. The KV key is `blob_media_storage`, a name that reads as the
 * opposite of what it decides; it is kept because an override may already be
 * stored under it, and the console now labels the switch by what it does and
 * reads it through THIS helper, so the board and the upload route cannot
 * disagree about the default (they did: the board fell back to "is R2
 * configured", which is true in production, and showed Enabled over an
 * enforcing value of Off).
 */
export async function areDatabaseMediaUploadsEnabledRuntime() {
  return getRuntimeFlag('blob_media_storage', areDatabaseMediaUploadsEnabled());
}
