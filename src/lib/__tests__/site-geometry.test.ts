import { expect, test } from 'vitest';
import { normalizeSiteGeometry, geometryStyle } from '../site-geometry';
import { DEFAULT_SITE_CONFIG, siteConfigSchema, publishSiteSection, readSiteWorkspace } from '../profile-site';

test('geometry stays bounded without overlapping or clipping sections', () => {
  expect(normalizeSiteGeometry({ x: 80, width: 30, height: -1, gap: 999 })).toEqual({ x: 40, width: 60, height: 96, gap: 160 });
  expect(normalizeSiteGeometry({ x: -10, width: 120, height: 900, gap: -30 })).toEqual({ x: 0, width: 100, height: 640, gap: 0 });
  expect(geometryStyle(undefined)).toBeUndefined();
  expect(geometryStyle({ x: 10, width: 80, height: 320, gap: 32 })).toMatchObject({ minHeight: '320px', marginTop: '32px' });
});
test('old layouts remain automatic, validated draft geometry persists and only selected module publishes', () => {
  const { sectionGeometry: _, ...legacy } = DEFAULT_SITE_CONFIG;
  expect(readSiteWorkspace(legacy).live.sectionGeometry).toEqual({});
  const about = { x: 10, width: 80, height: 320, gap: 32 };
  const draft = siteConfigSchema.parse({ ...DEFAULT_SITE_CONFIG, sectionGeometry: { about } });
  expect(readSiteWorkspace({ ...DEFAULT_SITE_CONFIG, draft }).draft.sectionGeometry.about).toEqual(about);
  expect(publishSiteSection(DEFAULT_SITE_CONFIG, draft, 'about').sectionGeometry.about).toEqual(about);
  expect(publishSiteSection(DEFAULT_SITE_CONFIG, draft, 'shows').sectionGeometry.about).toBeUndefined();
  expect(siteConfigSchema.safeParse({ ...draft, sectionGeometry: { about: { ...about, x: 30 } } }).success).toBe(false);
});

test('a strict older reader cannot safely roll back after geometry is saved', () => {
  const oldSite = siteConfigSchema.omit({ sectionGeometry: true });
  const oldWorkspace = oldSite.extend({ draft: oldSite.optional() });
  const { sectionGeometry: _, ...oldLive } = DEFAULT_SITE_CONFIG;
  const nextDraft = { ...DEFAULT_SITE_CONFIG, sectionGeometry: { about: { x: 10, width: 80, height: 320, gap: 32 } } };
  expect(oldWorkspace.safeParse(oldLive).success).toBe(true);
  expect(oldWorkspace.safeParse({ ...oldLive, draft: nextDraft }).success).toBe(false);
  expect(readSiteWorkspace({ ...oldLive, draft: nextDraft }).draft.sectionGeometry.about).toEqual(nextDraft.sectionGeometry.about);
});
