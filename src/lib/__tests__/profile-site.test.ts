import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { getProfileCopy, publicProfileCopy } from "@/lib/profile-copy";
import { automaticProfileSite, readSiteWorkspace } from "@/lib/profile-site";
import { formatDoorTime } from '@/lib/format-locale';
import { parseHousePlaylistUrl, publishSiteSection, siteVideoEmbed, activeSiteFeatures, DEFAULT_SITE_CONFIG, isPublicSiteEligible, isSafeSiteUrl, moveSiteSection, newProfileSite, orderedSiteSections, resolveSitePrimaryAction, readProfileSiteConfig, siteBackgroundImage, siteConfigSchema } from '@/lib/profile-site';

describe('artist and venue public sites', () => {
  it('starts unpublished with contact hidden', () => {
    expect(readProfileSiteConfig(null)).toEqual(DEFAULT_SITE_CONFIG);
    expect(readProfileSiteConfig(null).sections.contact).toBe(false);
  });
  it('composes only pristine artist and venue workspaces with safe links and distinct content order', () => {
    const artist = { type: 'ARTIST', heroImage: null, links: 'https://example.test/listen\nhttps://example.test/listen\nhttp://example.test\nmailto:private@example.test' };
    const automatic = automaticProfileSite(artist);
    expect(automatic).toMatchObject({ published: false, heroLayout: 'compact', sections: { release: true, contact: false }, links: [{ label: 'example.test', url: 'https://example.test/listen' }] });
    expect(automatic.sectionOrder.slice(0, 4)).toEqual(['release', 'shows', 'music', 'about']);
    expect(readSiteWorkspace(null, artist.type, artist).draft).toEqual(automatic);
    const venue = automaticProfileSite({ type: 'VENUE', heroImage: '/graphic.svg' });
    expect(venue.heroLayout).toBe('banner');
    expect(venue.sectionOrder.slice(0, 3)).toEqual(['shows', 'venueSpecs', 'about']);
    expect(venue.sections).toMatchObject({ venueSpecs: true, contact: false, pitch: false });
    const live = { ...newProfileSite('ARTIST'), published: true, tagline: 'Saved public layout', theme: 'paper' as const };
    const draft = { ...live, tagline: 'Saved private draft', sectionGeometry: { about: { x: 10, width: 80, height: 320, gap: 32 } } };
    const stored = { ...live, draft, hasPublished: true };
    expect(readSiteWorkspace(stored, artist.type, artist)).toMatchObject({ live, draft, hasPublished: true });
  });

  it('does not display generated signup prompts as biographies, but preserves real existing copy', () => {
    for (const type of ['ARTIST', 'VENUE']) {
      const name = 'New creator';
      const defaults = { type, name, ...getProfileCopy(type, name) };
      expect(publicProfileCopy(defaults)).toEqual({ about: '', headline: '' });
      expect(publicProfileCopy({ ...defaults, bio: 'Genuine bio', headline: 'Genuine headline' })).toEqual({ about: 'Genuine bio', headline: 'Genuine headline' });
      expect(publicProfileCopy({ ...defaults, aboutContent: 'Genuine about', bio: 'Genuine bio' }).about).toBe('Genuine about');
    }
  });
  it('never accepts arbitrary HTML or script settings', () => {
    expect(siteConfigSchema.safeParse({ ...DEFAULT_SITE_CONFIG, html: '<script />' }).success).toBe(false);
    expect(readProfileSiteConfig({ published: true })).toEqual(DEFAULT_SITE_CONFIG);
  });
  it('accepts explicit theme and section choices', () => {
    const config = siteConfigSchema.parse({ ...DEFAULT_SITE_CONFIG, theme: 'paper', published: true });
    expect(config.published).toBe(true);
  });
  it('preserves publication and contact visibility for older sites', () => {
    const old = { published: true, theme: 'paper', tagline: 'Live in Maine', sections: {
      about: true, shows: true, music: false, videos: false, merch: true, contact: true,
    } };
    expect(readProfileSiteConfig(old)).toMatchObject({
      ...old, heroLayout: 'banner', sectionOrder: DEFAULT_SITE_CONFIG.sectionOrder, links: [],
      pageBackground: 'theme', moduleBackgrounds: {},
      sections: { ...old.sections, release: false, request: false },
    });
  });
  it('keeps the saved order and appends new modules without artist-only sections on venues', () => {
    const order = orderedSiteSections(['links', 'about'], 'ARTIST');
    expect(order.slice(0, 3)).toEqual(['links', 'about', 'shows']);
    expect(moveSiteSection(order, 'links', 'shows').slice(0, 3)).toEqual(['about', 'shows', 'links']);
    expect(orderedSiteSections(['release', 'request', 'music', 'links'], 'VENUE'))
      .toEqual(['request', 'links', 'about', 'shows', 'videos', 'merch', 'contact', 'hype', 'gallery', 'pitch', 'venueSpecs', 'housePlaylist']);
    expect(siteConfigSchema.safeParse({ ...DEFAULT_SITE_CONFIG, sectionOrder: ['links', 'links'] }).success).toBe(false);
  });
  it('starts new artists and venues with their own module order', () => {
    expect(newProfileSite('ARTIST').sectionOrder.slice(0, 2)).toEqual(['release', 'shows']);
    expect(newProfileSite('ARTIST').sections.release).toBe(true);
    expect(newProfileSite('VENUE').sectionOrder.slice(0, 2)).toEqual(['shows', 'contact']);
    expect(newProfileSite('VENUE').contactUrl).toBe('');
    expect(newProfileSite('VENUE').sections.pitch).toBe(false);
    expect(newProfileSite('VENUE').sections.venueSpecs).toBe(false);
    expect(orderedSiteSections([], 'ARTIST')).not.toContain('venueSpecs');
    expect(orderedSiteSections([], 'VENUE')).toContain('venueSpecs');
    expect(orderedSiteSections([], 'ARTIST')).not.toContain('pitch');
    expect(orderedSiteSections([], 'VENUE')).toContain('pitch');
  });
  it('selects a role-specific primary action and falls back from a hidden module', () => {
    const available = { release: true, shows: true, music: true, contact: true, merch: false };
    expect(resolveSitePrimaryAction('automatic', 'ARTIST', available)).toBe('release');
    expect(resolveSitePrimaryAction('automatic', 'VENUE', available)).toBe('shows');
    expect(resolveSitePrimaryAction('contact', 'ARTIST', { ...available, contact: false })).toBe('release');
    expect(resolveSitePrimaryAction('none', 'ARTIST', available)).toBeNull();
  });
  it('accepts only Spotify playlists and iHYPE playlist links for a venue', () => {
    expect(parseHousePlaylistUrl('/app/playlists/list_123')).toMatchObject({ kind: 'ihype', id: 'list_123' });
    expect(parseHousePlaylistUrl('https://ihype.org/app/playlists/list_123')).toMatchObject({ kind: 'ihype', id: 'list_123' });
    expect(parseHousePlaylistUrl('https://open.spotify.com/playlist/1234567890123456789012?si=abc')).toEqual({ kind: 'spotify', href: 'https://open.spotify.com/playlist/1234567890123456789012' });
    for (const value of ['javascript:alert(1)', 'https://evil.example/app/playlists/a', 'https://open.spotify.com.evil.test/playlist/1234567890123456789012', 'https://open.spotify.com/track/1234567890123456789012']) expect(parseHousePlaylistUrl(value)).toBeNull();
    expect(newProfileSite('VENUE').sections.housePlaylist).toBe(false);
    expect(orderedSiteSections([], 'ARTIST')).not.toContain('housePlaylist');
    expect(orderedSiteSections([], 'VENUE')).toContain('housePlaylist');
    const draft = { ...DEFAULT_SITE_CONFIG, housePlaylistUrl: '/app/playlists/list_123', sections: { ...DEFAULT_SITE_CONFIG.sections, housePlaylist: true } };
    expect(publishSiteSection(DEFAULT_SITE_CONFIG, draft, 'housePlaylist').housePlaylistUrl).toBe('/app/playlists/list_123');
  });
  it('accepts bounded crop and focal point settings', () => {
    const config = { ...DEFAULT_SITE_CONFIG, backgroundFrames: { shows: { x: 0, y: 100, zoom: 130 } } };
    expect(siteConfigSchema.parse(config).backgroundFrames).toEqual(config.backgroundFrames);
    expect(siteConfigSchema.safeParse({ ...config, backgroundFrames: { shows: { x: 101, y: 25, zoom: 100 } } }).success).toBe(false);
  });
  it('accepts labeled HTTPS links and rejects unsafe destinations', () => {
    const base = { ...DEFAULT_SITE_CONFIG, heroLayout: 'poster' };
    const link = { label: 'Listen on Bandcamp', url: 'https://artist.bandcamp.com/' };
    expect(siteConfigSchema.parse({ ...base, links: [link] }).links).toEqual([link]);
    for (const url of ['javascript:alert(1)', 'http://example.com', '//example.com', 'https://user:password@example.com']) {
      expect(siteConfigSchema.safeParse({ ...base, links: [{ ...link, url }] }).success).toBe(false);
    }
  });
  it('saves independent background choices and refuses arbitrary styles or modules', () => {
    const config = { ...DEFAULT_SITE_CONFIG, published: true, pageBackground: 'gradient',
      moduleBackgrounds: { shows: 'artwork', links: 'solid' } };
    expect(readProfileSiteConfig(config)).toEqual(config);
    expect(siteConfigSchema.safeParse({ ...config, pageBackground: 'url(https://example.com/bg.png)' }).success).toBe(false);
    expect(siteConfigSchema.safeParse({ ...config, moduleBackgrounds: { hero: 'gradient' } }).success).toBe(false);
  });
  it('resolves uploaded graphics only within the current profile namespace', () => {
    const file = 'a0b124de-abc1-4d0f-8a2b-66ada30f9001.png';
    const config = siteConfigSchema.parse({ ...DEFAULT_SITE_CONFIG, pageBackground: 'image',
      backgroundImages: { page: file, shows: file }, moduleBackgrounds: { shows: 'artwork' } });
    const profile = { id: 'artist-1', heroImage: '/cdn/hero.png' };
    expect(siteBackgroundImage(config, profile, 'page')).toBe(`/cdn/profile/artist-1/site-backgrounds/${file}`);
    expect(siteBackgroundImage(config, profile, 'shows')).toBe(profile.heroImage);
    expect(siteConfigSchema.safeParse({ ...config, backgroundImages: { page: 'https://example.com/image.png' } }).success).toBe(false);
  });
  it('accepts external contact links and rejects executable URLs or mail headers', () => {
    for (const contactUrl of ['https://example.com/booking', 'mailto:booking@example.com', 'tel:+12075550123']) {
      expect(siteConfigSchema.safeParse({ ...DEFAULT_SITE_CONFIG, contactUrl }).success).toBe(true);
    }
    for (const contactUrl of ['javascript:alert(1)', 'mailto:booking@example.com?bcc=another@example.com', 'tel:abc']) {
      expect(siteConfigSchema.safeParse({ ...DEFAULT_SITE_CONFIG, contactUrl }).success).toBe(false);
    }
  });
  it('never publishes an undiscoverable or unverified identity', () => {
    expect(isPublicSiteEligible({
      type: 'ARTIST', verificationStatus: 'VERIFIED', discoverable: true,
    })).toBe(true);
    expect(isPublicSiteEligible({
      type: 'VENUE', verificationStatus: 'VERIFIED', discoverable: false,
    })).toBe(false);
    expect(isPublicSiteEligible({
      type: 'ARTIST', verificationStatus: 'PENDING', discoverable: true,
    })).toBe(false);
    expect(isPublicSiteEligible({
      type: 'LISTENER', verificationStatus: 'VERIFIED', discoverable: true,
    })).toBe(false);
  });
  it('formats upcoming-show calendar dates in venue local time', () => {
    const instant = new Date('2026-03-15T01:00:00.000Z');
    const venueDay = formatDoorTime('en', instant, 'America/New_York', {
      month: 'short', day: 'numeric', year: 'numeric',
    });
    const utcDay = formatDoorTime('en', instant, 'UTC', {
      month: 'short', day: 'numeric', year: 'numeric',
    });
    expect(venueDay).toBe('Mar 14, 2026');
    expect(utcDay).toBe('Mar 15, 2026');
    const publicSite = readFileSync('src/app/site/[slug]/page.tsx', 'utf8');
    expect(publicSite).toContain('formatDoorTime(locale, show.startsAt, show.timeZone');
  });

  it('allows only absolute https merchandise links', () => {
    expect(isSafeSiteUrl('https://example.com/merch')).toBe(true);
    expect(isSafeSiteUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeSiteUrl('http://example.com')).toBe(false);
  });
});


it('uses independent feature windows with an inclusive start and exclusive end', () => {
  const startsAt = '2026-12-14T18:00:00.000Z';
  const endsAt = '2026-12-14T21:00:00.000Z';
  const site = siteConfigSchema.parse({
    ...DEFAULT_SITE_CONFIG, featuredShowId: 'show', featuredReleaseId: 'track',
    featureSchedules: { shows: { startsAt, endsAt } },
  });
  expect(activeSiteFeatures(site, Date.parse(startsAt) - 1)).toEqual({ featuredShowId: '', featuredReleaseId: 'track' });
  expect(activeSiteFeatures(site, Date.parse(startsAt)).featuredShowId).toBe('show');
  expect(activeSiteFeatures(site, Date.parse(endsAt)).featuredShowId).toBe('');
});


it('normalizes supported video URLs and rejects unknown frame origins', () => {
  expect(siteVideoEmbed('https://youtu.be/dQw4w9WgXcQ')).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  expect(siteVideoEmbed('https://vimeo.com/123456/abc123')).toBe('https://player.vimeo.com/video/123456?h=abc123');
  expect(siteVideoEmbed('https://youtube.com.example.test/watch?v=dQw4w9WgXcQ')).toBeNull();
  expect(siteConfigSchema.safeParse({ ...DEFAULT_SITE_CONFIG, videoLinks: ['https://other.test/video'] }).success).toBe(false);
});

it('publishes gallery photos without copying unsaved video links or profile text', () => {
  const draft = siteConfigSchema.parse({
    ...DEFAULT_SITE_CONFIG,
    sections: { ...DEFAULT_SITE_CONFIG.sections, gallery: true },
    galleryImages: ['aabbccdd-1234-4567-89ab-aabbccddeeff.webp'],
    videoLinks: ['https://vimeo.com/123456'],
    displayName: 'Draft name',
  });
  const live = publishSiteSection(DEFAULT_SITE_CONFIG, draft, 'gallery');
  expect(live.sections.gallery).toBe(true);
  expect(live.galleryImages).toEqual(draft.galleryImages);
  expect(live.videoLinks).toEqual([]);
  expect(live.displayName).toBe('');
});

