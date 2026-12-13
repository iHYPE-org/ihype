import type { Metadata } from 'next';
import Link from 'next/link';
import { formatDoorTime } from '@/lib/format-locale';
import { AdminSignupTestPanel } from '@/components/AdminSignupTestPanel';
import { redirect } from 'next/navigation';
import { AdminReportActions, AdminVerificationActions } from '@/components/AdminModerationActions';
import { AdminPrivacyRequestActions } from '@/components/AdminPrivacyRequestActions';
import { AdminFeatureFlags } from '@/components/AdminFeatureFlags';
import { MintInviteCodes } from '@/components/admin/MintInviteCodes';
import { FeatureToggle } from '@/components/admin/FeatureToggle';
import { BulkActions } from '@/components/admin/BulkActions';
import { SocialPostCopy } from '@/components/admin/SocialPostCopy';
import { AdminWorkbench } from '@/components/admin/AdminWorkbench';
import { AdminFeatureBoard } from '@/components/admin/AdminFeatureBoard';
import { AdminPulse } from '@/components/admin/AdminPulse';
import { AdminDevices } from '@/components/admin/AdminDevices';
import { AdminReviewLink } from '@/components/admin/AdminReviewLink';
import { AdminPushTest } from '@/components/admin/AdminPushTest';
import { adminAuth as auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { getBetaMetrics } from '@/lib/beta-metrics';
import { getHealthSnapshot } from '@/lib/health';
import { getAdminPulse } from '@/lib/admin-pulse-data';
import { getRateLimitMetrics } from '@/lib/rate-limit';
import { isAdminSession } from '@/lib/permissions';
import { WORKBENCH_PATH } from '@/lib/auth-redirects';
import {
  areRegistrationsEnabledRuntime,
  areUploadsEnabledRuntime,
  areDatabaseMediaUploadsEnabledRuntime,
  isAdvertisingEnabledRuntime,
  arePaymentsEnabledRuntime,
  isTicketingEnabledRuntime,
  isRadioEnabledRuntime,
  areMapsEnabledRuntime,
  isInviteCodeRequiredRuntime,
  isInviteCodeSharingEnabledRuntime,
  isOutboundEmailEnabledRuntime,
} from '@/lib/runtime-flags';
import { getServerT } from '@/lib/i18n/server';
import { readList, readValue } from '@/lib/read-list';


export const metadata: Metadata = {
  title: 'Admin Beta Console',
  robots: { index: false, follow: false }
};

function statusLabel(value: boolean) {
  return value ? 'Enabled' : 'Off';
}

function auditMeta(value: unknown) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function metaText(meta: Record<string, unknown>, key: string) {
  const value = meta[key];
  return typeof value === 'string' && value.trim() ? value : 'n/a';
}


/*
 * The console is five domains behind a tab strip, not one scroll.
 *
 * It was 25 panels in a single column, and the two boards that answer "what
 * needs me" (`AdminWorkbench`) and "what is happening" (`AdminPulse`) sat
 * above a wall of detail repeating much of what they said. Reaching the
 * revenue figure meant scrolling past the signup funnel.
 *
 * Every panel MOVED — none was rewritten, none was dropped. The transform was
 * mechanical and checked by conservation: each of the 745 body lines lands in
 * exactly one tab, and the single two-column grid that held nine panels
 * belonging to four different domains is re-opened per tab rather than split
 * across a stray closing tag.
 *
 * `?tab=` resolves on the SERVER and only the active tab renders, the shape
 * `/admin/review` already uses. The strip is plain links for that reason: a
 * console shipping a hydration boundary to switch between server-rendered
 * panels pays twice for one job.
 *
 * Each tab pays for its OWN reads and nothing else. The move left queries as
 * one `Promise.all` of independently-caught reads on purpose — gating them in
 * the same pass as a 748-line move would have made the conservation check
 * meaningless, and that check is the only thing standing between a refactor
 * like this and a silently deleted panel. The follow-up is the `needs()`
 * helper below: every read names the tabs whose panels render it, and
 * `admin-tab-gates.test.ts` holds each gate to EXACTLY those tabs, in both
 * directions, derived locals included. (Its first version checked one
 * direction only, and Overview went on paying for `pendingVerifications` —
 * read by a "Needs attention" panel deleted on 2026-09-05 — for weeks.)
 */
const ADMIN_TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'activity', label: 'Activity' },
  { id: 'support', label: 'Support' },
  { id: 'finance', label: 'Finance' },
  { id: 'system', label: 'System' },
] as const;

type AdminTab = (typeof ADMIN_TABS)[number]['id'];

export default async function AdminPage({ searchParams }: { searchParams?: Promise<{ userSearch?: string; tab?: string }> }) {
  const session = await auth();

  if (!session?.user?.id) {
    redirect('/admin/login');
  }

  if (!isAdminSession(session)) {
    redirect(WORKBENCH_PATH);
  }

  const t = await getServerT();
  const { userSearch, tab: rawTab } = searchParams ? await searchParams : {};
  /* An unknown tab falls back to Overview rather than rendering nothing — a
     bookmarked ?tab= from before this split must still land somewhere. */
  const tab: AdminTab = ADMIN_TABS.find((entry) => entry.id === rawTab)?.id ?? 'overview';

  /*
   * Only the active tab's reads run.
   *
   * The move that split this page deliberately left one `Promise.all` of every
   * query, because gating them in the same pass would have made the
   * conservation check meaningless. This is that follow-up: each entry names
   * the tabs whose panels read it and resolves to its OWN existing `.catch()`
   * fallback otherwise, so every variable keeps its name, its type and its
   * shape and not one line of JSX changed.
   *
   * `health` is the exception and always runs. It is read by Overview (the
   * reserved-orders alert) and System (the Launch health panel), but it has
   * no `.catch()` to borrow a fallback from — `getHealthSnapshot()` answers
   * `degraded` from inside its own try — and the System panel reads
   * `health.status` directly, so a null stand-in on the other tabs would be a
   * JSX change rather than a scheduling one. The guard records it as the one
   * deliberate always-run.
   */
  const needs = (...owners: AdminTab[]) => owners.includes(tab);
  // Rendered on the server so the board is populated on first paint rather
  // than flashing empty while the first poll lands. Guarded like every other
  // read here: a snapshot that could not be built must not take the console
  // down with it, so the board simply does not mount.
  /* pulse */
  const pulse = needs('overview') ? await getAdminPulse().catch(() => null) : null;
  const funnelSince = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const [
    userCount,
    profileCount,
    pendingVerificationCount,
    openReportCount,
    openSupportCount,
    mediaCount,
    ticketOrderCount,
    recentReports,
    recentSupport,
    pendingVerifications,
    recentEmails,
    recentAudits,
    recentUsers,
    signupFunnelAudits,
    health,
    recentTicketOrders,
    revenueAgg,
    recentShows,
    recentSpamFlags,
    recentLoginsCount,
    userSearchResults,
    recentInviteCodes,
    funnelStage1,
    funnelStage2,
    funnelStage3,
    funnelStage1Recent,
    recentSocialPosts,
    calendarShows,
  ] = await Promise.all([
    /* userCount */
    needs('activity')
      ? readValue(db.user.count())
      : Promise.resolve(null),
    /* profileCount */
    needs('activity')
      ? readValue(db.profile.count())
      : Promise.resolve(null),
    /* pendingVerificationCount */
    needs('activity')
      ? readValue(db.profile.count({ where: { verificationStatus: 'PENDING', verificationRequested: true } }))
      : Promise.resolve(null),
    /* openReportCount */
    needs('activity')
      ? readValue(db.contentReport.count({ where: { status: 'OPEN' } }))
      : Promise.resolve(null),
    /* openSupportCount */
    needs('activity')
      ? readValue(db.supportRequest.count({ where: { status: 'OPEN' } }))
      : Promise.resolve(null),
    /* mediaCount */
    needs('activity')
      ? readValue(db.artistMediaAsset.count())
      : Promise.resolve(null),
    /* ticketOrderCount */
    needs('activity')
      ? readValue(db.ticketOrder.count())
      : Promise.resolve(null),
    /* recentReports */
    needs('support')
      ? readList(db.contentReport.findMany({
        orderBy: { createdAt: 'desc' },
        take: 6,
        include: { reporter: { select: { email: true, username: true } } }
      }))
      : Promise.resolve(null),
    /* recentSupport */
    needs('support')
      ? readList(db.supportRequest.findMany({
        orderBy: { createdAt: 'desc' },
        take: 6
      }))
      : Promise.resolve(null),
    /* Support's queue is the only reader. Overview's "Needs attention" panel
       read it too until 2026-09-05, when that panel was folded into the
       routine board (DESIGN_SYNC row 349); its gate outlived it by weeks
       because the guard then checked under-gating only. */
    /* pendingVerifications */
    needs('support')
      ? readList(db.profile.findMany({
        where: { verificationStatus: 'PENDING', verificationRequested: true },
        orderBy: { verificationSubmittedAt: 'desc' },
        take: 6,
        select: {
          id: true,
          name: true,
          type: true,
          contactInfo: true,
          verificationNotes: true,
          verificationSubmittedAt: true
        }
      }))
      : Promise.resolve(null),
    /* recentEmails */
    needs('system')
      ? readList(db.emailDeliveryLog.findMany({
        orderBy: { createdAt: 'desc' },
        take: 6
      }))
      : Promise.resolve(null),
    /* recentAudits */
    needs('system')
      ? readList(db.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: { actor: { select: { email: true, username: true } } }
      }))
      : Promise.resolve(null),
    /* recentUsers */
    needs('activity')
      ? readList(db.user.findMany({
        orderBy: { createdAt: 'desc' },
        take: 6,
        select: { email: true, username: true, role: true, createdAt: true }
      }))
      : Promise.resolve(null),
    /* signupFunnelAudits */
    needs('activity')
      ? readList(db.auditLog.findMany({
        where: { action: { startsWith: 'signup_funnel:' }, createdAt: { gte: funnelSince } },
        orderBy: { createdAt: 'desc' },
        take: 250,
        select: { action: true, metadata: true }
      }))
      : Promise.resolve(null),
    getHealthSnapshot(),
    /* recentTicketOrders */
    needs('finance')
      ? readList(db.ticketOrder.findMany({
        take: 10,
        orderBy: { createdAt: 'desc' },
        include: { show: { select: { title: true } } }
      }))
      : Promise.resolve(null),
    /* Activity's metric grid renders this too, through `revenueLabel`.
       Gating it on finance alone painted a confident $0.00 there — the
       null-is-not-zero rule, broken by the change that was meant to be
       invisible, and caught by driving the page rather than by reading it. */
    /* revenueAgg */
    needs('finance', 'activity')
      ? readValue(db.ticketOrder.aggregate({
        where: { status: 'CAPTURED' },
        _sum: { totalChargeCents: true }
      }))
      : Promise.resolve(null),
    /* recentShows */
    needs('activity')
      ? readList(db.show.findMany({
        take: 8,
        orderBy: { createdAt: 'desc' },
        include: {
          venueProfile: { select: { name: true } },
          _count: { select: { tickets: true } }
        }
      }))
      : Promise.resolve(null),
    /* recentSpamFlags */
    needs('system')
      ? readList(db.notification.findMany({
        where: { type: 'SPAM_FLAG', createdAt: { gte: new Date(Date.now() - 86400000) } },
        orderBy: { createdAt: 'desc' },
        take: 20,
        include: { user: { select: { email: true, username: true } } }
      }))
      : Promise.resolve(null),
    /* recentLoginsCount */
    needs('system')
      ? readValue(db.user.count({ where: { lastLoginAt: { gte: new Date(Date.now() - 86400000) } } }))
      : Promise.resolve(null),
    /* Already conditional on a query being typed, so the tab gate folds into
       that condition rather than nesting a ternary. */
    /* userSearchResults */
    needs('overview') && userSearch
      ? readList(db.user.findMany({
        where: { OR: [
          { email: { contains: userSearch, mode: 'insensitive' } },
          { username: { contains: userSearch, mode: 'insensitive' } }
        ]},
        select: { id: true, email: true, username: true, role: true, createdAt: true, profiles: { select: { type: true, slug: true } } },
        take: 10,
      }))
      : Promise.resolve(null),
    /* recentInviteCodes */
    needs('system')
      ? readList(db.inviteCode.findMany({
        orderBy: { createdAt: 'desc' },
        take: 10,
      }))
      : Promise.resolve(null),
    /* funnelStage1 */
    needs('activity')
      ? // Artist funnel — stage 1
      readValue(db.profile.count({ where: { type: 'ARTIST', mediaUploads: { none: {} } } }))
      : Promise.resolve(null),
    /* funnelStage2 */
    needs('activity')
      ? // Artist funnel — stage 2
      readValue(db.profile.count({ where: { type: 'ARTIST', mediaUploads: { some: {} }, hostedShows: { none: {} }, headlinerShows: { none: {} } } }))
      : Promise.resolve(null),
    /* funnelStage3 */
    needs('activity')
      ? // Artist funnel — stage 3
      readValue(db.show.count({ where: { hypeCount: 0, status: { not: 'DRAFT' } } }))
      : Promise.resolve(null),
    /* funnelStage1Recent */
    needs('activity')
      ? // Recent stage-1 artists
      readList(db.profile.findMany({ where: { type: 'ARTIST', mediaUploads: { none: {} } }, select: { name: true, slug: true, createdAt: true }, orderBy: { createdAt: 'desc' }, take: 5 }))
      : Promise.resolve(null),
    /* recentSocialPosts */
    needs('activity')
      ? // Recent social posts
      readList(db.socialPost.findMany({ orderBy: { generatedAt: 'desc' }, take: 5 }))
      : Promise.resolve(null),
    /* calendarShows */
    needs('activity')
      ? // Upcoming calendar (next 30 days)
      readList(db.show.findMany({
        where: { status: 'SCHEDULED', startsAt: { gte: new Date(), lte: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) } },
        select: { id: true, title: true, startsAt: true, timeZone: true, featured: true, venueProfile: { select: { name: true } }, headlinerProfile: { select: { name: true } }, ticketsSoldCount: true, ticketCapacity: true },
        orderBy: { startsAt: 'asc' },
        take: 100,
      }))
      : Promise.resolve(null)]);

  const [
    monthlyRevenue,
    topEarners,
    payoutTotals,
    pendingAds,
    /* Gated per ENTRY, not as a block. The first draft of this change gated
       the whole array on `finance` and was wrong twice over: there are four
       reads here, not three, and `pendingAds` was read by Overview's "needs
       attention" summary and by Support's queue — neither of which is
       finance. Caught by the compiler, which is the only reason it is not a
       blank panel on two tabs. (The overview half is gone since 2026-09-05:
       that summary duplicated the workbench queues and was folded into the
       routine board, so Support is the one reader left.) */
  ] = await Promise.all([
    /* monthlyRevenue */
    needs('finance')
      ? readList(db.ticketOrder.findMany({
        where: { status: 'CAPTURED', chargedAt: { gte: new Date(Date.now() - 365 * 24 * 60 * 60 * 1000) } },
        select: { chargedAt: true, totalChargeCents: true },
      }))
      : Promise.resolve(null),
    /* topEarners */
    needs('finance')
      ? readList(db.accountsPayableEntry.groupBy({
        by: ['profileId'],
        where: { profileId: { not: null } },
        _sum: { amountCents: true },
        orderBy: { _sum: { amountCents: 'desc' } },
        take: 10,
      }))
      : Promise.resolve(null),
    /* payoutTotals */
    needs('finance')
      ? readList(db.accountsPayableEntry.groupBy({
        by: ['status'],
        _sum: { amountCents: true },
      }))
      : Promise.resolve(null),
    /* Support lists them; the overview reads the same count through the workbench queues. */
    /* pendingAds */
    needs('support')
      ? readList(db.ad.findMany({
        where: { status: 'PENDING' },
        include: { advertiser: { select: { email: true, username: true } }, slot: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 20,
      }))
      : Promise.resolve(null),
  ]);

  const [
    inviteOnlySignupEnabled,
    inviteCodeSharingEnabled,
    databaseMediaFallbackEnabled,
    registrationsEnabled,
    uploadsEnabled,
    outboundEmailEnabled,
    advertisingEnabled,
    paymentsEnabled,
    ticketsEnabled,
    radioEnabled,
    mapsEnabled,
  /* Every one of these is a KV read and only the System tab draws the flag
     board, so the other four should not pay for fourteen of them.

     Gated one entry at a time rather than by swapping the whole array for a
     placeholder of the right length. The placeholder version was written
     first and carried the exact hazard `invite-code-sharing.test.ts` exists
     to catch: a fifteenth flag would have left a fourteen-long skip array,
     and every flag after it would report its neighbour's state on four of
     the five tabs. There is no count to keep in step this way. */
  ] = await Promise.all([
    /* inviteOnlySignupEnabled */
    needs('system') ? isInviteCodeRequiredRuntime() : Promise.resolve(false),
    /* inviteCodeSharingEnabled */
    needs('system') ? isInviteCodeSharingEnabledRuntime() : Promise.resolve(false),
    /* Read through the SAME helper the upload route enforces with. The board
       used to call `getRuntimeFlag` here with its own fallback ("is R2
       configured"), so with no override stored it showed Enabled while the
       route's value was Off — a switch reporting a different fact than the
       one it flips. `runtime-flag-readers.test.ts` keeps inline
       `getRuntimeFlag` calls out of this file for that reason. */
    /* databaseMediaFallbackEnabled */
    needs('system') ? areDatabaseMediaUploadsEnabledRuntime() : Promise.resolve(false),
    /* registrationsEnabled */
    needs('system') ? areRegistrationsEnabledRuntime() : Promise.resolve(false),
    /* uploadsEnabled */
    needs('system') ? areUploadsEnabledRuntime() : Promise.resolve(false),
    /* outboundEmailEnabled */
    needs('system') ? isOutboundEmailEnabledRuntime() : Promise.resolve(false),
    /* advertisingEnabled */
    needs('system') ? isAdvertisingEnabledRuntime() : Promise.resolve(false),
    /* paymentsEnabled */
    needs('system') ? arePaymentsEnabledRuntime() : Promise.resolve(false),
    /* ticketsEnabled */
    needs('system') ? isTicketingEnabledRuntime() : Promise.resolve(false),
    /* radioEnabled */
    needs('system') ? isRadioEnabledRuntime() : Promise.resolve(false),
    /* mapsEnabled */
    needs('system') ? areMapsEnabledRuntime() : Promise.resolve(false),
  ]);
  const featureFlags = [
    { key: 'invite_only_signup', label: 'Invite-only signup', enabled: inviteOnlySignupEnabled },
    { key: 'invite_code_sharing', label: 'Invite code sharing (shared beta codes + member HYPE links)', enabled: inviteCodeSharingEnabled },
    { key: 'blob_media_storage', label: 'Database media fallback (store uploads in Postgres when R2 is unavailable)', enabled: databaseMediaFallbackEnabled },
    { key: 'registrations_enabled', label: 'New registrations', enabled: registrationsEnabled },
    { key: 'uploads_enabled', label: 'Media uploads', enabled: uploadsEnabled },
    { key: 'outbound_email_enabled', label: 'Outbound email', enabled: outboundEmailEnabled },
    { key: 'advertising_enabled', label: 'Advertising', enabled: advertisingEnabled },
    { key: 'payments_enabled', label: 'New payment operations', enabled: paymentsEnabled },
    { key: 'tickets_enabled', label: 'New ticket sales and ticketing setup', enabled: ticketsEnabled },
    { key: 'radio_enabled', label: 'Radio delivery (stations and the always-on station)', enabled: radioEnabled },
    { key: 'maps_enabled', label: 'Location map lookups', enabled: mapsEnabled },
  ];
  /* rateLimitMetrics */
  const rateLimitMetrics = needs('system') ? await getRateLimitMetrics(10) : [];
  /* betaMetrics */
  const betaMetrics = needs('system') ? await getBetaMetrics().catch(() => null) : null;
  /* `null` from `readValue()`/`readList()` is a FAILED read, and it stays null
     through every figure derived from it: a dash on the card, never a
     confident 0 or "$0.00", and the unavailable sentence where a list would
     otherwise claim "No … yet". The rule every other admin page already
     follows (growth, users, tickets, holds); the overview was the one that
     still caught to zero and to an empty array (DESIGN_SYNC row 449). */
  const unreadable = t('adminPage.unreadable', 'Could not be read just now — the database query failed, so this is not an empty list or a zero. Reload to try again.');
  const num = (value: number | null) => (value === null ? '—' : String(value));
  const money = (cents: number | null) => (cents === null ? '—' : `$${(cents / 100).toFixed(2)}`);
  const revenueCents = revenueAgg === null ? null : (revenueAgg._sum.totalChargeCents ?? 0);
  const revenueLabel = money(revenueCents);
  const healthOperations = health.status === 'ok' ? health.operations : null;
  const healthIntegrations = health.status === 'ok' ? health.integrations : null;
  const funnelCounts = (signupFunnelAudits ?? []).reduce<Record<string, number>>((counts, event) => {
    const key = event.action.replace('signup_funnel:', '');
    counts[key] = (counts[key] ?? 0) + 1;
    return counts;
  }, {});
  const funnelDropoff = [
    ['Views', funnelCounts.view ?? 0],
    ['Submits', funnelCounts.submit ?? 0],
    ['Accounts', funnelCounts.account_created ?? 0],
    ['Passkey success', funnelCounts.passkey_success ?? 0],
    ['Email success', funnelCounts.email_code_success ?? 0]
  ] as const;
  const passkeyFailureCount = (funnelCounts.passkey_failed ?? 0) + (funnelCounts.passkey_retry_failed ?? 0) + (funnelCounts.login_passkey_failed ?? 0);
  const emailFailureCount = (funnelCounts.email_code_failed ?? 0) + (funnelCounts.email_code_verify_failed ?? 0) + (funnelCounts.login_email_code_failed ?? 0);
  const abandonedAfterView = Math.max(0, (funnelCounts.view ?? 0) - (funnelCounts.account_created ?? 0));
  const funnelAlerts = [
    passkeyFailureCount > 0 ? `${passkeyFailureCount} passkey failure${passkeyFailureCount === 1 ? '' : 's'} in 7d` : null,
    emailFailureCount > 0 ? `${emailFailureCount} email-code issue${emailFailureCount === 1 ? '' : 's'} in 7d` : null,
    abandonedAfterView > 5 ? `${abandonedAfterView} visitors viewed signup without creating an account` : null
  ].filter((alert): alert is string => Boolean(alert));
  const variantCounts = (signupFunnelAudits ?? []).reduce<Record<string, { views: number; accounts: number }>>((counts, event) => {
    const meta = auditMeta(event.metadata);
    const variant = metaText(meta, 'variant');
    if (variant === 'n/a') return counts;
    counts[variant] ??= { views: 0, accounts: 0 };
    if (event.action.endsWith(':view')) counts[variant].views += 1;
    if (event.action.endsWith(':account_created')) counts[variant].accounts += 1;
    return counts;
  }, {});
  const passkeyDiagnostics = (signupFunnelAudits ?? [])
    .filter((event) => event.action.includes('passkey') && event.action.includes('failed'))
    .slice(0, 5)
    .map((event) => ({ action: event.action.replace('signup_funnel:', ''), meta: auditMeta(event.metadata) }));

  // Monthly revenue computation
  const monthlyMap: Record<string, number> = {};
  for (const order of monthlyRevenue ?? []) {
    if (!order.chargedAt) continue;
    const key = `${order.chargedAt.getFullYear()}-${String(order.chargedAt.getMonth() + 1).padStart(2, '0')}`;
    monthlyMap[key] = (monthlyMap[key] ?? 0) + order.totalChargeCents;
  }
  const monthlyRows = Object.entries(monthlyMap).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 12);

  // Payout totals
  const payoutPaid = payoutTotals === null ? null : (payoutTotals.find(p => p.status === 'RELEASED')?._sum.amountCents ?? 0);
  const payoutPending = payoutTotals === null ? null : (payoutTotals.find(p => p.status === 'PENDING')?._sum.amountCents ?? 0);

  return (
    <div className="container section admin-console">
      <section className="panel admin-console-hero">
        <div>
          <div className="badge">{t('adminPage.betaBadge', 'Admin beta console')}</div>
          <h1>{t('adminPage.title', 'Admin Console')}</h1>
          <p className="subtitle">
            {t('adminPage.subtitle', 'Platform management · iH/OPS — account growth, verification, email delivery, reports, tickets, media, and audit events during beta.')}
          </p>
        </div>
      </section>

      {/* One strip, five domains. Plain links: the server already knows which
          tab is active, so switching costs a navigation rather than a
          hydrated client component. */}
      <nav aria-label="Console sections" className="admin-tabstrip">
        {ADMIN_TABS.map((entry) => (
          <Link
            aria-current={entry.id === tab ? 'page' : undefined}
            className={`button small${entry.id === tab ? '' : ' secondary'}`}
            href={`/admin?tab=${entry.id}`}
            key={entry.id}
          >
            {entry.label}
          </Link>
        ))}
      </nav>

      {tab === 'overview' && (
        <>
        {/* Above the workbench on purpose: a queue that is empty because the
            feature is switched off looks exactly like a queue that is empty
            because the work is done. */}
        <AdminFeatureBoard />

        {/* The consolidated console index (owner, 2026-08-24: "consolidated
            menu buttons so I don't have to scroll down so far"): every
            destination the shell's rail and subnav reach, in one band at the
            top. The four hero pills this replaces covered a sixth of it. */}
        <nav aria-label={t('adminPage.consoleIndex', 'Console index')} className="admin-index">
          <Link href="/admin/users">{t('adminPage.idxUsers', 'Users & roles')}</Link>
          <Link href="/admin/moderation">{t('adminPage.idxModeration', 'Moderation')}</Link>
          <Link href="/admin/review?tab=verifications">{t('adminPage.idxVerifications', 'Verifications')}</Link>
          {/* `/admin/media` has never existed. Held tracks are moderation rows
              filtered to tracks — the same href `admin-workbench.ts` gives the
              queue it renders directly above this index. */}
          <Link href="/admin/moderation?type=track">{t('adminPage.idxHeldTracks', 'Held tracks')}</Link>
          <Link href="/admin/ads">{t('adminPage.idxAds', 'Ad campaigns')}</Link>
          <Link href="/admin/finance">{t('adminPage.idxFinance', 'Finance')}</Link>
          <Link href="/admin/tickets">{t('adminPage.idxTickets', 'Events & tickets')}</Link>
          <Link href="/admin/tickets/support">{t('adminPage.idxSupport', 'Support')}</Link>
          <Link href="/admin/broadcast">{t('adminPage.idxBroadcast', 'Broadcast email')}</Link>
          <Link href="/admin/feedback">{t('adminPage.idxFeedback', 'Feedback')}</Link>
          <Link href="/admin/analytics">{t('adminPage.idxAnalytics', 'Analytics')}</Link>
          <Link href="/admin/growth">{t('adminPage.idxGrowth', 'Growth')}</Link>
          <Link href="/admin/journal">{t('adminPage.idxJournal', 'Journal')}</Link>
          <Link href="/admin/community">{t('adminPage.idxCommunity', 'Community')}</Link>
          <Link href="/admin/playlists">{t('adminPage.idxPlaylists', 'Playlists')}</Link>
          <Link href="/admin/authorizations">{t('adminPage.idxDevices', 'Devices & holds')}</Link>
          {/* `/admin/invite` has never existed either. Minting lives in a
              section of THIS page, so the index scrolls to it. */}
          <Link href="#invite-codes">{t('adminPage.idxInvites', 'Invite codes')}</Link>
          <Link href="/admin/audit">{t('adminPage.idxAudit', 'Audit log')}</Link>
        </nav>

        {/* The live board. Six sections behind a tab strip, refreshing
            themselves every 20s — this is the surface an operator actually
            watches, so it comes before the static bands below.

            It does NOT replace anything under it: the panels further down are
            the console's interactive tools (feature flags, invite minting, bulk
            actions, user search) and each carries wiring that took sessions to
            build. This is additive on purpose. */}
        {pulse && <AdminPulse initial={pulse} />}

        {/* Everything waiting on a human, before anything else on the page,
            cut by cadence: daily, weekly, monthly, and what the machine does
            unasked. The stats below are for reading; this is for doing.

            The "Needs attention" panel that followed it until 2026-09-05 is
            gone: its four counts were four of the workbench queues drawn a
            second time, 522px of them on a phone. Its one row that was not a
            duplicate — reserved, unpaid ticket orders, which is a health figure
            and not a queue — stays here as an alert above the board. */}
        {healthOperations && healthOperations.reservedTicketOrders > 0 && (
          <div className="admin-alert-row admin-alert-standalone">
            <span>{healthOperations.reservedTicketOrders} {healthOperations.reservedTicketOrders === 1 ? t('adminPage.ticketOrderSingular', 'ticket order') : t('adminPage.ticketOrderPlural', 'ticket orders')} {t('adminPage.reservedUnpaidWarning', 'reserved (unpaid) — check Finance if this stays high')}</span>
          </div>
        )}
        <AdminWorkbench />

        <section className="panel admin-console-panel">
          <div className="admin-console-panel-head">
            <div>
              <h2>{t('adminPage.userSearch', 'User search')}</h2>
              <p className="meta">{t('adminPage.userSearchDesc', 'Search by email or username.')}</p>
            </div>
          </div>
          <form method="GET" style={{ display: 'flex', gap: 8, marginBottom: userSearchResults?.length ? 16 : 0 }}>
            <input
              name="userSearch"
              defaultValue={userSearch ?? ''}
              placeholder={t('adminPage.userSearchPlaceholder', 'Email or username…')}
              style={{ flex: 1, padding: '8px 12px', borderRadius: 7, border: '1px solid var(--line-2)', background: 'var(--bg-2)', color: 'inherit', fontSize: '0.9375rem' }}
            />
            <button type="submit" className="button small secondary">{t('adminPage.search', 'Search')}</button>
            {userSearch && <Link className="button small secondary" href="/admin">{t('adminPage.clear', 'Clear')}</Link>}
          </form>
          {userSearchResults !== null && userSearchResults.length > 0 && (
            <div className="admin-list">
              {userSearchResults.map(u => (
                <div className="admin-list-row" key={u.id}>
                  <span>{u.username ?? u.email}</span>
                  <strong>{u.role}</strong>
                  <small>{u.email}</small>
                  <small>{u.profiles.map(p => p.type).join(', ') || t('adminPage.noProfiles', 'no profiles')}</small>
                  <small>{u.createdAt.toISOString().slice(0, 10)}</small>
                </div>
              ))}
            </div>
          )}
          {userSearch && userSearchResults === null && (
            <div className="empty" role="status">{unreadable}</div>
          )}
          {userSearch && userSearchResults !== null && userSearchResults.length === 0 && (
            <div className="empty">{t('adminPage.noUsersFound', 'No users found for')} &ldquo;{userSearch}&rdquo;.</div>
          )}
        </section>

        </>
      )}

      {tab === 'activity' && (
        <>
        <section className="admin-metric-grid">
          <article className="card admin-metric-card">
            <span>{t('adminPage.revenueCaptured', 'Revenue (captured)')}</span>
            <strong>{revenueLabel}</strong>
          </article>
        </section>

        <section className="admin-metric-grid">
          {([
            [t('adminPage.metricUsers', 'Users'), userCount],
            [t('adminPage.metricProfiles', 'Profiles'), profileCount],
            [t('adminPage.metricPendingVerification', 'Pending verification'), pendingVerificationCount],
            [t('adminPage.metricOpenReports', 'Open reports'), openReportCount],
            [t('adminPage.metricSupportRequests', 'Support requests'), openSupportCount],
            [t('adminPage.metricMediaAssets', 'Media assets'), mediaCount],
            [t('adminPage.metricTicketOrders', 'Ticket orders'), ticketOrderCount]
          ] as Array<[string, number | null]>).map(([label, value]) => (
            <article className="card admin-metric-card" key={label}>
              <span>{label}</span>
              <strong>{num(value)}</strong>
            </article>
          ))}
        </section>

        <section className="panel admin-console-panel">
          <div className="admin-console-panel-head">
            <div>
              <h2>{t('adminPage.signupFunnel', 'Signup funnel')}</h2>
              <p className="meta">{t('adminPage.signupFunnelDesc', 'Last 7 days from audit events. Use this to spot passkey/email dropoff.')}</p>
            </div>
            <div className="admin-signup-actions">
              <AdminSignupTestPanel />
              <Link className="button small secondary" href="/for-artists">
                {t('adminPage.testSignupUi', 'Test signup UI')}
              </Link>
            </div>
          </div>
          {signupFunnelAudits === null ? (
            <div className="empty" role="status">{unreadable}</div>
          ) : funnelAlerts.length ? (
            <div className="admin-alert-row">
              {funnelAlerts.map((alert) => <span key={alert}>{alert}</span>)}
            </div>
          ) : (
            <div className="admin-alert-row admin-alert-row-ok"><span>{t('adminPage.noSignupAlerts', 'No signup alerts in the 7d funnel window.')}</span></div>
          )}
          <div className="admin-health-grid">
            {funnelDropoff.map(([label, value]) => (
              <div className="admin-health-card" key={label}>
                <span>{label}</span>
                <strong>{signupFunnelAudits === null ? '—' : value}</strong>
              </div>
            ))}
          </div>
          {Object.keys(variantCounts).length ? (
            <div className="admin-variant-grid">
              {Object.entries(variantCounts).map(([variant, counts]) => (
                <div className="admin-health-card" key={variant}>
                  <span>{variant.replace('_', ' ')}</span>
                  <strong>{counts.accounts}/{counts.views}</strong>
                </div>
              ))}
            </div>
          ) : null}
          <div className="admin-diagnostic-list">
            <strong>{t('adminPage.passkeyDiagnostics', 'Passkey diagnostics')}</strong>
            {signupFunnelAudits === null ? <p className="meta" role="status">{unreadable}</p> : passkeyDiagnostics.length ? passkeyDiagnostics.map(({ action, meta }, index) => (
              <div className="admin-diagnostic-row" key={`${action}-${index}`}>
                <span>{action}</span>
                <small>{metaText(meta, 'browser')} / {metaText(meta, 'platform')} / {metaText(meta, 'webauthn')} / {metaText(meta, 'errorName')}</small>
                <em>{metaText(meta, 'reason')}</em>
              </div>
            )) : <p className="meta">{t('adminPage.noPasskeyFailures', 'No recent passkey failures captured.')}</p>}
          </div>
        </section>

        <section className="grid grid-2 admin-console-grid">
          <article className="panel admin-console-panel">
            <h2>{t('adminPage.recentShows', 'Recent shows')}</h2>
            <div className="admin-list">
              {recentShows === null ? (
                <div className="empty" role="status">{unreadable}</div>
              ) : recentShows.length ? (
                recentShows.map((show) => (
                  <div className="admin-list-row" key={show.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <span style={{ flex: 1 }}>{show.title}</span>
                    <small>{show.venueProfile?.name ?? '—'}</small>
                    <small>{show.startsAt.toISOString().slice(0, 10)}</small>
                    <small>{show._count.tickets} {t('adminPage.tix', 'tix')}</small>
                    <FeatureToggle showId={show.id} initialFeatured={show.featured} />
                  </div>
                ))
              ) : (
                <div className="empty">{t('adminPage.noShowsYet', 'No shows yet.')}</div>
              )}
            </div>
          </article>

          <article className="panel admin-console-panel">
            <h2>{t('adminPage.recentUsers', 'Recent users')}</h2>
            <div className="admin-list">
              {recentUsers === null ? (
                <div className="empty" role="status">{unreadable}</div>
              ) : recentUsers.map((user) => (
                <div className="admin-list-row" key={user.email}>
                  <span>{user.username || user.email}</span>
                  <strong>{user.role}</strong>
                </div>
              ))}
            </div>
          </article>

        </section>
        {/* Artist Funnel */}
        <section className="panel admin-console-panel">
          <div className="admin-console-panel-head">
            <div>
              <h2>{t('adminPage.artistFunnel', 'Artist Funnel')}</h2>
              <p className="meta">{t('adminPage.artistFunnelDesc', 'Where artists drop off before their first show.')}</p>
            </div>
          </div>
          <div className="admin-health-grid">
            <div className="admin-health-card">
              <span>{t('adminPage.noUploadsYet', 'No uploads yet')}</span>
              <strong style={{ color: funnelStage1 !== null && funnelStage1 > 0 ? 'var(--danger)' : 'inherit' }}>{num(funnelStage1)}</strong>
            </div>
            <div className="admin-health-card">
              <span>{t('adminPage.uploadsNoShows', 'Uploads, no shows')}</span>
              <strong style={{ color: funnelStage2 !== null && funnelStage2 > 0 ? 'var(--warning-text)' : 'inherit' }}>{num(funnelStage2)}</strong>
            </div>
            <div className="admin-health-card">
              <span>{t('adminPage.showsWithZeroHypes', 'Shows with 0 hypes')}</span>
              <strong>{num(funnelStage3)}</strong>
            </div>
          </div>
          {funnelStage1Recent === null ? (
            <div className="empty" role="status">{unreadable}</div>
          ) : funnelStage1Recent.length > 0 && (
            <div className="admin-list" style={{ marginTop: 12 }}>
              <strong style={{ fontSize: '0.9375rem', marginBottom: 6, display: 'block' }}>{t('adminPage.recentStage1Artists', 'Recent stage-1 artists (no uploads)')}</strong>
              {funnelStage1Recent.map((p) => (
                <div className="admin-list-row" key={p.slug}>
                  <span>{p.name}</span>
                  <small>{p.slug} · {t('adminPage.joined', 'joined')} {p.createdAt.toISOString().slice(0, 10)}</small>
                </div>
              ))}
            </div>
          )}
          <BulkActions
            items={(funnelStage1Recent ?? []).map((p) => ({ id: p.slug, label: p.name }))}
            type="profiles"
          />
        </section>

        {/* Social Posts */}
        <section className="panel admin-console-panel">
          <div className="admin-console-panel-head">
            <div>
              <h2>{t('adminPage.socialPosts', 'Social Posts')}</h2>
              <p className="meta">{t('adminPage.socialPostsDesc', 'Recent auto-generated social digest posts.')}</p>
            </div>
          </div>
          {recentSocialPosts === null ? (
            <div className="empty" role="status">{unreadable}</div>
          ) : recentSocialPosts.length === 0 ? (
            <div className="empty">{t('adminPage.noSocialPostsYet', 'No social posts yet. Monday digest will generate them.')}</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {recentSocialPosts.map((post) => (
                <div key={post.id} style={{ background: 'var(--bg-2)', border: '1px solid var(--line-2)', borderRadius: 8, padding: '10px 14px', display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start' }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <pre style={{ fontFamily: 'inherit', fontSize: '0.9375rem', margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{post.text}</pre>
                    <small style={{ color: 'var(--ink-3)', fontSize: '0.9375rem' }}>{post.generatedAt.toISOString().slice(0, 16)}</small>
                  </div>
                  <SocialPostCopy text={post.text} />
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Content Calendar */}
        <section className="panel admin-console-panel">
          <div className="admin-console-panel-head">
            <div>
              <h2>{t('adminPage.upcomingCalendar', 'Upcoming Calendar')}</h2>
              <p className="meta">{t('adminPage.upcomingCalendarDesc', 'Scheduled shows in the next 30 days.')}</p>
            </div>
          </div>
          {calendarShows === null ? (
            <div className="empty" role="status">{unreadable}</div>
          ) : calendarShows.length === 0 ? (
            <div className="empty">{t('adminPage.noScheduledShows30d', 'No scheduled shows in the next 30 days.')}</div>
          ) : (
            <div>
              {Object.entries(
                calendarShows.reduce((acc: Record<string, NonNullable<typeof calendarShows>>, show) => {
                  /* The venue's clock, so the console groups a show under the
                     night it happens rather than under the Worker's UTC day. */
                  const date = formatDoorTime('en', show.startsAt, show.timeZone, { year: 'numeric', month: 'numeric', day: 'numeric' });
                  acc[date] ??= [];
                  acc[date].push(show);
                  return acc;
                }, {})
              ).map(([date, shows]) => (
                <div key={date} style={{ marginBottom: 14 }}>
                  <div style={{ fontFamily: 'var(--f-m)', fontSize: '0.9375rem', fontWeight: 700, color: 'var(--ink-3)', marginBottom: 6, letterSpacing: '.08em', textTransform: 'uppercase' }}>{date}</div>
                  {shows.map((show) => (
                    <div key={show.id} className="admin-list-row" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span style={{ flex: 1 }}>{show.title}</span>
                      <small>{show.venueProfile?.name ?? '—'}</small>
                      <small>{show.headlinerProfile?.name ?? '—'}</small>
                      <small>{show.ticketsSoldCount}/{show.ticketCapacity ?? '∞'} {t('adminPage.tix2', 'tix')}</small>
                      <FeatureToggle showId={show.id} initialFeatured={show.featured} />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </section>

        </>
      )}

      {tab === 'support' && (
        <>
        <section className="grid grid-2 admin-console-grid">
          <article className="panel admin-console-panel">
            <h2>{t('adminPage.contentReports', 'Content reports')}</h2>
            <div className="admin-list">
              {recentReports === null ? (
                <div className="empty" role="status">{unreadable}</div>
              ) : recentReports.length ? (
                recentReports.map((report) => (
                  <div className="admin-list-row" key={report.id}>
                    <span>{report.reason}</span>
                    <strong>{report.status}</strong>
                    <small>
                      {report.targetType}:{report.targetId} {t('adminPage.by', 'by')} {report.reporter?.username ?? report.reporter?.email ?? t('adminPage.unknown', 'unknown')}
                    </small>
                    <AdminReportActions reportId={report.id} />
                  </div>
                ))
              ) : (
                <div className="empty">{t('adminPage.noReportsYet', 'No reports yet.')}</div>
              )}
            </div>
          </article>

          <article className="panel admin-console-panel" id="support-requests">
            <h2>{t('adminPage.supportRequests', 'Support requests')}</h2>
            <div className="admin-list">
              {recentSupport === null ? (
                <div className="empty" role="status">{unreadable}</div>
              ) : recentSupport.length ? (
                recentSupport.map((request) => (
                  <div className="admin-list-row" key={request.id}>
                    <span>{request.subject}</span>
                    <strong>{request.priority}</strong>
                    <small>
                      {request.type} | {request.status} | {request.email ?? request.name ?? t('adminPage.anonymous', 'anonymous')}
                    </small>
                    {request.type.startsWith('PRIVACY_') && request.status === 'OPEN' ? (
                      <AdminPrivacyRequestActions requestId={request.id} requestType={request.type} />
                    ) : null}
                  </div>
                ))
              ) : (
                <div className="empty">{t('adminPage.noSupportRequestsYet', 'No support requests yet.')}</div>
              )}
            </div>
          </article>

          <article className="panel admin-console-panel">
            <h2>{t('adminPage.verificationQueue', 'Verification queue')}</h2>
            <div className="admin-list">
              {pendingVerifications === null ? (
                <div className="empty" role="status">{unreadable}</div>
              ) : pendingVerifications.length ? (
                pendingVerifications.map((profile) => (
                  <div className="admin-list-row" key={profile.id}>
                    <span>{profile.name}</span>
                    <strong>{profile.type}</strong>
                    <small>{profile.contactInfo || profile.verificationNotes || t('adminPage.noDetailsProvided', 'No details provided')}</small>
                    <AdminVerificationActions profileId={profile.id} />
                  </div>
                ))
              ) : (
                <div className="empty">{t('adminPage.noPendingVerificationRequests', 'No pending verification requests.')}</div>
              )}
            </div>
          </article>

        </section>
        {/* ── Ads ───────────────────────────────────────────────── */}
        <section className="section">
          <h2>{t('adminPage.adsPendingReview', 'Ads — Pending Review')}</h2>
          {pendingAds === null ? (
            <div className="empty" role="status">{unreadable}</div>
          ) : pendingAds.length === 0 ? (
            <p className="meta">{t('adminPage.noPendingAds', 'No pending ads.')}</p>
          ) : (
            <div className="admin-list">
              {pendingAds.map((ad) => (
                <div className="admin-list-row" key={ad.id} style={{ flexWrap: 'wrap', gap: 8 }}>
                  <strong>{ad.title}</strong>
                  <span>{ad.slot?.name}</span>
                  <small>{ad.advertiser?.username ?? ad.advertiser?.email}</small>
                  <small>{ad.createdAt.toISOString().slice(0, 10)}</small>
                  {/* These used to be two HTML forms POSTing to
                      /api/admin/ads/[adId], which only exports PATCH — a form
                      can't send PATCH, so both buttons always 405'd and no
                      campaign was ever decided from this page. Approving also
                      opens a real Stripe authorization and now needs a
                      step-up passkey check, so rather than duplicate that
                      flow a third time this links to /admin/ads, where
                      AdminAdsClient already does it properly. The i18n pass
                      wrapped the old forms' labels; those strings went with
                      the forms. */}
                  <Link className="button small" href={`/admin/ads?status=PENDING&q=${encodeURIComponent(ad.title)}`} style={{ fontSize: '0.9375rem' }}>
                    {t('adminPage.review', 'Review')}
                  </Link>
                </div>
              ))}
            </div>
          )}
          <p className="meta" style={{ marginTop: 8 }}>
            {t('adminPage.manageViaAdsQueue', 'Approve or reject campaigns in the')}{' '}
            <Link href="/admin/ads">{t('adminPage.adsQueue', 'Ads queue')}</Link>.
          </p>
        </section>
        </>
      )}

      {tab === 'finance' && (
        <>
        <section className="grid grid-2 admin-console-grid">
          <article className="panel admin-console-panel">
            <h2>{t('adminPage.ticketOrders', 'Ticket orders')}</h2>
            <div className="admin-list">
              {recentTicketOrders === null ? (
                <div className="empty" role="status">{unreadable}</div>
              ) : recentTicketOrders.length ? (
                recentTicketOrders.map((order) => (
                  <div className="admin-list-row" key={order.id}>
                    <span>{order.show?.title ?? t('adminPage.unknownShow', 'Unknown show')}</span>
                    <strong>{order.status}</strong>
                    <small>{order.buyerEmail} · ${(order.totalChargeCents / 100).toFixed(2)}</small>
                  </div>
                ))
              ) : (
                <div className="empty">{t('adminPage.noTicketOrders', 'No ticket orders yet.')}</div>
              )}
            </div>
          </article>

        </section>
        {/* ── Revenue Dashboard ──────────────────────────────────── */}
        <section className="section">
          <h2>{t('adminPage.revenue', 'Revenue')}</h2>
          <div className="admin-list" style={{ marginBottom: 16 }}>
            <div className="admin-list-row"><strong>{t('adminPage.totalTicketRevenue', 'Total ticket revenue (CAPTURED)')}</strong><span>{money(revenueCents)}</span></div>
            <div className="admin-list-row"><strong>{t('adminPage.payoutsPaid', 'Payouts paid')}</strong><span>{money(payoutPaid)}</span></div>
            <div className="admin-list-row"><strong>{t('adminPage.payoutsPending', 'Payouts pending')}</strong><span>{money(payoutPending)}</span></div>
          </div>
          {monthlyRevenue === null ? (
            <div className="empty" role="status">{unreadable}</div>
          ) : monthlyRows.length > 0 && (
            <>
              <h3 style={{ fontSize: '0.9375rem', marginBottom: 8 }}>{t('adminPage.monthlyRevenue12mo', 'Monthly revenue (last 12 months)')}</h3>
              <div className="admin-list">
                {monthlyRows.map(([month, cents]) => (
                  <div className="admin-list-row" key={month}>
                    <span>{month}</span>
                    <strong>{`$${(cents / 100).toFixed(2)}`}</strong>
                  </div>
                ))}
              </div>
            </>
          )}
          {topEarners === null ? (
            <div className="empty" role="status">{unreadable}</div>
          ) : topEarners.length > 0 && (
            <>
              <h3 style={{ fontSize: '0.9375rem', marginBottom: 8, marginTop: 16 }}>{t('adminPage.topEarnersByProfile', 'Top earners (by profile)')}</h3>
              <div className="admin-list">
                {topEarners.map((e) => (
                  <div className="admin-list-row" key={e.profileId}>
                    <span>{e.profileId ?? t('adminPage.unknown2', 'unknown')}</span>
                    <strong>{`$${((e._sum.amountCents ?? 0) / 100).toFixed(2)}`}</strong>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>

        </>
      )}

      {tab === 'system' && (
        <>
        {/* Which machines can open this console. Sits with the workbench rather
            than in the flags below because it is an operational fact about the
            console itself, not a setting. */}
        <AdminDevices />

        {/* Sits beside AdminDevices for the same reason: both are operational
            facts about who can get in, not product settings. */}
        <AdminReviewLink />

        {/* Beside the two above rather than under Launch health: this is a
            thing an operator DOES, not a figure they read, and the figure it
            would otherwise hide behind (integrations.nativePush) reports
            configuration while this reports reach. */}
        <AdminPushTest />

        <section className="panel admin-console-panel admin-health-panel">
          <div className="admin-console-panel-head">
            <div>
              <h2>{t('adminPage.launchHealth', 'Launch health')}</h2>
              <p className="meta">
                {t('adminPage.publicUptimeEndpoint', 'Public uptime endpoint:')} <Link className="text-link" href="/api/health">/api/health</Link>
              </p>
            </div>
            <strong className={health.status === 'ok' ? 'admin-health-status ok' : 'admin-health-status warn'}>
              {health.status}
            </strong>
          </div>
          <div className="admin-health-grid">
            <div className="admin-health-card">
              <span>{t('adminPage.dbLatency', 'DB latency')}</span>
              <strong>{health.latencyMs}ms</strong>
            </div>
            <div className="admin-health-card">
              <span>{t('adminPage.failedEmail24h', 'Failed email 24h')}</span>
              <strong>{healthOperations ? healthOperations.failedEmails24h : t('adminPage.notApplicable', 'n/a')}</strong>
            </div>
            <div className="admin-health-card">
              <span>{t('adminPage.reservedTickets', 'Reserved tickets')}</span>
              <strong>{healthOperations ? healthOperations.reservedTicketOrders : t('adminPage.notApplicable2', 'n/a')}</strong>
            </div>
            <div className="admin-health-card">
              <span>{t('adminPage.paymentCapture', 'Payment capture')}</span>
              <strong>{healthIntegrations?.ticketPaymentCapture ? t('adminPage.ready', 'Ready') : t('adminPage.blocked', 'Blocked')}</strong>
            </div>
          </div>
        </section>

        {betaMetrics && (
          <section className="panel admin-console-panel">
            <div className="admin-console-panel-head">
              <div>
                <h2>{t('adminPage.betaMetrics', 'Beta metrics')}</h2>
                <p className="meta">
                  {t('adminPage.betaMetricsDesc', "Real activity only — activation means the user has hyped, RSVP'd, or listened at least once. Demo accounts excluded.")}
                </p>
              </div>
            </div>
            <div className="admin-health-grid">
              <div className="admin-health-card">
                <span>{t('adminPage.signups7d', 'Signups (7d)')}</span>
                <strong>{betaMetrics.signups7d}</strong>
              </div>
              <div className="admin-health-card">
                <span>{t('adminPage.activation', 'Activation')}</span>
                <strong>
                  {Math.round(betaMetrics.activationRate * 100)}%
                  {' '}({betaMetrics.activatedUsers}/{betaMetrics.totalUsers})
                </strong>
              </div>
              <div className="admin-health-card">
                <span>{t('adminPage.weeklyActive', 'Weekly active')}</span>
                <strong>
                  {Math.round(betaMetrics.weeklyActiveRate * 100)}%
                  {' '}({betaMetrics.weeklyActiveUsers}/{betaMetrics.totalUsers})
                </strong>
              </div>
            </div>
            <h3 style={{ margin: '1rem 0 .5rem' }}>{t('adminPage.inviteConversion30d', 'Invite conversion (30d)')}</h3>
            {betaMetrics.inviteChannels.length === 0 ? (
              <p className="meta">{t('adminPage.noSignups30d', 'No signups recorded in the last 30 days.')}</p>
            ) : (
              <div className="admin-list">
                {betaMetrics.inviteChannels.map((channel) => (
                  <div className="admin-list-row" key={channel.code}>
                    <code style={{ fontFamily: 'monospace', letterSpacing: 1 }}>{channel.code}</code>
                    <small>
                      {channel.signups} {channel.signups === 1 ? t('adminPage.signupSingular', 'signup') : t('adminPage.signupPlural', 'signups')}
                      {channel.kind !== '—' ? ` | ${channel.kind}` : ''}
                    </small>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        <section className="panel admin-console-panel">
          <div className="admin-console-panel-head">
            <div>
              <h2>{t('adminPage.rateLimitHits1h', 'Rate limit hits (1h)')}</h2>
              <p className="meta">{t('adminPage.rateLimitHitsDesc', 'Top buckets that returned 429 in the last hour.')}</p>
            </div>
          </div>
          <div className="admin-list">
            {rateLimitMetrics.length ? (
              rateLimitMetrics.map((row) => (
                <div className="admin-list-row" key={row.bucket}>
                  <span style={{ fontFamily: 'var(--f-m)', fontSize: '0.9375rem' }}>{row.bucket}</span>
                  <strong>{row.hits}</strong>
                </div>
              ))
            ) : (
              <div className="empty">{t('adminPage.noRateLimitHits', 'No rate limit hits in the last hour.')}</div>
            )}
          </div>
        </section>

        <section className="grid grid-2 admin-console-grid">
          <article className="panel admin-console-panel">
            <h2>{t('adminPage.featureFlags', 'Feature flags')}</h2>
            <div className="admin-export-row" aria-label={t('adminPage.adminCsvExportsAriaLabel', 'Admin CSV exports')}>
              {(['reports', 'support', 'verifications', 'tickets', 'audits'] as const).map((kind) => (
                <Link className="button small secondary" href={`/api/admin/export/${kind}`} key={kind}>
                  {t('adminPage.export', 'Export')} {kind}
                </Link>
              ))}
            </div>
            <AdminFeatureFlags initialFlags={featureFlags} />
          </article>

          <article className="panel admin-console-panel">
            <h2>{t('adminPage.emailDelivery', 'Email delivery')}</h2>
            <div className="admin-list">
              {recentEmails === null ? (
                <div className="empty" role="status">{unreadable}</div>
              ) : recentEmails.length ? (
                recentEmails.map((email) => (
                  <div className="admin-list-row" key={email.id}>
                    <span>{email.type}</span>
                    <strong>{email.status}</strong>
                    <small>{email.recipient}</small>
                  </div>
                ))
              ) : (
                <div className="empty">{t('adminPage.noEmailDeliveryRecordsYet', 'No email delivery records yet.')}</div>
              )}
            </div>
          </article>

          <article className="panel admin-console-panel admin-console-panel-wide">
            <h2>{t('adminPage.auditLog', 'Audit log')}</h2>
            <div className="admin-list">
              {recentAudits === null ? (
                <div className="empty" role="status">{unreadable}</div>
              ) : recentAudits.length ? (
                recentAudits.map((audit) => (
                  <div className="admin-list-row" key={audit.id}>
                    <span>{audit.action}</span>
                    <strong>{audit.entityType}</strong>
                    <small>{audit.actor?.username ?? audit.actor?.email ?? t('adminPage.system', 'system')} | {audit.entityId ?? t('adminPage.noId', 'no id')}</small>
                  </div>
                ))
              ) : (
                <div className="empty">{t('adminPage.noAuditEventsYet', 'No audit events yet.')}</div>
              )}
            </div>
          </article>
        </section>
        <section className="panel admin-console-panel">
          <div className="admin-console-panel-head">
            <div>
              <h2>{t('adminPage.security', 'Security')}</h2>
              <p className="meta">{t('adminPage.securityDesc', 'Spam flags and login activity in the last 24 hours.')}</p>
            </div>
          </div>
          <div className="admin-metric-grid" style={{ marginBottom: '1rem' }}>
            <article className="card admin-metric-card">
              <span>{t('adminPage.spamFlags24h', 'Spam flags (24h)')}</span>
              <strong>{recentSpamFlags === null ? '—' : recentSpamFlags.length}</strong>
            </article>
            <article className="card admin-metric-card">
              <span>{t('adminPage.logins24h', 'Logins (24h)')}</span>
              <strong>{num(recentLoginsCount)}</strong>
            </article>
          </div>
          {recentSpamFlags !== null && recentSpamFlags.length > 0 && (
            <div className="admin-list">
              {recentSpamFlags.map((flag) => (
                <div className="admin-list-row" key={flag.id}>
                  <span>{flag.body}</span>
                  <small>{flag.user?.username ?? flag.user?.email ?? flag.userId} | {flag.createdAt.toISOString()}</small>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="section" id="invite-codes">
          <h2>{t('adminPage.inviteCodes', 'Invite Codes')}</h2>
          {/* The only door, while `invite_code_sharing` is off: a request comes
              in through the workbench queue above, and the operator issues a
              single-use code here. */}
          <MintInviteCodes />
          <div style={{ display: 'flex', gap: 12, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
            <a className="button" href="/api/admin/invite-codes" target="_blank" rel="noopener noreferrer" style={{ fontSize: '0.9375rem' }}>
              {t('adminPage.viewAllViaApi', 'View all via API')}
            </a>
            <a className="button" href="/api/admin/test-email" target="_blank" rel="noopener noreferrer" style={{ fontSize: '0.9375rem' }}>
              {t('adminPage.sendTestEmail', 'Send test email')}
            </a>
          </div>
          {recentInviteCodes === null ? (
            <div className="empty" role="status">{unreadable}</div>
          ) : recentInviteCodes.length === 0 ? (
            <p className="meta">{t('adminPage.noInviteCodesYet', 'No invite codes yet — mint one above to admit someone from the access-request queue.')}</p>
          ) : (
            <div className="admin-list">
              {recentInviteCodes.map((code) => (
                <div className="admin-list-row" key={code.id}>
                  <code style={{ fontFamily: 'monospace', letterSpacing: 1 }}>{code.code}</code>
                  <small>
                    {code.usedAt ? `${t('adminPage.used', 'Used')} ${code.usedAt.toISOString()}` : code.expiresAt && code.expiresAt < new Date() ? t('adminPage.expired', 'Expired') : t('adminPage.available', 'Available')}
                    {' | '}{t('adminPage.created', 'created')} {code.createdAt.toISOString()}
                  </small>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="section">
          <h2>{t('adminPage.backups', 'Backups')}</h2>
          <article className="panel" style={{ padding: '1rem 1.25rem' }}>
            <p className="meta" style={{ marginTop: 0 }}>
              {t('adminPage.backupsDesc', 'Production runs encrypted off-cluster database backups on a recurring schedule, plus a backup immediately before pending migrations.')}
            </p>
            <ul style={{ paddingLeft: '1.2rem', margin: '0.5rem 0', lineHeight: 1.6 }}>
              <li>
                <strong>{t('adminPage.supabaseLabel', 'Supabase:')}</strong>{' '}
                <a href="https://supabase.com/dashboard" rel="noopener noreferrer" target="_blank">
                  supabase.com/dashboard
                </a>{' '}
                — {t('adminPage.supabaseDesc', 'review database health and enable point-in-time recovery when the operating budget allows.')}
              </li>
              <li>
                <strong>{t('adminPage.cloudflareLabel', 'Cloudflare:')}</strong>{' '}
                <a href="https://dash.cloudflare.com/" rel="noopener noreferrer" target="_blank">
                  dash.cloudflare.com
                </a>{' '}
                — {t('adminPage.cloudflareDesc', 'review Workers logs, R2 storage, and analytics.')}
              </li>
              <li>
                {t('adminPage.adHocExports', 'For ad-hoc exports run')} <code>pg_dump &quot;$DATABASE_URL&quot; &gt; ihype-backup.sql</code>{' '}
                {t('adminPage.fromTrustedWorkstation', 'from a trusted workstation.')}
              </li>
            </ul>
            <p className="meta" style={{ marginBottom: 0 }}>
              {t('adminPage.backupsNote', 'Nightly restore drills verify that the newest encrypted archive decrypts, restores into isolated Postgres, and contains the expected application schema and critical records.')}
            </p>
          </article>
        </section>

        {/* ── Rate Limits ───────────────────────────────────────── */}
        <section className="section">
          <h2>{t('adminPage.rateLimitsLast24h', 'Rate Limits (last 24h)')}</h2>
          {recentSpamFlags === null ? (
            <div className="empty" role="status">{unreadable}</div>
          ) : recentSpamFlags.length === 0 ? (
            <p className="meta">{t('adminPage.noSpamFlagNotifications', 'No SPAM_FLAG notifications in the last 24 hours.')}</p>
          ) : (
            <div className="admin-list">
              {recentSpamFlags.map((n) => (
                <div className="admin-list-row" key={n.id}>
                  <span>{n.user?.username ?? n.user?.email ?? n.userId}</span>
                  <small>{n.body}</small>
                  <small>{n.createdAt.toISOString().slice(0, 16)}</small>
                </div>
              ))}
            </div>
          )}
        </section>


        </>
      )}

    </div>
  );
}
