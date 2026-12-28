import { describe, expect, it } from 'vitest';
import { STATIONS, findStation, stationWhere, type StationContext } from '@/lib/stations';
import { toQueue } from '@/lib/mmm-play';
import { publicPlayableMediaWhere } from '@/lib/public-media-access';

const now = new Date('2026-12-24T12:00:00Z');
const localProfileWhere = {
  type: 'ARTIST' as const, discoverable: true,
  ownerId: { not: 'excluded-demo-owner' },
  OR: [{ city: { equals: 'Portland', mode: 'insensitive' as const }, stateRegion: 'ME', country: 'US' }],
};
const context: StationContext = {
  now, viewerCity: 'Portland, ME', localProfileWhere,
  hypedProfileIds: ['hyped', 'both'],
  followedProfileIds: ['followed', 'both'],
  requestedProfileIds: ['requested', 'both'],
  wantedAtVenue: [{ profileId: 'both', venueName: 'Room' }, { profileId: 'wanted', venueName: 'Room' }],
};
const eligible = {
  ...publicPlayableMediaWhere(now),
  storageUrl: { not: null, notIn: [''] },
};

describe('computed station eligibility', () => {
  it.each(STATIONS.map((station) => [station.slug, station] as const))(
    '%s requires verified, released, discoverable audio with a storage URL before counts and pagination',
    (_slug, station) => {
      expect(stationWhere(station, context).AND).toEqual(expect.arrayContaining([eligible]));
      expect(eligible.profile).toMatchObject({ is: { type: 'ARTIST', verificationStatus: 'VERIFIED', discoverable: true } });
      expect(eligible.mimeType).toEqual({ startsWith: 'audio/' });
    },
  );

  it('retains each kind-specific signal, geography, release window and genre rule', () => {
    const where = (slug: string) => stationWhere(findStation(slug)!, context);
    expect(where('for-you')).toEqual({ AND: [eligible, { profileId: { in: ['hyped', 'both', 'requested', 'wanted'] } }] });
    expect(where('friends')).toEqual({ AND: [eligible, { profileId: { in: ['followed', 'both', 'wanted'] } }] });
    expect(where('local')).toEqual({ AND: [eligible, { profile: localProfileWhere }] });
    expect(where('new')).toEqual({ AND: [eligible, { createdAt: { gte: new Date('2026-12-17T12:00:00Z') } }] });
    expect(where('dream-pop')).toEqual({ AND: [eligible, { profile: { discoverable: true, genres: { has: 'Dream-pop' } } }] });
  });

  it('keeps absent personal and local signals honest rather than falling back to all tracks', () => {
    const empty: StationContext = {
      ...context, hypedProfileIds: [], followedProfileIds: [], requestedProfileIds: [],
      wantedAtVenue: [], viewerCity: null, localProfileWhere: undefined,
    };
    for (const slug of ['for-you', 'friends', 'local']) {
      expect(stationWhere(findStation(slug)!, empty)).toEqual({ AND: [eligible, { id: { in: [] } }] });
    }
  });

  it('matches the computed-station queue contract rather than inventing alternate audio URLs', () => {
    expect(toQueue([
      { hexId: 'null-storage', mediaUrl: null },
      { hexId: 'empty-storage', mediaUrl: '' },
      { hexId: 'stored', mediaUrl: '/audio/samples/signal-chime.wav' },
    ]).map((item) => item.id)).toEqual(['stored']);
  });
});
