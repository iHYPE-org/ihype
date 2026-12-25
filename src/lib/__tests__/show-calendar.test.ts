import { describe, expect, it } from 'vitest';
import { showCalendar } from '@/lib/show-calendar';

const show = { id: 'show-1', slug: 'test-night', title: 'Jazz; duo, café\nBEGIN:VEVENT', startsAt: new Date('2026-12-26T01:00:00Z'), endsAt: null, venueName: 'Hall, A', venueCity: 'Portland' };
describe('calendar file', () => {
  it('exports real UTC instant with escaped text and no invented end time', () => {
    const value = showCalendar(show, new Date('2026-12-25T00:00:00Z'));
    expect(value).toContain('DTSTART:20261226T010000Z\r\n');
    expect(value).toContain('SUMMARY:Jazz\\; duo\\, café\\nBEGIN:VEVENT');
    expect(value.match(/^BEGIN:VEVENT\r\n/gm)).toHaveLength(1);
    expect(value).not.toContain('DTEND:');
    expect(value).toContain('UID:show-1@ihype.org');
  });
  it('folds multibyte characters and includes actual end', () => {
    const value = showCalendar({ ...show, title: '音楽'.repeat(60), endsAt: new Date('2026-12-26T03:00:00Z') });
    expect(value.split('\r\n').every(line => new TextEncoder().encode(line).length <= 75)).toBe(true);
    expect(value.replace(/\r\n /g, '')).toContain('SUMMARY:' + '音楽'.repeat(60));
    expect(value).toContain('DTEND:20261226T030000Z');
  });
});
