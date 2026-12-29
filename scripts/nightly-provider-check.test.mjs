import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkProviders, providersAllReachable } from './nightly-provider-check.mjs';

test('missing credentials do not call providers', async () => {
  const results = await checkProviders({}, () => { throw Error('unexpected request'); });
  assert.deepEqual(results.map((r) => r.status), ['UNCONFIGURED', 'UNCONFIGURED', 'UNCONFIGURED']);
});

test('reports reachability, denied access, and malformed responses without exposing values', async () => {
  const env = { NIGHTLY_STRIPE_READ_KEY: 'rk_live_fixture', NIGHTLY_RESEND_READ_KEY: 're_fixture', NIGHTLY_MUX_TOKEN_ID: 'fixture', NIGHTLY_MUX_TOKEN_SECRET: 'privatefixture' };
  const results = await checkProviders(env, async (url) => {
    if (url.includes('stripe')) return new Response(JSON.stringify({ object: 'balance', livemode: true }), { status: 200 });
    if (url.includes('resend')) return new Response('', { status: 403 });
    return new Response('{}', { status: 200 });
  });
  assert.deepEqual(results.map((r) => r.status), ['REACHABLE', 'FAILED', 'INVALID RESPONSE']);
  assert.equal(results[1].code, 403);
  assert.ok(!JSON.stringify(results).includes('fixture'));
});

test('accepts live Stripe secret formats and rejects test keys', async () => {
  for (const key of ['rk_live_fixture', 'sk_live_fixture']) {
    const results = await checkProviders({ NIGHTLY_STRIPE_READ_KEY: key }, async () => new Response(JSON.stringify({ object: 'balance', livemode: true }), { status: 200 }));
    assert.equal(results[0].status, 'REACHABLE');
  }
  const results = await checkProviders({ NIGHTLY_STRIPE_READ_KEY: 'sk_test_fixture' }, () => { throw Error('unexpected request'); });
  assert.equal(results[0].status, 'UNCONFIGURED');
});

test('strict nightly evidence does not pass on missing or failed provider checks', () => {
  const good = Array.from({ length: 3 }, () => ({ status: 'REACHABLE' }));
  assert.equal(providersAllReachable(good), true);
  assert.equal(providersAllReachable(good.slice(0, 2)), false);
  for (const status of ['UNCONFIGURED', 'FAILED', 'UNREACHABLE', 'INVALID RESPONSE']) {
    assert.equal(providersAllReachable([{ status }, ...good.slice(1)]), false);
  }
});
