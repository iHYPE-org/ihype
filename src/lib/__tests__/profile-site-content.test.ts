import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  shows: vi.fn(), show: vi.fn(), tracks: vi.fn(), track: vi.fn(), tour: vi.fn(),
}));
vi.mock('@/lib/db', () => ({ db: {
  show: { findMany: mocks.shows, findFirst: mocks.show },
  artistMediaAsset: { findMany: mocks.tracks, findFirst: mocks.track },
  availabilityDate: { findMany: mocks.tour },
} }));

import { readProfileSiteContent } from '@/lib/profile-site-content';

const profile = { id: 'artist-1', type: 'ARTIST' };
const sections = { music: true, shows: true, release: true, videos: false };
const show = { id: 'next', startsAt: new Date('2030-02-01'), slug: 'one' };
const release = { hexId: '0x01', createdAt: new Date('2030-01-03'), publishAt: null };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.shows.mockResolvedValue([show]);
  mocks.show.mockResolvedValue(null);
  mocks.tracks.mockResolvedValue([]);
  mocks.tour.mockResolvedValue([]);
  mocks.track.mockResolvedValueOnce(null).mockResolvedValueOnce(release).mockResolvedValue(null);
});

describe('featured creator content', () => {
  it('prioritizes an eligible featured show and release outside the standard lists', async () => {
    mocks.show.mockResolvedValueOnce({ ...show, id: 'pinned', startsAt: new Date('2030-03-01') });
    mocks.track.mockResolvedValueOnce({ ...release, hexId: '0x02' });
    const data = await readProfileSiteContent(profile, sections, { featuredShowId: 'pinned', featuredReleaseId: '0x02' });
    expect(data.events.map(event => event.id)).toEqual(['pinned', 'next']);
    expect(data.featuredShowId).toBe('pinned');
    expect(data.release?.hexId).toBe('0x02');
    expect(mocks.show).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      id: 'pinned', moderationStatus: 'APPROVED', canceledAt: null, startsAt: { gte: expect.any(Date) },
      OR: expect.arrayContaining([{ headlinerProfileId: profile.id }]),
    }) }));
    expect(mocks.track).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({
      hexId: '0x02', profileId: profile.id, isPublished: true,
      OR: [{ publishAt: null }, { publishAt: { lte: expect.any(Date) } }],
    }) }));
  });

  it('falls back when pinned content is no longer public or eligible', async () => {
    const data = await readProfileSiteContent(profile, sections, { featuredShowId: 'canceled', featuredReleaseId: '0xbeef' });
    expect(data.featuredShowId).toBe('next');
    expect(data.release?.hexId).toBe('0x01');
  });
});
