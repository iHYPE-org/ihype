import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { formatDoorTime } from '@/lib/format-locale';
import { DEFAULT_SITE_CONFIG, isPublicSiteEligible, isSafeSiteUrl, moveSiteSection, orderedSiteSections, readProfileSiteConfig, siteConfigSchema } from '@/lib/profile-site';

describe('artist and venue public sites', () => {
  it('starts unpublished with contact hidden', () => {
    expect(readProfileSiteConfig(null)).toEqual(DEFAULT_SITE_CONFIG);
    expect(readProfileSiteConfig(null).sections.contact).toBe(false);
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
      .toEqual(['links', 'about', 'shows', 'videos', 'merch', 'contact']);
    expect(siteConfigSchema.safeParse({ ...DEFAULT_SITE_CONFIG, sectionOrder: ['links', 'links'] }).success).toBe(false);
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
