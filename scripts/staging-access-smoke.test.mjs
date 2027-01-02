import test from 'node:test';
import assert from 'node:assert/strict';
import { runStagingAccessSmoke } from './staging-access-smoke.mjs';

const credentials = { clientId: 'synthetic-id', clientSecret: 'synthetic-secret' };
const good = (url) => url.endsWith('/api/health')
  ? new Response(JSON.stringify({ status: 'ok', scope: 'liveness' }), { status: 200, headers: { 'content-type': 'application/json' } })
  : new Response('<html>iHYPE</html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });

test('checks only the fixed staging origin with manual redirects', async () => {
  const calls = [];
  await runStagingAccessSmoke({ ...credentials, fetchImpl: async (url, options) => { calls.push({ url, options }); return good(url); } });
  assert.deepEqual(calls.map((x) => x.url), [
    'https://staging.ihype.org/',
    'https://staging.ihype.org/register',
    'https://staging.ihype.org/api/health',
  ]);
  for (const { options } of calls) {
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers['CF-Access-Client-Id'], credentials.clientId);
    assert.equal(options.headers['CF-Access-Client-Secret'], credentials.clientSecret);
  }
});

test('fails closed without credentials and never sends a request', async () => {
  let called = false;
  await assert.rejects(runStagingAccessSmoke({ clientId: '', clientSecret: '', fetchImpl: async () => { called = true; } }), /credentials are missing/);
  assert.equal(called, false);
});

test('rejects redirects without following them', async () => {
  let calls = 0;
  await assert.rejects(runStagingAccessSmoke({ ...credentials, fetchImpl: async () => {
    calls += 1;
    return new Response(null, { status: 302, headers: { location: 'https://example.invalid/' } });
  } }), /HTTP 302/);
  assert.equal(calls, 1);
});

test('rejects an access sign-in page masquerading as a successful page', async () => {
  await assert.rejects(runStagingAccessSmoke({ ...credentials, fetchImpl: async () =>
    new Response('<html>Log in to staging</html>', { status: 200, headers: { 'content-type': 'text/html' } }),
  }), /Access sign-in/);
});

test('rejects unhealthy or malformed liveness', async () => {
  for (const body of ['not json', JSON.stringify({ status: 'degraded', scope: 'liveness' })]) {
    await assert.rejects(runStagingAccessSmoke({ ...credentials, fetchImpl: async (url) =>
      url.endsWith('/api/health')
        ? new Response(body, { status: 200, headers: { 'content-type': 'application/json' } })
        : good(url),
    }), /liveness/i);
  }
});

test('does not reveal network error contents', async () => {
  await assert.rejects(runStagingAccessSmoke({ ...credentials, fetchImpl: async () => {
    throw new Error('synthetic-secret');
  } }), (error) => !error.message.includes('synthetic-secret') && /could not connect/.test(error.message));
});

test('rejects blank HTML even with healthy liveness', async () => {
  for (const path of ['/', '/register']) {
    await assert.rejects(runStagingAccessSmoke({ ...credentials, fetchImpl: async url =>
      new URL(url).pathname === path ? new Response('  ', { headers: { 'content-type': 'text/html' } }) : good(url)
    }), /empty page/);
  }
});
