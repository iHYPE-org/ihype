#!/usr/bin/env node
import { appendFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

// These GETs prove only that a dedicated key can reach each provider API.
// They do not prove email delivery, playback, uploads, or webhook delivery.
// Resend has no read-only API key scope: listing domains requires full access.
// Leave NIGHTLY_RESEND_READ_KEY unset unless that privilege is explicitly accepted.
export async function checkProviders(env = process.env, request = fetch) {
  const specs = [
    { name: 'Stripe live API', url: 'https://api.stripe.com/v1/balance', key: env.NIGHTLY_STRIPE_READ_KEY, prefixes: ['rk_live_', 'sk_live_'], auth: (v) => 'Bearer ' + v },
    { name: 'Resend domains API (full-access key required)', url: 'https://api.resend.com/domains?limit=1', key: env.NIGHTLY_RESEND_READ_KEY, prefix: 're_', auth: (v) => 'Bearer ' + v },
    { name: 'Mux video API', url: 'https://api.mux.com/video/v1/assets?limit=1', key: env.NIGHTLY_MUX_TOKEN_ID && env.NIGHTLY_MUX_TOKEN_SECRET ? env.NIGHTLY_MUX_TOKEN_ID + ':' + env.NIGHTLY_MUX_TOKEN_SECRET : '', prefix: '', auth: (v) => 'Basic ' + Buffer.from(v).toString('base64') },
  ];
  return Promise.all(specs.map(async (spec) => {
    if (!spec.key || (spec.prefix && !spec.key.startsWith(spec.prefix)) || (spec.prefixes && !spec.prefixes.some((prefix) => spec.key.startsWith(prefix)))) return { name: spec.name, status: 'UNCONFIGURED' };
    try {
      const response = await request(spec.url, { method: 'GET', headers: { Authorization: spec.auth(spec.key), Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(12000) });
      if (!response.ok) return { name: spec.name, status: 'FAILED', code: response.status };
      const payload = await response.json();
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { name: spec.name, status: 'INVALID RESPONSE' };
      if (spec.name === 'Stripe live API' && (payload.object !== 'balance' || payload.livemode !== true)) return { name: spec.name, status: 'INVALID RESPONSE' };
      if (spec.name !== 'Stripe live API' && !Array.isArray(payload.data)) return { name: spec.name, status: 'INVALID RESPONSE' };
      return { name: spec.name, status: 'REACHABLE' };
    } catch { return { name: spec.name, status: 'UNREACHABLE' }; }
  }));
}

// A missing/failed configured provider is incomplete nightly evidence, not
// proof of a particular live transaction failure.
export function providersAllReachable(results) {
  return results.length === 3 && results.every((r) => r.status === 'REACHABLE');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const results = await checkProviders();
  const output = ['## Live provider API checks', '', '| Provider | Result |', '| --- | --- |', ...results.map((r) => `| ${r.name} | ${r.status}${r.code ? ' (HTTP ' + r.code + ')' : ''} |`), '', 'These read-only checks establish API access for dedicated credentials only; they do not prove delivery, playback, uploads, webhooks, or production application credentials.', ''].join('\n');
  console.log(output);
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, output);
  if (results.some((r) => r.status === 'UNCONFIGURED')) {
    console.warn('::warning title=Live provider checks unconfigured::One or more live provider checks did not run. Review the summary and provision approved credentials.');
  }
  if (results.some((r) => !['REACHABLE', 'UNCONFIGURED'].includes(r.status))) {
    console.error('::warning title=Live provider check failed::Review the provider check results and credential permissions.');
  }
  if (process.argv.includes('--require-reachable') && !providersAllReachable(results)) {
    console.error('::error title=Live provider checks incomplete::A required read-only check was unavailable. See the provider summary.');
    process.exitCode = 1;
  }
}
