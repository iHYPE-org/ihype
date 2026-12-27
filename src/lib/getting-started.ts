/**
 * The quick-start guide's steps, per account type (the popup is
 * `MmmGettingStarted`; the facts come from `GET /api/me/getting-started`).
 *
 * Pure and dependency-light so the unit suite and the client both load it.
 * It returns step IDS, links and done-state only — the component translates
 * each id through literal `t()` calls, because a lib that hands English to a
 * member surface renders untranslated (DESIGN_SYNC row 425).
 *
 * Guides follow owned creator profiles and the advertiser account row, never
 * a mutable session role. The first-created creator remains the default;
 * the existing popup offers other available role guides in place.
 *
 * `done` is `null` for a step that has no measurable end (a fan's "find
 * music"), so the popup draws a number rather than a tick that could never
 * light. A creator step is done only on a fact the database holds.
 */

export type GuideRole = 'FAN' | 'ARTIST' | 'VENUE' | 'ADVERTISER';
export type GuideVerification = 'UNVERIFIED' | 'PENDING' | 'VERIFIED' | 'REJECTED';

export type GuideSummary = {
  role: GuideRole;
  /** The creator profile the guide is about; null for a fan or advertiser. */
  profile: { id: string; slug: string; name: string } | null;
  hasPhoto: boolean;
  hasBio: boolean;
  trackCount: number | null;
  verificationStatus: GuideVerification | null;
  /** Venue: an address, a city and a capacity are all on the page. */
  hasVenueDetails: boolean;
  /** Venue: Stripe setup finished, so it can take a charge. */
  payoutsReady: boolean;
  /** Artist: "Where you get paid" recorded (payoutMethodKind + details). An
      artist needs no Stripe account since 2026-09-27 (row 528): the venue
      pays each act directly under the split agreement the act signs. */
  payoutMethodSet: boolean;
  /** Created or booked shows; for venues, only published/approved shows. */
  showCount: number | null;
  /** The guided setup wizard reported finishing. */
  onboarded: boolean;
};

export type GuideStepId =
  | 'creator-verification'
  | 'advertiser-dashboard'
  | 'advertiser-terms'
  | 'artist-about'
  | 'artist-track'
  | 'artist-payouts'
  | 'artist-show'
  | 'artist-workspace'
  | 'venue-about'
  | 'venue-details'
  | 'venue-payouts'
  | 'venue-event'
  | 'venue-demand'
  | 'venue-workspace'
  | 'fan-listen'
  | 'fan-map'
  | 'fan-hype'
  | 'fan-share'
  | 'fan-tickets'
  | 'fan-quiz'
  | 'fan-experience';

export type GuideStep = { id: GuideStepId; href: string; done: boolean | null; reviewStatus?: GuideVerification | null };

export type Guide = {
  role: GuideRole;
  steps: GuideStep[];
  /** The guided wizard, offered until it reports finishing. */
  wizardHref: string | null;
};

/** The profile editor opened on one section of one profile. */
function editorHref(profileId: string, section: string): string {
  return `/app/me/profiles?profile=${encodeURIComponent(profileId)}&editor=${section}`;
}

export type NamedGuide = { guide: Guide; name: string | null };

/** Keep creator-first default stable while allowing a member to select other owned roles. */
export function orderedGuides(creators: { entry: NamedGuide; createdAt: Date }[], advertiser: NamedGuide | null, fan: NamedGuide): NamedGuide[] {
  return [...creators].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map(({ entry }) => entry).concat(advertiser ? [advertiser, fan] : [fan]);
}

export function buildGuide(summary: GuideSummary): Guide {
  const { role, profile } = summary;

  if (role === 'ADVERTISER') {
    return {
      role, wizardHref: null,
      // Neither visiting the dashboard nor spending money is a required task.
      steps: [
        { id: 'advertiser-dashboard', href: '/app/me/advertising', done: null },
        { id: 'advertiser-terms', href: '/info?tab=terms', done: null },
      ],
    };
  }

  if (role === 'FAN' || !profile) {
    return {
      role: 'FAN',
      wizardHref: null,
      steps: [
        { id: 'fan-listen', href: '/app/music/discover', done: null },
        { id: 'fan-map', href: '/app/map?layer=events', done: null },
        { id: 'fan-hype', href: '/app/music/charts', done: null },
        { id: 'fan-share', href: '/app/me?section=profiles', done: null },
        { id: 'fan-tickets', href: '/app/tickets', done: null },
        { id: 'fan-quiz', href: '/app/music-quiz', done: null },
        { id: 'fan-experience', href: '/app/me/settings/experience', done: null },
      ],
    };
  }

  const wizardHref = summary.onboarded
    ? null
    : `/app/me/${role === 'VENUE' ? 'venues' : 'artists'}/${encodeURIComponent(profile.slug)}/onboarding`;
  const about = summary.hasPhoto && summary.hasBio;
  const verification: GuideStep = {
    id: 'creator-verification', href: `/verify?profileId=${encodeURIComponent(profile.id)}`,
    done: summary.verificationStatus === 'VERIFIED', reviewStatus: summary.verificationStatus,
  };
  const hasTracks = summary.trackCount === null ? null : summary.trackCount > 0;
  const hasShows = summary.showCount === null ? null : summary.showCount > 0;

  if (role === 'VENUE') {
    return {
      role,
      wizardHref,
      steps: [
        { id: 'venue-about', href: editorHref(profile.id, 'about'), done: about },
        verification,
        { id: 'venue-details', href: editorHref(profile.id, 'eventinfo'), done: summary.hasVenueDetails },
        { id: 'venue-payouts', href: '/app/me/payouts?tab=settings', done: summary.payoutsReady },
        { id: 'venue-event', href: `/app/me/events/new?venue=${encodeURIComponent(profile.id)}`, done: hasShows },
        { id: 'venue-demand', href: '/app/me/booking', done: null },
        { id: 'venue-workspace', href: `/app/me/profiles?profile=${encodeURIComponent(profile.id)}&workspace=dashboard`, done: null },
      ],
    };
  }

  return {
    role,
    wizardHref,
    steps: [
      { id: 'artist-about', href: editorHref(profile.id, 'about'), done: about },
      verification,
      { id: 'artist-track', href: editorHref(profile.id, 'media'), done: hasTracks },
      { id: 'artist-payouts', href: '/app/me/payouts?tab=settings', done: summary.payoutMethodSet },
      { id: 'artist-show', href: `/app/me/events/new?artist=${encodeURIComponent(profile.id)}`, done: hasShows },
      { id: 'artist-workspace', href: `/app/me/profiles?profile=${encodeURIComponent(profile.id)}&workspace=dashboard`, done: null },
    ],
  };
}

/** How many measurable steps are done, out of how many can be. */
export function guideProgress(guide: Guide): { done: number; total: number } {
  const measurable = guide.steps.filter((step) => step.done !== null);
  return { done: measurable.filter((step) => step.done).length, total: measurable.length };
}

/**
 * The browser keys. "Don't show this again" is per device — it is a
 * convenience, not account state, and a member who ticks it on their phone and
 * then signs in on a laptop seeing it once more is the cheap direction to be
 * wrong in. Keyed by user id so a shared device does not hide it for the next
 * account. Unticked, it shows once per browser session, never on every page.
 */
export function guideHiddenKey(userId: string): string {
  return `ihype:getting-started:hidden:${userId}`;
}
export function guideSeenKey(userId: string): string {
  return `ihype:getting-started:seen:${userId}`;
}
/** `?guide=1` on any /app URL reopens the guide (the ME info row links it). */
export const GUIDE_OPEN_PARAM = 'guide';

/** A member deliberately chose a task from Welcome. Do not cover it with
 * another first-run overlay in this browser session; explicit guide still works. */
export const WELCOME_TASK_PARAM = 'fromWelcome';
export function welcomeActionPath(path: string): string {
  return path + (path.includes('?') ? '&' : '?') + WELCOME_TASK_PARAM + '=1';
}
