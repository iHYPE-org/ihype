'use client';

import type { Locale } from '@/lib/i18n/locales';
import { formatCalendarDay, formatDate, formatNumber } from '@/lib/format-locale';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  profileDesignPresets,
  profileAccentTones,
  profileBackdropTones,
  profileFontPresets,
  getProfileDesignPreset,
  getProfileAccentTone,
  getProfileBackdropTone,
} from '@/lib/profile-design';
import { parsePressKit, serializePressKit } from '@/lib/press-kit';
import { isValidVenueTaxRatePpm, salesTaxRatesForVenue } from '@/lib/ticketing';
import { statOptionsForRole, type StatKey } from '@/lib/profile-stats-catalog';
import { MUSIC_GENRES } from '@/lib/genres';
import { useI18n } from '@/components/I18nProvider';
import { LoudnessMeasureButton } from '@/components/LoudnessMeasureButton';
import { TrackUploadPanel } from '@/components/TrackUploadPanel';
import { CreatorReadiness } from '@/components/CreatorReadiness';
import './profile-editor-canvas.css';
import { editorSectionLabel, statBoardHint, statBoardLabel, statOptionLabel } from '@/lib/i18n-enum-labels';

type AvailabilityEntry = { id: string; date: string; note: string | null; kind?: 'TOUR' | 'AVAILABLE' };
type RecentHyper = { id: string; name: string; image: string | null; at: string };
/* Albums, the folder version (2026-09-02). See /api/albums. */
type AlbumRow = { id: string; title: string; artworkUrl: string | null; releasedOn: string | null; release: 'live' | 'scheduled' | 'undated'; sortOrder: number; trackCount: number };
type TrackRow = { hexId: string; title: string; artworkUrl: string | null; albumId: string | null; isPublished: boolean; publishAt: string | null; freeUseEnabled: boolean; createdAt: string; storageUrl: string | null; loudnessLufs: number | null; truePeakDbtp: number | null };

/** Live · Scheduled · Held, from the two release columns (release-schedule.ts). */
function trackReleaseLabel(track: TrackRow, t: (key: string, fallback: string) => string, locale: Locale): string {
  if (!track.isPublished && !track.publishAt) return t('pageEditor.releaseHeld', 'Held for review');
  if (track.isPublished && (!track.publishAt || new Date(track.publishAt).getTime() <= Date.now())) return t('pageEditor.releaseLive', 'Live');
  return `${t('pageEditor.releaseScheduled', 'Scheduled')} · ${formatDate(locale, track.publishAt as string, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;
}
/** A `datetime-local` value for an ISO instant, in the viewer's zone. */
function toLocalInput(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/* One tile of the owner's stats board — see src/lib/profile-stat-board.ts.
   `value: null` is "could not read", rendered as a dash, never as 0. */
type StatBoardEntry = { key: string; label: string; hint: string; value: number | null };

type EditorProfile = {
  id: string;
  slug: string;
  type: string;
  name: string;
  pressKitContent: string | null;
  headline: string | null;
  bio: string | null;
  aboutContent: string | null;
  topFiveContent: string | null;
  mediaContent: string | null;
  nowPlaying: string | null;
  links: string | null;
  merchUrl: string | null;
  merchContent: string | null;
  tourContent: string | null;
  requestContent: string | null;
  upcomingContent: string | null;
  previousShowHighlights: string | null;
  addressLine1: string | null;
  city: string | null;
  stateRegion: string | null;
  postalCode: string | null;
  country: string | null;
  hometown: string | null;
  members: string | null;
  contactInfo: string | null;
  capacity: number | null;
  ticketTaxRatePpm: number | null;
  hoursText: string | null;
  parkingDetails: string | null;
  stayRecommendations: string | null;
  heroImage: string | null;
  avatarImage: string | null;
  logoImage: string | null;
  galleryImage: string | null;
  themePreset: string | null;
  themeAccentTone: string | null;
  themeBackdropTone: string | null;
  themeFontPreset: string | null;
  fanShareEnabled: boolean | null;
  pinnedStats: string[];
};

/**
 * FOUR SECTIONS, AND WHICH FOUR DEPENDS ON THE TYPE.
 *
 * Set by the owner 2026-09-01 — "artist page too busy, we need to tone down
 * the customization", then the two shapes verbatim. What this replaced was one
 * seven-section list shared by every profile type and filtered down with
 * per-type conditions, which is how an artist ended up with Basics, About,
 * Media, Details, Press kit, Stats, Theme AND an AI tab: nothing in the
 * structure said what a section was FOR, so each new field found a home and
 * the page grew.
 *
 * Naming the sets per type is the fix. A venue's second section is Event Info
 * because that is what a venue publishes; an artist's is Media because that is
 * what an artist publishes. Neither has to carry the other's fields, and
 * "where does this new field go" now has an answer that can be wrong.
 *
 * A fan gets two. Fans have no catalogue, no room and no press kit, and the
 * old editor gave them a Theme tab and a Details tab that rendered nothing.
 */
const ARTIST_SECTIONS = [
  { id: 'about', label: 'About' },
  { id: 'media', label: 'Media' },
  { id: 'presskit', label: 'Press kit' },
  { id: 'stats', label: 'Stats' },
  { id: 'appearance', label: 'Appearance' },
] as const;

const VENUE_SECTIONS = [
  { id: 'about', label: 'About' },
  { id: 'eventinfo', label: 'Event Info' },
  { id: 'contact', label: 'Contact' },
  { id: 'stats', label: 'Stats' },
  { id: 'appearance', label: 'Appearance' },
] as const;

const FAN_SECTIONS = [
  { id: 'about', label: 'About' },
  { id: 'stats', label: 'Stats' },
] as const;

const SECTIONS = [
  ...ARTIST_SECTIONS,
  ...VENUE_SECTIONS,
  ...FAN_SECTIONS,
] as const;
type SectionId = (typeof SECTIONS)[number]['id'];

function sectionsForType(type: string): readonly { id: SectionId; label: string }[] {
  if (type === 'VENUE') return VENUE_SECTIONS;
  if (type === 'LISTENER') return FAN_SECTIONS;
  return ARTIST_SECTIONS;
}

const inputStyle: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box', padding: '12px 14px', borderRadius: 10,
  border: '1px solid var(--hair-100)', background: 'var(--hair-30)',
  color: 'var(--ink)', fontFamily: 'var(--font-body)', fontSize: '0.9375rem',
};

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div style={{ marginBottom: 20 }}>
      <label style={{ display: 'block', fontSize: '0.9375rem', fontWeight: 600, color: 'var(--ink)', marginBottom: 6 }}>{label}</label>
      {hint && <p style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)', margin: '0 0 8px' }}>{hint}</p>}
      {children}
    </div>
  );
}

function TextField({ value, onChange, placeholder, maxLength }: { value: string; onChange: (v: string) => void; placeholder?: string; maxLength?: number }) {
  return <input maxLength={maxLength} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} style={inputStyle} type="text" value={value} />;
}

/* A venue's own ticket tax rate. The member types a percentage ("8.875");
   the column holds parts per million (88750), so the text the member is
   typing is kept locally — "8." is a legal thing to be halfway through — and
   only a complete, in-range number reaches the saved value. Empty is null:
   "use the published estimate for my state". */
function TaxRateField({ ppm, onChange, invalidMessage }: { ppm: number | null; onChange: (ppm: number | null) => void; invalidMessage: string }) {
  const [text, setText] = useState(() => (ppm == null ? '' : String(ppm / 10_000)));
  const [invalid, setInvalid] = useState(false);
  return (
    <>
      <input
        inputMode="decimal"
        maxLength={8}
        onChange={(e) => {
          const next = e.target.value.replace(/[^0-9.]/g, '');
          setText(next);
          if (next === '') { setInvalid(false); onChange(null); return; }
          const percent = Number(next);
          const value = Math.round(percent * 10_000);
          const ok = /^\d{1,2}(\.\d{0,4})?$/.test(next) && Number.isFinite(percent) && isValidVenueTaxRatePpm(value);
          setInvalid(!ok);
          if (ok) onChange(value);
        }}
        placeholder="8.875"
        style={inputStyle}
        type="text"
        value={text}
      />
      {invalid ? <p role="alert" style={{ color: 'var(--danger-text, var(--accent-text))', fontSize: '0.9375rem', margin: '8px 0 0' }}>{invalidMessage}</p> : null}
    </>
  );
}

function TextAreaField({ value, onChange, placeholder, rows = 4, maxLength }: { value: string; onChange: (v: string) => void; placeholder?: string; rows?: number; maxLength?: number }) {
  return <textarea maxLength={maxLength} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} rows={rows} style={{ ...inputStyle, resize: 'vertical', fontFamily: 'var(--font-body)', lineHeight: 1.5 }} value={value} />;
}

function ImageField({ label, value, onUpload, uploading, onRemove }: { label: string; value: string | null; onUpload: (file: File) => void; uploading: boolean; onRemove?: () => void }) {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div style={{ marginBottom: 20 }}>
      <label style={{ display: 'block', fontSize: '0.9375rem', fontWeight: 600, color: 'var(--ink)', marginBottom: 8 }}>{label}</label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <div style={{
          width: 64, height: 64, borderRadius: 12, flexShrink: 0, overflow: 'hidden',
          background: value ? `url(${value}) center/cover` : 'var(--hair-50)',
          border: '1px solid var(--hair-100)',
        }} />
        <div style={{ flex: 1 }}>
          <button
            className="settings-btn settings-btn-ghost"
            disabled={uploading}
            onClick={() => inputRef.current?.click()}
            type="button"
          >
            {uploading ? t('pageEditor.imageUploading', 'Uploading…') : value ? t('pageEditor.imageReplace', 'Replace image') : t('pageEditor.imageUpload', 'Upload image')}
          </button>
          {value && onRemove && (
            <button
              className="settings-btn settings-btn-ghost"
              disabled={uploading}
              onClick={onRemove}
              style={{ marginLeft: 8 }}
              type="button"
            >
              {t('pageEditor.imageRemove', 'Remove')}
            </button>
          )}
          <input
            accept="image/jpeg,image/png,image/gif,image/webp"
            hidden
            onChange={(e) => { const f = e.target.files?.[0]; if (f) onUpload(f); e.target.value = ''; }}
            ref={inputRef}
            type="file"
          />
        </div>
      </div>
    </div>
  );
}

/**
 * The Creator editing surface — turns the existing, previously-unused
 * /api/profile-editor endpoint into a real mobile-first editor covering
 * every field it accepts, plus the (also previously dormant) theme preset
 * system from profile-design.ts. Grouped into pill sub-tabs rather than one
 * long form since the full field set is large; role-specific fields
 * (tour dates vs. venue hours) only show for the relevant profile type.
 */
export function PageEditor({ profileId, initialSection, onDirtyChange, workspace, onWorkspaceChange }: { profileId: string; initialSection?: string; onDirtyChange?: (dirty: boolean) => void; workspace?: string; onWorkspaceChange?: (workspace: string) => void }) {
  const { locale, t } = useI18n();
  const [data, setData] = useState<EditorProfile | null>(null);
  /* The editor's own profile read FAILED. `data === null` used to be the only
     other state, so a failed read left the whole editor on "Loading your
     page…" for ever (DESIGN_SYNC row 450). */
  const [editorLoadFailed, setEditorLoadFailed] = useState(false);
  /* 'about' is the new front door — 'basics' is gone, and a deep link naming a
     retired section (?editor=theme from a bookmark or an old email) must land
     somewhere real rather than on a blank pane. Whether the named section is
     valid FOR THIS TYPE is settled below, once the profile has loaded and its
     type is known. */
  const resolvedInitialSection = SECTIONS.some((item) => item.id === initialSection)
    ? initialSection as SectionId
    : 'about';
  const [section, setSection] = useState<SectionId>(resolvedInitialSection);
  const canvasRef = useRef<HTMLDivElement>(null);
  const pendingPanel = useRef<SectionId | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const editVersion = useRef(0);
  const genreVersion = useRef(0);
  const dirtyMain = useRef(false);
  const dirtyGenres = useRef(false);
  // An old profile's pending save may settle after the keyed editor unmounts.
  // It must never clear the newly selected profile's unsaved-change guard.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  function reportDirty() {
    if (mounted.current) {
      const changed = dirtyMain.current || dirtyGenres.current;
      setDirty(changed);
      onDirtyChange?.(changed);
    }
  }
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploadingField, setUploadingField] = useState<string | null>(null);
  // Press kit sub-form: friendly text fields serialized into the single
  // pressKitContent JSON column on every change.
  const [kitTagline, setKitTagline] = useState('');
  const [kitQuotesText, setKitQuotesText] = useState('');
  const [kitAchievementsText, setKitAchievementsText] = useState('');
  const [kitContactEmail, setKitContactEmail] = useState('');
  // Genre tags — a separate endpoint (/api/profile/genre) from the batch
  // profile-editor save, so it gets its own save button/state below.
  const [genresText, setGenresText] = useState('');
  const [genresSaving, setGenresSaving] = useState(false);
  const [genresSavedAt, setGenresSavedAt] = useState<number | null>(null);
  const [genresError, setGenresError] = useState<string | null>(null);
  // Booking availability — /api/profile/availability manages its own list
  // of dates independently (add/remove), not part of the batch save either.
  const [availDates, setAvailDates] = useState<AvailabilityEntry[]>([]);
  const [availDateInput, setAvailDateInput] = useState('');
  const [availNoteInput, setAvailNoteInput] = useState('');
  /* Which kind the add form will write. TOUR first because the calendar's
     headline use is "where am I playing" — booking availability is the
     secondary meaning that happened to be here first. */
  const [availKindInput, setAvailKindInput] = useState<'TOUR' | 'AVAILABLE'>('TOUR');
  const [availSaving, setAvailSaving] = useState(false);
  const [availError, setAvailError] = useState<string | null>(null);
  /* The dates read FAILED — distinct from "No dates added yet", which is a
     claim about the calendar the artist keeps (DESIGN_SYNC row 450). */
  const [availLoadFailed, setAvailLoadFailed] = useState(false);
  // Recent activity — read-only feed from /api/profile/activity (who hyped
  // this profile recently); there's nothing to edit, just to show.
  const [hypers, setHypers] = useState<RecentHyper[] | null>(null);
  // The stats board — fixed real counts for artists and venues, from
  // /api/profile/stats. `null` while loading; 'unavailable' when the request
  // failed or the type has no board (a fan's Stats is the picker below).
  const [statBoard, setStatBoard] = useState<StatBoardEntry[] | null | 'unavailable'>(null);
  // Albums and the tracks they hold — /api/albums and /api/artist-media, both
  // owner-gated, both refreshed after an upload or a folder change.
  const [albums, setAlbums] = useState<AlbumRow[] | null>(null);
  const [tracks, setTracks] = useState<TrackRow[] | null>(null);
  /* Either media read FAILED. `albums === null` used to be the only other
     state, so a failed read sat on "Loading…" for ever; a failure says so. */
  const [mediaLoadFailed, setMediaLoadFailed] = useState(false);
  const [fileMb, setFileMb] = useState<number>(60);
  const [albumTitleInput, setAlbumTitleInput] = useState('');
  const [albumDateInput, setAlbumDateInput] = useState('');
  const [albumBusy, setAlbumBusy] = useState<string | null>(null);
  const [albumError, setAlbumError] = useState<string | null>(null);
  const albumArtInputs = useRef<Record<string, HTMLInputElement | null>>({});
  const trackArtInputs = useRef<Record<string, HTMLInputElement | null>>({});

  const loadMedia = useCallback(() => {
    setMediaLoadFailed(false);
    fetch(`/api/albums?profileId=${profileId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`albums ${r.status}`))))
      .then((d) => { setAlbums(d?.albums ?? []); })
      .catch(() => setMediaLoadFailed(true));
    fetch(`/api/artist-media?profileId=${profileId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`artist-media ${r.status}`))))
      .then((d) => { setTracks(d?.tracks ?? []); if (typeof d?.limits?.fileMb === 'number') setFileMb(d.limits.fileMb); })
      .catch(() => setMediaLoadFailed(true));
  }, [profileId]);

  useEffect(() => {
    setSection(resolvedInitialSection);
  }, [resolvedInitialSection]);

  useEffect(() => {
    setData(null);
    setEditorLoadFailed(false);
    fetch(`/api/profile-editor?profileId=${profileId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`profile-editor ${r.status}`))))
      .then((d) => {
        if (!d?.profile) throw new Error('profile-editor: no profile');
        setData(d.profile);
        const kit = parsePressKit(d.profile?.pressKitContent);
        setKitTagline(kit.tagline);
        setKitQuotesText(kit.quotes.map((q) => (q.source ? `${q.quote} — ${q.source}` : q.quote)).join('\n'));
        setKitAchievementsText(kit.achievements.join('\n'));
        setKitContactEmail(kit.contactEmail);
        // Genre isn't part of EDITOR_FIELDS, so pull the current value from
        // the public profile route (already cached/wired) to prefill the field.
        if (d.profile?.slug) {
          fetch(`/api/profile/${d.profile.slug}`)
            .then((r) => (r.ok ? r.json() : null))
            .then((pd) => {
              const genres = pd?.profile?.genres;
              if (Array.isArray(genres)) setGenresText(genres.join(', '));
            })
            .catch(() => {});
        }
      })
      .catch(() => setEditorLoadFailed(true));
  }, [profileId]);

  useEffect(() => {
    setAvailLoadFailed(false);
    fetch(`/api/profile/availability?profileId=${profileId}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`availability ${r.status}`))))
      .then((d) => { setAvailDates(d?.dates ?? []); })
      .catch(() => setAvailLoadFailed(true));
  }, [profileId]);

  useEffect(() => {
    setAlbums(null);
    setTracks(null);
    loadMedia();
  }, [loadMedia]);

  useEffect(() => {
    setStatBoard(null);
    fetch(`/api/profile/stats?profileId=${profileId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setStatBoard(Array.isArray(d?.stats) ? d.stats : 'unavailable'))
      .catch(() => setStatBoard('unavailable'));
  }, [profileId]);

  useEffect(() => {
    fetch('/api/profile/activity')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (d?.hypers) setHypers(d.hypers); })
      .catch(() => {});
  }, [profileId]);

  async function saveGenres() {
    setGenresSaving(true);
    const submittedGenreVersion = genreVersion.current;
    setGenresError(null);
    try {
      const genres = genresText.split(',').map((g) => g.trim()).filter(Boolean).slice(0, 10);
      const res = await fetch('/api/profile/genre', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId, genre: genresText.trim().slice(0, 50), genres }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setGenresError(d.error ?? t('pageEditor.saveGenresFailed', 'Failed to save genres.'));
      } else {
        setGenresSavedAt(Date.now());
        if (submittedGenreVersion === genreVersion.current) { dirtyGenres.current = false; reportDirty(); }
      }
    } catch {
      setGenresError(t('pageEditor.networkError', 'Network error — try again.'));
    } finally {
      setGenresSaving(false);
    }
  }

  async function addAvailabilityDate() {
    if (!availDateInput || availSaving) return;
    setAvailSaving(true);
    setAvailError(null);
    try {
      const res = await fetch('/api/profile/availability', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          profileId,
          date: new Date(availDateInput).toISOString(),
          note: availNoteInput.trim() || undefined,
          kind: availKindInput,
        }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAvailError(d.error ?? t('pageEditor.addDateFailed', 'Could not add that date.'));
      } else {
        setAvailDates((prev) => [...prev, d.date].sort((a, b) => a.date.localeCompare(b.date)));
        setAvailDateInput('');
        setAvailNoteInput('');
      }
    } catch {
      setAvailError(t('pageEditor.networkError', 'Network error — try again.'));
    } finally {
      setAvailSaving(false);
    }
  }

  async function removeAvailabilityDate(id: string) {
    setAvailError(null);
    try {
      const res = await fetch('/api/profile/availability', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      });
      if (res.ok) setAvailDates((prev) => prev.filter((d) => d.id !== id));
    } catch {
      setAvailError(t('pageEditor.networkError', 'Network error — try again.'));
    }
  }

  function set<K extends keyof EditorProfile>(key: K, value: EditorProfile[K]) {
    setData((d) => (d ? { ...d, [key]: value } : d));
    setSavedAt(null);
    editVersion.current += 1;
    dirtyMain.current = true;
    reportDirty();
  }

  function updatePressKit(next: Partial<{ tagline: string; quotesText: string; achievementsText: string; contactEmail: string }>) {
    const tagline = next.tagline ?? kitTagline;
    const quotesText = next.quotesText ?? kitQuotesText;
    const achievementsText = next.achievementsText ?? kitAchievementsText;
    const contactEmail = next.contactEmail ?? kitContactEmail;
    if (next.tagline !== undefined) setKitTagline(next.tagline);
    if (next.quotesText !== undefined) setKitQuotesText(next.quotesText);
    if (next.achievementsText !== undefined) setKitAchievementsText(next.achievementsText);
    if (next.contactEmail !== undefined) setKitContactEmail(next.contactEmail);

    const quotes = quotesText
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const sep = line.lastIndexOf(' — ');
        return sep > 0
          ? { quote: line.slice(0, sep).trim(), source: line.slice(sep + 3).trim() }
          : { quote: line, source: '' };
      });
    const achievements = achievementsText.split('\n').map((line) => line.trim()).filter(Boolean);
    set('pressKitContent', serializePressKit({ tagline, quotes, achievements, contactEmail }));
  }

  async function save() {
    if (!data) return;
    setSaving(true);
    const submittedVersion = editVersion.current;
    setError(null);
    try {
      const res = await fetch('/api/profile-editor', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profileId, ...data }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error ?? t('pageEditor.saveFailed', 'Failed to save.'));
      } else {
        const saved = await res.json() as { warning?: string };
        setSavedAt(Date.now());
        if (submittedVersion === editVersion.current) { dirtyMain.current = false; reportDirty(); }
        // The profile is hidden even if provider cleanup fails. Explain that
        // an old Mux public playback ID may still require manual revocation.
        if (saved.warning) setError(saved.warning);
      }
    } catch {
      setError(t('pageEditor.networkError', 'Network error — try again.'));
    } finally {
      setSaving(false);
    }
  }

  async function albumRequest(path: string, init: RequestInit, busyKey: string) {
    setAlbumBusy(busyKey);
    setAlbumError(null);
    try {
      const res = await fetch(path, init);
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setAlbumError(d.error ?? t('pageEditor.albumRequestFailed', 'Could not save that change.'));
        return false;
      }
      loadMedia();
      return true;
    } catch {
      setAlbumError(t('pageEditor.albumRequestFailed', 'Could not save that change.'));
      return false;
    } finally {
      setAlbumBusy(null);
    }
  }

  async function createAlbum() {
    const title = albumTitleInput.trim();
    if (!title) return;
    const ok = await albumRequest('/api/albums', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profileId, title, ...(albumDateInput ? { releasedOn: albumDateInput } : {}) }),
    }, 'create');
    if (ok) { setAlbumTitleInput(''); setAlbumDateInput(''); }
  }

  async function uploadAlbumArt(albumId: string, file: File) {
    const formData = new FormData();
    formData.append('file', file);
    await albumRequest(`/api/albums/${albumId}/artwork`, { method: 'POST', body: formData }, `art:${albumId}`);
  }

  async function uploadTrackArt(hexId: string, file: File) {
    const formData = new FormData();
    formData.append('file', file);
    await albumRequest(`/api/artist-media/${hexId}/artwork`, { method: 'POST', body: formData }, `trackart:${hexId}`);
  }

  const jsonPatch = (body: unknown): RequestInit => ({ method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  async function uploadImage(field: 'heroImage' | 'avatarImage' | 'logoImage' | 'galleryImage', file: File) {
    setUploadingField(field);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('field', field);
      /* Say WHICH page this image is for. Every other call in this component
         already sends `profileId`; this one did not, and the route answered by
         picking one of the member's profiles arbitrarily — so a member who
         owns both an artist and a venue page could set their band photo and
         watch it appear on the venue instead. */
      formData.append('profileId', profileId);
      const res = await fetch('/api/profile/upload-graphic', { method: 'POST', body: formData });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setError(d.error ?? t('pageEditor.uploadFailed', 'Upload failed.'));
        return;
      }
      const d = await res.json();
      set(field, d.url);
      setSavedAt(Date.now());
    } catch {
      setError(t('pageEditor.uploadFailedRetry', 'Upload failed — try again.'));
    } finally {
      setUploadingField(null);
    }
  }

  /* THERE IS NO AI IN THIS EDITOR ANY MORE, and it is not coming back by
     halves. Whole-page generation went first (2026-08-08, Design System 8):
     it cost tokens on every page and still produced pages that had to be
     hand-edited into a common shape. The two survivors — "refine" and
     "import from your website" — went 2026-09-01 by owner instruction:
     "ditch AI page editor for artists and venues - we're going to go more
     streamlined to save time and storage space."

     The reasoning that kept them ("they only edit content the member already
     supplied") was about safety, never about whether they earned their place.
     They were an eighth section on an editor the owner has called too busy,
     a per-keystroke inference cost, and a second way to write the same fields
     the form already writes. `/api/page-builder/refine` and
     `/api/page-builder/import-website` are deleted with them; the profile is
     a fixed per-type schema filled in by hand. */

  useEffect(() => {
    const id = pendingPanel.current;
    if (!id) return;
    const panel = canvasRef.current?.querySelector<HTMLDetailsElement>(`[data-editor-panel="${id}"]`);
    if (!panel) return;
    pendingPanel.current = null;
    panel.open = true;
    panel.querySelector('summary')?.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'start', behavior: 'auto' });
  }, [workspace]);

  if (!data) {
    return (
      <div role={editorLoadFailed ? 'status' : undefined} style={{ textAlign: 'center', padding: '48px 0', color: 'var(--ink-a65)' }}>
        {editorLoadFailed
          ? t('pageEditor.pageUnavailable', 'Your page could not be loaded just now. Refresh to try again.')
          : t('pageEditor.loadingPage', 'Loading your page…')}
      </div>
    );
  }

  const isVenue = data.type === 'VENUE';
  const isFan = data.type === 'LISTENER';
  const isArtistOrDj = data.type === 'ARTIST';

  /* The type decides the set, and a section outside it falls back to the first
     one rather than rendering an empty pane. That matters because the sets no
     longer overlap: a venue has no Media and an artist has no Contact, so
     ?editor=media on a venue used to be reachable and blank. */
  const visibleSections = sectionsForType(data.type);
  const activeSection: SectionId = workspace === 'about' ? isVenue && section === 'contact' ? 'contact' : 'about'
    : workspace === 'media' ? isVenue || section === 'appearance' ? 'appearance' : 'media'
    : workspace === 'stats' ? 'stats'
    : workspace === 'tour' ? isVenue ? 'eventinfo' : 'about'
    : workspace === 'presskit' ? 'presskit'
    : visibleSections.some((item) => item.id === section) ? section : visibleSections[0].id;
  const panelVisible = (id: SectionId) => !workspace || (workspace === 'about' && (id === 'about' || id === 'contact'))
    || (workspace === 'media' && (id === 'media' || id === 'appearance'))
    || (workspace === 'stats' && id === 'stats')
    || (workspace === 'tour' && id === 'eventinfo')
    || (workspace === 'presskit' && id === 'presskit');

  const previewAvatar = isVenue ? data.logoImage || data.avatarImage : data.avatarImage || data.logoImage;
  const preset = getProfileDesignPreset(data.themePreset);
  const accentTone = getProfileAccentTone(data.themeAccentTone);
  const backdropTone = getProfileBackdropTone(data.themeBackdropTone);
  const openPanel = (id: SectionId) => {
    if (workspace && !panelVisible(id)) {
      pendingPanel.current = id;
      onWorkspaceChange?.(id === 'appearance' || id === 'media' ? 'media' : id === 'eventinfo' ? 'tour' : id === 'stats' ? 'stats' : id === 'presskit' ? 'presskit' : 'about');
      setSection(id);
      return;
    }
    const panel = canvasRef.current?.querySelector<HTMLDetailsElement>(`[data-editor-panel=\"${id}\"]`);
    if (!panel) return;
    panel.open = true;
    panel.querySelector('summary')?.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'start', behavior: 'auto' });
  };

  const tourCalendar = isArtistOrDj && (
            /* The id is the anchor; the `page-editor-anchor-target` class
               beside it was answered by nothing. Note that nothing in the
               product links to `#tour-creator` either — the id stays because a
               deep link to it may exist outside the repository, but nothing
               here is wired to it. */
            <div id="tour-creator">
              <Field
                hint={t('pageEditor.tourCalendarHint', 'Dates you are playing, and dates you are open to be booked. Shows ticketed on iHYPE appear on your page automatically — add the ones that are not.')}
                label={t('pageEditor.tourCalendarLabel', 'Tour calendar')}
              >
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
                  {(['TOUR', 'AVAILABLE'] as const).map((kind) => (
                    <button
                      key={kind}
                      aria-pressed={availKindInput === kind}
                      className={availKindInput === kind ? 'sub-tab active' : 'sub-tab'}
                      onClick={() => setAvailKindInput(kind)}
                      type="button"
                    >
                      {kind === 'TOUR'
                        ? t('pageEditor.tourDateKind', 'Playing')
                        : t('pageEditor.availableDateKind', 'Open to book')}
                    </button>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                  <input
                    onChange={(e) => setAvailDateInput(e.target.value)}
                    style={{ ...inputStyle, flex: '1 1 160px' }}
                    type="date"
                    value={availDateInput}
                  />
                  <input
                    maxLength={200}
                    onChange={(e) => setAvailNoteInput(e.target.value)}
                    placeholder={availKindInput === 'TOUR'
                      ? t('pageEditor.tourNotePlaceholder', 'Venue, city')
                      : t('pageEditor.noteOptionalPlaceholder', 'Note (optional)')}
                    style={{ ...inputStyle, flex: '2 1 200px' }}
                    type="text"
                    value={availNoteInput}
                  />
                  <button
                    className="settings-btn settings-btn-ghost"
                    disabled={availSaving || !availDateInput}
                    onClick={addAvailabilityDate}
                    style={{ flexShrink: 0 }}
                    type="button"
                  >
                    {availSaving ? t('pageEditor.adding', 'Adding…') : t('pageEditor.addDate', 'Add date')}
                  </button>
                </div>
                {availError && <p style={{ color: 'var(--accent-text)', fontSize: '0.9375rem', margin: '0 0 10px' }}>{availError}</p>}
                {availLoadFailed ? (
                  <p className="mmm-editor-hint" role="status">{t('pageEditor.datesUnavailable', 'Your dates could not be loaded just now. Refresh to try again.')}</p>
                ) : availDates.length === 0 ? (
                  <p className="mmm-editor-hint">{t('pageEditor.noDatesYet', 'No dates added yet.')}</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {availDates.map((d) => (
                      <div
                        key={d.id}
                        style={{
                          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                          padding: '10px 12px', borderRadius: 10, border: '1px solid var(--hair-100)',
                          background: 'var(--hair-30)',
                        }}
                      >
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: '0.9375rem', color: 'var(--ink)', fontWeight: 600 }}>
                              {/* A calendar DAY, stored at UTC midnight — read in the
                                  viewer's zone this listed the day before the one the
                                  artist picked, while the public pane read it as UTC
                                  (DESIGN_SYNC row 460). */}
                              {formatCalendarDay(locale, d.date)}
                            </span>
                            {/* A row whose kind is missing is a pre-`kind` row, and
                                the column defaults to AVAILABLE, so that is what it
                                is labelled rather than guessed at. */}
                            <span style={{
                              /* Mono eyebrow at .18em, matching the others in this
                                 file: DS8 exempts the tracked mono scale from the
                                 15px floor only at >= .14em, and lint enforces it. */
                              fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', letterSpacing: '.18em',
                              textTransform: 'uppercase', color: 'var(--ink-a65)',
                            }}>
                              {d.kind === 'TOUR'
                                ? t('pageEditor.tourDateKind', 'Playing')
                                : t('pageEditor.availableDateKind', 'Open to book')}
                            </span>
                          </div>
                          {d.note && <div style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)' }}>{d.note}</div>}
                        </div>
                        <button
                          className="settings-btn settings-btn-ghost"
                          onClick={() => removeAvailabilityDate(d.id)}
                          style={{ padding: '6px 12px', fontSize: '0.9375rem' }}
                          type="button"
                        >
                          {t('pageEditor.remove', 'Remove')}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </Field>
            </div>
          );

  return (
    <div className="profile-editor-canvas" ref={canvasRef}>
      {(!workspace || dirty || ['about', 'media', 'tour', 'presskit'].includes(workspace)) && <div className="profile-editor-savebar">
        <div role="status" aria-live="polite">
          {error || genresError ? <span className="profile-editor-error">{error || genresError}</span> : dirty
            ? t('pageEditor.unsavedChanges', 'Unsaved changes')
            : (savedAt || genresSavedAt) ? t('pageEditor.saved', 'Saved') : t('pagesHome.editingLabel', 'EDITING')}
        </div>
        <button className="settings-btn settings-btn-accent" disabled={saving || genresSaving} onClick={() => { void save(); if (dirtyGenres.current && !genresSaving) void saveGenres(); }} type="button">
          {saving || genresSaving ? t('pageEditor.saving', 'Saving…') : t('pageEditor.saveChanges', 'Save changes')}
        </button>
      </div>}
      {!isFan && (!workspace || workspace === 'about') && (
        <div className="profile-editor-sheet" aria-label={t('pageEditor.draftCanvas', 'Draft page preview')} style={{ background: backdropTone.surface ?? preset.surface, color: preset.text, borderColor: preset.border }}>
          <button className="profile-editor-artwork" type="button"
            aria-label={t('pageStudio.hero', 'Hero banner (3:1 recommended)')}
            onClick={() => openPanel('appearance')}
            style={{ background: data.heroImage ? `url(${JSON.stringify(data.heroImage)}) center/cover` : backdropTone.hero ?? preset.hero }}>
            <span>{t('pageEditor.editArtwork', 'Edit artwork')}</span>
          </button>
          <div className="profile-editor-identity">
            <button type="button" className="profile-editor-avatar" aria-label={isVenue ? t('pageStudio.logo', 'Logo (transparent PNG or WebP recommended)') : t('pageStudio.avatar', 'Square avatar (1:1 recommended)')} onClick={() => openPanel('appearance')} style={{ background: previewAvatar ? `url(${JSON.stringify(previewAvatar)}) center/cover` : preset.panel }}>
              {!previewAvatar && data.name.slice(0, 1)}
            </button>
            <button type="button" className="profile-editor-identity-copy" onClick={() => openPanel('about')}>
              <strong style={{ color: accentTone.accent ?? preset.accent }}>{data.name}</strong>
              {data.headline && <span>{data.headline}</span>}
              {data.bio && <span>{data.bio}</span>}
              <span className="profile-editor-edit-label">{t('pageEditor.editIdentity', 'Edit name, bio and links')}</span>
            </button>
          </div>
          {!workspace && <div className="profile-editor-jump">
            {visibleSections.filter(item => item.id !== 'about' && item.id !== 'appearance').map(item => (
              <button key={item.id} type="button" onClick={() => openPanel(item.id)}>{editorSectionLabel(t, item.label)}</button>
            ))}
          </div>}
          <p className="profile-editor-preview-note">{t('pageEditor.draftPreviewNote', 'Draft preview of your artwork and identity. Save changes, then View as visitor to see the complete published page.')}</p>
        </div>
      )}

      {workspace === 'dashboard' && (
        <div className="creator-workspace-highlights">
          <h2>{t('pageRoleModules.dashboardTitle', 'Dashboard')}</h2>
          {Array.isArray(statBoard) ? <div className="creator-workspace-metrics">{statBoard.slice(0, 3).map(stat => <div key={stat.key}><strong>{stat.value === null ? '—' : formatNumber(locale, stat.value)}</strong><span>{statBoardLabel(t, stat.label)}</span></div>)}</div>
            : <p role="status">{statBoard === 'unavailable' ? t('pageEditor.statBoardUnavailable', 'Stats could not be loaded. Reload to try again.') : t('pageEditor.loading', 'Loading…')}</p>}
          <CreatorReadiness draft={data} tracks={tracks} mediaFailed={mediaLoadFailed} dirty={dirty} onEdit={openPanel} />
        </div>
      )}
      {!workspace && (isArtistOrDj || isVenue) && <CreatorReadiness draft={data} tracks={tracks} mediaFailed={mediaLoadFailed} dirty={dirty} onEdit={openPanel} />}

      {panelVisible('about') && visibleSections.some(item => item.id === 'about') && (
        <details className="profile-editor-panel" data-editor-panel="about" open={activeSection === 'about'}>
          <summary>{editorSectionLabel(t, 'About')}</summary>
          <div className="sub-panel">
          <Field label={t('pageEditor.nameLabel', 'Name')}><TextField maxLength={120} onChange={(v) => set('name', v)} value={data.name} /></Field>
          <Field hint={t('pageEditor.headlineHint', 'A short one-liner shown near your name')} label={t('pageEditor.headlineLabel', 'Headline')}>
            <TextField maxLength={180} onChange={(v) => set('headline', v ?? '')} placeholder={t('pageEditor.headlinePlaceholder', 'e.g. Indie rock from Portland')} value={data.headline ?? ''} />
          </Field>

          {isArtistOrDj && (
            <>
              <Field hint={t('pageEditor.genresHint', 'Comma-separated — shown on your public page and used for discovery')} label={t('pageEditor.genresLabel', 'Genre')}>
                <input
                  list="ihype-editor-genre-suggestions"
                  onChange={(e) => { setGenresText(e.target.value); setGenresSavedAt(null); genreVersion.current += 1; dirtyGenres.current = true; reportDirty(); }}
                  placeholder={t('pageEditor.genresPlaceholder', 'dream-pop, shoegaze, lo-fi')}
                  style={inputStyle}
                  type="text"
                  value={genresText}
                />
                <datalist id="ihype-editor-genre-suggestions">
                  {MUSIC_GENRES.map((g) => <option key={g} value={g} />)}
                </datalist>
                {/* Genres save through their own endpoint, so they keep their own
                    button for individual saves — the sticky Save action includes dirty genres. */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 8 }}>
                  <button className="settings-btn settings-btn-ghost" disabled={genresSaving} onClick={saveGenres} type="button">
                    {genresSaving ? t('pageEditor.saving', 'Saving…') : t('pageEditor.saveGenres', 'Save genres')}
                  </button>
                  {genresError && <span style={{ color: 'var(--accent-text)', fontSize: '0.9375rem' }}>{genresError}</span>}
                  {genresSavedAt && !genresError && <span style={{ color: 'var(--role-venue)', fontSize: '0.9375rem', fontFamily: 'var(--font-mono)' }}>✓ {t('pageEditor.saved', 'Saved')}</span>}
                </div>
              </Field>
              <Field hint={t('pageEditor.originHint', 'Where the act is from — shown on your page and used for local discovery')} label={t('pageEditor.originLabel', 'Origin')}>
                <TextField maxLength={120} onChange={(v) => set('hometown', v)} placeholder={t('pageEditor.originPlaceholder', 'Portland, ME')} value={data.hometown ?? ''} />
              </Field>
            </>
          )}

          <Field label={t('pageEditor.bioLabel', 'Bio')}><TextAreaField maxLength={1000} onChange={(v) => set('bio', v)} rows={3} value={data.bio ?? ''} /></Field>

          {isArtistOrDj && (
            <Field hint={t('pageEditor.membersHint', 'One per line — name, then instrument if you want')} label={t('pageEditor.membersLabel', 'Members')}>
              <TextAreaField maxLength={2000} onChange={(v) => set('members', v)} placeholder={t('pageEditor.membersPlaceholder', 'Sam Reyes — vocals, guitar\nJo Okafor — bass')} rows={4} value={data.members ?? ''} />
            </Field>
          )}

          {isVenue && (
            <Field hint={t('pageEditor.capacityHint', 'Maximum room size — one event can still be capped lower')} label={t('pageEditor.capacityLabel', 'Capacity')}>
              {/* capacity is an Int on Profile and the editor schema rejects a
                  string, so the digits are parsed here rather than shipped raw.
                  An emptied field means "not stated", which is null, not 0 — a
                  venue with capacity 0 is a closed room. */}
              <TextField
                maxLength={6}
                onChange={(v) => {
                  const digits = v.replace(/[^0-9]/g, '');
                  set('capacity', digits === '' ? null : Number(digits));
                }}
                placeholder="250"
                value={data.capacity == null ? '' : String(data.capacity)}
              />
            </Field>
          )}

          <Field label={t('pageEditor.linksLabel', 'Links')} hint={t('pageEditor.linksHint', 'One per line — website, socials, streaming')}>
            <TextAreaField maxLength={5000} onChange={(v) => set('links', v)} rows={3} value={data.links ?? ''} />
          </Field>

          <Field hint={t('pageEditor.aboutHint', 'The main story on your page — as long as you want')} label={t('pageEditor.aboutLabel', 'About')}>
            <TextAreaField maxLength={5000} onChange={(v) => set('aboutContent', v)} rows={8} value={data.aboutContent ?? ''} />
          </Field>

          {isVenue && !workspace && (
            <>
              <ImageField label={t('pageEditor.logoLabel', 'Logo')} onRemove={() => set('logoImage', null)} onUpload={(f) => uploadImage('logoImage', f)} uploading={uploadingField === 'logoImage'} value={data.logoImage} />
              <ImageField label={t('pageEditor.heroBannerLabel', 'Hero banner')} onRemove={() => set('heroImage', null)} onUpload={(f) => uploadImage('heroImage', f)} uploading={uploadingField === 'heroImage'} value={data.heroImage} />
              <ImageField label={t('pageEditor.galleryCoverLabel', 'Room photo')} onRemove={() => set('galleryImage', null)} onUpload={(f) => uploadImage('galleryImage', f)} uploading={uploadingField === 'galleryImage'} value={data.galleryImage} />
            </>
          )}

          {!workspace && tourCalendar}

          {isFan && (
            <>
              <Field hint={t('pageEditor.topFiveHint', 'One item per line')} label={t('pageEditor.topFiveLabel', 'Top 5')}>
                <TextAreaField maxLength={2000} onChange={(v) => set('topFiveContent', v)} rows={5} value={data.topFiveContent ?? ''} />
              </Field>
              <Field label={t('pageEditor.nowPlayingLabel', 'Now playing / current mood')}><TextField maxLength={240} onChange={(v) => set('nowPlaying', v)} value={data.nowPlaying ?? ''} /></Field>
            </>
          )}
          </div>
        </details>
      )}

      {workspace === 'tour' && isArtistOrDj && <section className="profile-editor-panel"><div className="sub-panel">{tourCalendar}</div></section>}

      {panelVisible('appearance') && visibleSections.some(item => item.id === 'appearance') && (
        <details className="profile-editor-panel" data-editor-panel="appearance" open={activeSection === 'appearance'}>
          <summary>{editorSectionLabel(t, 'Appearance')}</summary>
          <div className="sub-panel">
          <h2>{t('pageStudio.title', 'Page Studio')}</h2>
          <Field label={t('pageStudio.theme', 'Choose a professionally designed theme')}>
            <select style={inputStyle} value={data.themePreset ?? 'midnight-neon'} onChange={(e) => set('themePreset', e.target.value)}>
              {profileDesignPresets.map((item) => <option key={item.id} value={item.id}>{item.label} — {item.description}</option>)}
            </select>
          </Field>
          <Field label={t('pageStudio.accent', 'Accent color')}>
            <select style={inputStyle} value={data.themeAccentTone ?? 'preset'} onChange={(e) => set('themeAccentTone', e.target.value)}>
              {profileAccentTones.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </Field>
          <Field label={t('pageStudio.background', 'Background style')}>
            <select style={inputStyle} value={data.themeBackdropTone ?? 'preset'} onChange={(e) => set('themeBackdropTone', e.target.value)}>
              {profileBackdropTones.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </Field>
          <Field label={t('pageStudio.typography', 'Typography')}>
            <select style={inputStyle} value={data.themeFontPreset ?? 'night-broadcast'} onChange={(e) => set('themeFontPreset', e.target.value)}>
              {profileFontPresets.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </Field>
          <h3>{t('pageStudio.uploadTitle', 'Upload your own artwork')}</h3>
          <p>{t('pageStudio.uploadGuide', 'Use original artwork you own or have permission to publish. Recommended: wide hero banner 1920 × 640 px (3:1), square avatar/logo 1000 × 1000 px, and room/gallery image 1600 × 900 px. Keep text and faces away from the edges because mobile screens crop images.')}</p>
          <p>{t('pageStudio.uploadFormats', 'Accepted formats: JPEG, PNG, GIF or WebP. Use sRGB and compress files for fast loading. The upload service validates file size and type; artwork may be cropped to fit the selected layout.')}</p>
          <ImageField label={t('pageStudio.hero', 'Hero banner (3:1 recommended)')} value={data.heroImage} uploading={uploadingField === 'heroImage'} onUpload={(file) => uploadImage('heroImage', file)} onRemove={() => set('heroImage', null)} />
          <ImageField label={t('pageStudio.avatar', 'Square avatar (1:1 recommended)')} value={data.avatarImage} uploading={uploadingField === 'avatarImage'} onUpload={(file) => uploadImage('avatarImage', file)} onRemove={() => set('avatarImage', null)} />
          <ImageField label={t('pageStudio.logo', 'Logo (transparent PNG or WebP recommended)')} value={data.logoImage} uploading={uploadingField === 'logoImage'} onUpload={(file) => uploadImage('logoImage', file)} onRemove={() => set('logoImage', null)} />
          {workspace && isVenue && <ImageField label={t('pageEditor.galleryCoverLabel', 'Room photo')} onRemove={() => set('galleryImage', null)} onUpload={(f) => uploadImage('galleryImage', f)} uploading={uploadingField === 'galleryImage'} value={data.galleryImage} />}
          <h3>{t('pageStudio.aiTitle', 'Ask AI to design your artwork')}</h3>
          <p>{t('pageStudio.aiGuide', 'Copy this ready-made prompt into your preferred image generator. Upload the resulting image above after checking it meets the specifications.')}</p>
          <textarea readOnly aria-label={t('pageStudio.aiPrompt', 'Suggested AI artwork prompt')} rows={5} style={inputStyle} value={`Create an original 1920x640 pixel hero banner for an iHYPE creator page named "${data.name}". Style: ${preset.label}. Mood: ${data.headline || 'expressive, contemporary music'}. Make a cinematic composition with a clear center safe area for overlaid interface text. Do not include words, logos, celebrity likenesses or copyrighted characters. Use high contrast and accessible colors. Export as optimized sRGB WebP or PNG.`} />
          <button className="settings-btn settings-btn-ghost" type="button" onClick={() => {
            const prompt = `Create original 1920x640 hero artwork for ${data.name}. Style: ${preset.label}. Mood: ${data.headline || 'contemporary music'}. Keep center clear for readable overlay text; no words, logos, celebrities or copyrighted characters. Export optimized sRGB WebP or PNG.`;
            void navigator.clipboard.writeText(prompt).catch(() => setError('Clipboard unavailable. Select and copy the prompt above.'));
          }}>{t('pageStudio.copyPrompt', 'Copy AI prompt')}</button>
          </div>
        </details>
      )}

      {panelVisible('media') && visibleSections.some(item => item.id === 'media') && (
        <details className="profile-editor-panel" data-editor-panel="media" open={activeSection === 'media'}>
          <summary>{editorSectionLabel(t, 'Media')}</summary>
          <div className="sub-panel">
          {/* Songs upload lived on the PUBLIC artist page's Tracks tab and
              nowhere in the editor, so the one section named Media held four
              image slots and no music. TrackUploadPanel is the same component,
              mounted where an owner looks for it. */}
          <TrackUploadPanel albums={albums ?? []} fileMb={fileMb} onUploaded={loadMedia} profileId={profileId} />

          {/* ── Albums ─────────────────────────────────────────────────
              A folder with a title, a date and one cover; tracks are filed
              into it from the list below. A track with its own cover keeps
              it, a track without one shows the album's — the artist's
              choice, per graphic (owner, 2026-09-02). */}
          <div id="albums" style={{ marginTop: 26 }}>
            <Field
              hint={t('pageEditor.albumsHint', 'Group your tracks. Give the album one cover, or give each track its own — either works.')}
              label={t('pageEditor.albumsLabel', 'Albums')}
            >
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                <input
                  maxLength={120}
                  onChange={(e) => setAlbumTitleInput(e.target.value)}
                  placeholder={t('pageEditor.albumTitlePlaceholder', 'Album title')}
                  style={{ ...inputStyle, flex: '2 1 200px' }}
                  type="text"
                  value={albumTitleInput}
                />
                <input
                  onChange={(e) => setAlbumDateInput(e.target.value)}
                  style={{ ...inputStyle, flex: '1 1 160px' }}
                  title={t('pageEditor.albumReleaseDate', 'Release date (optional)')}
                  type="date"
                  value={albumDateInput}
                />
                <button
                  className="settings-btn settings-btn-ghost"
                  disabled={albumBusy !== null || !albumTitleInput.trim()}
                  onClick={createAlbum}
                  style={{ flexShrink: 0 }}
                  type="button"
                >
                  {albumBusy === 'create' ? t('pageEditor.creating', 'Creating…') : t('pageEditor.createAlbum', 'Create album')}
                </button>
              </div>
              {albumError && <p style={{ color: 'var(--accent-text)', fontSize: '0.9375rem', margin: '0 0 10px' }}>{albumError}</p>}
              {mediaLoadFailed ? (
                <p className="mmm-editor-hint" role="status">{t('pageEditor.mediaUnavailable', 'Your albums and tracks could not be loaded just now. Refresh to try again.')}</p>
              ) : albums === null ? (
                <p className="mmm-editor-hint">{t('pageEditor.loading', 'Loading…')}</p>
              ) : albums.length === 0 ? (
                <p className="mmm-editor-hint">{t('pageEditor.noAlbumsYet', 'No albums yet. Tracks without one list as singles.')}</p>
              ) : (
                <div className="mmm-editor-stack">
                  {albums.map((album) => (
                    <div
                      key={album.id}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 12, padding: '10px 12px',
                        borderRadius: 10, border: '1px solid var(--hair-100)', background: 'var(--hair-30)',
                      }}
                    >
                      <div style={{
                        width: 48, height: 48, borderRadius: 8, flexShrink: 0, overflow: 'hidden',
                        background: album.artworkUrl ? `url(${album.artworkUrl}) center/cover` : 'var(--hair-50)',
                        border: '1px solid var(--hair-100)',
                      }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <input
                          aria-label={t('pageEditor.albumTitleLabel', 'Album title')}
                          defaultValue={album.title}
                          maxLength={120}
                          onBlur={(e) => {
                            const title = e.target.value.trim();
                            if (title && title !== album.title) {
                              void albumRequest(`/api/albums/${album.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) }, `title:${album.id}`);
                            }
                          }}
                          style={{ ...inputStyle, padding: '8px 10px' }}
                          type="text"
                        />
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: '0.9375rem', color: 'var(--ink-a65)', marginTop: 6 }}>
                          <span>{`${album.trackCount} ${album.trackCount === 1 ? t('pageEditor.trackSingular', 'track') : t('pageEditor.trackPlural', 'tracks')}`}</span>
                          <span>·</span>
                          {/* The album's release moment. Setting a future date schedules
                              every track in the folder; "Launch now" releases them. */}
                          <input
                            aria-label={t('pageEditor.albumReleaseDate', 'Release date and time')}
                            defaultValue={toLocalInput(album.releasedOn)}
                            disabled={albumBusy !== null}
                            onBlur={(e) => {
                              const v = e.target.value;
                              const next = v ? new Date(v).toISOString() : null;
                              if (next !== album.releasedOn) {
                                void albumRequest(`/api/albums/${album.id}`, jsonPatch({ releasedOn: next }), `date:${album.id}`);
                              }
                            }}
                            style={{ ...inputStyle, width: 'auto', padding: '6px 8px', fontSize: '0.9375rem' }}
                            type="datetime-local"
                          />
                          {album.release === 'scheduled' && (
                            <button
                              className="settings-btn settings-btn-ghost"
                              disabled={albumBusy !== null}
                              onClick={() => { void albumRequest(`/api/albums/${album.id}`, jsonPatch({ releasedOn: 'now' }), `launch:${album.id}`); }}
                              type="button"
                            >
                              {t('pageEditor.launchNow', 'Launch now')}
                            </button>
                          )}
                          {album.release === 'scheduled' && <span>{t('pageEditor.releaseScheduled', 'Scheduled')}</span>}
                        </div>
                      </div>
                      <input
                        accept="image/jpeg,image/png,image/gif,image/webp"
                        hidden
                        onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadAlbumArt(album.id, f); e.target.value = ''; }}
                        ref={(el) => { albumArtInputs.current[album.id] = el; }}
                        type="file"
                      />
                      <button
                        className="settings-btn settings-btn-ghost"
                        disabled={albumBusy !== null}
                        onClick={() => albumArtInputs.current[album.id]?.click()}
                        type="button"
                      >
                        {albumBusy === `art:${album.id}` ? t('pageEditor.uploading', 'Uploading…') : album.artworkUrl ? t('pageEditor.replaceCover', 'Replace cover') : t('pageEditor.addCover', 'Add cover')}
                      </button>
                      {album.artworkUrl && (
                        <button
                          className="settings-btn settings-btn-ghost"
                          disabled={albumBusy !== null}
                          onClick={() => { void albumRequest(`/api/albums/${album.id}`, jsonPatch({ artworkUrl: null }), `unart:${album.id}`); }}
                          type="button"
                        >
                          {t('pageEditor.removeCover', 'Remove cover')}
                        </button>
                      )}
                      <button
                        aria-label={t('pageEditor.deleteAlbum', 'Delete album')}
                        className="settings-btn settings-btn-ghost"
                        disabled={albumBusy !== null}
                        onClick={() => {
                          if (window.confirm(t('pageEditor.deleteAlbumConfirm', 'Delete this album? Its tracks stay up as singles.'))) {
                            void albumRequest(`/api/albums/${album.id}`, { method: 'DELETE' }, `delete:${album.id}`);
                          }
                        }}
                        title={t('pageEditor.deleteAlbumHint', 'Deletes the folder. Its tracks stay up as singles.')}
                        type="button"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </Field>

            {tracks !== null && tracks.length > 0 && (
              <Field
                hint={t('pageEditor.trackAlbumsHint', 'Which album each track sits in. Leave it blank for a single.')}
                label={t('pageEditor.tracksLabel', 'Tracks')}
              >
                {/* Renders nothing once every track carries a reading, so it
                    is a task that finishes rather than a permanent control. */}
                <LoudnessMeasureButton onMeasured={loadMedia} tracks={tracks} />
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {tracks.map((track) => (
                    <div
                      key={track.hexId}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px',
                        borderRadius: 10, border: '1px solid var(--hair-100)', background: 'var(--hair-30)',
                      }}
                    >
                      <div style={{
                        width: 36, height: 36, borderRadius: 6, flexShrink: 0, overflow: 'hidden',
                        background: (track.artworkUrl ?? albums?.find((a) => a.id === track.albumId)?.artworkUrl)
                          ? `url(${track.artworkUrl ?? albums?.find((a) => a.id === track.albumId)?.artworkUrl}) center/cover`
                          : 'var(--hair-50)',
                        border: '1px solid var(--hair-100)',
                      }} />
                      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <input
                          aria-label={t('pageEditor.trackTitleLabel', 'Track title')}
                          defaultValue={track.title}
                          disabled={albumBusy !== null}
                          maxLength={200}
                          onBlur={(e) => {
                            const title = e.target.value.trim();
                            if (title && title !== track.title) void albumRequest(`/api/artist-media/${track.hexId}`, jsonPatch({ title }), `title:${track.hexId}`);
                          }}
                          style={{ ...inputStyle, padding: '6px 8px' }}
                          type="text"
                        />
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: '0.9375rem', color: 'var(--ink-a65)' }}>
                          <span>{trackReleaseLabel(track, t, locale)}</span>
                          {/* Release controls. A held track shows none: the hold is
                              lifted in review, not by the artist's date picker. */}
                          {(track.isPublished || track.publishAt) && (
                            <>
                              <input
                                aria-label={t('pageEditor.trackReleaseAt', 'Release date and time')}
                                defaultValue={toLocalInput(track.publishAt)}
                                disabled={albumBusy !== null}
                                onBlur={(e) => {
                                  const v = e.target.value;
                                  const next = v ? new Date(v).toISOString() : 'now';
                                  const current = track.publishAt ?? 'now';
                                  if (next !== current) void albumRequest(`/api/artist-media/${track.hexId}`, jsonPatch({ release: next }), `rel:${track.hexId}`);
                                }}
                                style={{ ...inputStyle, width: 'auto', padding: '4px 8px', fontSize: '0.9375rem' }}
                                type="datetime-local"
                              />
                              {!track.isPublished && (
                                <button
                                  className="settings-btn settings-btn-ghost"
                                  disabled={albumBusy !== null}
                                  onClick={() => { void albumRequest(`/api/artist-media/${track.hexId}`, jsonPatch({ release: 'now' }), `launch:${track.hexId}`); }}
                                  type="button"
                                >
                                  {t('pageEditor.launchNow', 'Launch now')}
                                </button>
                              )}
                            </>
                          )}
                          {/* Free use, changeable AFTER upload. `GET /api/artist-media`
                              has always returned this column and `PATCH` has always
                              accepted it, but the only control that wrote it lived in
                              `ArtistMediaPlaylist`, which is mounted on no page — so an
                              artist could set free use once, in the upload form, and
                              never take it back. Consent that cannot be withdrawn is
                              not consent. Held tracks are excluded for the same reason
                              the release controls are: nothing an artist ticks should
                              move a track that is under review. */}
                          {(track.isPublished || track.publishAt) && (
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: albumBusy !== null ? 'default' : 'pointer' }}>
                              <input
                                checked={track.freeUseEnabled}
                                disabled={albumBusy !== null}
                                onChange={(e) => {
                                  void albumRequest(
                                    `/api/artist-media/${track.hexId}`,
                                    jsonPatch({ freeUseEnabled: e.target.checked }),
                                    `freeuse:${track.hexId}`,
                                  );
                                }}
                                type="checkbox"
                              />
                              {t('pageEditor.trackFreeUse', 'Free use — promoters may add this to playlists')}
                            </label>
                          )}
                        </div>
                      </div>
                      <select
                        aria-label={t('pageEditor.trackAlbumLabel', 'Album')}
                        disabled={albumBusy !== null || !albums}
                        onChange={(e) => {
                          const albumId = e.target.value || null;
                          void albumRequest(`/api/artist-media/${track.hexId}`, jsonPatch({ albumId }), `track:${track.hexId}`);
                        }}
                        style={{ ...inputStyle, width: 'auto', padding: '8px 10px' }}
                        value={track.albumId ?? ''}
                      >
                        <option value="">{t('pageEditor.singleOption', 'Single')}</option>
                        {(albums ?? []).map((album) => <option key={album.id} value={album.id}>{album.title}</option>)}
                      </select>
                      <input
                        accept="image/jpeg,image/png,image/gif,image/webp"
                        hidden
                        onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadTrackArt(track.hexId, f); e.target.value = ''; }}
                        ref={(el) => { trackArtInputs.current[track.hexId] = el; }}
                        type="file"
                      />
                      <button
                        className="settings-btn settings-btn-ghost"
                        disabled={albumBusy !== null}
                        onClick={() => trackArtInputs.current[track.hexId]?.click()}
                        type="button"
                      >
                        {albumBusy === `trackart:${track.hexId}` ? t('pageEditor.uploading', 'Uploading…') : track.artworkUrl ? t('pageEditor.replaceCover', 'Replace cover') : t('pageEditor.addCover', 'Add cover')}
                      </button>
                      {track.artworkUrl && (
                        <button
                          className="settings-btn settings-btn-ghost"
                          disabled={albumBusy !== null}
                          onClick={() => { void albumRequest(`/api/artist-media/${track.hexId}`, jsonPatch({ artworkUrl: null }), `unart:${track.hexId}`); }}
                          type="button"
                        >
                          {t('pageEditor.removeCover', 'Remove cover')}
                        </button>
                      )}
                      <button
                        aria-label={t('pageEditor.deleteTrack', 'Delete track')}
                        className="settings-btn settings-btn-ghost"
                        disabled={albumBusy !== null}
                        onClick={() => {
                          if (window.confirm(t('pageEditor.deleteTrackConfirm', 'Delete this track? Its audio and cover are removed and cannot be recovered.'))) {
                            void albumRequest(`/api/artist-media/${track.hexId}`, { method: 'DELETE' }, `deltrack:${track.hexId}`);
                          }
                        }}
                        title={t('pageEditor.deleteTrackHint', 'Removes the track, its audio and its cover.')}
                        type="button"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              </Field>
            )}
          </div>

          <div style={{ marginTop: 22 }}>
            <ImageField label={t('pageEditor.avatarLabel', 'Avatar')} onRemove={() => set('avatarImage', null)} onUpload={(f) => uploadImage('avatarImage', f)} uploading={uploadingField === 'avatarImage'} value={data.avatarImage} />
            <ImageField label={t('pageEditor.logoLabel', 'Logo')} onRemove={() => set('logoImage', null)} onUpload={(f) => uploadImage('logoImage', f)} uploading={uploadingField === 'logoImage'} value={data.logoImage} />
            <ImageField label={t('pageEditor.heroBannerLabel', 'Hero banner')} onRemove={() => set('heroImage', null)} onUpload={(f) => uploadImage('heroImage', f)} uploading={uploadingField === 'heroImage'} value={data.heroImage} />
            <ImageField label={t('pageEditor.galleryCoverLabel', 'Gallery cover')} onRemove={() => set('galleryImage', null)} onUpload={(f) => uploadImage('galleryImage', f)} uploading={uploadingField === 'galleryImage'} value={data.galleryImage} />
          </div>
          </div>
        </details>
      )}

      {panelVisible('eventinfo') && visibleSections.some(item => item.id === 'eventinfo') && (
        <details className="profile-editor-panel" data-editor-panel="eventinfo" open={activeSection === 'eventinfo'}>
          <summary>{editorSectionLabel(t, 'Event Info')}</summary>
          <div className="sub-panel">
          <Field label={t('pageEditor.addressLabel', 'Address')}><TextField maxLength={240} onChange={(v) => set('addressLine1', v)} value={data.addressLine1 ?? ''} /></Field>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <Field label={t('pageEditor.cityLabel', 'City')}><TextField maxLength={120} onChange={(v) => set('city', v)} value={data.city ?? ''} /></Field>
            <Field label={t('pageEditor.stateLabel', 'State')}><TextField maxLength={120} onChange={(v) => set('stateRegion', v)} value={data.stateRegion ?? ''} /></Field>
            <Field label={t('pageEditor.postalCodeLabel', 'Postal code')}><TextField maxLength={40} onChange={(v) => set('postalCode', v)} value={data.postalCode ?? ''} /></Field>
            <Field label={t('pageEditor.countryLabel', 'Country')}><TextField maxLength={80} onChange={(v) => set('country', v)} value={data.country ?? ''} /></Field>
          </div>
          {/* The venue is the merchant and remits the tax, so its figure beats
              the published table. The hint names the estimate a blank field
              falls back to, computed from the address typed above. */}
          <Field
            hint={(() => {
              const table = salesTaxRatesForVenue({ stateRegion: data.stateRegion, country: data.country });
              const estimate = table ? formatNumber(locale, (table.stateRatePpm + table.avgLocalRatePpm) / 10_000) : null;
              return estimate
                ? `${t('pageEditor.ticketTaxRateHintEstimate', 'Your combined sales or admissions tax rate, as a percentage. Leave blank to use the published estimate for your state:')} ${estimate}%. ${t('pageEditor.ticketTaxRateHintExempt', 'Enter 0 if your tickets are exempt.')}`
                : `${t('pageEditor.ticketTaxRateHintNoState', 'Your combined sales or admissions tax rate, as a percentage. Leave blank and no tax is added until your address names a US state.')} ${t('pageEditor.ticketTaxRateHintExempt', 'Enter 0 if your tickets are exempt.')}`;
            })()}
            label={t('pageEditor.ticketTaxRateLabel', 'Ticket tax rate (%)')}
          >
            <TaxRateField
              invalidMessage={t('pageEditor.ticketTaxRateInvalid', 'Enter a percentage between 0 and 25, with up to four decimal places.')}
              onChange={(v) => set('ticketTaxRatePpm', v)}
              ppm={data.ticketTaxRatePpm}
            />
          </Field>
          <Field label={t('pageEditor.hoursLabel', 'Hours')}><TextAreaField maxLength={500} onChange={(v) => set('hoursText', v)} rows={3} value={data.hoursText ?? ''} /></Field>
          <Field label={t('pageEditor.parkingDetailsLabel', 'Parking details')}><TextAreaField maxLength={1000} onChange={(v) => set('parkingDetails', v)} rows={3} value={data.parkingDetails ?? ''} /></Field>
          <Field label={t('pageEditor.stayRecommendationsLabel', 'Stay recommendations')}><TextAreaField maxLength={1000} onChange={(v) => set('stayRecommendations', v)} rows={3} value={data.stayRecommendations ?? ''} /></Field>
          </div>
        </details>
      )}

      {panelVisible('contact') && visibleSections.some(item => item.id === 'contact') && (
        <details className="profile-editor-panel" data-editor-panel="contact" open={activeSection === 'contact'}>
          <summary>{editorSectionLabel(t, 'Contact')}</summary>
          <div className="sub-panel">
          <Field
            hint={t('pageEditor.contactInfoHint', 'How artists and bookers reach you — email, phone, or whoever handles booking')}
            label={t('pageEditor.contactInfoLabel', 'Booking contact')}
          >
            <TextAreaField maxLength={1000} onChange={(v) => set('contactInfo', v)} placeholder={t('pageEditor.contactInfoPlaceholder', 'booking@yourvenue.com')} rows={4} value={data.contactInfo ?? ''} />
          </Field>
          </div>
        </details>
      )}

      {panelVisible('presskit') && visibleSections.some(item => item.id === 'presskit') && (
        <details className="profile-editor-panel" data-editor-panel="presskit" open={activeSection === 'presskit'}>
          <summary>{editorSectionLabel(t, 'Press kit')}</summary>
          <div className="sub-panel">
          <p className="mmm-editor-lede">
            {t('pageEditor.pressKitIntro', 'Your press kit is a shareable one-pager for bookers, venues, and press — it pulls your name, bio, photos, and upcoming shows automatically, plus everything you add here.')}
          </p>
          <Field hint={t('pageEditor.taglineHint', 'One punchy line describing your act, shown at the top of your press kit')} label={t('pageEditor.taglineLabel', 'Tagline')}>
            <TextField maxLength={200} onChange={(v) => updatePressKit({ tagline: v })} placeholder={t('pageEditor.taglinePlaceholder', 'e.g. High-voltage synth-punk from Portland, ME')} value={kitTagline} />
          </Field>
          <Field hint={t('pageEditor.pressQuotesHint', 'One per line, quote first: The best live act in Maine — Portland Phoenix')} label={t('pageEditor.pressQuotesLabel', 'Press quotes')}>
            <TextAreaField maxLength={4000} onChange={(v) => updatePressKit({ quotesText: v })} placeholder={'Their set stole the whole festival — Dispatch Magazine\nA must-see live act — WCYY'} rows={4} value={kitQuotesText} />
          </Field>
          <Field hint={t('pageEditor.achievementsHint', 'One per line — festival slots, chart placements, radio play, notable supports')} label={t('pageEditor.achievementsLabel', 'Achievements & highlights')}>
            <TextAreaField maxLength={4000} onChange={(v) => updatePressKit({ achievementsText: v })} placeholder={'Opened for [headliner], 2026\n#1 on WMPG local charts'} rows={4} value={kitAchievementsText} />
          </Field>
          <Field hint={t('pageEditor.bookingContactHint', 'Where bookers and press should reach you')} label={t('pageEditor.bookingContactLabel', 'Booking / press contact email')}>
            <TextField maxLength={200} onChange={(v) => updatePressKit({ contactEmail: v })} placeholder="booking@yourdomain.com" value={kitContactEmail} />
          </Field>
          <a
            className="settings-btn settings-btn-ghost"
            href={`/app/me/artists/${data.slug}/epk`}
            rel="noreferrer"
            style={{ display: 'inline-block' }}
            target="_blank"
          >
            {t('pageEditor.viewPressKit', 'View press kit ↗')}
          </a>
          <p className="mmm-editor-note">
            {t('pageEditor.pressKitSaveNote', 'Save your changes first — the press kit page prints cleanly to PDF for sharing.')}
          </p>
          </div>
        </details>
      )}

      {panelVisible('stats') && visibleSections.some(item => item.id === 'stats') && (
        <details className="profile-editor-panel" data-editor-panel="stats" open={activeSection === 'stats'}>
          <summary>{editorSectionLabel(t, 'Stats')}</summary>
          <div className="sub-panel">
          {/* Two Stats sections in one slot. A FAN keeps the "pin up to 4"
              picker, because /app/fans/[slug] renders the pinned tiles and
              that is where the choice shows. An ARTIST or VENUE gets the fixed
              board the owner specified (2026-09-01): the artist page never
              rendered pinned tiles, so the picker there chose for nobody. */}
          {isFan ? (
            <>
              <p className="mmm-editor-lede">
                {t('pageEditor.statsIntro', 'Pick up to 4 real stats to show on your public page. These are the same numbers already shown in your Insights tab — nothing here is estimated or made up.')}
              </p>
              <div className="mmm-editor-stack">
                {statOptionsForRole(data.type).map((opt) => {
                  const checked = data.pinnedStats.includes(opt.key);
                  const atLimit = data.pinnedStats.length >= 4;
                  return (
                    <label
                      key={opt.key}
                      style={{
                        display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px',
                        borderRadius: 10, border: '1px solid var(--hair-100)',
                        background: checked ? 'var(--hair-50)' : 'transparent',
                        cursor: !checked && atLimit ? 'not-allowed' : 'pointer',
                        opacity: !checked && atLimit ? 0.5 : 1,
                      }}
                    >
                      <input
                        checked={checked}
                        disabled={!checked && atLimit}
                        onChange={(e) => {
                          const key = opt.key as StatKey;
                          if (e.target.checked) {
                            if (!atLimit) set('pinnedStats', [...data.pinnedStats, key]);
                          } else {
                            set('pinnedStats', data.pinnedStats.filter((k) => k !== key));
                          }
                        }}
                        type="checkbox"
                      />
                      <span style={{ fontSize: '0.9375rem', color: 'var(--ink)' }}>{statOptionLabel(t, opt.label)}</span>
                    </label>
                  );
                })}
              </div>
              {data.pinnedStats.length >= 4 && (
                <p className="mmm-editor-note">
                  {t('pageEditor.statsLimitReached', '4 selected — uncheck one to swap it for another.')}
                </p>
              )}
            </>
          ) : (
            <>
              <p className="mmm-editor-lede">
                {t('pageEditor.statBoardIntro', 'Real counts from your profile. Nothing here is estimated — a dash means a number could not be read just now.')}
              </p>
              {statBoard === null ? (
                <p className="mmm-editor-hint">{t('pageEditor.loading', 'Loading…')}</p>
              ) : statBoard === 'unavailable' ? (
                <p className="mmm-editor-hint">{t('pageEditor.statBoardUnavailable', 'Stats could not be loaded. Reload to try again.')}</p>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
                  {statBoard.map((stat) => (
                    <div
                      key={stat.key}
                      style={{
                        display: 'flex', flexDirection: 'column', gap: 4, padding: '12px 14px',
                        borderRadius: 10, border: '1px solid var(--hair-100)', background: 'var(--hair-30)',
                      }}
                    >
                      <span style={{ fontFamily: 'var(--font-mono)', fontSize: '1.3125rem', color: 'var(--ink)' }}>
                        {stat.value === null ? '—' : formatNumber(locale, stat.value)}
                      </span>
                      <span style={{
                        fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', letterSpacing: '.18em',
                        textTransform: 'uppercase', color: 'var(--ink-a65)',
                      }}>
                        {statBoardLabel(t, stat.label)}
                      </span>
                      <span style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)' }}>
                        {statBoardHint(t, stat.hint)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}

          <div style={{ marginTop: 24, paddingTop: 20, borderTop: '1px solid var(--hair-100)' }}>
            <div style={{
              fontFamily: 'var(--font-mono)', fontSize: '0.6875rem', letterSpacing: '.18em', textTransform: 'uppercase',
              color: 'var(--ink-a65)', marginBottom: 12,
            }}>
              {t('pageEditor.recentActivityLabel', 'RECENT ACTIVITY')}
            </div>
            {hypers === null ? (
              <p className="mmm-editor-hint">{t('pageEditor.loading', 'Loading…')}</p>
            ) : hypers.length === 0 ? (
              <p className="mmm-editor-hint">{t('pageEditor.noHypesYet', "No hypes yet — once fans hype your page, they'll show up here.")}</p>
            ) : (
              <div className="mmm-editor-stack">
                {hypers.map((h) => (
                  <div key={h.id} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <div style={{
                      width: 28, height: 28, borderRadius: '50%', flexShrink: 0, overflow: 'hidden',
                      background: h.image ? `url(${h.image}) center/cover` : 'var(--hair-50)',
                      border: '1px solid var(--hair-100)',
                    }} />
                    <span style={{ fontSize: '0.9375rem', color: 'var(--ink)' }}>{h.name}</span>
                    <span style={{ fontSize: '0.9375rem', color: 'var(--ink-a65)', marginLeft: 'auto' }}>
                      {formatDate(locale, h.at, { month: 'short', day: 'numeric' })}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
          </div>
        </details>
      )}

    </div>
  );
}
