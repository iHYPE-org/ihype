'use client';

import type { Locale } from '@/lib/i18n/locales';
import { wallClockCandidates } from '@/lib/zoned-time';
import { formatDoorTime, isValidTimeZone, formatUsd } from '@/lib/format-locale';
import type { CSSProperties } from 'react';
import { useState, useEffect, useId, useLayoutEffect, useMemo, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useSession } from 'next-auth/react';
import Link from 'next/link';
import { useI18n } from '@/components/I18nProvider';
import { useFormDraft } from '@/lib/use-form-draft';
import { stripeCutOf } from '@/lib/stripe-fees';

type Step = 0 | 1 | 2 | 3 | 4;
type TicketType = 'ga' | 'vip';

function fmt$(dollars: number, locale: Locale) {
  return formatUsd(locale, Math.round(dollars) * 100, 0);
}

function fmtCents(dollars: number) {
  return `$${dollars.toFixed(2)}`;
}

type ProfileHit = { id: string; name: string; slug: string; type: string };

function ProfilePicker({
  label,
  types,
  value,
  onChange,
}: {
  label: string;
  types: string[];
  value: ProfileHit | null;
  onChange: (p: ProfileHit | null) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<ProfileHit[]>([]);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<'idle'|'loading'|'done'|'error'>('idle');
  const [active, setActive] = useState(-1);
  const profileType = types[0];
  const rootId = useId();
  const inputId = `${rootId}-input`;
  const listId = `${rootId}-results`;
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const removeRef = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<'input'|'remove'|null>(null);
  const showResults = open && results.length > 0;

  useLayoutEffect(() => {
    if (focusNext.current === 'input' && !value) inputRef.current?.focus();
    else if (focusNext.current === 'remove' && value) removeRef.current?.focus();
    focusNext.current = null;
  }, [value]);

  useEffect(() => {
    const term = query.trim();
    setResults([]); setActive(-1);
    if (term.length < 2 || value) { setStatus('idle'); return; }
    setStatus('loading');
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: term, type: profileType });
        const res = await fetch(`/api/shows/profile-picker?${params}`, { signal: controller.signal, cache: 'no-store' });
        if (!res.ok) throw new Error('profile lookup');
        const data = await res.json() as { results?: ProfileHit[] };
        if (!controller.signal.aborted) { setResults(data.results ?? []); setStatus('done'); }
      } catch {
        if (!controller.signal.aborted) setStatus('error');
      }
    }, 280);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, profileType, value]);

  useEffect(() => {
    function handleClick(e: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) { setOpen(false); setActive(-1); }
    }
    document.addEventListener('pointerdown', handleClick);
    return () => document.removeEventListener('pointerdown', handleClick);
  }, []);

  function select(p: ProfileHit) {
    focusNext.current = 'remove';
    onChange(p); setQuery(''); setOpen(false); setActive(-1);
  }

  if (value) {
    return (
      <div className="field">
        <div id={`${rootId}-selected-label`}>{label}</div>
        <div className="event-profile-selection" role="group" aria-labelledby={`${rootId}-selected-label`}>
          <div className="event-profile-selection-name">{value.name}</div>
          <button ref={removeRef} className="mmm-btn-ghost event-profile-remove" aria-label={t('eventsNewPage.removeSelectedProfile', 'Remove {name}').replace('{name}',value.name)} onClick={() => { focusNext.current = 'input'; onChange(null); }} type="button">×</button>
        </div>
      </div>
    );
  }

  return (
    <div className="field" ref={containerRef} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget as Node|null)) { setOpen(false); setActive(-1); }
    }}>
      <label htmlFor={inputId}>{label}</label>
      <input
        id={inputId}
        ref={inputRef}
        value={query}
        maxLength={100}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showResults}
        aria-controls={listId}
        aria-activedescendant={showResults && active >= 0 ? `${listId}-${active}` : undefined}
        onChange={e => { setQuery(e.target.value); setResults([]); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onKeyDown={event => {
          if (event.key === 'Escape') { setOpen(false); setActive(-1); event.stopPropagation(); return; }
          if (results.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault(); setOpen(true);
            setActive(index => event.key === 'ArrowDown' ? (index+1)%results.length : (index <= 0 ? results.length-1 : index-1));
          } else if (event.key === 'Enter' && showResults && active >= 0) {
            event.preventDefault(); select(results[active]);
          }
        }}
        placeholder={`${t('eventsNewPage.searchPlaceholderPrefix', 'Search')} ${label.toLowerCase()}…`}
      />
      <div role="status" aria-live="polite">
        {open && status === 'loading' && t('eventsNewPage.profileSearching', 'Searching…')}
        {open && status === 'done' && results.length === 0 && t('eventsNewPage.profileNoMatches', 'No matching profiles.')}
        {open && status === 'error' && t('mmmSearch.unavailable', 'Search is unavailable right now.')}
      </div>
      <div id={listId} role="listbox" aria-label={label} hidden={!showResults} className="event-profile-results">
        {results.map((p,index) => (
          <button id={`${listId}-${index}`} key={p.id}
            onMouseDown={event=>event.preventDefault()} onClick={() => select(p)}
            role="option" aria-selected={index===active} tabIndex={-1}
            className="event-profile-option" type="button">
            {p.name}
          </button>
        ))}
      </div>
    </div>
  );
}

const wrapStyle: CSSProperties = { width: '100%', maxWidth: 520, margin: '0 auto' };

export default function EventsNewPage() {
  const { data, status } = useSession();
  const params = useSearchParams();
  const account = status === 'authenticated' ? data?.user?.id : undefined;
  const venueId = params.get('venue') ?? '';
  const artistId = params.get('artist') ?? '';
  return account ? <EventDraftEntry key={`${account}:${venueId}:${artistId}`} account={account} venueId={venueId} artistId={artistId} /> : null;
}

type DraftIdentity = { title?: string; venueProfile?: ProfileHit | null; headliner?: ProfileHit | null };
function readDraftIdentity(key: string): DraftIdentity | null {
  try { return JSON.parse(window.localStorage.getItem(key) ?? 'null'); }
  catch { return null; }
}

function EventDraftEntry({ account, venueId, artistId }: { account: string; venueId: string; artistId: string }) {
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<ProfileHit[] | null>(null);
  const [choice, setChoice] = useState<'existing' | 'selected' | null>(null);
  const mainKey = `ihype-draft-event:${account}`;
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/pages/home', { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then((result: { myProfiles?: ProfileHit[] } | null) => { if (!controller.signal.aborted) setProfiles(result?.myProfiles ?? []); })
      .catch(() => { if (!controller.signal.aborted) setProfiles([]); });
    return () => controller.abort();
  }, []);
  if (!profiles) return <p role="status">{t('mmmMusic.loading', 'Loading…')}</p>;
  const venue = profiles.find(profile => profile.id === venueId && profile.type === 'VENUE');
  const artist = profiles.find(profile => profile.id === artistId && profile.type === 'ARTIST');
  const existing = readDraftIdentity(mainKey);
  const conflict = (venue && existing?.venueProfile?.id && existing.venueProfile.id !== venue.id ? venue : null)
    ?? (artist && existing?.headliner?.id && existing.headliner.id !== artist.id ? artist : null);
  // Keep the primary event draft and the explicitly targeted alternate slot
  // independent. Cross-role links still fill an empty counterpart in the
  // primary draft. Never write either slot until an explicit choice is made.
  const directTarget = conflict ?? venue ?? artist;
  const targeted = directTarget ? `${mainKey}:profile:${directTarget.id}` : mainKey;
  const alternate = targeted !== mainKey ? readDraftIdentity(targeted) : null;
  if (conflict && !choice) {
    return <section className="event-draft-choice" style={wrapStyle}>
      <h1>{t('eventsNewPage.chooseDraft', 'Choose your event draft')}</h1>
      <p>{t('eventsNewPage.keepDraft', 'Your unfinished event is saved on this device. Open it or work on a separate event for {name}.').replace('{name}', conflict.name)}</p>
      {existing?.title && <strong>{existing.title}</strong>}
      <button type="button" className="mmm-btn-primary" onClick={() => setChoice('existing')}>{t('eventsNewPage.resumeExisting', 'Resume existing draft')}</button>
      <button type="button" className="mmm-btn-primary" onClick={() => setChoice('selected')}>{(alternate ? t('eventsNewPage.resumeSelected', 'Resume draft for {name}') : t('eventsNewPage.startSelected', 'New draft for {name}')).replace('{name}', conflict.name)}</button>
      <Link href="/app/me/profiles">{t('eventsNewPage.backCta', 'Back')}</Link>
    </section>;
  }
  const useAlternate = Boolean(conflict ? choice === 'selected' : alternate);
  const draftKey = useAlternate ? targeted : mainKey;
  return <EventForm key={draftKey} draftKey={draftKey} myProfiles={profiles} ownedVenue={conflict?.type === 'VENUE' && !useAlternate ? undefined : venue} ownedArtist={conflict?.type === 'ARTIST' && !useAlternate ? undefined : artist} />;
}

function EventForm({ draftKey, myProfiles, ownedVenue, ownedArtist }: { draftKey: string; myProfiles: ProfileHit[]; ownedVenue?: ProfileHit; ownedArtist?: ProfileHit }) {
  const { locale, t } = useI18n();
  const router = useRouter();
  const [step, setStep] = useState<Step>(0);

  // Basics
  const [title, setTitle] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [zone, setZone] = useState('');
  const [zoneConfirmed, setZoneConfirmed] = useState(false);
  const [overlap, setOverlap] = useState('');
  useEffect(() => { setZone(prev => prev || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'); }, []);
  const [venueProfile, setVenueProfile] = useState<ProfileHit | null>(null);
  const [headliner, setHeadliner] = useState<ProfileHit | null>(null);

  // Ticketing
  const [price, setPrice] = useState('18');
  const [capacity, setCapacity] = useState('300');
  const [ticketType, setTicketType] = useState<TicketType>('ga');

  // Details
  const [description, setDescription] = useState('');
  const [ageRequirement, setAgeRequirement] = useState('All ages');
  const [notes, setNotes] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [publishedSlug, setPublishedSlug] = useState<string | null>(null);
  const [savedAsDraft, setSavedAsDraft] = useState(false);

  const draft = useMemo(() => ({
    step, title, date, time, zone, zoneConfirmed, overlap, venueProfile, headliner, price, capacity,
    ticketType, description, ageRequirement, notes,
  }), [ageRequirement, capacity, date, description, headliner, notes, price, step, ticketType, time, title, venueProfile, zone, zoneConfirmed, overlap]);
  const draftDirty = Boolean(title.trim() || date || venueProfile || headliner || description.trim() || notes.trim() || step > 0);
  const clearDraft = useFormDraft({
    dirty: draftDirty && !publishedSlug,
    key: draftKey,
    onRestore: (saved: typeof draft) => {
      setStep(saved.zoneConfirmed && saved.step >= 0 && saved.step <= 3 ? saved.step : 0);
      setTitle(saved.title ?? '');
      setDate(saved.date ?? '');
      setTime(saved.time ?? '');
      if (saved.zone) setZone(saved.zone);
      setZoneConfirmed(saved.zoneConfirmed ?? false);
      setOverlap(saved.overlap ?? '');
      setVenueProfile(saved.venueProfile ?? null);
      setHeadliner(saved.headliner ?? null);
      setPrice(saved.price ?? '18');
      setCapacity(saved.capacity ?? '300');
      setTicketType(saved.ticketType === 'vip' ? 'vip' : 'ga');
      setDescription(saved.description ?? '');
      setAgeRequirement(saved.ageRequirement ?? 'All ages');
      setNotes(saved.notes ?? '');
    },
    value: draft,
  });

  const priceDollars = parseFloat(price || '0');
  const cap = parseInt(capacity, 10) || 0;
  const gross = priceDollars * cap;
  /* THE VENUE RECEIVES EVERY SALE (Show Revenue Split Agreement,
     2026-09-27): the whole charge lands on the venue's Stripe account, the
     card fee is the venue's cost (Agreement 4.4), and each act is paid the
     share the venue offers it in the lineup offer. The fee is an estimate at
     the standard US card rate, per ticket and assuming one ticket per order
     (the worst case, since Stripe's 30c is per charge). */
  const priceCents = Math.round(priceDollars * 100);
  const feePerTicketCents = priceCents > 0 ? stripeCutOf(priceCents) : 0;
  const feeGross = (feePerTicketCents * cap) / 100;

  const validZone = isValidTimeZone(zone);
  const candidates = useMemo(() => date && time && validZone ? wallClockCandidates(`${date}T${time}`, zone) : [], [date,time,zone,validZone]);
  const selectedTime = candidates.length === 1 ? candidates[0] : candidates.find(candidate => candidate.toISOString() === overlap);
  const s0Valid = Boolean(title.trim() && date && venueProfile && zoneConfirmed && selectedTime);

  useEffect(() => {
    if (ownedVenue) setVenueProfile(current => current ?? ownedVenue);
    if (ownedArtist) setHeadliner(current => current ?? ownedArtist);
  }, [ownedArtist, ownedVenue]);

  /* Who may actually schedule this date. `POST /api/shows` lets the venue's
     owner publish, and lets anyone who owns the act save an unticketed DRAFT
     for that venue to review. The form has to say which of the two is about to
     happen — before this it always sent SCHEDULED with a ticket price, so an
     act picking a venue they do not own filled in four steps and was told
     "Only the venue owner can schedule events for this venue" at the end. */
  const ownsVenue = Boolean(venueProfile && myProfiles.some((profile) => profile.id === venueProfile.id));
  const ownsHeadliner = Boolean(headliner && myProfiles.some((profile) => profile.id === headliner.id));
  const mustRequest = Boolean(venueProfile && !ownsVenue);
  const canRequest = mustRequest && ownsHeadliner;

  /**
   * Create the show, either published or as a draft.
   *
   * Three things this form used to get wrong, all in one call. It hardcoded
   * `status: 'SCHEDULED'`, so nothing could ever produce the DRAFT a lineup
   * proposal needs — `/app/me/shows/[slug]/lineup` was linked from two
   * dashboards for DRAFT shows only and was therefore unreachable. It sent a
   * venue it might not own with `isTicketed`, which the route refuses. And it
   * never sent `ticketingOpensAt`, so a published ticketed event was not on
   * sale: `isTicketingOpen()` reads that column, and only the organiser's own
   * "open" action ever wrote it — an action with no control anywhere.
   */
  async function submitShow(mode: 'publish' | 'draft') {
    setSubmitting(true);
    setError(null);
    try {
      if (!selectedTime || !zoneConfirmed) { setStep(0); return; }
      const publishing = mode === 'publish';
      // A request to someone else's venue is a private, unticketed draft — the
      // only shape the route accepts from anyone but the venue's owner.
      const ticketed = publishing && priceDollars > 0 && !mustRequest;
      const res = await fetch('/api/shows', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim() || 'Untitled Event',
          description: description.trim() || undefined,
          status: publishing ? 'SCHEDULED' : 'DRAFT',
          startsAt: selectedTime.toISOString(),
          timeZone: zone,
          wallClock: `${date}T${time}`,
          isTicketed: ticketed,
          ticketPriceCents: Math.round(priceDollars * 100),
          ticketCapacity: cap || undefined,
          // Sales open the moment the last act signs the offer: the route
          // keeps the event a DRAFT until then, and this date is when they may
          // open at the earliest.
          ticketingOpensAt: ticketed ? new Date().toISOString() : undefined,
          tags: ticketType === 'vip' ? ['vip'] : undefined,
          headlinerProfileId: headliner?.id ?? undefined,
          venueProfileId: venueProfile?.id ?? undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to create show');
        setSubmitting(false);
        return;
      }
      clearDraft();
      setPublishedSlug(data.slug);
      /* A ticketed event is created as a DRAFT whatever was asked: it goes on
         sale when every act signs the offer, so the next stop is the lineup. */
      setSavedAsDraft(!publishing || data.status === 'DRAFT');
      setStep(4);
    } catch {
      setError('Network error — please try again');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{ display: 'grid', placeItems: 'start center', padding: '32px 16px 80px' }}>
      <div style={wrapStyle}>

        {step < 4 && (
          <>
            {/* The reference's segmented rail: one segment per step, filled to
                the current one. Four segments, not its three — production has
                four steps and content wins, same call as S6's six tabs. */}
            <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
              {[0, 1, 2, 3].map((segment) => (
                <div key={segment} style={{ flex: 1, height: 4, borderRadius: 2, background: segment <= step ? 'var(--accent)' : 'var(--line-2)' }} />
              ))}
            </div>
            <div className="label" style={{ marginBottom: 22 }}>
              {[
                t('eventsNewPage.stepLabelBasics', 'Step 1 of 4 · Basics'),
                t('eventsNewPage.stepLabelTickets', 'Step 2 of 4 · Tickets'),
                t('eventsNewPage.stepLabelDetails', 'Step 3 of 4 · Details'),
                t('eventsNewPage.stepLabelReview', 'Step 4 of 4 · Review'),
              ][step]}
            </div>
          </>
        )}

        {/* Step 0: Basics */}
        {step === 0 && (
          <>
            <div className="cover-slot">{t('eventsNewPage.coverArtSlot', 'Event cover art')}</div>
            <h1>{t('eventsNewPage.basicsTitle', 'Create an event.')}</h1>
            <p className="sub">{t('eventsNewPage.basicsSubtitleAgreement', 'Fill in the details. For a ticketed event you then send each act a signed offer with their share, and tickets go on sale once every act signs.')}</p>
            <div className="field">
              <label htmlFor="event-title">{t('eventsNewPage.eventTitleLabel', 'Event title')}</label>
              <input id="event-title" onChange={(e) => setTitle(e.target.value)} placeholder={t('eventsNewPage.eventTitlePlaceholder', 'e.g. Midnight Echo — Live at The Echo')} value={title} />
            </div>
            <div className="grid2">
              <div className="field">
                <label htmlFor="event-date">{t('eventsNewPage.dateLabel', 'Date')}</label>
                <input id="event-date" onChange={(e) => { setDate(e.target.value); setOverlap(''); }} type="date" value={date} />
              </div>
              <div className="field">
                <label htmlFor="event-time">{t('eventsNewPage.doorsTimeLabel', 'Doors time')}</label>
                <input id="event-time" onChange={(e) => { setTime(e.target.value); setOverlap(''); }} type="time" value={time} />
              </div>
            </div>
            <ProfilePicker label={t('eventsNewPage.venueLabel', 'Venue')} onChange={value => { setVenueProfile(value); setZoneConfirmed(false); }} types={['VENUE']} value={venueProfile} />
            <ProfilePicker label={t('eventsNewPage.artistsLabel', 'Artist(s)')} onChange={setHeadliner} types={['ARTIST']} value={headliner} />
            <div className="field">
              <label htmlFor="event-zone">{t('eventsNewPage.venueClock', 'Venue time zone')}</label>
              <input id="event-zone" value={zone} list="event-zones" onChange={e => { setZone(e.target.value); setZoneConfirmed(false); setOverlap(''); }} dir="ltr" autoComplete="off" />
              <datalist id="event-zones">{(Intl.supportedValuesOf?.('timeZone') ?? ['America/New_York','America/Chicago','America/Denver','America/Los_Angeles','Europe/London','UTC']).map(value => <option key={value} value={value} />)}</datalist>
              <label className="event-clock-choice"><input id="event-zone-confirmed" type="checkbox" checked={zoneConfirmed} disabled={!validZone} onChange={e => setZoneConfirmed(e.target.checked)} /> {t('eventsNewPage.confirmVenueClock', 'I confirm this is the venue’s time zone.')}</label>
              {!validZone && zone && <p role="status">{t('eventsNewPage.invalidVenueClock', 'Enter a valid time zone, such as America/New_York.')}</p>}
              {date && time && validZone && !candidates.length && <p role="status">{t('eventsNewPage.nonexistentClock', 'This local time does not exist. Choose a different time.')}</p>}
              {candidates.length > 1 && <fieldset><legend>{t('eventsNewPage.ambiguousClock', 'This local time occurs twice. Choose which one.')}</legend>{candidates.map(candidate => <label className="event-clock-choice" key={candidate.toISOString()}><input type="radio" name="event-overlap" value={candidate.toISOString()} checked={overlap===candidate.toISOString()} onChange={e=>setOverlap(e.target.value)} /> {formatDoorTime(locale,candidate,zone,{hour:'numeric',minute:'2-digit'})} ({candidate.toISOString().slice(11,16)} UTC)</label>)}</fieldset>}
            </div>
            <button className="btn-primary" disabled={!s0Valid} onClick={() => setStep(1)} type="button">{t('eventsNewPage.continueCta', 'Continue →')}</button>
          </>
        )}

        {/* Step 1: Ticketing */}
        {step === 1 && (
          <>
            <h1>{t('eventsNewPage.ticketingTitle', 'Ticketing.')}</h1>
            <p className="sub">{t('eventsNewPage.ticketingSubtitleAgreement', 'Set face value and capacity. The venue receives every sale, pays the card fee, and pays each act the share it offers them. iHYPE takes $0.')}</p>
            <div className="grid2">
              <div className="field">
                <label htmlFor="event-price">{t('eventsNewPage.faceValueLabel', 'Face value ($)')}</label>
                <input id="event-price" max={500} min={5} onChange={(e) => setPrice(e.target.value)} type="number" value={price} />
              </div>
              <div className="field">
                <label htmlFor="event-capacity">{t('eventsNewPage.capacityLabel', 'Capacity')}</label>
                <input id="event-capacity" max={5000} min={10} onChange={(e) => setCapacity(e.target.value)} type="number" value={capacity} />
              </div>
            </div>
            {/* The reference's "IF YOU SELL OUT" ledger: brass border, a Gate
                line, then one keyed row per share. Stripe's fee is its own neutral
                row (--line-2), because it is nobody's share. There is no
                promoter row since 2026-09-25: the promoter pool is gone. */}
            <div className="card" style={{ borderColor: 'var(--brass)', background: 'var(--bg-raised)' }}>
              <div className="label" style={{ marginBottom: 14 }}>{t('eventsNewPage.ifSellsOut', 'If you sell out')}</div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 12 }}>
                <span style={{ flex: 1, fontSize: '0.9375rem', color: 'var(--ink-2)' }}>{t('eventsNewPage.gateLabel', 'Gate')}</span>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: '1.3125rem', fontWeight: 600 }}>{fmt$(gross, locale)}</span>
              </div>
              <div style={{ height: 1, background: 'var(--line)', marginBottom: 12 }} />
              {[
                { key: 'var(--role-venue)', label: t('eventsNewPage.splitVenueReceives', 'Venue receives'), value: fmt$(gross, locale), strong: true },
                { key: 'var(--line-2)', label: t('eventsNewPage.splitStripeFeeVenue', 'Stripe card fee, paid by the venue (est.)'), value: fmt$(feeGross, locale) },
                { key: 'var(--accent)', label: t('eventsNewPage.splitArtistsOffer', 'Artists · the share you offer each act'), value: t('eventsNewPage.setInOffer', 'set in the offer') },
                { key: 'var(--line-2)', label: 'iHYPE', value: '$0', zero: true },
              ].map((row) => (
                <div key={row.label} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '5px 0' }}>
                  <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: 2, background: row.key, flex: '0 0 auto' }} />
                  <span style={{ flex: 1, fontSize: '0.9375rem', color: 'var(--ink-2)' }}>{row.label}</span>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', fontWeight: row.strong || row.zero ? 600 : 400, color: row.zero ? 'var(--accent-text)' : 'var(--ink)' }}>{row.value}</span>
                </div>
              ))}
            </div>
            <div className="card">
              <div className="label" style={{ marginBottom: 12 }}>{t('eventsNewPage.payoutPreviewLabel', 'Payout preview · per ticket')}</div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.9375rem', padding: '6px 0' }}>
                <span style={{ color: 'var(--role-venue)' }}>{t('eventsNewPage.payoutVenueReceives', 'Venue receives')}</span><b>{fmtCents(priceCents / 100)}</b>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.9375rem', padding: '6px 0' }}>
                <span style={{ color: 'var(--ink-3)' }}>{t('eventsNewPage.payoutStripeFeeVenue', 'Stripe card fee, paid by the venue (est.)')}</span><b>{fmtCents(feePerTicketCents / 100)}</b>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.9375rem', padding: '6px 0', borderTop: '1px solid var(--hair-50)', marginTop: 4 }}>
                <span style={{ color: 'var(--ink-3)' }}>{t('eventsNewPage.payoutIhype', 'iHYPE · 0%')}</span><b style={{ color: 'var(--ink-3)' }}>$0.00</b>
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', color: 'var(--ink-3)', marginTop: 10, lineHeight: 1.6 }}>
                {t('eventsNewPage.payoutFinePrintAgreement', 'The buyer pays face value plus tax and nothing else. The venue pays each act its share of the ticket receipts (after tax and refunds) within 7 days of the show, under the agreement both sign. Sell-out gross:')} {fmt$(gross, locale)}.
              </div>
            </div>
            <div className="field"><label>{t('eventsNewPage.ticketTypesLabel', 'Ticket types')}</label></div>
            <button
              aria-pressed={ticketType === 'ga'}
              className={`ticket-type-btn${ticketType === 'ga' ? ' selected' : ''}`}
              onClick={() => setTicketType('ga')}
              type="button"
            >
              <span style={{ fontSize: '1.25rem' }}>◇</span>
              <div>
                <div style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '0.9375rem' }}>{t('eventsNewPage.gaTitle', 'General Admission')}</div>
                <div style={{ fontSize: '0.9375rem', color: 'var(--ink-3)' }}>{t('eventsNewPage.gaSubtitle', 'Single entry, face value')}</div>
              </div>
            </button>
            <button
              aria-pressed={ticketType === 'vip'}
              className={`ticket-type-btn${ticketType === 'vip' ? ' selected' : ''}`}
              onClick={() => setTicketType('vip')}
              type="button"
            >
              <span style={{ fontSize: '1.25rem' }}>★</span>
              <div>
                <div style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '0.9375rem' }}>{t('eventsNewPage.vipTitle', 'VIP')}</div>
                <div style={{ fontSize: '0.9375rem', color: 'var(--ink-3)' }}>{t('eventsNewPage.vipSubtitle', 'Early entry + extras (custom price)')}</div>
              </div>
            </button>
            <button className="btn-primary" onClick={() => setStep(2)} style={{ marginTop: 12 }} type="button">{t('eventsNewPage.continueCta', 'Continue →')}</button>
            <button className="btn-ghost" onClick={() => setStep(0)} type="button">{t('eventsNewPage.backCta', 'Back')}</button>
          </>
        )}

        {/* Step 2: Details */}
        {step === 2 && (
          <>
            <h1>{t('eventsNewPage.detailsTitle', 'Details.')}</h1>
            <p className="sub">{t('eventsNewPage.detailsSubtitle', 'Add a description and any requirements. This appears on the public event page.')}</p>
            <div className="field">
              <label htmlFor="event-description">{t('eventsNewPage.descriptionLabel', 'Description')}</label>
              <textarea id="event-description" onChange={(e) => setDescription(e.target.value)} placeholder={t('eventsNewPage.descriptionPlaceholder', 'Tell fans what to expect…')} value={description} />
            </div>
            <div className="field">
              <label htmlFor="event-age-requirement">{t('eventsNewPage.ageRequirementLabel', 'Age requirement')}</label>
              <select id="event-age-requirement" onChange={(e) => setAgeRequirement(e.target.value)} value={ageRequirement}>
                <option value="All ages">{t('eventsNewPage.ageAllAges', 'All ages')}</option>
                <option value="18+">18+</option>
                <option value="21+">21+</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="event-notes">{t('eventsNewPage.notesLabel', 'Dress code / notes (optional)')}</label>
              <input id="event-notes" onChange={(e) => setNotes(e.target.value)} placeholder={t('eventsNewPage.notesPlaceholder', 'e.g. Smart casual, no photography')} type="text" value={notes} />
            </div>
            <button className="btn-primary" onClick={() => setStep(3)} type="button">{t('eventsNewPage.continueCta', 'Continue →')}</button>
            <button className="btn-ghost" onClick={() => setStep(1)} type="button">{t('eventsNewPage.backCta', 'Back')}</button>
          </>
        )}

        {/* Step 3: Review */}
        {step === 3 && (
          <>
            <h1>{mustRequest ? t('eventsNewPage.reviewRequestTitle', 'Review & send request.') : t('eventsNewPage.reviewTitle', 'Review & publish.')}</h1>
            <p className="sub">
              {mustRequest
                ? t('eventsNewPage.reviewRequestSubtitle', 'You do not run this venue, so this goes to them as a private date request. They confirm the night and open ticket sales.')
                : priceDollars > 0
                  ? t('eventsNewPage.reviewSubtitleOffer', 'Next you send each act a signed offer with their share. Tickets go on sale once every act has signed and the venue has finished Stripe payment setup.')
                  : t('eventsNewPage.reviewSubtitleFree', 'Once published, your free event goes live.')}
            </p>
            <div className="card">
              <div style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: '1.1rem', marginBottom: 4 }}>{title || t('eventsNewPage.untitledEvent', 'Untitled Event')}</div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', color: 'var(--ink-3)', marginBottom: 14 }}>
                {selectedTime ? formatDoorTime(locale, selectedTime, zone) : t('eventsNewPage.tbd', 'TBD')} · {venueProfile?.name ?? t('eventsNewPage.tbd', 'TBD')} · ${priceDollars || 0} · {cap || 0} {t('eventsNewPage.capAbbrev', 'cap')}
              </div>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', color: 'var(--ink-3)' }}>
                {fmt$(gross, locale)} {t('eventsNewPage.sellOutToVenue', 'sell-out to the venue')} · {fmt$(feeGross, locale)} {t('eventsNewPage.stripeFeeWord', 'Stripe fee')} · $0 iHYPE
              </div>
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 12, border: '1px solid rgba(var(--warning-rgb),.25)', background: 'rgba(var(--warning-rgb),.06)', marginBottom: 14 }}>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', letterSpacing: '.1em', textTransform: 'uppercase', color: 'var(--warning)', marginBottom: 8 }}>
                ⚠ {t('eventsNewPage.reviewWarningTitle', 'Review before you lock')}
              </div>
              <div style={{ fontSize: '0.9375rem', color: 'var(--ink-2)', lineHeight: 1.6 }}>
                {t('eventsNewPage.reviewWarningAgreement', 'Each act’s share is set in the lineup offer you send next, and binds only when both of you sign. You receive every ticket sale and pay each act within 7 days of the show. The offer can change only by sending a revised one that the act signs again. Resale is limited to face value — see the')} <Link href="/ticket-policy" style={{ color: 'var(--accent-text)' }}>{t('eventsNewPage.ticketPolicyLink', 'ticket policy')}</Link> {t('eventsNewPage.reviewWarningTerms', 'for refund and transfer terms.')}
              </div>
            </div>
            <div style={{ padding: '12px 14px', borderRadius: 12, border: '1px solid rgba(var(--role-venue-rgb),.2)', background: 'rgba(var(--role-venue-rgb),.04)', marginBottom: 14 }}>
              <div style={{ fontFamily: 'var(--font-mono)', fontSize: '0.9375rem', color: 'var(--role-venue)', lineHeight: 1.5 }}>
                {t('eventsNewPage.ihypeChipAgreement', 'iHYPE takes $0 and holds nothing · the venue sells the tickets and pays each act under a signed agreement')}
              </div>
            </div>
            <div aria-atomic="true" aria-live="polite">
              {error && <p style={{ color: 'var(--accent-text)', fontSize: '0.9375rem', marginBottom: 12 }}>{error}</p>}
            </div>
            {mustRequest ? (
              <>
                <button className="btn-primary" disabled={submitting || !canRequest} onClick={() => void submitShow('draft')} type="button">
                  {submitting
                    ? t('eventsNewPage.sendingRequest', 'Sending…')
                    : t('eventsNewPage.sendRequestCta', 'Send date request to the venue')}
                </button>
                {!canRequest && (
                  <p style={{ fontSize: '0.9375rem', color: 'var(--ink-2)', lineHeight: 1.6, marginTop: 10 }}>
                    {t('eventsNewPage.requestNeedsOwnAct', 'Pick a headliner you run to send this. A date request has to come from the venue that is hosting or the act that is playing.')}
                  </p>
                )}
              </>
            ) : (
              <>
                <button className="btn-primary" disabled={submitting} onClick={() => void submitShow('publish')} type="button">
                  {submitting
                    ? t('eventsNewPage.publishing', 'Publishing…')
                    : priceDollars > 0
                      ? t('eventsNewPage.createAndOfferCta', 'Create event & send the lineup offer')
                      : t('eventsNewPage.publishFreeCta', 'Publish free event')}
                </button>
                <button className="btn-ghost" disabled={submitting} onClick={() => void submitShow('draft')} type="button">
                  {t('eventsNewPage.saveDraftPlainCta', 'Save as draft')}
                </button>
              </>
            )}
            <button className="btn-ghost" onClick={() => setStep(2)} type="button">{t('eventsNewPage.backCta', 'Back')}</button>
          </>
        )}

        {/* Done */}
        {step === 4 && (
          <div style={{ textAlign: 'center', padding: '1.5rem 0' }}>
            <div style={{ width: 60, height: 60, borderRadius: 16, background: 'rgba(var(--role-venue-rgb),.12)', border: '2px solid var(--role-venue)', display: 'grid', placeItems: 'center', margin: '0 auto 16px' }}>
              <svg fill="none" height="28" stroke="var(--role-venue)" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24" width="28"><path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4z" /><path d="M13 5v2M13 11v2M13 17v2" /></svg>
            </div>
            <h1 style={{ marginBottom: '.5rem' }}>
              {savedAsDraft
                ? mustRequest
                  ? t('eventsNewPage.requestSentTitle', 'Request sent.')
                  : t('eventsNewPage.draftSavedTitle', 'Draft saved.')
                : t('eventsNewPage.publishedTitle', 'Event published.')}
            </h1>
            <p className="sub" style={{ textAlign: 'center', maxWidth: '34ch', margin: '0 auto 1.5rem' }}>
              {savedAsDraft
                ? mustRequest
                  ? t('eventsNewPage.requestSentSubtitle', 'The venue can see the date now. It stays private until they confirm it and open ticket sales.')
                  : t('eventsNewPage.draftSavedSubtitleOffer', 'The event is private for now. Send each act the lineup offer next — tickets go on sale when every act has signed.')
                : t('eventsNewPage.publishedFreeSubtitle', 'Your free event is live. Fans who hyped the artist will get notified first.')}
            </p>
            {publishedSlug && (
              <Link
                className="btn-primary"
                href={savedAsDraft ? `/app/me/shows/${publishedSlug}/lineup` : `/app/shows/${publishedSlug}`}
                style={{ display: 'block', textAlign: 'center', textDecoration: 'none', marginBottom: 10 }}
              >
                {savedAsDraft
                  ? t('eventsNewPage.openLineupOffer', 'Send the lineup offer →')
                  : t('eventsNewPage.viewEventPage', 'View event page →')}
              </Link>
            )}
            {publishedSlug && !savedAsDraft && ownsVenue && (
              <Link className="btn-ghost" href={`/app/me/shows/${publishedSlug}/lineup`} style={{ display: 'block', textAlign: 'center', minHeight: 48 }}>
                {t('eventsNewPage.openLineupOffer', 'Send the lineup offer →')}
              </Link>
            )}
            <Link className="btn-ghost" href={ownsVenue && venueProfile ? `/app/me/profiles?profile=${encodeURIComponent(venueProfile.id)}&workspace=dashboard` : ownsHeadliner && headliner ? `/app/me/profiles?profile=${encodeURIComponent(headliner.id)}&workspace=dashboard` : '/app/me'} style={{ display: 'block', textAlign: 'center', textDecoration: 'none' }}>
              {t('eventsNewPage.backToDashboard', 'Back to dashboard')}
            </Link>
          </div>
        )}
      </div>

      <style>{`
        /* S7's paper idiom, from design/handoff-console/reference/s7-event-create.html:
           mono tracked labels, 48px bg-base inputs on an 8px radius (the one
           rounded thing the console keeps besides pills), 3px paper cards, and
           pill CTAs in ink-on-accent. The undefined var(--bg2)/var(--bg3)
           these rules used to read are gone — they resolved to nothing, so
           every "filled" surface here was silently transparent. */
        .label { font-family: var(--font-mono); font-size: 0.6875rem; letter-spacing: .2em; text-transform: uppercase; color: var(--ink-3); }
        h1 { font-family: var(--font-display); font-size: 1.875rem; font-weight: 400; line-height: 1.12; margin-bottom: .5rem; color: var(--ink); }
        .sub { font-size: 0.9375rem; color: var(--ink-2); line-height: 1.6; margin-bottom: 1.4rem; text-wrap: pretty; }
        .field { margin-bottom: 14px; }
        .field label { display: block; font-family: var(--font-mono); font-size: 0.6875rem; letter-spacing: .16em; text-transform: uppercase; color: var(--ink-3); margin-bottom: 7px; }
        .field input, .field select, .field textarea { width: 100%; min-height: 48px; padding: 0 14px; border-radius: 8px; border: 1px solid var(--line-2); background: var(--bg-base); color: var(--ink-1); font-family: var(--font-mono); font-size: 1rem; outline: none; transition: border-color .15s; box-sizing: border-box; }
        .field textarea { resize: vertical; min-height: 84px; padding: 12px 14px; font-family: var(--font-body); font-size: 0.9375rem; }
        .field input:focus, .field select:focus, .field textarea:focus { border-color: var(--brass-deep); }
        .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
        @media (max-width: 560px) { .grid2 { grid-template-columns: 1fr; } }
        .btn-primary { width: 100%; min-height: 50px; border-radius: var(--radius-pill); background: var(--accent); color: var(--ink-on-accent); border: none; font-family: var(--font-body); font-weight: 600; font-size: 1rem; cursor: pointer; margin-top: 4px; text-align: center; text-decoration: none; display: block; }
        .btn-primary:disabled { background: var(--bg-surface); color: var(--ink-3); cursor: default; }
        .btn-ghost { width: 100%; min-height: 46px; border-radius: var(--radius-pill); background: transparent; color: var(--ink-2); border: 1px solid var(--line-2); font-family: var(--font-body); font-weight: 500; font-size: 0.9375rem; cursor: pointer; margin-top: 8px; text-align: center; text-decoration: none; display: block; }
        .card { background: var(--bg-surface); border: 1px solid var(--line); border-radius: var(--radius-panel); padding: 18px; margin-bottom: 12px; }
        .split-bar { display: flex; height: 8px; border-radius: var(--radius-pill); overflow: hidden; gap: 2px; }
        .ticket-type-btn { display: flex; width: 100%; align-items: center; gap: 12px; padding: 12px 14px; border-radius: var(--radius-panel); border: 1px solid var(--line); color: var(--ink); text-align: left; cursor: pointer; margin-bottom: 8px; transition: border-color .15s; background: var(--bg-surface); }
        .ticket-type-btn:hover { border-color: var(--brass-deep); }
        .ticket-type-btn.selected { border-color: var(--brass); background: var(--bg-raised); }
        .cover-slot { width: 100%; height: 140px; margin-bottom: 20px; border-radius: var(--radius-panel); background: var(--bg-surface); border: 1px dashed var(--line-2); display: flex; align-items: center; justify-content: center; color: var(--ink-3); font-family: var(--font-mono); font-size: 0.6875rem; letter-spacing: .16em; text-transform: uppercase; }
      `}</style>
    </div>
  );
}
