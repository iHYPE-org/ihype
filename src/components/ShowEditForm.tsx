'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/components/I18nProvider';
import { wallClockCandidates, wallClockInZone } from '@/lib/zoned-time';
import { formatDoorTime, isValidTimeZone } from '@/lib/format-locale';

/**
 * The one place an organiser can correct a show after it exists.
 *
 * `PATCH /api/shows/[showId]` has accepted a title, a description and a start
 * time since the show model was written, and until 2026-09-14 nothing called
 * it: the event creator has no edit mode, and no dashboard, pane or page drew
 * an Edit link, so a mistyped date on a ticketed show could be fixed only by
 * cancelling it — which refunds every buyer — and creating it again
 * (DESIGN_SYNC row 446). This form sends exactly the fields that route
 * accepts, and only the ones that changed.
 *
 * The fields wear the event creator's own `.field` class and the shell's two
 * button classes, because there is no design for an edit form and the creator
 * IS the design for these three inputs.
 *
 * The start field reads and writes the VENUE'S clock, not the editor's. A
 * `datetime-local` input is wall clock with no offset, so the obvious
 * implementation — `new Date(iso)` in, `new Date(value)` out — silently uses
 * whatever zone the editing browser is set to: an organiser in Berlin opening a
 * Portland show would be shown 3:00 AM for a 9 PM door, and "correcting" it
 * would move the show by six hours. `Show.timeZone` is the clock the time was
 * entered on, and the conversions live in `zoned-time.ts`. A show created
 * before that column has none, and then this falls back to the editor's own
 * browser zone — the old behaviour — and sends it, so the next edit has a
 * clock to work on.
 */
export type EditableShow = {
  id: string;
  slug: string;
  title: string;
  description: string;
  /** ISO instant. */
  startsAt: string;
  /** The IANA zone the door time was entered on, or null for a show that predates the column. */
  timeZone: string | null;
  ticketsSoldCount: number;
};

export function ShowEditForm({ show }: { show: EditableShow }) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [title, setTitle] = useState(show.title);
  const [description, setDescription] = useState(show.description);
  /* The clock this field speaks: the show's own where it has one, otherwise
     this browser's — which is what the field used to speak unconditionally.
     The browser's is read in an EFFECT, never during render: this form is
     server-rendered, the server's zone is UTC, and a zone read in render puts
     one wall clock in the HTML and a different one in the hydrated input. */
  const storedZone = isValidTimeZone(show.timeZone) ? show.timeZone : null;
  const invalidStoredZone = Boolean(show.timeZone && !storedZone);
  const [legacyZone, setLegacyZone] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const zone = storedZone || legacyZone;
  const original = useMemo(() => new Date(show.startsAt), [show.startsAt]);
  const [startsAt, setStartsAt] = useState(() => storedZone ? wallClockInZone(original,storedZone) : wallClockInZone(original,'UTC'));
  const [timeEdited, setTimeEdited] = useState(false);
  const [overlap, setOverlap] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (storedZone || invalidStoredZone) return;
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    setLegacyZone(here);
    setStartsAt(wallClockInZone(original,here));
  }, [storedZone,invalidStoredZone,original]);

  const validZone = isValidTimeZone(zone);
  const originalWall = validZone ? wallClockInZone(original,zone) : '';
  const candidates = useMemo(() => validZone && timeEdited ? wallClockCandidates(startsAt,zone) : [], [startsAt,zone,validZone,timeEdited]);
  const timeChanged = timeEdited && (startsAt !== originalWall || Boolean(overlap && overlap !== original.toISOString()));
  // Do not truncate seconds or reinterpret an untouched existing instant,
  // including one that falls in an overlap. Only a deliberate time edit
  // requires a strict civil-time candidate and legacy-zone confirmation.
  const enteredInstant = candidates.length === 1 ? candidates[0] : candidates.find(candidate => candidate.toISOString()===overlap);
  const invalidEdit = timeChanged && (!enteredInstant || (!storedZone && !confirmed) || invalidStoredZone);
  const dateChanged = timeChanged && !invalidEdit && enteredInstant?.getTime() !== original.getTime();
  const changed = title.trim() !== show.title || description.trim() !== show.description || dateChanged;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!changed || saving || invalidEdit) return;
    setSaving(true);
    setError(null);
    const body: Record<string, string> = {};
    if (title.trim() !== show.title) body.title = title.trim();
    if (description.trim() !== show.description) body.description = description.trim();
    if (dateChanged) {
      body.startsAt = enteredInstant!.toISOString();
      body.wallClock = startsAt;
      /* Only where the show had no clock of its own: an edit records the zone
         it was typed on, it never REASSIGNS a zone the venue already stated. */
      if (!show.timeZone && zone) body.timeZone = zone;
    }
    try {
      const res = await fetch(`/api/shows/${show.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null) as { error?: string; issues?: string[] } | null;
        setError(data?.issues?.[0] ?? data?.error ?? t('showEdit.saveFailed', 'The changes could not be saved.'));
        setSaving(false);
        return;
      }
      router.push(`/app/shows/${show.slug}`);
      router.refresh();
    } catch {
      setError(t('showEdit.saveFailed', 'The changes could not be saved.'));
      setSaving(false);
    }
  }

  return (
    <form className="show-edit-form" onSubmit={submit}>
      <div className="field">
        <label htmlFor="show-edit-title">{t('showEdit.titleLabel', 'Event title')}</label>
        <input id="show-edit-title" maxLength={200} minLength={3} onChange={(e) => setTitle(e.target.value)} required type="text" value={title} />
      </div>
      <div className="field">
        <label htmlFor="show-edit-starts">{t('showEdit.startsLabel', 'Starts')}</label>
        <input
          id="show-edit-starts"
          disabled={invalidStoredZone}
          onChange={(e) => { setTimeEdited(true); setStartsAt(e.target.value); setOverlap(''); }}
          required
          type="datetime-local"
          value={startsAt}
        />
        {storedZone ? <p className="show-edit-note">{t('showEdit.zoneNote', "Times are on the venue's clock:")} {storedZone}</p> : null}
        {invalidStoredZone && <p role="status">{t('showEdit.unknownStoredZone', 'This event has an unknown stored time zone. Its time cannot be edited here.')}</p>}
        {!show.timeZone && <div className="field">
          <label htmlFor="show-edit-zone">{t('eventsNewPage.venueClock', 'Venue time zone')}</label>
          <input id="show-edit-zone" dir="ltr" value={legacyZone} onChange={event=>{
            const next=event.target.value; setLegacyZone(next); setConfirmed(false); setOverlap('');
            if (!timeEdited && isValidTimeZone(next)) setStartsAt(wallClockInZone(original,next));
          }} />
          <label className="event-clock-choice"><input type="checkbox" checked={confirmed} disabled={!validZone} onChange={event=>setConfirmed(event.target.checked)} /> {t('eventsNewPage.confirmVenueClock', 'I confirm this is the venue’s time zone.')}</label>
          {!validZone && legacyZone && <p role="status">{t('eventsNewPage.invalidVenueClock', 'Enter a valid time zone, such as America/New_York.')}</p>}
        </div>}
        {timeChanged && validZone && candidates.length===0 && <p role="status">{t('eventsNewPage.nonexistentClock', 'This local time does not exist. Choose a different time.')}</p>}
        {timeEdited && candidates.length>1 && <fieldset><legend>{t('eventsNewPage.ambiguousClock', 'This local time occurs twice. Choose which one.')}</legend>{candidates.map(candidate=><label className="event-clock-choice" key={candidate.toISOString()}><input name="show-edit-overlap" type="radio" checked={overlap===candidate.toISOString()} onChange={()=>setOverlap(candidate.toISOString())} /> {formatDoorTime(locale,candidate,zone,{hour:'numeric',minute:'2-digit'})} ({candidate.toISOString().slice(11,16)} UTC)</label>)}</fieldset>}
        {dateChanged && show.ticketsSoldCount > 0 ? (
          <p className="show-edit-note" role="status">
            {t('showEdit.holdersToldNote', 'Everyone holding a ticket will be told the new time when you save.')}
          </p>
        ) : null}
      </div>
      <div className="field">
        <label htmlFor="show-edit-description">{t('showEdit.descriptionLabel', 'Description')}</label>
        <textarea id="show-edit-description" maxLength={2000} onChange={(e) => setDescription(e.target.value)} rows={6} value={description} />
      </div>
      {error ? <p className="show-edit-error" role="alert">{error}</p> : null}
      <div className="show-edit-actions">
        <Link className="mmm-btn-ghost" href={`/app/shows/${show.slug}`}>{t('showEdit.cancelLink', 'Back without saving')}</Link>
        <button className="mmm-btn-primary" disabled={!changed || saving || invalidEdit} type="submit">
          {saving ? t('showEdit.saving', 'Saving…') : t('showEdit.save', 'Save changes')}
        </button>
      </div>
    </form>
  );
}
