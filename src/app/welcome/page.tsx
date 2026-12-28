import { redirect } from 'next/navigation';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import Link from 'next/link';
import type { Metadata } from 'next';
import { getServerT } from '@/lib/i18n/server';
import { welcomeActionPath } from '@/lib/getting-started';

export const metadata: Metadata = {
  title: 'Welcome',
  robots: { index: false, follow: false },
};

export default async function WelcomePage() {
  const session = await auth();
  if (!session?.user?.id) redirect('/register');
  const t = await getServerT();
  const userId = session.user.id;
  // A fan can own several pages later. Never choose a creator's task based
  // solely on the first profile, or accept another account's profile via URL.
  const [profiles, advertiser] = await Promise.all([
    db.profile.findMany({
      where: { ownerId: userId, type: { in: ['ARTIST', 'VENUE'] } },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, type: true, verificationStatus: true },
    }),
    db.advertiserAccount.findUnique({ where: { userId }, select: { id: true } }),
  ]);
  const displayName = session.user.name?.trim() || t('welcomePage.fallbackName', 'Your account');

  return (
    <div className="welcome-body">
      <div className="welcome-card">
        <h1 className="welcome-heading">{t('welcomePage.heading', "You're in.")}</h1>
        <p className="welcome-name">{displayName}</p>
        <p className="welcome-sub">{t('welcomePage.subFan', 'Listen to local music or discover a new artist. Your location is optional.')}</p>
        {!profiles.length && !advertiser && <Link className="welcome-primary" href={welcomeActionPath('/app/music/discover')}>{t('welcomePage.ctaFan', 'Start listening →')}</Link>}
        <div className="welcome-tasks">
          {profiles.map(profile => {
            const id = encodeURIComponent(profile.id);
            const verified = profile.verificationStatus === 'VERIFIED';
            const pending = profile.verificationStatus === 'PENDING';
            const artist = profile.type === 'ARTIST';
            const review = pending
              ? t('gettingStarted.verificationPending', 'Your application is under review. Check its status here.')
              : profile.verificationStatus === 'REJECTED'
                ? t('gettingStarted.verificationRejected', 'Your verification needs attention. Review the next steps here.')
                : verified
                  ? t('gettingStarted.verificationVerified', 'Your page ownership is verified.')
                  : t('gettingStarted.verificationBody', 'Confirm ownership of your page and submit details for review.');
            return (
              <section className="welcome-task" key={profile.id} aria-label={profile.name}>
                <div className="welcome-role">{artist ? t('welcomePage.roleArtist', 'Artist') : t('welcomePage.roleVenue', 'Venue')}</div>
                <h2>{profile.name}</h2>
                <p>{review}</p>
                {!verified && <Link className="welcome-action" href={`/verify?profileId=${id}`}>{t('gettingStarted.verificationTitle', 'Verify your page')}</Link>}
                {artist ? (verified || pending) && <>
                  <Link className="welcome-action" href={welcomeActionPath(`/app/me/profiles?profile=${id}&editor=media`)}>{t('gettingStarted.artistTrackTitle', 'Upload a track')}</Link>
                  <p>{t('gettingStarted.artistTrackBody', 'MP3, AAC, WAV or FLAC. Release it now or pick a date. Every upload is checked for copyright.')}</p>
                </> : <Link className="welcome-action" href={welcomeActionPath(`/app/me/events/new?venue=${id}`)}>{t('artistOnboardingWizard.createEvent', 'Create an event →')}</Link>}
                <Link className="welcome-action" href={welcomeActionPath(`/app/me/profiles?profile=${id}&workspace=dashboard`)}>{t('gettingStarted.creatorWorkspaceTitle', 'Explore your profile workspace')}</Link>
              </section>
            );
          })}
          {advertiser && <Link className="welcome-action" href={welcomeActionPath('/app/me/advertising')}>{t('gettingStarted.advertiserDashboardTitle', 'Manage your campaigns')}</Link>}
          {!profiles.length && !advertiser && <Link className="welcome-action" href={welcomeActionPath('/app/me/profiles')}>{t('payoutSettingsPanel.createProfile', 'Create a profile →')}</Link>}
        </div>
        {(profiles.length > 0 || advertiser) && <Link className="welcome-action" href={welcomeActionPath('/app/music/discover')}>{t('welcomePage.ctaFan', 'Start listening →')}</Link>}
        <Link className="welcome-action" href={welcomeActionPath('/app/map?layer=events')}>{t('gettingStarted.fanMapTitle', 'Find shows near you')}</Link>
        <Link className="welcome-action" href="/app/music/discover?guide=1">{t('gettingStarted.headingFailed', 'Getting started')}</Link>
      </div>
      <style>{`
        body:has(.welcome-body) .adaptive-site-header,
        body:has(.welcome-body) .site-dock { display: none; }
        .welcome-body { min-height: 100vh; padding: 24px; display: flex; justify-content: center; align-items: flex-start; background: var(--bg); }
        .welcome-card { width: 100%; max-width: 480px; min-width: 0; text-align: center; overflow-wrap: anywhere; padding-block: 24px; }
        .welcome-heading { font-family: var(--f-d); font-size: clamp(32px, 7vw, 48px); font-weight: 800; line-height: 1.1; margin: 0; color: var(--ink); }
        .welcome-name { font-weight: 700; color: var(--ink); margin: 12px 0 0; }
        .welcome-sub { color: var(--ink-a70); line-height: 1.55; margin: 12px 0 24px; }
        .welcome-primary, .welcome-action { display: flex; align-items: center; justify-content: center; min-height: 48px; box-sizing: border-box; padding: 8px 16px; border-radius: var(--radius-md); text-decoration: none; font-size: 1rem; font-weight: 700; }
        .welcome-primary { background: var(--accent); color: var(--ink-on-accent); }
        .welcome-action { color: var(--ink); }
        .welcome-tasks { margin: 12px 0; display: grid; gap: 8px; }
        .welcome-task { border: 1px solid var(--line); border-radius: var(--radius-md); background: var(--bg2); padding: 16px; text-align: start; min-width: 0; }
        .welcome-role { color: var(--ink-a70); font-size: .9375rem; }
        .welcome-task h2 { margin: 4px 0; font-size: 1.125rem; color: var(--ink); }
        .welcome-task p { margin: 4px 0; font-size: .9375rem; line-height: 1.5; color: var(--ink-a70); }
        .welcome-task .welcome-action { justify-content: flex-start; padding-inline: 0; }
      `}</style>
    </div>
  );
}
