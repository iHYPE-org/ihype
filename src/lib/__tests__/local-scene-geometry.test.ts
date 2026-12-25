import { describe, expect, it } from 'vitest';
import { assembleSceneArea, distanceMiles, radiusBounds } from '@/lib/local-scene-geometry';
describe('local scene geography', () => {
  const portland = { city: 'Portland', stateRegion: 'ME', country: 'US' };
  const center = { latitude: 43.66, longitude: -70.25 };
  it('includes neighboring towns with public anchors, but not the other Portland or a point outside the circular radius', () => {
    const area = assembleSceneArea(portland, center, [
      { id: 'near', city: 'South Portland', stateRegion: 'ME', country: 'US', latitude: 43.63, longitude: -70.26 },
      { id: 'far', city: 'Portland', stateRegion: 'OR', country: 'US', latitude: 45.52, longitude: -122.67 },
      { id: 'diagonal', city: 'Far Corner', stateRegion: 'ME', country: 'US', latitude: 44.21, longitude: -69.50 },
    ]);
    expect(area.venueIds).toEqual(['near']);
    expect(area.cityClauses).toEqual([
      { city: { equals: 'Portland', mode: 'insensitive' }, stateRegion: { equals: 'ME', mode: 'insensitive' }, country: { equals: 'US', mode: 'insensitive' } },
      { city: { equals: 'South Portland', mode: 'insensitive' }, stateRegion: { equals: 'ME', mode: 'insensitive' }, country: { equals: 'US', mode: 'insensitive' } },
    ]);
    expect(JSON.stringify(area)).not.toMatch(/latitude|longitude/);
  });
  it('does not infer a radius or an ambiguous city without sufficient geography', () => {
    expect(assembleSceneArea({ city: 'Portland', stateRegion: null, country: null }, { latitude: null, longitude: null }, [])).toMatchObject({ radius: false, cityClauses: [], venueIds: [] });
    expect(assembleSceneArea(portland, { latitude: null, longitude: null }, []).cityClauses).toHaveLength(1);
  });
  it('handles points straddling the antimeridian and invalid latitude', () => {
    const from = { latitude: 0, longitude: 179.9 };
    expect(distanceMiles(from, { latitude: 0, longitude: -179.9 })).toBeLessThan(40);
    expect(radiusBounds(from).west).toBeGreaterThan(radiusBounds(from).east);
    expect(distanceMiles(from, { latitude: 100, longitude: 10 })).toBe(Infinity);
  });
});
