import { vi, describe, expect, it, beforeEach } from 'vitest';
import { newProfileSite } from '@/lib/profile-site';
const f = vi.hoisted(() => ({ tracks: vi.fn(), track: vi.fn(), shows: vi.fn(), show: vi.fn() }));
vi.mock('@/lib/db', () => ({ db: {
  artistMediaAsset: { findMany: f.tracks, findFirst: f.track },
  show: { findMany: f.shows, findFirst: f.show },
} }));
vi.mock('@/lib/runtime-flags', () => ({
  demoUserEmails: ['demo@example.test'],
  getDemoCreatorExclusion: () => ({ creator: { email: { notIn: ['demo@example.test'] } } }),
  getDemoOwnerExclusion: () => ({ owner: { email: { notIn: ['demo@example.test'] } } }),
  shouldHideDemoContent: () => true,
  isDemoUser: (u: { email?: string; username?: string }) => u.email === 'demo@example.test' || u.username === 'demo',
}));
import { canSavePublicListenShow, publicListenShowWhere, publicListenTrackWhere, readPublicListen, readPublicListenMedia } from '@/lib/public-listen';
import { publicListenReturnPath, publicListenJoinPath, emailAuthReturnPath } from '@/lib/public-listen-paths';
const publicArtist = { type: 'ARTIST', verificationStatus: 'VERIFIED', discoverable: true, siteConfig: { ...newProfileSite('ARTIST'), published: true }, owner: { email: 'artist@example.test', username: 'artist' }, name: 'Artist', slug: 'artist' };
const publicVenue = { ...publicArtist, type: 'VENUE', name: 'Venue', city: 'Example City', siteConfig: { ...newProfileSite('VENUE'), published: true }, latitude: 43.5, longitude: -70.2 };
const media = { hexId: '0x1234', title: 'Scratch chime', artworkUrl: 'https://external.example/track.png', profile: publicArtist, mimeType: 'audio/wav', originalFileName: 'signal.wav', fileDataBase64: 'fixture', storageUrl: null };
const show = { slug: 'event', title: 'Event', startsAt: new Date('2027-01-01'), timeZone: 'America/New_York', creator: { email: 'organizer@example.test', username: 'organizer' }, venueProfile: publicVenue };
beforeEach(() => { vi.clearAllMocks(); f.tracks.mockResolvedValue([media]); f.shows.mockResolvedValue([show]); f.track.mockResolvedValue(media); f.show.mockResolvedValue(show); });
describe('public listen eligibility', () => {
  it('queries only eligible released audio and approved future scheduled shows', () => {
    const now = new Date('2026-12-26');
    expect(publicListenTrackWhere(now)).toMatchObject({ mimeType: { startsWith: 'audio/' }, profile: { is: { type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED' } }, AND: [{ isPublished: true, OR: [{ publishAt: null }, { publishAt: { lte: now } }] }, expect.anything()] });
    expect(publicListenShowWhere(now)).toMatchObject({ status: 'SCHEDULED', moderationStatus: 'APPROVED', canceledAt: null, startsAt: { gte: now }, venueProfile: { is: { type: 'VENUE', discoverable: true, verificationStatus: 'VERIFIED' } } });
  });
  it('bounds metadata queries, retains a selected eligible track first, strips raw media and private profile details', async () => {
    f.track.mockResolvedValue({ ...media, hexId: '0x5678', title: 'Selected chime' });
    const feed = await readPublicListen('0x5678');
    expect(feed.tracks.map(track => track.hexId)).toEqual(['0x5678', '0x1234']);
    expect(feed.tracks[0].artwork).toBeNull();
    expect(f.tracks.mock.calls[0][0].take).toBe(18);
    expect(f.tracks.mock.calls[0][0].select).not.toHaveProperty('fileDataBase64');
    expect(f.shows.mock.calls[0][0].take).toBe(18);
    expect(feed.shows[0].canSave).toBe(true);
    expect(JSON.stringify(feed)).not.toMatch(/@example.test|latitude|longitude|fileDataBase64|storageUrl/);
  });
  it('filters unpublished, hidden, unverified, music-disabled or demo artists before displaying or serving', async () => {
    for (const profile of [
      { ...publicArtist, discoverable: false }, { ...publicArtist, verificationStatus: 'UNVERIFIED' },
      { ...publicArtist, siteConfig: { ...publicArtist.siteConfig, published: false } },
      { ...publicArtist, siteConfig: { ...publicArtist.siteConfig, sections: { ...publicArtist.siteConfig.sections, music: false } } },
      { ...publicArtist, owner: { email: 'a@example.test', username: 'demo' } },
    ]) {
      f.tracks.mockResolvedValue([{ ...media, profile }]);
      f.track.mockResolvedValue({ ...media, profile });
      expect((await readPublicListen()).tracks).toEqual([]);
      expect(await readPublicListenMedia(media.hexId)).toBeNull();
    }
    f.track.mockClear();
    expect(await readPublicListenMedia('0x12/anything')).toBeNull();
    expect(f.track).not.toHaveBeenCalled();
  });
  it('does not offer saves for locationless, unpublished, hidden or demo venue records', async () => {
    f.show.mockResolvedValue({ ...show, venueProfile: { ...publicVenue, latitude: null } });
    expect(await canSavePublicListenShow('show')).toBe(false);
    f.shows.mockResolvedValue([{ ...show, venueProfile: { ...publicVenue, latitude: null } }]);
    expect((await readPublicListen()).shows[0].canSave).toBe(false);
    f.show.mockResolvedValue({ ...show, venueProfile: { ...publicVenue, siteConfig: { ...publicVenue.siteConfig, published: false } } });
    expect(await canSavePublicListenShow('show')).toBe(false);
    f.show.mockResolvedValue({ ...show, creator: { email: 'demo@example.test', username: 'demo' } });
    expect(await canSavePublicListenShow('show')).toBe(false);
  });
});
describe('read-only member handoff', () => {
  it('accepts only explicit artist, track or show Save context, plus exact auth Welcome', () => {
    expect(publicListenReturnPath('/app/tracks/0xabc')).toBe('/app/tracks/0xabc');
    expect(emailAuthReturnPath('/app/tracks/0xabc')).toBe('/app/tracks/0xabc');
    expect(emailAuthReturnPath('/welcome')).toBe('/welcome');
    expect(publicListenReturnPath('/welcome')).toBeUndefined();
    expect(emailAuthReturnPath('/welcome?admin=1')).toBeUndefined();
    expect(emailAuthReturnPath('//evil.test/welcome')).toBeUndefined();
    expect(emailAuthReturnPath('/app/artists/a-band')).toBe('/app/artists/a-band');
    expect(publicListenReturnPath('/app/artists/a-band')).toBe('/app/artists/a-band');
    expect(publicListenReturnPath('/app/shows/a-show?from=listen#save-show')).toBe('/app/shows/a-show?from=listen#save-show');
    expect(publicListenJoinPath('/app/artists/a-band')).toBe('/register?callbackUrl=%2Fapp%2Fartists%2Fa-band');
    for (const path of ['//evil.example', 'https://evil.example', '/api/hype','/app/tracks/0xabc?auto=true','/app/tracks/0xabc#play','/app/artists/a?auto=true','/app/shows/b?from=listen#save-show\n','/app/artists/%2e%2e','/app/artists/a/b','/app/shows/b?from=listen#checkout']) {
      expect(publicListenReturnPath(path)).toBeUndefined();
      expect(emailAuthReturnPath(path)).toBeUndefined();
      expect(publicListenJoinPath(path)).toBe('/register');
    }
  });
});
