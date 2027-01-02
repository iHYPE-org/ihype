import { pathToFileURL } from 'node:url';

// This credential must never be sent to a configurable host or followed through
// redirects. Access authorizes the machine; the application still enforces its
// own sign-in and roles. This check performs only anonymous GET requests.
const ORIGIN = 'https://staging.ihype.org';
const checks = [
  { path: '/', type: 'text/html' },
  { path: '/register', type: 'text/html' },
  { path: '/api/health', type: 'application/json' },
];

export async function runStagingAccessSmoke({ clientId, clientSecret, fetchImpl = fetch }) {
  if (!clientId || !clientSecret) throw new Error('Staging Access credentials are missing.');
  for (const check of checks) {
    let response;
    try {
      response = await fetchImpl(ORIGIN + check.path, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'CF-Access-Client-Id': clientId,
          'CF-Access-Client-Secret': clientSecret,
          Accept: check.type,
          'Cache-Control': 'no-cache',
        },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error(`Staging check ${check.path} could not connect.`);
    }
    // Never follow redirects: they can carry Access credentials to another host.
    if (response.status !== 200) throw new Error(`Staging check ${check.path} returned HTTP ${response.status}.`);
    const type = response.headers.get('content-type') ?? '';
    if (!type.toLowerCase().includes(check.type)) throw new Error(`Staging check ${check.path} returned an unexpected content type.`);
    if (check.type === 'application/json') {
      let data;
      try { data = await response.json(); } catch { throw new Error('Staging liveness returned invalid JSON.'); }
      if (data?.status !== 'ok' || data?.scope !== 'liveness') {
        throw new Error('Staging liveness did not report healthy.');
      }
    } else {
      let body;
      try { body = await response.text(); } catch { throw new Error(`Staging check ${check.path} returned an unreadable page.`); }
      if (!body.trim()) throw new Error(`Staging check ${check.path} returned an empty page.`);
      if (/cloudflare access|log in to staging/i.test(body)) {
        throw new Error(`Staging check ${check.path} returned an Access sign-in page.`);
      }
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runStagingAccessSmoke({
      clientId: process.env.STAGING_ACCESS_CLIENT_ID,
      clientSecret: process.env.STAGING_ACCESS_CLIENT_SECRET,
    });
    console.log('Staging Access smoke passed: public pages and liveness.');
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Staging Access smoke failed.');
    process.exitCode = 1;
  }
}
