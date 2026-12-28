/** A calendar month is a civil month, not an instant. Use UTC to do month
 * arithmetic and the event's persisted venue clock to place each show. */
export function calendarMonth(value: string | undefined, now = new Date()) {
  const result = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(value ?? '');
  if (result && Number(result[1]) >= 2000 && Number(result[1]) <= 2100) {
    return { year: Number(result[1]), month: Number(result[2]) - 1 };
  }
  return { year: now.getUTCFullYear(), month: now.getUTCMonth() };
}
export function calendarMonthKey(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth()+1).padStart(2,'0')}`;
}
export function venueCalendarParts(date: Date, timeZone: string | null | undefined) {
  const read = (zone: string) => {
    const parts = new Intl.DateTimeFormat('en-US', {timeZone:zone,year:'numeric',month:'numeric',day:'numeric'}).formatToParts(date);
    const part = (type: 'year'|'month'|'day') => Number(parts.find(p=>p.type===type)?.value);
    return {year:part('year'),month:part('month')-1,day:part('day')};
  };
  try { return read(timeZone || 'UTC'); } catch { return read('UTC'); }
}
