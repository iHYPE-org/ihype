import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const workflow = readFileSync('.github/workflows/stage-pr-candidate.yml', 'utf8');
const match = workflow.match(/shell: bash\n        run: \|\n([\s\S]*?)\n  deploy:/);
if (!match) throw new Error('Staging preflight was not found');
const preflight = match[1].replace(/^ {10}/gm, '');
const sha = 'a'.repeat(40);
const main = 'c'.repeat(40);

describe('staging candidate preflight', () => {
  for (const [scenario, allowed] of [
    ['valid', true],
    ['wrong_sha', false],
    ['stale_main', false],
    ['migration', false],
    ['failed_ci', false],
    ['wrong_build', false],
    ['wrong_pr', false],
    ['missing_build', false],
  ] as const) {
    it(`${allowed ? 'accepts' : 'rejects'} ${scenario}`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'ihype-stage-'));
      try {
        const fixture = {
          pull: { state: 'open', base: { ref: 'main' }, head: { repo: { full_name: 'iHYPE-org/ihype' }, sha: scenario === 'wrong_sha' ? 'b'.repeat(40) : sha } },
          compare: { merge_base_commit: { sha: scenario === 'stale_main' ? 'b'.repeat(40) : main } },
          runs: { workflow_runs: [{ head_sha: sha, run_number: 1, status: 'completed', conclusion: scenario === 'failed_ci' ? 'failure' : 'success' }] },
          build: { event: 'pull_request', status: 'completed', conclusion: scenario === 'missing_build' ? 'failure' : 'success', head_sha: scenario === 'wrong_build' ? 'b'.repeat(40) : sha, path: '.github/workflows/build-staging-candidate.yml', pull_requests: [{ number: scenario === 'wrong_pr' ? 8 : 7 }] },
        };
        for (const [name, data] of Object.entries(fixture)) writeFileSync(join(dir, 'fixture-' + name + '.json'), JSON.stringify(data));
        const gh = join(dir, 'gh');
        writeFileSync(gh, `#!/bin/sh
case "$*" in
  *'/pulls/7/files?'*) if [ "$SCENARIO" = migration ]; then echo prisma/migrations/bad.sql; else echo src/app/page.tsx; fi ;;
  *'/pulls/7'*) cat "$FIXTURE_DIR/fixture-pull.json" ;;
  *'/compare/'*) cat "$FIXTURE_DIR/fixture-compare.json" ;;
  *'/actions/workflows/'*) cat "$FIXTURE_DIR/fixture-runs.json" ;;
  *'/actions/runs/42'*) cat "$FIXTURE_DIR/fixture-build.json" ;;
  *) exit 2 ;;
esac
`);
        chmodSync(gh, 0o755);
        const result = spawnSync('bash', ['-euo', 'pipefail', '-c', preflight], {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: dir + ':' + (process.env.PATH ?? ''),
            FIXTURE_DIR: dir,
            RUNNER_TEMP: dir,
            GITHUB_OUTPUT: join(dir, 'out'),
            PR_NUMBER: '7',
            BUILD_RUN_ID: '42',
            CANDIDATE_SHA: sha,
            MAIN_SHA: main,
            REPO: 'iHYPE-org/ihype',
            SCENARIO: scenario,
          },
        });
        expect(result.error).toBeUndefined();
        expect(result.status === 0, result.stderr).toBe(allowed);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});
