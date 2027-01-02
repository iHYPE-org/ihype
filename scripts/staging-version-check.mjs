import { pathToFileURL } from 'node:url';

const API = 'https://api.cloudflare.com/client/v4';
const WORKER = 'ihype-staging';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TAG = /^[0-9a-f]{40}-[1-9][0-9]*-[1-9][0-9]*$/;

// Uses only the existing staging deployment credential, never production.
// Return only the active version ID. Do not log API payloads or credentials.
export async function verifyStagingVersion({ accountId, apiToken, expectedTag, fetchImpl = fetch }) {
  if (!/^[0-9a-f]{32}$/i.test(accountId ?? '') || !apiToken) {
    throw new Error('Staging deployment metadata credentials are missing or invalid.');
  }
  if (expectedTag !== undefined && !TAG.test(expectedTag)) {
    throw new Error('Invalid expected staging candidate tag.');
  }
  async function read(path) {
    let response;
    try {
      response = await fetchImpl(API + '/accounts/' + accountId + path, {
        method: 'GET',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + apiToken, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw new Error('Staging Worker metadata request failed.');
    }
    if (!response.ok) throw new Error('Staging Worker metadata returned HTTP ' + response.status + '.');
    let body;
    try { body = await response.json(); } catch { throw new Error('Invalid staging Worker metadata response.'); }
    if (body?.success !== true || !body.result) throw new Error('Staging Worker metadata was not successful.');
    return body.result;
  }

  // Cloudflare documents the first deployment as currently serving traffic.
  const deployment = (await read('/workers/scripts/' + WORKER + '/deployments')).deployments?.[0];
  const versions = deployment?.versions;
  if (!Array.isArray(versions) || versions.length !== 1 || versions[0].percentage !== 100 ||
      !UUID.test(versions[0].version_id ?? '')) {
    throw new Error('Staging does not have a single verifiable version serving 100% of traffic.');
  }
  const versionId = versions[0].version_id;
  const version = await read('/workers/workers/' + WORKER + '/versions/' + versionId);
  if (version.id !== versionId) throw new Error('Staging Worker version metadata ID does not match.');
  if (expectedTag !== undefined && version.annotations?.['workers/tag'] !== expectedTag) {
    throw new Error('Active staging Worker version does not match the exact candidate run tag.');
  }
  return versionId;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const expectedTag = process.env.STAGING_EXPECTED_TAG;
    const versionId = await verifyStagingVersion({
      accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      apiToken: process.env.CLOUDFLARE_API_TOKEN,
      expectedTag,
    });
    console.log((expectedTag === undefined ? 'Previous active staging Worker version: ' :
      'Active staging candidate version: ') + versionId);
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Staging Worker metadata check failed.');
    process.exitCode = 1;
  }
}
