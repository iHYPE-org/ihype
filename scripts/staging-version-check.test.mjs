import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyStagingVersion } from './staging-version-check.mjs';

const accountId = 'a'.repeat(32);
const apiToken = 'synthetic-api-token';
const versionId = '12345678-1234-1234-1234-123456789abc';
const oldId = 'abcdef12-1234-1234-1234-123456789abc';
const expectedTag = 'b'.repeat(40) + '-1234-1';
const opts = { accountId, apiToken, expectedTag };
const response = result => new Response(JSON.stringify({ success: true, result }), { status: 200 });
const active = { deployments: [{ versions: [{ version_id: versionId, percentage: 100 }] },
  { versions: [{ version_id: oldId, percentage: 100 }] }] };
const version = { id: versionId, annotations: { 'workers/tag': expectedTag } };

test('reads only fixed staging metadata endpoints and verifies the active exact run tag', async () => {
  const calls = [];
  const result = await verifyStagingVersion({ ...opts, fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return response(calls.length === 1 ? active : version);
  } });
  assert.equal(result, versionId);
  assert.deepEqual(calls.map(c => c.url), [
    'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/workers/scripts/ihype-staging/deployments',
    'https://api.cloudflare.com/client/v4/accounts/' + accountId + '/workers/workers/ihype-staging/versions/' + versionId,
  ]);
  for (const { options } of calls) {
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.headers.Authorization, 'Bearer ' + apiToken);
  }
});

test('records the previous active version without requiring its tag', async () => {
  let calls = 0;
  assert.equal(await verifyStagingVersion({ accountId, apiToken, fetchImpl: async () =>
    response(++calls === 1 ? active : { id: versionId }) }), versionId);
});

test('rejects missing or split active deployment metadata', async () => {
  for (const result of [{ deployments: [] }, { deployments: [{ versions: [
    { version_id: oldId, percentage: 50 }, { version_id: versionId, percentage: 50 },
  ] }] }, { deployments: [{ versions: [{ version_id: 'bad', percentage: 100 }] }] }]) {
    await assert.rejects(verifyStagingVersion({ ...opts, fetchImpl: async () => response(result) }), /single verifiable version/);
  }
});

test('rejects an older run tag and a mismatched version ID', async () => {
  for (const item of [
    { id: versionId, annotations: { 'workers/tag': 'b'.repeat(40) + '-1234-2' } },
    { id: oldId, annotations: { 'workers/tag': expectedTag } },
    { id: versionId },
  ]) {
    let calls = 0;
    await assert.rejects(verifyStagingVersion({ ...opts, fetchImpl: async () =>
      response(++calls === 1 ? active : item) }), /does not match/);
  }
});

test('rejects malformed account or tag before transmitting credentials', async () => {
  let called = false;
  for (const invalid of [{ accountId: 'bad' }, { expectedTag: 'bad' }, { apiToken: '' }]) {
    await assert.rejects(verifyStagingVersion({ ...opts, ...invalid, fetchImpl: async () => { called = true; } }));
  }
  assert.equal(called, false);
});

test('fails closed on denied or malformed provider metadata without exposing a response body', async () => {
  for (const result of [
    new Response('synthetic-api-token', { status: 403 }),
    new Response('synthetic-api-token', { status: 200 }),
    new Response(JSON.stringify({ success: false, errors: [{ message: apiToken }] }), { status: 200 }),
  ]) {
    await assert.rejects(verifyStagingVersion({ ...opts, fetchImpl: async () => result }),
      error => !error.message.includes(apiToken) && /metadata/i.test(error.message));
  }
});

test('does not expose network error contents', async () => {
  await assert.rejects(verifyStagingVersion({ ...opts, fetchImpl: async () => { throw new Error(apiToken); } }),
    error => !error.message.includes(apiToken) && /request failed/.test(error.message));
});
