/**
 * The MAP date strip's date maths, kept pure and out of the component.
 *
 * Design System 8's map document is explicit about the semantics, and they are
 * not the obvious ones:
 *
 * > "A set of days, not a span. Clicking the strip toggles one day, so a Friday
 * > and a Sunday with nothing between them is a legal selection — which is what
 * > anyone planning a weekend actually wants."
 *
 * So this is a `Set`, not a `{from, to}`. Everything below follows from that.
 *
 * Dependency-light on purpose (no `@/lib/db`, no `next/*`): the picker is a
 * client component and these are the parts worth testing.
 *
 * ## The five-day strip became a calendar (2026-08-22)
 *
 * The map used to show five day cards above a DATES readout. They are gone at
 * the owner's direction ("Remove individual dates and put a date selection
 * inside search bar to the right that pops up calendar for date selection"), so
 * the set is no longer bounded by a five-item strip and the maths that assumed
 * one had to go with it. `monthGrid` and `describeDayKeys` replace `stripDays`
 * and `describeSelection`: a calendar can reach any date, so a summary cannot be
 * derived by filtering a known list — it has to read the keys themselves.
 *
 * ## Local days, deliberately
 *
 * A day here is the viewer's local calendar day, formatted as `YYYY-MM-DD` and
 * sent to the server, which resolves it against ITS zone. That looks like a bug
 * and is the intended behaviour: someone asking for Friday means Friday where
 * the show is. `toISOString()` would be wrong — it converts to UTC first, so
 * anyone west of Greenwich after 5pm asks for tomorrow.
 */
import { formatDate } from '@/lib/format-locale';
import type { Locale } from '@/lib/i18n/locales';

/** `YYYY-MM-DD` in the LOCAL zone. Never `toISOString()` — see the header. */
export function toDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Toggle one day. Returns a new Set — the caller stores it in React state. */
export function toggleDay(selected: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(selected);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

/** Keep the public map request bounded without silently dropping selected days. */
export const MAX_MAP_DAYS = 31;

export function parseMapDays(raw: string | null): string[] | null {
  if (!raw) return [];
  const keys = [...new Set(raw.split(',').map(value => value.trim()))];
  if (keys.length > MAX_MAP_DAYS) return null;
  return keys.every(key => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || key.startsWith('0000')) return false;
    const date = new Date(`${key}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === key;
  }) ? keys.sort() : null;
}

/** Conservative UTC index bounds; exact civil dates are matched in SQL using
 * the event's stored IANA zone before ordering, limiting or clustering. */
export function mapDayCandidateWindows(days: string[]): { from: Date; to: Date }[] {
  const HOUR = 3600000;
  return days.map(day => {
    const midnight = Date.parse(`${day}T00:00:00Z`);
    // +/- 24h also safely bounds historical date-line changes, not just the
    // current +/-14h offsets. Keep original discrete windows for sparse days.
    return { from: new Date(midnight - 24 * HOUR), to: new Date(midnight + 48 * HOUR) };
  }).reduce<{from:Date;to:Date}[]>((merged, next) => {
    const last = merged.at(-1);
    if (last && last.to >= next.from) last.to = new Date(Math.max(+last.to, +next.to));
    else merged.push(next);
    return merged;
  }, []);
}

/** The query value, sorted so the same selection always produces one URL. */
export function toDatesParam(selected: ReadonlySet<string>): string {
  return [...selected].sort().join(',');
}

export type CalendarCell = {
  /** `YYYY-MM-DD`, the same value the API takes. */
  key: string;
  /** Day of month, 1-31. */
  day: number;
  /** False for the leading/trailing cells that belong to the neighbouring month. */
  inMonth: boolean;
  /** Before today in the viewer's own zone — offered but not selectable. */
  isPast: boolean;
  isToday: boolean;
};

export type CalendarMonth = {
  /** `August 2026`, for the popover's own heading. */
  title: string;
  /** Always six rows of seven, so the grid never changes height mid-month. */
  weeks: CalendarCell[][];
};

/**
 * The month grid the date popover draws.
 *
 * Six rows of seven, always — a five-row month rendered five rows tall makes
 * the popover jump 40px when you page into a six-row one, and a popover that
 * resizes under the thumb loses the day you were reaching for.
 *
 * Weeks start Sunday, matching the `en-US` locale the rest of this module
 * formats in.
 *
 * `isPast` is computed against the LOCAL day, for the same reason `toDayKey`
 * refuses `toISOString()`: the events endpoint rejects past dates, so a past
 * cell is a control that returns nothing by construction. It is rendered
 * (a calendar with holes is not a calendar) and disabled.
 */
export function monthGrid(anchor: Date, locale: Locale, today: Date = new Date()): CalendarMonth {
  const year = anchor.getFullYear();
  const month = anchor.getMonth();
  const first = new Date(year, month, 1);
  // Back up to the Sunday on or before the 1st. getDay() is already local.
  const start = new Date(year, month, 1 - first.getDay());
  const todayKey = toDayKey(today);

  const weeks: CalendarCell[][] = [];
  for (let week = 0; week < 6; week += 1) {
    const row: CalendarCell[] = [];
    for (let weekday = 0; weekday < 7; weekday += 1) {
      // Date-only arithmetic via the constructor, so a DST boundary shifts the
      // clock rather than skipping a calendar day.
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + week * 7 + weekday);
      const key = toDayKey(date);
      row.push({
        key,
        day: date.getDate(),
        inMonth: date.getMonth() === month,
        isPast: key < todayKey,
        isToday: key === todayKey,
      });
    }
    weeks.push(row);
  }

  return {
    title: formatDate(locale, first, { month: 'long', year: 'numeric' }),
    weeks,
  };
}

/** Page the popover a whole month, keeping the day-of-month out of it. */
export function shiftMonth(anchor: Date, delta: number): Date {
  return new Date(anchor.getFullYear(), anchor.getMonth() + delta, 1);
}

/**
 * The readout on the picker's own button.
 *
 * Reads the KEYS, not a strip: a calendar can reach any date, so there is no
 * known list to filter. The empty case still matters and still reads "Any day" —
 * the picker is a filter, and an unset filter is not an empty result. The
 * WORDS are the component's (`MapDatePicker` translates the three shapes);
 * this returns the shape, because a sentence built here is English in every
 * locale.
 *
 * One day is named in full because that is the useful thing to see. More than
 * one is counted rather than listed: three dates do not fit the button, and a
 * range would claim the days between, which the set semantics explicitly do not
 * include (a Friday and a Sunday with nothing between them is legal).
 */
export type DaySelectionSummary =
  | { kind: 'any' }
  | { kind: 'day'; label: string }
  | { kind: 'many'; count: number };

export function describeDayKeys(selected: ReadonlySet<string>, locale: Locale): DaySelectionSummary {
  const keys = [...selected].sort();
  if (keys.length === 0) return { kind: 'any' };
  if (keys.length === 1) return { kind: 'day', label: formatDayKey(keys[0], locale) };
  return { kind: 'many', count: keys.length };
}

/** `Sat, Aug 22` from `2026-08-22`, parsed as a LOCAL date rather than UTC. */
export function formatDayKey(key: string, locale: Locale): string {
  const [year, month, day] = key.split('-').map(Number);
  // `new Date('2026-08-22')` parses as UTC midnight and formats as the 21st
  // west of Greenwich. The numeric constructor is local, which is what a
  // calendar day means here.
  const date = new Date(year, month - 1, day);
  return formatDate(locale, date, { weekday: 'short', month: 'short', day: 'numeric' });
}
