import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

const workflow = readFileSync('.github/workflows/deploy-production.yml', 'utf8');
const heading = '      - name: Verify cron Worker secrets\n';
const preflight = workflow.split(heading)[1]?.split(/\n      - name:/)[0];
if (!preflight) throw new Error('Missing cron secret preflight');
const script = preflight.match(/\n        run: \|\n([\s\S]*)$/)?.[1].replace(/^ {10}/gm, '');
if (!script) throw new Error('Missing cron secret preflight script');

test('cron secret preflight is mandatory and precedes all production mutations', () => {
  assert.equal(workflow.split(heading).length, 2);
  const check = workflow.indexOf(heading);
  assert.ok(check > workflow.indexOf('      - name: Install dependencies'));
  for (const name of ['Detect pending migrations', 'Pre-migration backup', 'Run migrations', 'Deploy to Cloudflare Workers', 'Deploy cron Worker']) {
    const later = workflow.indexOf('      - name: ' + name + '\n');
    assert.ok(later > check, name + ' must follow cron preflight');
  }
  assert.doesNotMatch(preflight, /^        (if|continue-on-error):/m);
});

for (const [scenario, fixture, expected] of [
  ['both names present', '[{"name":"CRON_SECRET"},{"name":"HEARTBEAT_URL"}]', 0],
  ['missing cron secret', '[{"name":"HEARTBEAT_URL"}]', 1],
  ['missing heartbeat secret', '[{"name":"CRON_SECRET"}]', 1],
  ['malformed response', 'not-json', 1],
  ['CLI failure', 'CLI_FAILURE', 1],
] as const) {
  test('cron preflight: ' + scenario, () => {
    const dir = mkdtempSync(join(tmpdir(), 'ihype-cron-preflight-'));
    try {
      const fake = join(dir, 'npx');
      writeFileSync(fake, '#!/bin/sh\n[ "$*" = "wrangler secret list --config wrangler.cron.toml" ] || exit 2\n[ "$FIXTURE" != CLI_FAILURE ] || exit 1\nprintf "%s\\n" "$FIXTURE"\n');
      chmodSync(fake, 0o755);
      const result = spawnSync('bash', ['-c', script], {
        encoding: 'utf8',
        env: { NODE_ENV: 'test', PATH: dir + ':' + (process.env.PATH || ''), FIXTURE: fixture },
      });
      assert.ifError(result.error);
      assert.equal(result.status, expected, result.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
