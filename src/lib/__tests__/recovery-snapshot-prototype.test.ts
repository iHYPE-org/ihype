import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('isolated backup comparison prototype', () => {
  it('passes its offline synthetic-data tests', () => {
    const output = execFileSync(process.execPath, ['--test', 'scripts/recovery-snapshot-diff.test.mjs'], {
      encoding: 'utf8',
      timeout: 15000,
    });
    expect(output).toContain('fail 0');
  });
});
