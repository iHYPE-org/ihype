'use client';

import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '@/components/I18nProvider';
import {
  GUIDE_OPEN_PARAM,
  WELCOME_TASK_PARAM,
  guideSeenKey,
  guideHiddenKey,
  guideProgress,
  type Guide,
  type GuideRole,
  type GuideStep,
  type NamedGuide,
} from '@/lib/getting-started';
import './getting-started-guide.css';

type T = ReturnType<typeof useI18n>['t'];

/** Every step's words, as literal t() calls so the extractor can see them. */
function stepCopy(t: T, step: GuideStep): { title: string; body: string } {
  switch (step.id) {
    case 'creator-verification': return {
      title: t('gettingStarted.verificationTitle', 'Verify your page'),
      body: step.reviewStatus === 'PENDING'
        ? t('gettingStarted.verificationPending', 'Your application is under review. Check its status here.')
        : step.reviewStatus === 'REJECTED'
          ? t('gettingStarted.verificationRejected', 'Your verification needs attention. Review the next steps here.')
          : step.reviewStatus === 'VERIFIED'
            ? t('gettingStarted.verificationVerified', 'Your page ownership is verified.')
            : t('gettingStarted.verificationBody', 'Confirm ownership of your page and submit details for review.'),
    };
    case 'advertiser-dashboard': return {
      title: t('gettingStarted.advertiserDashboardTitle', 'Manage your campaigns'),
      body: t('gettingStarted.advertiserDashboardBody', "Review campaign status, confirmed delivery and billing. Radio ads are labeled and counted when audio actually plays. Buying a campaign is optional."),
    };
    case 'advertiser-terms': return {
      title: t('gettingStarted.advertiserTermsTitle', 'Read the terms and privacy policy'),
      body: t('gettingStarted.advertiserTermsBody', 'Understand the platform rules and how your data is handled.'),
    };
    case 'artist-about': return {
      title: t('gettingStarted.artistAboutTitle', 'Add a photo and a short bio'),
      body: t('gettingStarted.artistAboutBody', "Add a photo and bio. Preview the site made from your profile, tap a section to edit its draft, then explicitly publish when ready."),
    };
    case 'artist-track': return {
      title: t('gettingStarted.artistTrackTitle', 'Upload a track'),
      body: t('gettingStarted.artistTrackBody', 'MP3, AAC, WAV or FLAC. Release it now or pick a date. Every upload is checked for copyright.'),
    };
    case 'artist-payouts': return {
      title: t('gettingStarted.artistPayoutMethodTitle', 'Add where you get paid'),
      body: t('gettingStarted.artistPayoutMethodBody', 'Venues pay you directly after each show, under the split you sign. Tell them how — bank transfer, check or a payment app. No Stripe needed.'),
    };
    case 'artist-show': return {
      title: t('gettingStarted.artistShowTitle', 'Add a show'),
      body: t('gettingStarted.artistShowBody', "From your profile Dashboard or Tour / events, create an event or request a venue. Private drafts stay separate. Review and sign the split; download your signed copy and check delivery status."),
    };
    case 'venue-about': return {
      title: t('gettingStarted.venueAboutTitle', 'Add your logo and a short description'),
      body: t('gettingStarted.venueAboutBody', "Add a logo and description. Preview the site made from your profile, tap a section to edit its draft, then explicitly publish when ready."),
    };
    case 'venue-details': return {
      title: t('gettingStarted.venueDetailsTitle', 'Add your address and capacity'),
      body: t('gettingStarted.venueDetailsBody', 'Your address puts you on the map. Capacity and your ticket tax rate live in the same section.'),
    };
    case 'venue-payouts': return {
      title: t('gettingStarted.venuePayoutsTitle', 'Set up Stripe'),
      body: t('gettingStarted.venuePayoutsBody', 'Required before you can sell a ticket: you are the seller on every sale. Read the money terms first.'),
    };
    case 'venue-event': return {
      title: t('gettingStarted.venueEventTitle', 'Publish your first event'),
      body: t('gettingStarted.venueEventBodyAgreement', "Use Dashboard or Tour / events to create an event. Private drafts stay separate. Review and sign each act’s split before ticket sales; check copy status and assign door staff for that event. Authorized door staff can prepare an offline list; admissions are provisional until synced."),
    };
    case 'venue-demand': return {
      title: t('gettingStarted.venueDemandTitle', 'See who fans want you to book'),
      body: t('gettingStarted.venueDemandBody', 'Fans ask venues for acts. Your booking page ranks them by how many asked and how close they are.'),
    };
    case 'fan-listen': return {
      title: t('gettingStarted.fanListenTitle', 'Find music'),
      body: t('gettingStarted.fanListenBody', "In Listen, play local music, start Artist radio or search and open your library. Tap the player for artwork, lyrics and Up next. Radio ads are labeled. Saved queues belong to your account; restored playback stays paused. Data-saving is in Me → Settings. Discover highlights recent releases, nearby shows and followed artists with no automatic playback."),
    };
    case 'fan-map': return {
      title: t('gettingStarted.fanMapTitle', 'Find shows near you'),
      body: t('gettingStarted.fanMapBody', "Open Map for events, choose a date or pin. Listen also shows Tonight’s shows when available. Save a show or open its calendar file; location is optional."),
    };
    case 'fan-hype': return {
      title: t('gettingStarted.fanHypeTitle', 'HYPE the artists you back'),
      body: t('gettingStarted.fanHypeBody', 'HYPE artists you support so venues can see demand, or ask a venue to book an act. Artist, venue and show share links point to that content. Use Share in the player for eligible tracks.'),
    };
    case 'fan-share': return {
      title: t('gettingStarted.fanShareTitle', 'Invite friends with your HYPE link'),
      body: t('gettingStarted.fanShareBody', 'In Me, use your HYPE sharing tile when available. Eligible signups can earn HYPE and eligible ticket referrals are credited, not paid. This is your personal invite, not a content link.'),
    };
    case 'artist-workspace': return {
      title: t('gettingStarted.creatorWorkspaceTitle', 'Explore your profile workspace'),
      body: t('gettingStarted.artistWorkspaceBody', 'Me → Profiles: select your owned page. Swipe the section rail: Dashboard, About, Stats & analytics, Media, Tour / events, Page creator and Press kit. Dashboard has quick actions; your last owned page and section can resume on this device.'),
    };
    case 'venue-workspace': return {
      title: t('gettingStarted.creatorWorkspaceTitle', 'Explore your profile workspace'),
      body: t('gettingStarted.venueWorkspaceBody', 'Me → Profiles: select your owned page. Swipe the section rail: Dashboard, About, Stats & analytics, Media, Tour / events and Page creator. Dashboard has quick actions; your last owned page and section can resume on this device.'),
    };
    case 'fan-quiz': return {
      title: t('gettingStarted.fanQuizTitle', 'Try music trivia'),
      body: t('gettingStarted.fanQuizBody', 'Play a quiz and share your score if you choose. Quiz alerts are optional in Me → Settings → Notifications.'),
    };
    case 'fan-experience': return {
      title: t('gettingStarted.fanExperienceTitle', 'Make iHYPE yours'),
      body: t('gettingStarted.fanExperienceBody', 'Explore appearance presets and simplify navigation in Me → Settings. You can always restore the original layout. Open Notifications below Fan stats, or tap the red star next to Me when new notifications arrive.'),
    };
    case 'fan-tickets': return {
      title: t('gettingStarted.fanTicketsTitle', 'Keep your tickets here'),
      body: t('gettingStarted.fanTicketsBody', "Open Tickets for saved shows and calendar files. For admission, download your ticket while online before going to the door."),
    };
  }
}

function roleLabel(t: T, role: GuideRole): string {
  switch (role) {
    case 'ARTIST': return t('verifyPage.typeArtist', 'Artist');
    case 'VENUE': return t('verifyPage.typeVenue', 'Venue');
    case 'ADVERTISER': return t('advertiseDashboardPage.roleBadge', 'Advertiser');
    case 'FAN': return t('welcomePage.roleFan', 'Fan');
  }
}

function readStorage(store: 'local' | 'session', key: string): string | null {
  try {
    return (store === 'local' ? window.localStorage : window.sessionStorage).getItem(key);
  } catch {
    return null;
  }
}
function writeStorage(store: 'local' | 'session', key: string, value: string | null) {
  try {
    const target = store === 'local' ? window.localStorage : window.sessionStorage;
    if (value === null) target.removeItem(key);
    else target.setItem(key, value);
  } catch {
    // Private windows and blocked storage: the guide simply shows again.
  }
}

/**
 * The quick-start popup (the owner asked for "a how-to use this app basic
 * step-by-step for new users … with a don't show this next time thing,
 * especially for artists/venues who we need to be quick to add their info").
 *
 * Shows once per browser session until "Don't show this again" is ticked, and
 * reopens from ME → Info → "How to use iHYPE" (`?guide=1`). Each creator step
 * links straight into the editor section where that information is entered,
 * and ticks itself off from the database, so the list doubles as a to-do.
 *
 * It fetches only when it is about to open, never in front of a pane.
 */
export function MmmGettingStarted({ suspended = false }: { suspended?: boolean } = {}) {
  const { t } = useI18n();
  const { data: session } = useSession();
  const userId = session?.user?.id ?? null;
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();
  const forced = searchParams.get(GUIDE_OPEN_PARAM) === '1';
  const fromWelcome = searchParams.get(WELCOME_TASK_PARAM) === '1';

  const [open, setOpen] = useState(false);
  const [guides, setGuides] = useState<NamedGuide[]>([]);
  const [selectedRole, setSelectedRole] = useState<GuideRole | null>(null);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const guide = guides.find((entry) => entry.guide.role === selectedRole)?.guide ?? guides[0]?.guide ?? null;
  // A late first-run response must not open a second portal while the
  // immersive player owns focus. Keep the same account's guide queued.
  const visible = open && openFor === userId && Boolean(userId) && !suspended;
  const [failed, setFailed] = useState(false);
  const [hideNextTime, setHideNextTime] = useState(false);
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setOpen(false);
    setGuides([]);
    setSelectedRole(null);
    setOpenFor(null);
    if (!userId) return;
    const seenKey = guideSeenKey(userId);
    const hidden = readStorage('local', guideHiddenKey(userId)) === '1';
    if (!forced) {
      if (fromWelcome) { writeStorage('session', seenKey, '1'); return; }
      if (hidden || readStorage('session', seenKey) === '1') return;
      // An automated browser is not a new member. Every browser spec and both
      // layout instruments (measure:layout, the tap census) start as a fresh
      // account, and a dialog over the pane would have them all testing and
      // measuring the guide. `?guide=1` still opens it, which is how its own
      // e2e reaches it.
      if (navigator.webdriver) return;
    }
    setHideNextTime(hidden);
    let cancelled = false;
    setFailed(false);
    fetch('/api/me/getting-started', { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { guide?: Guide; name?: string | null; guides?: NamedGuide[] };
        if (!body.guide) throw new Error('no guide');
        if (!cancelled) {
          setGuides(body.guides?.length ? body.guides : [{ guide: body.guide, name: body.name ?? null }]);
          setSelectedRole(body.guide.role);
          setOpenFor(userId);
          setOpen(true);
        }
      })
      .catch(() => {
        // Opened on request: say it failed. Opened automatically: stay quiet,
        // and let the next session try again.
        if (cancelled) return;
        if (forced) { setFailed(true); setOpenFor(userId); setOpen(true); }
        else writeStorage('session', seenKey, null);
      });
    return () => { cancelled = true; };
  }, [userId, forced, fromWelcome]);

  // Seen means actually presented, not merely fetched while another
  // modal was on screen. Preserve per-account dismissal.
  useEffect(() => {
    if (visible && userId) writeStorage('session', guideSeenKey(userId), '1');
  }, [visible, userId]);

  const dismiss = useCallback((clearParam: boolean) => {
    if (userId) writeStorage('local', guideHiddenKey(userId), hideNextTime ? '1' : null);
    setOpen(false);
    if (forced && clearParam) {
      const next = new URLSearchParams(searchParams.toString());
      next.delete(GUIDE_OPEN_PARAM);
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    }
  }, [userId, hideNextTime, forced, searchParams, pathname, router]);

  const close = useCallback(() => dismiss(true), [dismiss]);
  // The destination itself removes ?guide=1. Do not race Link navigation with
  // a replace of the old page's URL (especially verification outside the shell).
  const followStep = useCallback(() => dismiss(false), [dismiss]);
  const closeRef = useRef(close);
  useEffect(() => { closeRef.current = close; }, [close]);

  useEffect(() => {
    if (!visible) return;
    // A guide deferred by the player opens just as its close button unmounts.
    // In that case return to the still-mounted mini-player opener on dismissal.
    const restore = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement : document.querySelector<HTMLElement>('.mmm-mini-open');
    const dialog = dialogRef.current;
    // Focus the dialog without moving focus again on a checkbox or role change.
    dialog?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); closeRef.current(); return; }
      if (event.key !== 'Tab' || !dialog) return;
      const items = Array.from(dialog.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]'));
      const first = items[0];
      const last = items[items.length - 1];
      if (!first || !last) { event.preventDefault(); dialog.focus(); return; }
      const current = document.activeElement;
      if (!dialog.contains(current) || current === dialog || (event.shiftKey ? current === first : current === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      restore?.focus?.();
    };
  }, [visible]);

  if (!visible) return null;

  const progress = guide ? guideProgress(guide) : null;
  // A guide that failed to load has no role: its heading is neutral, so the
  // failure never wears the fan guide's title over a creator's screen.
  const heading = failed || !guide
    ? t('gettingStarted.headingFailed', 'Getting started')
    : guide.role === 'VENUE'
      ? t('gettingStarted.headingVenue', 'Get your venue ready')
      : guide.role === 'ARTIST'
        ? t('gettingStarted.headingArtist', 'Get your artist page ready')
        : guide.role === 'ADVERTISER'
          ? t('gettingStarted.headingAdvertiser', 'Your advertiser guide')
          : t('gettingStarted.headingFan', 'How iHYPE works');
  const lede = guide?.role === 'VENUE' || guide?.role === 'ARTIST'
    ? t('gettingStarted.ledeCreator', 'A few minutes each. Tap a step to go straight to it. Steps tick off as you finish them.')
    : guide?.role === 'ADVERTISER'
      ? t('gettingStarted.ledeAdvertiser', 'Start with these two resources. You can explore without creating a campaign.')
      : t('gettingStarted.ledeFan', 'Pick a tip to explore. You can come back to this guide any time.');

  // Portalled to <body>: `.mmm-frame` is its own stacking context, so a dialog
  // rendered inside it sits under the site header whatever its z-index.
  return createPortal(
    <>
      <button
        aria-label={t('gettingStarted.close', 'Close the guide')}
        className="mmm-guide-scrim"
        onClick={close}
        tabIndex={-1}
        type="button"
      />
      <div aria-labelledby="mmm-guide-title" aria-modal="true" className="mmm-guide" ref={dialogRef} role="dialog" tabIndex={-1}>
        <div className="mmm-guide-head">
          <h2 className="mmm-guide-title" id="mmm-guide-title">{heading}</h2>
          <button aria-label={t('gettingStarted.close', 'Close the guide')} className="mmm-guide-x" onClick={close} type="button">✕</button>
        </div>

        {failed || !guide ? (
          <p className="mmm-guide-lede">{t('gettingStarted.failed', 'The guide could not be loaded. Try again in a moment.')}</p>
        ) : (
          <>
            {guides.length > 1 && (
              <label className="mmm-guide-role-label">
                <span>{t('gettingStarted.chooseRole', 'Guide for')}</span>
                <select
                  className="mmm-guide-role-select"
                  value={guide.role}
                  onChange={(event) => {
                    const role = event.target.value;
                    if (guides.some((entry) => entry.guide.role === role)) setSelectedRole(role as GuideRole);
                  }}
                >
                  {guides.map((entry) => (
                    <option key={entry.guide.role} value={entry.guide.role}>
                      {roleLabel(t, entry.guide.role)}{entry.name ? ` · ${entry.name}` : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <p className="mmm-guide-lede">{lede}</p>
            {progress && progress.total > 0 && (
              <p className="mmm-guide-progress">
                {t('gettingStarted.progress', '{done} of {total} done')
                  .replace('{done}', String(progress.done))
                  .replace('{total}', String(progress.total))}
              </p>
            )}
            <ol className="mmm-guide-steps">
              {guide.steps.map((step, index) => {
                const copy = stepCopy(t, step);
                return (
                  <li key={step.id}>
                    <Link className="mmm-guide-step" data-done={step.done ? 'true' : undefined} href={step.href} onClick={followStep}>
                      <span aria-hidden="true" className="mmm-guide-mark">{step.done ? '✓' : index + 1}</span>
                      <span className="mmm-guide-text">
                        <span className="mmm-guide-step-title">
                          {copy.title}
                          {step.done && <span className="mmm-guide-sr">{t('gettingStarted.doneSuffix', ' (done)')}</span>}
                        </span>
                        <span className="mmm-guide-step-body">{copy.body}</span>
                      </span>
                      <span aria-hidden="true" className="mmm-guide-chevron">›</span>
                    </Link>
                  </li>
                );
              })}
            </ol>
            <div className="mmm-guide-reopen">
              <Link href="/app/me/info/community" onClick={followStep}>{t('mmmCommunityPage.title', 'Community roadmap')}</Link>
              <p>{t('mmmCommunityPage.lede', 'Share a recommendation privately and vote on the community’s reviewed quarterly priorities.')}</p>
            </div>
            {guide.wizardHref && (
              <Link className="mmm-btn-primary mmm-guide-wizard" href={guide.wizardHref} onClick={followStep}>
                {t('gettingStarted.wizard', 'Or do it all in the guided setup')}
              </Link>
            )}
          </>
        )}

        <p className="mmm-guide-reopen">{t('gettingStarted.reopen', 'You can open this again from Me → Info → How to use iHYPE.')}</p>
        <div className="mmm-guide-foot">
          <label className="mmm-guide-hide">
            <input checked={hideNextTime} onChange={(event) => setHideNextTime(event.target.checked)} type="checkbox" />
            <span>{t('gettingStarted.dontShow', "Don't show this again")}</span>
          </label>
          <button className="mmm-btn-ghost" onClick={close} type="button">{t('gettingStarted.gotIt', 'Got it')}</button>
        </div>
      </div>
    </>,
    document.body,
  );
}
