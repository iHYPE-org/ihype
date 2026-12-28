'use client';

import Link from 'next/link';
import { useEffect, useId, useState, type MouseEvent, type ReactNode } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { isPublicSiteEligible } from '@/lib/profile-site';
import { hasPlayableRelease, type ReadinessTrack } from '@/lib/creator-readiness';

type Draft = {
  id: string; slug: string; type: string; heroImage: string | null; avatarImage: string | null; logoImage: string | null;
  bio: string | null; capacity: number | null; addressLine1: string | null; city: string | null;
};
type SiteRead = {
  profile: { id: string; type: string; verificationStatus: string; discoverable: boolean };
  site: { published: boolean };
  content: { events: ({ kind: 'show'; slug: string } | { kind: 'tour' })[] } | null;
};

type Reading = SiteRead | 'loading' | 'failed';
export type ReadinessPanel = 'about' | 'appearance' | 'media' | 'eventinfo';

export function CreatorReadiness({ draft, tracks, mediaFailed, dirty, onEdit }: {
  draft: Draft; tracks: ReadinessTrack[] | null; mediaFailed: boolean; dirty: boolean;
  onEdit: (panel: ReadinessPanel) => void;
}) {
  const { t } = useI18n();
  const checklistId = useId();
  const [expanded, setExpanded] = useState(false);
  const [reading, setReading] = useState<Reading>('loading');
  const [attempt, setAttempt] = useState(0);
  // The site builder already performs these owner-gated reads and knows which
  // shows are approved/public. Fetch only when the owner expands the checklist,
  // not for every My Pages visit. Never guess publication from profile type.
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    setReading('loading');
    fetch(`/api/site-builder?profileId=${encodeURIComponent(draft.id)}`, { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : Promise.reject(new Error('site unavailable')))
      .then((body: SiteRead) => {
        if (body.profile?.id !== draft.id || body.profile.type !== draft.type || typeof body.site?.published !== 'boolean' ||
          typeof body.profile?.discoverable !== 'boolean' || typeof body.profile?.verificationStatus !== 'string') throw new Error('invalid site read');
        if (!controller.signal.aborted) setReading(body);
      })
      .catch(() => { if (!controller.signal.aborted) setReading('failed'); });
    return () => controller.abort();
  }, [draft.id, draft.type, expanded, attempt]);

  const unknown = reading === 'failed' ? t('creatorReadiness.unavailable', 'Could not check') : t('creatorReadiness.loading', 'Checking…');
  const added = t('creatorReadiness.added', 'Added');
  const missing = t('creatorReadiness.missing', 'Needs attention');
  const row = (key: string, label: string, state: string, complete: boolean, action?: (descriptionId: string) => ReactNode) => (
    <li className="creator-readiness-row" data-complete={complete}>
      <span className="creator-readiness-mark" aria-hidden="true">{complete ? '✓' : '○'}</span>
      <span className="creator-readiness-copy"><strong id={`${checklistId}-${key}`}>{label}</strong><span>{state}</span></span>
      {action?.(`${checklistId}-${key}`)}
    </li>
  );
  const edit = (panel: ReadinessPanel) => (descriptionId: string) => (
    <button aria-describedby={descriptionId} className="creator-readiness-action" onClick={() => onEdit(panel)} type="button">{t('creatorReadiness.edit', 'Edit')}</button>
  );
  const leave = (event: MouseEvent<HTMLAnchorElement>) => {
    if (dirty && !window.confirm(t('pagesHome.discardEdits', 'You have unsaved changes. Switch pages and discard them?'))) event.preventDefault();
  };
  const artist = draft.type === 'ARTIST';
  const artwork = Boolean(draft.heroImage && (draft.avatarImage || draft.logoImage));
  const bio = Boolean(draft.bio?.trim());
  const venueDetails = Boolean(draft.addressLine1?.trim() && draft.city?.trim() && (draft.capacity ?? 0) > 0);
  const track = tracks !== null && hasPlayableRelease(tracks);
  const actual = typeof reading === 'object' ? reading : null;
  const verified = actual?.profile.verificationStatus === 'VERIFIED';
  const upcoming = actual?.content && Array.isArray(actual.content.events)
    ? actual.content.events.some(event => event.kind === 'show') : null;
  const upcomingShow = Array.isArray(actual?.content?.events) ? actual.content.events.find(event => event.kind === 'show') : undefined;
  const publicWebsite = Boolean(actual?.site.published && isPublicSiteEligible(actual.profile));
  const websiteState = !actual ? unknown : [
    actual.site.published
      ? publicWebsite ? t('creatorReadiness.websitePublic', 'Published and public') : t('creatorReadiness.websiteNotVisible', 'Published but hidden')
      : t('creatorReadiness.websiteUnpublished', 'Not published'),
    !verified ? t('creatorReadiness.websiteIneligible', 'Verification required')
      : !actual.profile.discoverable ? t('creatorReadiness.websiteHidden', 'Public discovery is off') : null,
  ].filter(Boolean).join(' · ');
  const verifyState = !actual ? unknown : verified ? t('payoutSettingsPanel.verified', 'Verified')
    : actual.profile.verificationStatus === 'PENDING' ? t('gettingStarted.verificationPending', 'Your application is under review. Check its status here.')
      : actual.profile.verificationStatus === 'REJECTED' ? t('gettingStarted.verificationRejected', 'Your verification needs attention. Review the next steps here.')
        : t('pagesHome.notVerified', 'Not verified');

  return (
    <details className="profile-editor-panel creator-readiness" onToggle={event => { if (event.currentTarget.open) setReading('loading'); setExpanded(event.currentTarget.open); }}>
      <summary>{t('creatorReadiness.title', 'Page readiness')}</summary>
      <div className="creator-readiness-body">
        <p>{t('creatorReadiness.hint', 'A quick guide, not a publishing requirement. Artwork, bio and venue details reflect your draft; other checks reflect saved data.')}</p>
        <ul className="creator-readiness-list">
          {row('artwork', t('creatorReadiness.artwork', 'Cover and profile artwork'), artwork ? added : missing, artwork, edit('appearance'))}
          {row('bio', t('creatorReadiness.bio', 'Bio'), bio ? added : missing, bio, edit('about'))}
          {artist
            ? row('music', t('creatorReadiness.music', 'Playable release'), tracks === null ? (mediaFailed ? t('creatorReadiness.unavailable', 'Could not check') : t('creatorReadiness.loading', 'Checking…')) : track ? added : missing, track, edit('media'))
            : row('venue', t('creatorReadiness.venue', 'Venue address and capacity'), venueDetails ? added : missing, venueDetails, edit(!draft.addressLine1?.trim() || !draft.city?.trim() ? 'eventinfo' : 'about'))}
          {row('shows', t('creatorReadiness.shows', 'Approved upcoming show'), upcoming === null ? (actual ? t('creatorReadiness.unavailable', 'Could not check') : unknown) : upcoming ? added : missing, upcoming === true,
            (descriptionId) => upcomingShow?.kind === 'show' ? <Link aria-describedby={descriptionId} className="creator-readiness-action" href={`/app/shows/${encodeURIComponent(upcomingShow.slug)}`} onClick={leave}>{t('creatorReadiness.viewShow', 'View show')}</Link> : upcoming === false ? <Link aria-describedby={descriptionId} className="creator-readiness-action" href="/app/me/events/new" onClick={leave}>{t('creatorReadiness.addShow', 'Add show')}</Link> : undefined)}
          {row('verification', t('creatorReadiness.verification', 'Verification'), verifyState, verified,
            (descriptionId) => actual && !verified ? <Link aria-describedby={descriptionId} className="creator-readiness-action" href={`/app/me/${artist ? 'artists' : 'venues'}/${encodeURIComponent(draft.slug)}/onboarding`} onClick={leave}>{t('creatorReadiness.review', 'Review')}</Link> : undefined)}
          {row('website', t('creatorReadiness.website', 'Public website'), websiteState, publicWebsite,
            (descriptionId) => <Link aria-describedby={descriptionId} className="creator-readiness-action" href={`/app/me/sites/${encodeURIComponent(draft.id)}`} onClick={leave}>{t('creatorReadiness.edit', 'Edit')}</Link>)}
        </ul>
        {publicWebsite && <Link className="creator-readiness-action creator-readiness-preview" href={`/site/${encodeURIComponent(draft.slug)}`} onClick={leave}>{t('creatorReadiness.openPublic', 'Open public website')}</Link>}
        {(reading === 'failed' || (actual && upcoming === null)) && <button className="creator-readiness-action" onClick={() => setAttempt(value => value + 1)} type="button">{t('creatorReadiness.retry', 'Try again')}</button>}
      </div>
    </details>
  );
}
