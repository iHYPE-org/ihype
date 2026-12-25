'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { formatDoorTime } from '@/lib/format-locale';
import './night-out.css';

type SavedShow = { id: string; slug: string; title: string; startsAt: string; endsAt: string | null; timeZone: string | null; venueName: string | null; venueCity: string | null };

async function updateSaved(showId: string, saved: boolean) {
  const response = await fetch('/api/saved-shows', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ showId, saved }) });
  if (!response.ok) throw new Error('save failed');
  const result = await response.json();
  if (result.saved !== saved) throw new Error('save not confirmed');
}

export function NightOutSave({ showId }: { showId: string }) {
  const { t } = useI18n();
  const [saved, setSaved] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setSaved(null); setFailed(false);
    fetch('/api/saved-shows?showId=' + encodeURIComponent(showId), { cache: 'no-store', signal: controller.signal })
      .then(r => { if (!r.ok) throw new Error('read failed'); return r.json(); })
      .then(body => { if (typeof body.saved !== 'boolean') throw new Error('invalid response'); if (!controller.signal.aborted) setSaved(body.saved); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [showId, attempt]);
  async function change() {
    if (saved === null || busy) return;
    setBusy(true); setFailed(false);
    try { await updateSaved(showId, !saved); setSaved(!saved); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <div className="night-out-save">
    <button type="button" className="mmm-btn-ghost night-out-target" aria-pressed={saved ?? undefined} disabled={saved === null || busy} onClick={() => void change()}>
      {saved ? t('nightOut.saved', 'Saved') : t('nightOut.save', 'Save show')}
    </button>
    {saved === null && !failed && <span role="status">{t('nightOut.loading', 'Loading saved shows…')}</span>}
    {saved && <Link className="night-out-target" href="/app/tickets#saved-shows">{t('nightOut.view', 'View saved shows')}</Link>}
    {failed && <span role="status">{t('nightOut.failed', 'Could not update saved shows.')} <button type="button" className="night-out-target" onClick={() => setAttempt(n => n + 1)}>{t('nightOut.retry', 'Try again')}</button></span>}
  </div>;
}

export function NightOutPlanner() {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [shows, setShows] = useState<SavedShow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => { if (location.hash === '#saved-shows') setOpen(true); }, []);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setShows(null); setFailed(false);
    fetch('/api/saved-shows', { cache: 'no-store', signal: controller.signal })
      .then(r => { if (!r.ok) throw new Error('read failed'); return r.json(); })
      .then(body => { if (!Array.isArray(body.shows)) throw new Error('invalid response'); if (!controller.signal.aborted) setShows(body.shows); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [open, attempt]);
  async function remove(id: string) {
    setBusy(id); setFailed(false);
    try { await updateSaved(id, false); setShows(rows => rows?.filter(row => row.id !== id) ?? null); }
    catch { setFailed(true); }
    finally { setBusy(null); }
  }
  return <details id="saved-shows" className="night-out-planner" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="night-out-target">{t('nightOut.title', 'Plan a night out')} · {t('nightOut.view', 'View saved shows')}</summary>
    <p>{t('nightOut.private', 'Private plans, not RSVPs or purchased tickets. Only upcoming public shows appear.')}</p>
    {failed && <p role="status">{t('nightOut.failed', 'Could not update saved shows.')} <button type="button" className="night-out-target" onClick={() => setAttempt(n => n + 1)}>{t('nightOut.retry', 'Try again')}</button></p>}
    {!failed && shows === null && <p role="status">{t('nightOut.loading', 'Loading saved shows…')}</p>}
    {shows?.length === 0 && <p>{t('nightOut.empty', 'Save a show on the map to start your plans.')} <Link className="night-out-target" href="/app/map">{t('nightOut.map', 'Open map')}</Link></p>}
    {shows && shows.length > 0 && <ul>{shows.map(show => <li key={show.id}>
      <Link className="night-out-target" href={`/app/shows/${encodeURIComponent(show.slug)}`}>{show.title}</Link>
      <div>{formatDoorTime(locale, show.startsAt, show.timeZone)} · {[show.venueName, show.venueCity].filter(Boolean).join(', ')}</div>
      <div className="night-out-actions">
        <a className="mmm-btn-ghost night-out-target" download="ihype-show.ics" href={'/api/saved-shows?calendar=' + encodeURIComponent(show.id)}>{t('nightOut.calendar', 'Calendar file')}</a>
        <button className="mmm-btn-ghost night-out-target" disabled={busy !== null} type="button" onClick={() => void remove(show.id)}>{t('nightOut.remove', 'Remove')}</button>
      </div>
    </li>)}</ul>}
    {shows && shows.length > 0 && <p>{t('nightOut.calendarHelp', 'Open the calendar file on your phone to add the event. Check the show for changes before leaving.')}</p>}
  </details>;
}
