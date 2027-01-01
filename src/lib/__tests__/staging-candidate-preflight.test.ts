import { mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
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
    ['renamed_control', false],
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
  *'/pulls/7/files?'*)
    case "$*" in *previous_filename*) ;; *) exit 9 ;; esac
    if [ "$SCENARIO" = migration ]; then echo prisma/migrations/bad.sql
    elif [ "$SCENARIO" = renamed_control ]; then printf '%s\\n' src/app/page.tsx .github/workflows/deploy.yml
    else echo src/app/page.tsx; fi ;;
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

describe('staging artifact handoff verification', () => {
  const candidateWorkflow = readFileSync('.github/workflows/build-staging-candidate.yml', 'utf8');
  const step = candidateWorkflow.match(/name: Verify bundle paths and Worker fingerprint\n        run: \|\n([\s\S]+)$/);
  if (!step) throw new Error('Artifact verification step was not found');
  const script = step[1].replace(/^ {10}/gm, '');

  for (const [scenario, allowed] of [
    ['matching', true], ['changed', false], ['missing_fingerprint', false],
    ['invalid_fingerprint', false], ['missing_assets', false], ['missing_worker', false],
  ] as const) {
    it(`${allowed ? 'accepts' : 'rejects'} ${scenario} bundle`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'ihype-artifact-'));
      try {
        const root = join(dir, 'staging-candidate');
        const workerDir = root;
        mkdirSync(workerDir, { recursive: true });
        if (scenario !== 'missing_assets') mkdirSync(join(root, 'assets'));
        const original = 'synthetic worker file';
        if (scenario !== 'missing_worker') {
          writeFileSync(join(workerDir, 'worker.js'), scenario === 'changed' ? 'different worker file' : original);
        }
        if (scenario !== 'missing_fingerprint') {
          const hash = createHash('sha256').update(original).digest('hex');
          writeFileSync(join(root, 'candidate-worker.sha256'), scenario === 'invalid_fingerprint' ? 'invalid' : hash + '\n');
        }
        const result = spawnSync('bash', ['-euo', 'pipefail', '-c', script], {
          encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: dir },
        });
        expect(result.error).toBeUndefined();
        expect(result.status === 0, result.stdout + result.stderr).toBe(allowed);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

describe('last staging deployment checks', () => {
  const guardMatch = workflow.match(/name: Revalidate candidate immediately before staging[\s\S]*?shell: bash\n        run: \|\n([\s\S]*?)\n      - name: Deploy candidate to staging Worker/);
  if (!guardMatch) throw new Error('Last staging guard was not found');
  const guard = guardMatch[1].replace(/^ {10}/gm, '');

  for (const [scenario, allowed] of [
    ['valid', true], ['changed_main', false], ['changed_head', false],
    ['failed_ci', false], ['incomplete_ci', false],
  ] as const) {
    it(`${allowed ? 'accepts' : 'rejects'} ${scenario} immediately before deploy`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'ihype-stage-last-'));
      try {
        writeFileSync(join(dir, 'ref.json'), JSON.stringify({ object: { sha: scenario === 'changed_main' ? 'd'.repeat(40) : main } }));
        writeFileSync(join(dir, 'pull.json'), JSON.stringify({ state: 'open', base: { ref: 'main' }, head: { repo: { full_name: 'iHYPE-org/ihype' }, sha: scenario === 'changed_head' ? 'b'.repeat(40) : sha } }));
        writeFileSync(join(dir, 'runs.json'), JSON.stringify({ workflow_runs: [{ head_sha: sha, run_number: 1, status: scenario === 'incomplete_ci' ? 'in_progress' : 'completed', conclusion: scenario === 'failed_ci' ? 'failure' : 'success' }] }));
        const gh = join(dir, 'gh');
        writeFileSync(gh, `#!/bin/sh
case "$*" in
  *'/git/ref/heads/main'*) cat "$FIXTURE_DIR/ref.json" ;;
  *'/pulls/7'*) cat "$FIXTURE_DIR/pull.json" ;;
  *'/actions/workflows/'*) cat "$FIXTURE_DIR/runs.json" ;;
  *) exit 2 ;;
esac
`);
        chmodSync(gh, 0o755);
        const result = spawnSync('bash', ['-euo', 'pipefail', '-c', guard], {
          encoding: 'utf8', env: { NODE_ENV: 'test', PATH: dir + ':' + (process.env.PATH ?? ''), FIXTURE_DIR: dir,
            PR_NUMBER: '7', CANDIDATE_SHA: sha, MAIN_SHA: main, REPO: 'iHYPE-org/ihype' },
        });
        expect(result.error).toBeUndefined();
        expect(result.status === 0, result.stderr).toBe(allowed);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  }

  const bundleMatch = workflow.match(/name: Verify downloaded staging bundle\n        shell: bash\n        run: \|\n([\s\S]*?)(?=\n      - name:)/);
  if (!bundleMatch) throw new Error('Downloaded bundle guard was not found');
  const bundleGuard = bundleMatch[1].replace(/^ {10}/gm, '');
  for (const [scenario, allowed] of [
    ['matching', true], ['changed', false], ['missing_fingerprint', false],
    ['invalid_fingerprint', false], ['missing_assets', false], ['missing_worker', false],
  ] as const) {
    it(`${allowed ? 'accepts' : 'rejects'} ${scenario} downloaded bundle`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'ihype-stage-bundle-'));
      try {
        const root = join(dir, '.open-next');
        mkdirSync(root);
        if (scenario !== 'missing_assets') mkdirSync(join(root, 'assets'));
        const original = 'synthetic worker file';
        if (scenario !== 'missing_worker') writeFileSync(join(root, 'worker.js'), scenario === 'changed' ? 'changed' : original);
        if (scenario !== 'missing_fingerprint') writeFileSync(join(root, 'candidate-worker.sha256'), scenario === 'invalid_fingerprint' ? 'invalid' : createHash('sha256').update(original).digest('hex') + '\n');
        const result = spawnSync('bash', ['-euo', 'pipefail', '-c', bundleGuard], { cwd: dir, encoding: 'utf8' });
        expect(result.error).toBeUndefined();
        expect(result.status === 0, result.stdout + result.stderr).toBe(allowed);
      } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  }
});

// A replacement for this retired write automation requires separate review.
describe('legacy automatic merge retirement', () => {
  it('does not retain the legacy arming or unstaged head-refresh workflows', () => {
    expect(existsSync('.github/workflows/automerge-pr.yml')).toBe(false);
    expect(existsSync('.github/workflows/refresh-stale-automerge.yml')).toBe(false);
  });
});
