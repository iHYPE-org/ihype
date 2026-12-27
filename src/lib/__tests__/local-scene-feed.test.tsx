import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Area } from '@/lib/local-scene-geometry';

const state = vi.hoisted(() => ({
  area: { label: null, radius: false, cityClauses: [], venueIds: [] } as Area,
  shows: vi.fn(),
  releases: vi.fn(),
  profiles: vi.fn(),
  follows: vi.fn(),
  resolveArea: vi.fn(),
  currentTrack: null as { id: string } | null,
  sessionStatus: 'authenticated',
}));
vi.mock('@/lib/auth', () => ({ auth: async () => ({ user: { id: 'scratch-viewer' } }) }));
vi.mock('@/lib/db', () => ({
  db: {
    show: { findMany: state.shows },
    artistMediaAsset: { findMany: state.releases },
    profile: { findMany: state.profiles },
    follow: { findMany: state.follows },
  },
}));
vi.mock('@/lib/local-scene', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/local-scene')>(),
  resolveLocalSceneArea: state.resolveArea,
}));
vi.mock('@/lib/runtime-flags', () => ({ getDemoCreatorExclusion: () => ({}), getDemoOwnerExclusion: () => ({}), shouldHideDemoContent: () => false, demoUserEmails: [], isDemoUser: () => false }));
vi.mock('@/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('@/components/I18nProvider', () => ({ useI18n: () => ({ locale: 'en', t: (_key: string, fallback: string) => fallback }) }));
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: 'scratch-viewer' } }, status: state.sessionStatus }) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/components/GlobalMediaPlayer', () => ({ useMediaPlayer: () => ({ currentTrack: state.currentTrack, playTrack: vi.fn() }) }));
vi.mock('@/components/HypeButton', () => ({ HypeButton: () => null }));

import { readLocalScene } from '@/lib/local-scene-feed';
import { LocalScene } from '@/components/mmm/LocalScene';

const known: Area = {
  label: 'Scratch City, ME',
  radius: false,
  cityClauses: [{ city: 'Scratch City', stateRegion: 'ME', country: 'US' }],
  venueIds: [],
};

describe('local scene outcomes', () => {
  beforeEach(() => {
    state.sessionStatus = 'authenticated';
    state.currentTrack = null;
    state.resolveArea.mockReset().mockResolvedValue(known);
    state.shows.mockReset().mockResolvedValue([]);
    state.releases.mockReset().mockResolvedValue([]);
    state.profiles.mockReset().mockResolvedValue([]);
    state.follows.mockReset().mockResolvedValue([]);
  });

  it('renders deliberate wider choices for a successfully read, genuinely empty area', async () => {
    const feed = await readLocalScene();
    expect(feed).toMatchObject({ label: known.label, radius: false, groups: { shows: [], releases: [], artists: [], venues: [] } });
    expect(state.shows).toHaveBeenCalledTimes(1);
    expect(state.releases).toHaveBeenCalledTimes(1);
    expect(state.profiles).toHaveBeenCalledTimes(2);
    const html = renderToStaticMarkup(<LocalScene feed={feed} />);
    expect(html).toContain('No eligible public content in this area yet.');
    expect(html).toContain('Play local music');
    expect(html).toContain('Explore wider radio');
    expect(html).toContain('href="/app/music/radio"');
    expect(html).toContain('href="/app/map?layer=events"');
    expect(html).toContain('Invite a band or venue');
    expect(html).not.toContain('Try again');
  });

  it('does not query a fake scene for unavailable or incomplete location', async () => {
    for (const area of [state.area, { ...known, cityClauses: [] }]) {
      state.resolveArea.mockResolvedValue(area);
      const feed = await readLocalScene();
      expect(feed).toMatchObject({ label: null, radius: false });
      const html = renderToStaticMarkup(<LocalScene feed={feed} />);
      expect(html).toContain('Local area unavailable');
      expect(html).not.toContain('Play local music');
      expect(html).not.toContain('No eligible public content');
      expect(html).toContain('Explore wider radio');
    }
    expect(state.shows).not.toHaveBeenCalled();
    expect(state.releases).not.toHaveBeenCalled();
    expect(state.profiles).not.toHaveBeenCalled();
  });

  it('uses a failure rather than an empty result if a genuine feed read rejects', async () => {
    state.releases.mockRejectedValueOnce(new Error('scratch query rejected'));
    const feed = await readLocalScene();
    expect(feed).toBeNull();
    const html = renderToStaticMarkup(<LocalScene feed={feed} />);
    expect(html).toContain('The local scene could not be loaded.');
    expect(html).not.toContain('Play local music');
    expect(html).toContain('role="status"');
    expect(html).toContain('Try again');
    expect(html).not.toContain('No eligible public content');
    expect(html).not.toContain('Invite a band or venue');
    expect(html).toContain('Find shows on the map');
  });

  it('keeps actual local content first, the existing map link, and playable release query eligibility', async () => {
    state.profiles.mockResolvedValueOnce([{
      id: 'artist', name: 'Nearby act', slug: 'nearby-act', city: 'Scratch City',
      avatarImage: null, heroImage: null, hypeCount: 2, type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED', owner: { email: null, username: 'scratch' },
    }]);
    const feed = await readLocalScene();
    const html = renderToStaticMarkup(<LocalScene feed={feed} />);
    expect(html).toContain('Nearby act');
    expect(html.indexOf('Play local music')).toBeLessThan(html.indexOf('Nearby act'));
    state.currentTrack = { id: 'existing' };
    expect(renderToStaticMarkup(<LocalScene feed={feed} />)).not.toContain('Play local music');
    state.currentTrack = null;
    state.sessionStatus = 'unauthenticated';
    expect(renderToStaticMarkup(<LocalScene feed={feed} />)).not.toContain('Play local music');
    expect(html).toContain('href="/app/artists/nearby-act"');
    expect(html).toContain('href="/app/map"');
    expect(html).not.toContain('Invite a band or venue');
    expect(html).not.toContain('Explore wider radio');
    expect(state.releases.mock.calls[0][0].where).toMatchObject({ mimeType: { startsWith: 'audio/' }, profile: { is: { AND: [expect.objectContaining({ type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED' }), expect.objectContaining({ OR: expect.arrayContaining([expect.objectContaining({ OR: known.cityClauses }), { followers: { some: { followerId: 'scratch-viewer' } } }]) })] } } });
    expect(state.releases.mock.calls[0][0].where.AND).toContainEqual({ OR: [{ storageUrl: { not: null, notIn: [''] } }, { fileDataBase64: { not: null, notIn: [''] } }] });
    expect(state.profiles.mock.calls[0][0].where.AND).toContainEqual(expect.objectContaining({ type: 'ARTIST', discoverable: true, OR: known.cityClauses }));
    expect(state.follows.mock.calls[0][0].where).toMatchObject({ followerId: 'scratch-viewer' });
  });

  it('renders followed releases without inventing a local area and never presents another account’s feed', async () => {
    const artist = { id: 'followed', name: 'Followed act', slug: 'followed-act', city: 'Other city', type: 'ARTIST', discoverable: true, verificationStatus: 'VERIFIED', owner: { email: null, username: 'scratch-act' }, avatarImage: null, heroImage: null, hypeCount: 0 };
    state.resolveArea.mockResolvedValue(state.area);
    state.follows.mockResolvedValue([{ followeeProfile: artist }]);
    state.releases.mockResolvedValue([{ id: 'track', hexId: '0xabc', title: 'Followed release', artworkUrl: null, album: null, profile: { ...artist, followers: [{ id: 'own-follow' }] } }]);
    const feed = await readLocalScene();
    expect(feed).toMatchObject({ viewerId: 'scratch-viewer', label: null, localAvailable: false, groups: { shows: [], artists: [], venues: [], followed: [{ title: 'Followed act' }], releases: [{ title: 'Followed release', followed: true, play: { mediaUrl: '/api/public-media/0xabc' } }] } });
    expect(state.shows).not.toHaveBeenCalled();
    expect(state.profiles).not.toHaveBeenCalled();
    expect(state.releases).toHaveBeenCalledTimes(1);
    expect(state.follows).toHaveBeenCalledTimes(1);
    const html = renderToStaticMarkup(<LocalScene feed={feed} />);
    expect(html).toContain('Local area unavailable');
    expect(html).toContain('Followed release');
    expect(html).toContain('Play Followed release');
    expect(html).not.toContain('Play local music');
    expect(renderToStaticMarkup(<LocalScene feed={{ ...feed!, viewerId: 'other-member' }} />)).not.toContain('Followed release');
  });

});
