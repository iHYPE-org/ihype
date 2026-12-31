import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('auto-merge monitoring', () => {
  it('classifies completed, incomplete, skipped and inaccessible runs', () => {
    const output = execFileSync(process.execPath, ['--test', 'scripts/check-automerge-status.test.mjs'], {
      encoding: 'utf8', timeout: 15000,
    });
    expect(output).toContain('fail 0');
  });
});
