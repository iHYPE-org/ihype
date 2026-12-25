'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import { useI18n } from '@/components/I18nProvider';
import { formatDoorTime } from '@/lib/format-locale';
import './night-out.css';

type SavedShow = { id: string; slug: string; title: string; startsAt: string; endsAt: string | null; timeZone: string | null; venueName: string | null; venueCity: string | null };

const viewerKey = 'ihype-night-out-viewer';
function useNightOutViewer() {
  const { data: session, status } = useSession();
  const id = status === 'authenticated' ? session?.user?.id ?? null : null;
  const [viewer, setViewer] = useState<string | null>(null);
  useEffect(() => {
    setViewer(id);
    if (!id) return;
    try { localStorage.setItem(viewerKey, id); } catch { /* storage disabled */ }
    const onStorage = (event: StorageEvent) => { if (event.key === viewerKey && event.newValue !== id) setViewer(null); };
    const invalid = (event: Event) => { if ((event as CustomEvent<string>).detail === id) setViewer(null); };
    window.addEventListener('storage', onStorage);
    window.addEventListener('ihype-night-out-invalid', invalid);
    return () => { window.removeEventListener('storage', onStorage); window.removeEventListener('ihype-night-out-invalid', invalid); };
  }, [id]);
  return viewer === id ? viewer : null;
}
function viewerHeaders(viewer: string) { return { 'x-ihype-saved-viewer': viewer }; }
function checkResponse(response: Response, viewer: string) {
  if (response.status === 401 || response.status === 403) window.dispatchEvent(new CustomEvent('ihype-night-out-invalid', { detail: viewer }));
  if (!response.ok) throw new Error('saved show request failed');
  return response;
}

async function updateSaved(viewer: string, showId: string, saved: boolean) {
  const response = await fetch('/api/saved-shows', { method: 'PUT', headers: { 'Content-Type': 'application/json', ...viewerHeaders(viewer) }, body: JSON.stringify({ showId, saved }) });
  checkResponse(response, viewer);
  const result = await response.json();
  if (result.saved !== saved) throw new Error('save not confirmed');
}

export function NightOutSave({ showId }: { showId: string }) {
  const viewer = useNightOutViewer();
  return viewer ? <NightOutSaveContent key={viewer + ':' + showId} viewer={viewer} showId={showId} /> : null;
}
function NightOutSaveContent({ viewer, showId }: { viewer: string; showId: string }) {
  const { t } = useI18n();
  const [saved, setSaved] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setSaved(null); setFailed(false);
    fetch('/api/saved-shows?showId=' + encodeURIComponent(showId), { cache: 'no-store', signal: controller.signal, headers: viewerHeaders(viewer) })
      .then(r => { return checkResponse(r, viewer).json(); })
      .then(body => { if (typeof body.saved !== 'boolean') throw new Error('invalid response'); if (!controller.signal.aborted) setSaved(body.saved); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [viewer, showId, attempt]);
  async function change() {
    if (saved === null || busy) return;
    setBusy(true); setFailed(false);
    try { await updateSaved(viewer, showId, !saved); setSaved(!saved); }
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
  const viewer = useNightOutViewer();
  return viewer ? <NightOutPlannerContent key={viewer} viewer={viewer} /> : null;
}
function NightOutPlannerContent({ viewer }: { viewer: string }) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const [shows, setShows] = useState<SavedShow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => { if (location.hash === '#saved-shows') setOpen(true); }, []);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setShows(null); setFailed(false);
    fetch('/api/saved-shows', { cache: 'no-store', signal: controller.signal, headers: viewerHeaders(viewer) })
      .then(r => { return checkResponse(r, viewer).json(); })
      .then(body => { if (!Array.isArray(body.shows)) throw new Error('invalid response'); if (!controller.signal.aborted) setShows(body.shows); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [viewer, open, attempt]);
  async function remove(id: string) {
    setBusy(id); setFailed(false);
    try { await updateSaved(viewer, id, false); setShows(rows => rows?.filter(row => row.id !== id) ?? null); }
    catch { setFailed(true); }
    finally { setBusy(null); }
  }
  async function download(id: string) {
    setBusy(id); setFailed(false);
    try {
      const response = await fetch('/api/saved-shows?calendar=' + encodeURIComponent(id), { headers: viewerHeaders(viewer), cache: 'no-store' });
      checkResponse(response, viewer);
      if (!response.headers.get('content-type')?.startsWith('text/calendar')) throw new Error('calendar unavailable');
      const blob = await response.blob();
      if (!active.current) return;
      let current: string | null = viewer;
      try { current = localStorage.getItem(viewerKey); } catch { /* storage unavailable; active authenticated component is still required */ }
      if (current !== viewer) { setFailed(true); return; }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a'); link.href = url; link.download = 'ihype-show.ics'; document.body.append(link); link.click(); link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch { setFailed(true); }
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
        <button type="button" className="mmm-btn-ghost night-out-target" disabled={busy !== null} onClick={() => void download(show.id)}>{t('nightOut.calendar', 'Calendar file')}</button>
        <button className="mmm-btn-ghost night-out-target" disabled={busy !== null} type="button" onClick={() => void remove(show.id)}>{t('nightOut.remove', 'Remove')}</button>
      </div>
    </li>)}</ul>}
    {shows && shows.length > 0 && <p>{t('nightOut.calendarHelp', 'Open the calendar file on your phone to add the event. Check the show for changes before leaving.')}</p>}
  </details>;
}
