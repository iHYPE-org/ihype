import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAutoMergeStatus } from './check-automerge-status.mjs';

const repo = 'iHYPE-org/ihype';
const run = (status, conclusion) => ({ id: 42, status, conclusion });
const mock = (workflowRuns) => async () => ({ ok: true, json: async () => ({ workflow_runs: workflowRuns }) });
const check = (runs) => checkAutoMergeStatus({ repository: repo, token: 'synthetic', fetchImpl: mock(runs) });

test('reports the observed startup failure without claiming a product outage', async () => {
  const result = await check([run('completed', 'startup_failure')]);
  assert.equal(result.state, 'attention');
  assert.equal(result.link, 'https://github.com/iHYPE-org/ihype/actions/runs/42');
});
test('distinguishes success from skipped and still-running checks', async () => {
  assert.equal((await check([run('completed', 'success')])).state, 'completed');
  assert.equal((await check([run('completed', 'skipped')])).state, 'unverified');
  assert.equal((await check([run('in_progress', null)])).state, 'incomplete');
});
test('reports unavailable or malformed telemetry as unverified', async () => {
  assert.equal((await check([])).state, 'unverified');
  assert.equal((await check([{ id: 'bad', status: 'completed', conclusion: 'success' }])).state, 'unverified');
  assert.equal((await checkAutoMergeStatus({ repository: repo, token: 'synthetic', fetchImpl: async () => { throw new Error('secret must not appear'); } })).state, 'unverified');
  assert.equal((await checkAutoMergeStatus({ repository: repo, token: 'synthetic', fetchImpl: async () => ({ ok: false, status: 403 }) })).state, 'unverified');
});
test('refuses to send credentials to a different destination', async () => {
  let called = false;
  const result = await checkAutoMergeStatus({ repository: 'evil.example/path?x=', token: 'synthetic', fetchImpl: async () => { called = true; } });
  assert.equal(result.state, 'unverified');
  assert.equal(called, false);
});
test('uses GitHub only and refuses redirects', async () => {
  let observed;
  await checkAutoMergeStatus({ repository: repo, token: 'synthetic', fetchImpl: async (url, options) => {
    observed = { url, redirect: options.redirect };
    return { ok: true, json: async () => ({ workflow_runs: [] }) };
  } });
  assert.equal(new URL(observed.url).origin, 'https://api.github.com');
  assert.equal(observed.redirect, 'error');
});
