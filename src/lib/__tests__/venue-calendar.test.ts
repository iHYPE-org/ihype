import { describe, expect, it } from 'vitest';
import { calendarMonth, calendarMonthKey, venueCalendarParts } from '@/lib/venue-calendar';
describe('venue calendar civil dates', () => {
  it('keeps late Maine events on the actual evening, including month boundaries', () => {
    expect(venueCalendarParts(new Date('2027-02-01T00:30Z'), 'America/New_York')).toEqual({year:2027,month:0,day:31});
    expect(venueCalendarParts(new Date('2027-01-31T23:30Z'), 'Asia/Tokyo')).toEqual({year:2027,month:1,day:1});
    expect(venueCalendarParts(new Date('2027-02-01T00:30Z'), 'bad-zone')).toEqual({year:2027,month:1,day:1});
  });
  it('validates selected months and supports year transitions', () => {
    expect(calendarMonth('2027-01')).toEqual({year:2027,month:0});
    expect(calendarMonth('2027-13',new Date('2026-12-28T23:00Z'))).toEqual({year:2026,month:11});
    expect(calendarMonthKey(new Date(Date.UTC(2027, -1, 1)))).toBe('2026-12');
    expect(calendarMonthKey(new Date(Date.UTC(2027, 12, 1)))).toBe('2028-01');
  });
});
