import type { Metadata } from 'next';
import Link from 'next/link';
import { getServerT } from '@/lib/i18n/server';

export const metadata: Metadata = { title: 'Our mission', description: 'Why iHYPE is building a stronger future for local music, together with fans, artists, and venues.' };

export default async function MissionPage() {
  const t = await getServerT();
  return (
      <article className="public-mission">
        <p className="public-mission-eyebrow">{t('publicMission.eyebrow', 'Our mission')}</p>
        <h1>{t('publicMission.headline', 'Local music deserves a bigger stage.')}</h1>
        <p className="public-mission-lead">{t('publicMission.lead', 'Every great scene starts with people who care: the artist creating something new, the venue opening its doors, and the fan who brings a friend. iHYPE exists to help those connections happen more often.')}</p>
        <section><h2>{t('publicMission.sceneTitle', 'For the scene')}</h2><p>{t('publicMission.sceneBody', 'Local music makes a place feel like home. It gives neighbors a reason to gather, new voices a place to be heard, and the next generation something to build on. But too many great acts and shows stay hidden in a crowded feed. We want discovering what is happening nearby to feel simple, exciting, and worth sharing.')}</p></section>
        <Link className="public-mission-cta unified-search-entry" href="/find-music">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="10.5" cy="10.5" r="6.5" /><path d="M16 16l5 5" /></svg>
          {t('unifiedSearch.title', 'Find local music')}
        </Link>
        <section><h2>{t('publicMission.artistsTitle', 'For the artists')}</h2><p>{t('publicMission.artistsBody', 'Making music takes more than talent. It takes time, courage, resources, and people willing to listen. iHYPE helps artists share their work, connect with listeners, and show venues the local support they are building. A HYPE is a small action with a real purpose: helping a community make its enthusiasm visible.')}</p></section>
        <section><h2>{t('publicMission.venuesTitle', 'For the venues')}</h2><p>{t('publicMission.venuesBody', 'Venues take a chance on artists and create the spaces where a song becomes a shared memory. They need ways to find talent, understand what their community wants, and fill rooms with people who care. iHYPE brings artists, fans, and venues closer together so more local shows can find their audience.')}</p></section>
        <section><h2>{t('publicMission.fansTitle', 'For everyone who loves music')}</h2><p>{t('publicMission.fansBody', 'You do not have to be onstage to change a scene. Listen to a local artist. HYPE what moves you. Share a discovery, bring a friend to a show, and help someone else find their new favorite. Those moments add up: more attention for artists, more energy in venues, and more music in the places we call home.')}</p></section>
        <section><h2>{t('publicMission.promiseTitle', 'Built for the community')}</h2><p>{t('publicMission.promiseBody', 'iHYPE began in Portland, Maine, with a belief that every local scene deserves a chance to thrive. We are a nonprofit, and iHYPE is free for fans, artists, and venues. Our paid service is music-related, radio-style advertising. We are building with communities, one discovery and one connection at a time.')}</p></section>
        <div className="public-mission-action"><h2>{t('publicMission.actionTitle', 'Be part of what happens next.')}</h2><p>{t('publicMission.actionBody', 'Your scene is already out there. Help more people hear it.')}</p><Link className="public-mission-cta" href="/register">{t('headerAuthLinks.joinFree', 'Join free')}</Link></div>
      </article>
  );
}
