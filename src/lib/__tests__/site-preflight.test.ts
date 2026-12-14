import { describe, expect, it } from 'vitest';
import { DEFAULT_SITE_CONFIG } from '@/lib/profile-site';
import { checkSiteDraft } from '@/lib/site-preflight';

const artist = { id: 'artist-1', type: 'ARTIST', heroImage: null, merchUrl: null };
const empty = { events: [], tracks: [], release: null, latestRelease: null };
const now = new Date('2026-12-14T12:00:00Z');

describe('site pre-publish review', () => {
  it('points to ended or unavailable featured content, missing contacts, and an unavailable primary action', () => {
    const site = {
      ...DEFAULT_SITE_CONFIG, featuredShowId: 'ended-show', featuredReleaseId: '0x1',
      primaryAction: 'contact' as const, sections: { ...DEFAULT_SITE_CONFIG.sections, release: true, contact: true },
    };
    const content = { ...empty, events: [{ kind: 'show' as const, id: 'ended-show', startsAt: '2026-12-13T15:00:00Z' }] };
    expect(checkSiteDraft(site, artist, content, now)).toEqual([
      { code: 'show-unavailable', target: 'site-settings-shows' },
      { code: 'release-unavailable', target: 'site-settings-release' },
      { code: 'contact', target: 'edit-site-contact' },
      { code: 'primary', target: 'ih-builder-primary-action' },
    ]);
  });

  it('reports an empty featured module but skips hidden modules and valid contact actions', () => {
    const site = { ...DEFAULT_SITE_CONFIG, featuredShowId: 'hidden-show', contactUrl: 'mailto:book@example.com',
      primaryAction: 'contact' as const, sections: { ...DEFAULT_SITE_CONFIG.sections, shows: false, contact: true, release: true } };
    expect(checkSiteDraft(site, artist, empty, now)).toEqual([{ code: 'release-empty', target: 'site-settings-release' }]);
  });
});
