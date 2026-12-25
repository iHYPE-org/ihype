import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagnosticUrl, spriteRequests } from './basemap-sprites.mjs';

const suffixes = ['.json', '.png', '@2x.json', '@2x.png'];

test('JSON and PNG at standard and retina densities use the sprite pathname', () => {
  const base = 'https://example.test/sprites/light';
  const requests = spriteRequests(base);
  assert.deepEqual(requests.map(({ url }) => url), suffixes.map((suffix) => base + suffix));
  assert.equal(new Set(requests.map(({ role }) => role)).size, 4);
});

test('keeps the original signed query and appends sprite suffix before it', () => {
  const base = 'https://example.test/sprites/light';
  const query = '?api_key=fixture%2Bkey&signature=sample%2F%3D&repeat=a&repeat=b';
  const fragment = '#fragment';
  const requests = spriteRequests(base + query + fragment);
  assert.deepEqual(requests.map(({ url }) => url), suffixes.map((suffix) => base + suffix + query + fragment));
  for (const { url } of requests) {
    assert.ok(!diagnosticUrl(url).includes('fixture'));
    assert.ok(!diagnosticUrl(url).includes('signature'));
    assert.ok(!diagnosticUrl(url).includes('fragment'));
  }
});

test('walks each named sprite in the MapLibre sprite array specification', () => {
  const a = 'https://example.test/a';
  const b = 'https://example.test/b';
  const requests = spriteRequests([{ id: 'default', url: a }, { id: 'extra', url: b + '?key=fixture' }]);
  assert.equal(requests.length, 8);
  assert.deepEqual(requests.map(({ url }) => url), [...suffixes.map((suffix) => a + suffix), ...suffixes.map((suffix) => b + suffix + '?key=fixture')]);
  assert.equal(new Set(requests.map(({ role }) => role)).size, 8);
  assert.deepEqual(spriteRequests([]), []);
});

test('rejects malformed sprite specifications without revealing query values', () => {
  for (const invalid of [null, {}, [{ id: 'x' }], 'not-absolute?key=privatefixture']) {
    assert.throws(() => spriteRequests(invalid), (error) => !error.message.includes('privatefixture'));
  }
  assert.equal(diagnosticUrl('https://fixture:secret@example.test/a?key=private#fragment'), 'https://example.test/a');
  assert.equal(diagnosticUrl('not-absolute?key=privatefixture'), '<invalid URL>');
});
