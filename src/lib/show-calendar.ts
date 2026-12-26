export type CalendarShow = {
  id: string; slug: string; title: string; startsAt: Date; endsAt: Date | null;
  venueName: string | null; venueCity: string | null;
};

function escapeText(value: string) {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/;/g, '\\;').replace(/,/g, '\\,');
}
function utc(value: Date) {
  return value.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}
/** Fold at 75 UTF-8 octets without splitting a multi-byte character. */
function fold(line: string) {
  const encoder = new TextEncoder();
  let out = '', size = 0;
  for (const character of line) {
    const bytes = encoder.encode(character).length;
    if (size + bytes > 75) { out += '\r\n '; size = 1; }
    out += character; size += bytes;
  }
  return out;
}
export function showCalendar(show: CalendarShow, now = new Date()) {
  const lines = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//iHYPE//Saved shows//EN', 'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT', 'UID:' + encodeURIComponent(show.id) + '@ihype.org', 'DTSTAMP:' + utc(now),
    'DTSTART:' + utc(show.startsAt),
    ...(show.endsAt && show.endsAt > show.startsAt ? ['DTEND:' + utc(show.endsAt)] : []),
    'SUMMARY:' + escapeText(show.title),
    'LOCATION:' + escapeText([show.venueName, show.venueCity].filter(Boolean).join(', ')),
    'URL:https://ihype.org/shows/' + encodeURIComponent(show.slug), 'END:VEVENT', 'END:VCALENDAR',
  ];
  return lines.map(fold).join('\r\n') + '\r\n';
}
